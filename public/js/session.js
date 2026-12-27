// 게임 한 판 진행: 엔진 + 그리기 + 입력 + (대전이면) 네트워크
import { Game } from './engine/game.js';
import { GameView, OppView, FxLayer } from './render.js';
import { InputController } from './input.js';

export const TARGET_LABELS = { even: '균등', random: '랜덤', kos: 'KO 노리기', payback: '반격' };
export const TARGET_MODES = Object.keys(TARGET_LABELS);

export class GameSession {
  constructor({ mode, seed, round = 0, countdown = 0, rules = {}, players = [], targets = {}, myId = null, roomCode = '', settings, sfx, net, els, callbacks = {} }) {
    this.mode = mode;
    this.versus = mode === 'versus';
    this.round = round;
    this.roomCode = roomCode;
    this.settings = settings;
    this.sfx = sfx;
    this.net = net;
    this.els = els;
    this.cb = callbacks;
    this.myId = myId;
    this.targets = targets || {};

    const ruleOpts = { allSpin: rules.allSpin !== false };
    if (!this.versus) Object.assign(ruleOpts, { zen: true, gravityIncrease: 0 });
    this.game = new Game({ seed, ...ruleOpts });
    this.view = new GameView(els.boardCanvas, settings);
    this.oppView = new OppView(els.oppCanvas);
    this.fx = new FxLayer(els.fxCanvas, els.screen);

    this.opps = new Map();
    for (const p of players) {
      if (p.id !== myId) this.opps.set(p.id, { id: p.id, name: p.name, b: '', p: null, g: 0, dead: false, place: 0, flash: 0, hit: 0 });
    }
    this.total = players.length;
    this.alive = players.length;
    this.place = 0;
    this.deadText = '';
    this.serverKilled = false;
    this.finished = false;
    this.destroyed = false;
    this.paused = false;
    this.countdownEnd = performance.now() + countdown;
    this.phase = countdown > 0 ? 'countdown' : 'playing';
    this.lastCount = null;
    this.goUntil = 0;
    this.lastSend = 0;
    this.lastSnapKey = '';

    this.input = new InputController(settings, { onAction: () => this.sfx.unlock() });
    this.input.attach(this.game);
    this.unbinds = [
      this.input.bindPads(els.pads),
      this.input.bindKeyboard(window, { onMenu: () => this.cb.onMenu && this.cb.onMenu() }),
    ];
    this.bindGameEvents();

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(els.boardWrap);
    this.ro.observe(els.oppWrap);
    this.ro.observe(els.screen);
    this.resize();
    this.updateTitle();

    if (this.phase === 'playing') {
      this.game.start();
      this.goUntil = performance.now() + 500;
    }
    this.lastFrame = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  resize() {
    if (this.destroyed) return;
    const bw = this.els.boardWrap;
    this.view.resize(bw.clientWidth, bw.clientHeight);
    const ow = this.els.oppWrap;
    this.oppView.resize(ow.clientWidth, ow.clientHeight);
    this.fx.resize();
  }

  updateTitle() {
    if (!this.els.title) return;
    if (!this.versus) {
      this.els.title.textContent = '젠 모드';
      return;
    }
    const code = this.roomCode ? `방 ${this.roomCode} · ` : '';
    this.els.title.textContent = this.total > 1 ? `${code}생존 ${this.alive}/${this.total}` : `${code}혼자 연습`;
  }

  bindGameEvents() {
    const g = this.game;
    const sfx = this.sfx;
    g.on('move', () => sfx.play('move'));
    g.on('rotate', () => sfx.play('rotate'));
    g.on('hold', () => sfx.play('hold'));
    g.on('harddrop', () => { sfx.play('harddrop'); this.view.kick(performance.now(), 0.12); });
    g.on('lock', (e) => { if (!e.lines) sfx.play('lock'); });
    g.on('clear', (e) => { this.view.onClear(e, performance.now()); sfx.play('clear', e); });
    g.on('cancel', () => sfx.play('cancel'));
    g.on('attack', (e) => { if (this.versus) this.net.send('attack', { lines: e.lines }); });
    g.on('incoming', () => sfx.play('incoming'));
    g.on('garbage', () => { sfx.play('garbage'); this.view.kick(performance.now(), -0.25); });
    g.on('zenreset', () => { sfx.play('reset'); this.view.message('리셋!', performance.now(), '#ffb347'); });
    g.on('topout', (e) => {
      sfx.play('topout');
      this.input.releaseAll();
      if (this.versus && !this.finished) {
        if (!this.place) this.place = this.alive;
        if (!this.serverKilled) this.net.send('dead', { s: g.summary(), reason: e.reason });
      }
    });
  }

  frame = (now) => {
    if (this.destroyed) return;
    const dt = Math.min(100, Math.max(0, now - this.lastFrame));
    this.lastFrame = now;
    let countdownText = null;

    if (this.phase === 'countdown') {
      const left = this.countdownEnd - now;
      if (left <= 0) {
        this.phase = 'playing';
        this.game.start();
        this.sfx.play('go');
        this.goUntil = now + 600;
      } else {
        const n = Math.ceil(left / 1000);
        if (n !== this.lastCount) { this.lastCount = n; this.sfx.play('count'); }
        countdownText = String(n);
        this.input.update(dt); // 카운트다운 중에도 DAS 미리 충전
      }
    }
    if (this.phase === 'playing' && !this.paused && !this.finished) {
      this.input.update(dt);
      this.game.update(dt);
    }
    if (now < this.goUntil) countdownText = 'GO!';

    if (this.versus && this.phase === 'playing' && !this.finished && !this.game.dead) this.sendState(now);

    let targetedBy = 0;
    let aliveOpps = 0;
    const myTarget = this.targets[this.myId];
    const list = [];
    for (const o of this.opps.values()) {
      o.isMyTarget = o.id === myTarget;
      o.targetsMe = !o.dead && this.targets[o.id] === this.myId;
      if (!o.dead) aliveOpps++;
      if (o.targetsMe) targetedBy++;
      list.push(o);
    }
    // 상대가 한 명뿐이면 표시가 의미 없으니 숨김
    if (aliveOpps < 2) {
      targetedBy = 0;
      for (const o of list) { o.isMyTarget = false; o.targetsMe = false; }
    }

    this.view.draw(this.game, now, {
      countdown: countdownText,
      paused: this.paused,
      place: this.place,
      versus: this.versus,
      deadText: this.deadText,
      targetedBy,
    });
    if (this.versus) this.oppView.draw(list, now);
    this.fx.draw(now);
    this.raf = requestAnimationFrame(this.frame);
  };

  sendState(now) {
    if (now - this.lastSend < 100) return;
    const snap = this.game.snapshot();
    const key = `${snap.b}|${snap.p ? snap.p.join(',') : ''}|${snap.g}`;
    if (key === this.lastSnapKey && now - this.lastSend < 1000) return;
    if (!this.net.send('state', { ...snap, s: this.game.summary() })) return;
    this.lastSnapKey = key;
    this.lastSend = now;
  }

  // ---------- 공격 효과 위치 ----------
  pointFor(id, kind) {
    const host = this.els.screen.getBoundingClientRect();
    if (id === this.myId) {
      const r = this.els.boardCanvas.getBoundingClientRect();
      const v = this.view;
      if (kind === 'meter') return { x: r.left - host.left + v.meterX + v.meterW / 2, y: r.top - host.top + v.by + 17 * v.c };
      return { x: r.left - host.left + v.bx + 5 * v.c, y: r.top - host.top + v.by + 10 * v.c };
    }
    const slot = this.oppView.slots.get(id);
    if (!slot) return null;
    const r = this.els.oppCanvas.getBoundingClientRect();
    return { x: r.left - host.left + slot.x + slot.w / 2, y: r.top - host.top + slot.y + slot.h / 2 };
  }

  showAttack(msg) {
    const now = performance.now();
    const toMe = msg.to === this.myId;
    const fromMe = msg.from === this.myId;
    const from = this.pointFor(msg.from, 'board');
    const to = this.pointFor(msg.to, toMe ? 'meter' : 'board');
    const target = this.opps.get(msg.to);
    const source = this.opps.get(msg.from);
    if (!from || !to) {
      if (fromMe && target) target.flash = now;
      if (toMe && source) source.hit = now;
      return;
    }
    const lines = Number(msg.lines) || 1;
    this.fx.add({
      x0: from.x, y0: from.y, x1: to.x, y1: to.y,
      color: fromMe ? '#b69cff' : toMe ? '#ff5470' : 'rgba(225,230,255,0.85)',
      size: Math.min(13, 3.5 + lines * 1.1) * (fromMe || toMe ? 1 : 0.7),
      dur: 480,
      onArrive: () => {
        const t = performance.now();
        if (fromMe && target) target.flash = t;
        if (toMe) this.view.kick(t, -0.08);
      },
    });
    if (toMe && source) source.hit = now;
  }

  // ---------- 서버 메시지 ----------
  handle(msg) {
    const now = performance.now();
    switch (msg.t) {
      case 'ostate': {
        const o = this.opps.get(msg.id);
        if (!o) break;
        o.b = typeof msg.b === 'string' ? msg.b : '';
        o.p = Array.isArray(msg.p) ? msg.p : null;
        o.g = Number(msg.g) || 0;
        break;
      }
      case 'garbage':
        if (this.phase === 'playing' && !this.game.dead && !this.finished) {
          this.game.receiveGarbage(Number(msg.lines) || 0, msg.from);
        }
        break;
      case 'attackfx':
        this.showAttack(msg);
        break;
      case 'targets':
        this.targets = msg.map && typeof msg.map === 'object' ? msg.map : {};
        break;
      case 'ko': {
        if (msg.id === this.myId) {
          if (!this.game.dead) this.killBy('응답이 없어 탈락 처리됐어요');
        } else {
          const o = this.opps.get(msg.id);
          if (o && !o.dead) {
            o.dead = true;
            o.place = this.alive;
          }
        }
        this.alive = Math.max(0, this.alive - 1);
        this.updateTitle();
        if (msg.by && msg.by === this.myId && msg.id !== this.myId) {
          this.game.stats.kos++;
          this.view.message('KO!', now, '#ffd166');
          this.sfx.play('ko');
        }
        break;
      }
      case 'end':
        this.finish(msg);
        break;
      default:
        break;
    }
  }

  killBy(text) {
    this.serverKilled = true;
    this.deadText = text;
    if (!this.place) this.place = this.alive;
    this.game.forceDead('server');
  }

  // 재접속 후 서버 상태에 맞춤 (끊긴 사이 일어난 KO 반영)
  resync(m, room) {
    if (!m.alive && !this.game.dead) this.killBy('연결이 끊긴 사이 탈락했어요');
    if (room && Array.isArray(room.players)) {
      const byId = new Map(room.players.map((p) => [p.id, p]));
      let alive = 0;
      for (const p of room.players) if (p.status === 'playing') alive++;
      for (const o of this.opps.values()) {
        const p = byId.get(o.id);
        if ((!p || p.status !== 'playing') && !o.dead) {
          o.dead = true;
          o.place = Math.max(1, alive + 1);
        }
      }
      this.alive = alive;
      this.updateTitle();
    }
  }

  finish(msg) {
    if (this.finished) return;
    this.finished = true;
    this.game.paused = true;
    this.input.releaseAll();
    const won = msg.winner && msg.winner === this.myId;
    if (won) {
      this.view.message('WIN!', performance.now(), '#ffd166', 2000);
      this.sfx.play('win');
    }
    setTimeout(() => {
      if (!this.destroyed && this.cb.onResults) this.cb.onResults(msg);
    }, won ? 1400 : 900);
  }

  setPaused(p) {
    if (this.versus) return;
    this.paused = p;
    this.game.paused = p;
    this.input.releaseAll();
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    this.input.releaseAll();
    for (const u of this.unbinds) u();
    this.ro.disconnect();
    this.fx.items = [];
    this.fx.draw(performance.now());
  }
}

// 방 관리: 생성/입장/퇴장, 재접속, 준비·채팅, 게임 시작·타겟·공격 전달·KO·종료
import { randomInt, randomBytes } from 'node:crypto';

export const MAX_PLAYERS = 8;
export const COUNTDOWN_MS = 3000;
const CHAT_MAX = 40;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const TARGETING = new Set(['even', 'random', 'kos', 'payback']);
const BOARD_RE = /^[0-8]*$/;

function isInvisible(cp) {
  return cp < 0x20 || (cp >= 0x7f && cp <= 0x9f) || (cp >= 0x200b && cp <= 0x200f)
    || (cp >= 0x2028 && cp <= 0x202e) || (cp >= 0x2060 && cp <= 0x206f) || cp === 0xfeff;
}

function cleanText(raw, max) {
  const s = [...String(raw ?? '')]
    .filter((ch) => !isInvisible(ch.codePointAt(0)))
    .join('')
    .trim();
  return [...s].slice(0, max).join('');
}

function cleanName(raw) {
  return cleanText(raw, 12) || '플레이어';
}

function num(v, min, max, dflt = 0) {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, n));
}

function cleanStats(s) {
  if (!s || typeof s !== 'object') return null;
  return {
    pps: num(s.pps, 0, 100),
    apm: num(s.apm, 0, 10000),
    vs: num(s.vs, 0, 100000),
    time: num(s.time, 0, 1e8),
    lines: Math.floor(num(s.lines, 0, 1e6)),
    attack: Math.floor(num(s.attack, 0, 1e6)),
    pieces: Math.floor(num(s.pieces, 0, 1e7)),
  };
}

function pick(arr) {
  return arr[randomInt(arr.length)];
}

export class Lobby {
  constructor({ staleMs = 15000, checkMs = 2000, countdownMs = COUNTDOWN_MS, graceMs = 30000 } = {}) {
    this.rooms = new Map();
    this.clients = new Map(); // token → client (재접속용)
    this.nextId = 1;
    this.staleMs = staleMs;
    this.countdownMs = countdownMs;
    this.graceMs = graceMs;
    this.timer = setInterval(() => this.checkStale(), checkMs);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    clearInterval(this.timer);
    for (const c of this.clients.values()) clearTimeout(c.dropTimer);
  }

  // ---------- 연결 / 재접속 ----------
  connect(ws) {
    const client = {
      id: `p${this.nextId++}`,
      token: randomBytes(16).toString('hex'),
      ws,
      name: '플레이어',
      targeting: 'even',
      room: null,
      connected: true,
      dropTimer: null,
      lastChatAt: 0,
    };
    this.clients.set(client.token, client);
    ws.owner = client;
    ws.on('message', (raw) => {
      try { this.onMessage(ws.owner, raw); } catch (err) { console.error('message error', err); }
    });
    ws.on('close', () => {
      const c = ws.owner;
      if (c && c.ws === ws) this.onDisconnect(c);
    });
    ws.on('error', () => {});
    this.send(client, 'welcome', { id: client.id, token: client.token });
    return client;
  }

  onDisconnect(client) {
    client.connected = false;
    const room = client.room;
    if (!room) {
      this.clients.delete(client.token);
      return;
    }
    this.sendRoom(room);
    clearTimeout(client.dropTimer);
    client.dropTimer = setTimeout(() => {
      client.dropTimer = null;
      if (client.connected) return;
      this.leave(client);
      this.clients.delete(client.token);
    }, this.graceMs);
    if (client.dropTimer.unref) client.dropTimer.unref();
  }

  // 끊겼던 사람이 같은 토큰으로 다시 들어오면 원래 자리로 복귀
  resume(old, fresh) {
    const ws = fresh.ws;
    this.clients.delete(fresh.token);
    const prevWs = old.ws;
    old.ws = ws;
    ws.owner = old;
    old.connected = true;
    clearTimeout(old.dropTimer);
    old.dropTimer = null;
    if (prevWs && prevWs !== ws) {
      try { prevWs.terminate(); } catch { /* 무시 */ }
    }
    this.send(old, 'welcome', { id: old.id, token: old.token, resumed: true });
    const room = old.room;
    if (!room) return;
    const p = room.players.get(old.id);
    this.sendRoom(room);
    this.send(old, 'chatlog', { messages: room.chat });
    this.send(old, 'resync', {
      phase: room.phase,
      round: room.round,
      alive: !!(p && p.alive),
      lastResults: room.lastResults || null,
      lastWinner: room.lastWinner ?? null,
      resultsRound: room.resultsRound ?? 0,
    });
    if (room.phase === 'playing') {
      if (p && p.alive) p.lastStateAt = Date.now();
      this.sendBoards(room, old);
      this.send(old, 'targets', { map: this.targetMap(room) });
    }
  }

  send(client, t, data = {}) {
    if (!client.ws || client.ws.readyState !== 1) return;
    client.ws.send(JSON.stringify({ t, ...data }));
  }

  broadcast(room, t, data = {}, exceptId = null) {
    const msg = JSON.stringify({ t, ...data });
    for (const p of room.players.values()) {
      const ws = p.client.ws;
      if (p.id !== exceptId && ws && ws.readyState === 1) ws.send(msg);
    }
  }

  onMessage(client, raw) {
    if (raw.length > 16384) return;
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (!msg || typeof msg.t !== 'string') return;
    switch (msg.t) {
      case 'hello':
        if (typeof msg.token === 'string' && msg.token && msg.token !== client.token) {
          const old = this.clients.get(msg.token);
          if (old && old !== client && old.room && !client.room) {
            this.resume(old, client);
            return;
          }
          this.send(client, 'resume_failed', {});
        }
        client.name = cleanName(msg.name);
        if (TARGETING.has(msg.targeting)) client.targeting = msg.targeting;
        break;
      case 'create': this.create(client); break;
      case 'join': this.join(client, msg.code); break;
      case 'leave': this.leave(client); break;
      case 'start': this.start(client); break;
      case 'ready': this.setReady(client, msg.ready); break;
      case 'chat': this.chat(client, msg.text); break;
      case 'settings': this.updateSettings(client, msg); break;
      case 'target': this.setTarget(client, msg.mode); break;
      case 'state': this.onState(client, msg); break;
      case 'attack': this.onAttack(client, msg); break;
      case 'dead': this.onDead(client, msg); break;
      case 'ping': this.send(client, 'pong', { at: msg.at }); break;
      default: break;
    }
  }

  // ---------- 방 ----------
  makeCode() {
    for (let tries = 0; tries < 1000; tries++) {
      let code = '';
      for (let i = 0; i < 4; i++) code += CODE_CHARS[randomInt(CODE_CHARS.length)];
      if (!this.rooms.has(code)) return code;
    }
    throw new Error('no free room code');
  }

  create(client) {
    if (client.room) this.leave(client);
    const code = this.makeCode();
    const room = {
      code,
      hostId: client.id,
      players: new Map(),
      phase: 'lobby',
      settings: { allSpin: true },
      game: null,
      round: 0,
      chat: [],
      lastResults: null,
      lastWinner: null,
      resultsRound: 0,
    };
    this.rooms.set(code, room);
    this.addPlayer(room, client);
    return room;
  }

  join(client, rawCode) {
    const code = String(rawCode ?? '').trim().toUpperCase();
    const room = this.rooms.get(code);
    if (!room) {
      this.send(client, 'error', { code: 'not_found', message: `"${code}" 방을 찾을 수 없어요. 코드를 확인해 주세요.` });
      return;
    }
    if (client.room === room) {
      this.sendRoom(room);
      return;
    }
    if (room.players.size >= MAX_PLAYERS) {
      this.send(client, 'error', { code: 'full', message: '방이 꽉 찼어요 (최대 8명).' });
      return;
    }
    if (client.room) this.leave(client);
    this.addPlayer(room, client);
  }

  addPlayer(room, client) {
    const p = {
      id: client.id,
      client,
      wins: 0,
      ready: false,
      status: room.phase === 'playing' ? 'spectating' : 'lobby',
      alive: false,
      lastStateAt: 0,
      height: 0,
      stats: null,
      timesTargeted: 0,
      lastAttacker: null,
      attackers: new Map(),
      targetId: null,
      kos: 0,
      lastBoard: null,
    };
    room.players.set(client.id, p);
    client.room = room;
    this.send(client, 'chatlog', { messages: room.chat });
    this.systemChat(room, `${client.name}님이 들어왔어요`);
    this.sendRoom(room);
    // 게임 도중 들어온 사람에게 현재 보드들을 보여줌
    if (room.phase === 'playing') this.sendBoards(room, client);
  }

  sendBoards(room, client) {
    for (const other of room.players.values()) {
      if (other.alive && other.lastBoard && other.id !== client.id) {
        this.send(client, 'ostate', { id: other.id, ...other.lastBoard });
      }
    }
  }

  leave(client) {
    const room = client.room;
    if (!room) return;
    clearTimeout(client.dropTimer);
    client.dropTimer = null;
    const p = room.players.get(client.id);
    room.players.delete(client.id);
    client.room = null;
    if (room.players.size === 0) {
      this.rooms.delete(room.code);
      return;
    }
    this.systemChat(room, `${client.name}님이 나갔어요`);
    if (room.hostId === client.id) {
      const next = [...room.players.values()].find((o) => o.client.connected) || room.players.values().next().value;
      room.hostId = next.id;
      this.systemChat(room, `${next.client.name}님이 방장이 됐어요`);
    }
    if (room.phase === 'playing' && p && p.alive) {
      p.alive = false;
      this.recordDeath(room, p);
    }
    this.sendRoom(room);
    this.maybeAutoStart(room);
  }

  roomPayload(room) {
    return {
      code: room.code,
      hostId: room.hostId,
      phase: room.phase,
      round: room.round,
      settings: room.settings,
      players: [...room.players.values()].map((p) => ({
        id: p.id,
        name: p.client.name,
        wins: p.wins,
        status: p.status,
        ready: p.ready,
        connected: p.client.connected,
        targeting: p.client.targeting,
      })),
    };
  }

  sendRoom(room) {
    this.broadcast(room, 'room', this.roomPayload(room));
  }

  updateSettings(client, msg) {
    const room = client.room;
    if (!room || room.hostId !== client.id || room.phase !== 'lobby') return;
    if (typeof msg.allSpin === 'boolean') room.settings.allSpin = msg.allSpin;
    this.sendRoom(room);
  }

  // ---------- 준비 / 채팅 ----------
  setReady(client, ready) {
    const room = client.room;
    if (!room || room.phase !== 'lobby') return;
    const p = room.players.get(client.id);
    if (!p) return;
    p.ready = !!ready;
    this.sendRoom(room);
    this.maybeAutoStart(room);
  }

  // 연결된 사람이 2명 이상이고 모두 준비하면 자동 시작
  maybeAutoStart(room) {
    if (room.phase !== 'lobby') return;
    const active = [...room.players.values()].filter((p) => p.client.connected);
    if (active.length >= 2 && active.every((p) => p.ready)) this.startGame(room);
  }

  chat(client, text) {
    const room = client.room;
    if (!room) return;
    const now = Date.now();
    if (now - client.lastChatAt < 400) return;
    const t = cleanText(text, 120);
    if (!t) return;
    client.lastChatAt = now;
    this.pushChat(room, { id: client.id, name: client.name, text: t, at: now });
  }

  systemChat(room, text) {
    this.pushChat(room, { sys: true, text, at: Date.now() });
  }

  pushChat(room, m) {
    room.chat.push(m);
    if (room.chat.length > CHAT_MAX) room.chat.shift();
    this.broadcast(room, 'chat', m);
  }

  // ---------- 타겟 ----------
  setTarget(client, mode) {
    if (!TARGETING.has(mode)) return;
    client.targeting = mode;
    const room = client.room;
    if (!room || room.phase !== 'playing') return;
    const p = room.players.get(client.id);
    if (!p || !p.alive) return;
    this.updateTargets(room, () => {
      const t = this.pickTarget(room, p);
      p.targetId = t ? t.id : null;
    });
  }

  pickTarget(room, p, prefer = null) {
    const opps = [...room.players.values()].filter((o) => o.alive && o.id !== p.id);
    if (!opps.length) return null;
    if (opps.length === 1) return opps[0];
    const keep = (cands) => (prefer && cands.includes(prefer) ? prefer : pick(cands));
    const mode = p.client.targeting;
    if (mode === 'random') return pick(opps);
    if (mode === 'kos') {
      const max = Math.max(...opps.map((o) => o.height));
      return keep(opps.filter((o) => o.height === max));
    }
    if (mode === 'payback') {
      const now = Date.now();
      let best = null;
      for (const o of opps) {
        const at = p.attackers.get(o.id);
        if (at && now - at < 20000 && (!best || at > p.attackers.get(best.id))) best = o;
      }
      if (best) return best;
    }
    const min = Math.min(...opps.map((o) => o.timesTargeted));
    return keep(opps.filter((o) => o.timesTargeted === min));
  }

  currentTarget(room, p) {
    const t = p.targetId ? room.players.get(p.targetId) : null;
    return t && t.alive && t.id !== p.id ? t : null;
  }

  refreshTargets(room) {
    for (const p of room.players.values()) {
      if (!p.alive) { p.targetId = null; continue; }
      const cur = this.currentTarget(room, p);
      const mode = p.client.targeting;
      let next = cur;
      if (!cur || mode === 'kos' || mode === 'payback') next = this.pickTarget(room, p, cur);
      p.targetId = next ? next.id : null;
    }
  }

  targetMap(room) {
    const map = {};
    for (const p of room.players.values()) if (p.alive) map[p.id] = p.targetId;
    return map;
  }

  // fn을 실행하고 타겟을 다시 계산해서, 바뀌었으면 모두에게 알림
  updateTargets(room, fn) {
    if (room.phase !== 'playing') return;
    const before = JSON.stringify(this.targetMap(room));
    if (fn) fn();
    this.refreshTargets(room);
    const map = this.targetMap(room);
    if (JSON.stringify(map) !== before) this.broadcast(room, 'targets', { map });
  }

  // ---------- 게임 ----------
  start(client) {
    const room = client.room;
    if (!room || room.hostId !== client.id || room.phase !== 'lobby') return;
    this.startGame(room);
  }

  startGame(room) {
    const now = Date.now();
    const ps = [...room.players.values()].filter((p) => p.client.connected);
    if (!ps.length) return;
    room.phase = 'playing';
    room.round++;
    room.game = {
      seed: randomInt(1, 2147483646),
      participants: ps.map((p) => p.id),
      deaths: [],
      info: new Map(),
      startAt: now + this.countdownMs,
    };
    for (const p of room.players.values()) {
      p.ready = false;
      if (!ps.includes(p)) {
        p.status = 'spectating';
        p.alive = false;
        continue;
      }
      Object.assign(p, {
        status: 'playing',
        alive: true,
        lastStateAt: now + this.countdownMs,
        height: 0,
        stats: null,
        timesTargeted: 0,
        lastAttacker: null,
        targetId: null,
        kos: 0,
        lastBoard: null,
      });
      p.attackers = new Map();
      room.game.info.set(p.id, { name: p.client.name });
    }
    this.refreshTargets(room);
    this.broadcast(room, 'start', {
      seed: room.game.seed,
      countdown: this.countdownMs,
      round: room.round,
      rules: { ...room.settings },
      players: ps.map((p) => ({ id: p.id, name: p.client.name })),
      targets: this.targetMap(room),
    });
    this.sendRoom(room);
  }

  playerOf(client) {
    const room = client.room;
    if (!room || room.phase !== 'playing') return null;
    const p = room.players.get(client.id);
    if (!p || !p.alive) return null;
    return { room, p };
  }

  onState(client, msg) {
    const ctx = this.playerOf(client);
    if (!ctx) return;
    const { room, p } = ctx;
    p.lastStateAt = Date.now();
    const b = typeof msg.b === 'string' && msg.b.length <= 400 && BOARD_RE.test(msg.b) ? msg.b : '';
    let piece = null;
    if (Array.isArray(msg.p) && msg.p.length === 4 && msg.p.every((v) => Number.isInteger(v) && Math.abs(v) < 64)) piece = msg.p;
    const g = Math.floor(num(msg.g, 0, 999));
    const h = Math.floor(num(msg.h, 0, 40));
    const heightChanged = h !== p.height;
    p.height = h;
    const stats = cleanStats(msg.s);
    if (stats) p.stats = stats;
    p.lastBoard = { b, p: piece, g };
    this.broadcast(room, 'ostate', { id: p.id, b, p: piece, g }, p.id);
    if (heightChanged) this.updateTargets(room);
  }

  onAttack(client, msg) {
    const ctx = this.playerOf(client);
    if (!ctx) return;
    const { room, p } = ctx;
    const lines = Math.floor(Number(msg.lines));
    if (!(lines >= 1 && lines <= 60)) return;
    const target = this.currentTarget(room, p) || this.pickTarget(room, p);
    if (!target) return;
    target.timesTargeted++;
    target.lastAttacker = p.id;
    target.attackers.set(p.id, Date.now());
    this.send(target.client, 'garbage', { from: p.id, lines });
    this.broadcast(room, 'attackfx', { from: p.id, to: target.id, lines });
    this.updateTargets(room, () => {
      const mode = p.client.targeting;
      if (mode === 'even' || mode === 'random') {
        const next = this.pickTarget(room, p);
        p.targetId = next ? next.id : null;
      }
    });
  }

  onDead(client, msg) {
    const ctx = this.playerOf(client);
    if (!ctx) return;
    const stats = cleanStats(msg.s);
    if (stats) ctx.p.stats = stats;
    ctx.p.alive = false;
    this.recordDeath(ctx.room, ctx.p);
  }

  recordDeath(room, p) {
    const game = room.game;
    if (!game) return;
    if (room.players.has(p.id)) p.status = 'dead';
    game.deaths.push(p.id);
    const info = game.info.get(p.id) || { name: p.client.name };
    info.stats = p.stats;
    info.kos = p.kos;
    game.info.set(p.id, info);
    let by = null;
    const killer = p.lastAttacker ? room.players.get(p.lastAttacker) : null;
    if (killer && killer.id !== p.id && game.participants.includes(killer.id)) {
      killer.kos++;
      by = killer.id;
    }
    this.broadcast(room, 'ko', { id: p.id, by });
    this.checkEnd(room);
    if (room.phase === 'playing') {
      this.sendRoom(room);
      this.updateTargets(room);
    }
  }

  checkEnd(room) {
    const game = room.game;
    if (!game || room.phase !== 'playing') return;
    const alive = [...room.players.values()].filter((p) => p.alive);
    const need = game.participants.length >= 2 ? 1 : 0;
    if (alive.length <= need) this.endGame(room, alive[0] || null);
  }

  endGame(room, winner) {
    const game = room.game;
    const order = [];
    if (winner) order.push(winner.id);
    for (let i = game.deaths.length - 1; i >= 0; i--) order.push(game.deaths[i]);
    const results = order.map((id, i) => {
      const live = room.players.get(id);
      const info = game.info.get(id) || {};
      return {
        id,
        name: live ? live.client.name : info.name || '?',
        place: i + 1,
        kos: live ? live.kos : info.kos || 0,
        stats: (live && live.stats) || info.stats || null,
        left: !live,
      };
    });
    const versus = game.participants.length >= 2;
    if (winner && versus) winner.wins++;
    room.phase = 'lobby';
    for (const p of room.players.values()) {
      p.status = 'lobby';
      p.alive = false;
      p.targetId = null;
    }
    room.game = null;
    room.lastResults = results;
    room.lastWinner = winner ? winner.id : null;
    room.resultsRound = room.round;
    this.broadcast(room, 'end', { winner: room.lastWinner, results, round: room.round });
    if (winner && versus) this.systemChat(room, `🏆 ${winner.client.name}님 승리!`);
    this.sendRoom(room);
  }

  // 일정 시간 동안 상태를 안 보내면 (폰 잠금, 앱 전환 등) 탈락 처리
  checkStale() {
    const now = Date.now();
    for (const room of this.rooms.values()) {
      if (room.phase !== 'playing') continue;
      for (const p of [...room.players.values()]) {
        if (room.phase !== 'playing') break;
        if (p.alive && now - p.lastStateAt > this.staleMs) {
          p.alive = false;
          this.recordDeath(room, p);
        }
      }
    }
  }
}

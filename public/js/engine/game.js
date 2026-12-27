// 게임 한 판의 규칙 (DOM 없음 → 브라우저와 Node 테스트 양쪽에서 사용)
import { RNG, BAG } from './rng.js';
import { SHAPES, CODE, spawnPos, getKicks } from './pieces.js';
import { calcAttack } from './attack.js';

export const WIDTH = 10;
export const HEIGHT = 40;
export const VISIBLE = 20;

export const DEFAULT_RULES = {
  gravity: 1.2,            // 시작 중력 (칸/초)
  gravityIncrease: 0.03,   // 마진 이후 1초마다 증가량 (칸/초)
  gravityMargin: 60000,    // 중력 증가 시작 시점 (ms)
  maxGravity: 60,
  lockDelay: 500,          // ms
  lockResets: 15,          // 바닥에서 이동/회전으로 락 딜레이를 리셋할 수 있는 횟수
  garbageDelay: 500,       // 받은 가비지가 들어올 수 있게 되기까지 (ms)
  garbageCap: 8,           // 블록 하나 놓을 때 최대로 올라오는 줄 수
  garbageMargin: 180000,   // 가비지 배수 증가 시작 시점 (ms)
  garbageIncrease: 0.008,  // 마진 이후 1초마다 배수 증가량
  allSpin: true,           // T 이외 블록 스핀도 미니로 인정
  zen: false,              // 젠 모드: 게임오버 대신 보드 리셋, 점수 계산
};

const SCORE_TABLE = {
  none: [0, 100, 300, 500, 800],
  mini: [100, 200, 400, 600, 800],
  full: [400, 800, 1200, 1600, 2000],
};

function makeRow() {
  return new Uint8Array(WIDTH);
}

export function makeBoard() {
  return Array.from({ length: HEIGHT }, makeRow);
}

export class Game {
  constructor(options = {}) {
    const { seed, ...rules } = options;
    this.rules = { ...DEFAULT_RULES, ...rules };
    this.seed = seed ?? 1 + Math.floor(Math.random() * 2147483645);
    this.rng = new RNG(this.seed);
    this.garbageRng = new RNG(this.seed + 7919);
    this.board = makeBoard();
    this.queue = [];
    this.holdType = null;
    this.holdUsed = false;
    this.cur = null;
    this.incoming = [];
    this.time = 0;
    this.started = false;
    this.dead = false;
    this.paused = false;
    this.softDrop = false;
    this.softDropSpeed = 40;
    this.b2b = -1;
    this.combo = -1;
    this.gravAcc = 0;
    this.lockTimer = 0;
    this.lockResets = 0;
    this.lowestY = 0;
    this.lastAction = null;
    this.lastKick = 0;
    this.lastRotation = 0;
    this.lastAttacker = null;
    this.stats = {
      pieces: 0, lines: 0, attack: 0, sent: 0, received: 0, cancelled: 0,
      garbageCleared: 0, kos: 0, maxCombo: 0, maxB2b: 0, score: 0,
      tspins: 0, quads: 0, allClears: 0,
    };
    this.listeners = new Map();
    this.refillQueue();
  }

  // ---------- 이벤트 ----------
  on(ev, fn) {
    if (!this.listeners.has(ev)) this.listeners.set(ev, []);
    this.listeners.get(ev).push(fn);
    return this;
  }

  emit(ev, data) {
    const fns = this.listeners.get(ev);
    if (fns) for (const fn of fns) fn(data);
  }

  // ---------- 큐 / 스폰 ----------
  refillQueue() {
    while (this.queue.length < 14) this.queue.push(...this.rng.shuffle([...BAG]));
  }

  takeNext() {
    const t = this.queue.shift();
    this.refillQueue();
    return t;
  }

  get nextPieces() {
    return this.queue.slice(0, 5);
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.spawn(this.takeNext());
  }

  spawn(type) {
    const pos = spawnPos(type);
    this.cur = { type, rot: 0, x: pos.x, y: pos.y };
    this.lockTimer = 0;
    this.lockResets = 0;
    this.lowestY = this.cur.y;
    this.lastAction = null;
    this.lastKick = 0;
    this.gravAcc = 0;
    if (this.collides(this.cur)) {
      if (this.topOut('blockout')) return false;
    }
    this.emit('spawn', { type });
    return true;
  }

  // ---------- 충돌 ----------
  cellsOf(p, dx = 0, dy = 0, rot = p.rot) {
    return SHAPES[p.type][rot].map(([c, r]) => [p.x + dx + c, p.y + dy - r]);
  }

  collides(p, dx = 0, dy = 0, rot = p.rot) {
    for (const [c, r] of SHAPES[p.type][rot]) {
      const x = p.x + dx + c;
      const y = p.y + dy - r;
      if (x < 0 || x >= WIDTH || y < 0 || y >= HEIGHT) return true;
      if (this.board[y][x] !== 0) return true;
    }
    return false;
  }

  occupied(x, y) {
    if (x < 0 || x >= WIDTH || y < 0) return true;
    if (y >= HEIGHT) return false;
    return this.board[y][x] !== 0;
  }

  isGrounded() {
    return !!this.cur && this.collides(this.cur, 0, -1);
  }

  dropDistance() {
    if (!this.cur) return 0;
    let d = 0;
    while (!this.collides(this.cur, 0, -(d + 1))) d++;
    return d;
  }

  ghostY() {
    return this.cur ? this.cur.y - this.dropDistance() : 0;
  }

  // ---------- 조작 ----------
  canAct() {
    return this.started && !this.dead && !this.paused && !!this.cur;
  }

  afterManipulate() {
    const p = this.cur;
    if (p.y < this.lowestY) {
      this.lowestY = p.y;
      this.lockResets = 0;
      this.lockTimer = 0;
      return;
    }
    if (this.lockResets < this.rules.lockResets) {
      if (this.lockTimer > 0 || this.isGrounded()) this.lockResets++;
      this.lockTimer = 0;
    }
  }

  move(dir) {
    if (!this.canAct()) return false;
    if (this.collides(this.cur, dir, 0)) return false;
    this.cur.x += dir;
    this.lastAction = 'move';
    this.afterManipulate();
    this.emit('move', { dir });
    return true;
  }

  // 벽까지 한 번에 이동 (ARR 0)
  shift(dir) {
    if (!this.canAct()) return false;
    let d = 0;
    while (!this.collides(this.cur, dir * (d + 1), 0)) d++;
    if (d === 0) return false;
    this.cur.x += dir * d;
    this.lastAction = 'move';
    this.afterManipulate();
    this.emit('move', { dir });
    return true;
  }

  // dir: 1 = 시계, -1 = 반시계, 2 = 180도
  rotate(dir) {
    if (!this.canAct()) return false;
    const p = this.cur;
    const from = p.rot;
    const to = (from + dir + 4) % 4;
    const kicks = getKicks(p.type, from, to);
    for (let i = 0; i < kicks.length; i++) {
      const [dx, dy] = kicks[i];
      if (!this.collides(p, dx, dy, to)) {
        p.x += dx;
        p.y += dy;
        p.rot = to;
        this.lastAction = 'rotate';
        this.lastKick = i;
        this.lastRotation = dir;
        this.afterManipulate();
        this.emit('rotate', { dir, kick: i });
        return true;
      }
    }
    return false;
  }

  hold() {
    if (!this.canAct() || this.holdUsed) return false;
    const t = this.cur.type;
    this.holdUsed = true;
    const next = this.holdType ?? this.takeNext();
    this.holdType = t;
    this.emit('hold', { type: t });
    this.spawn(next);
    return true;
  }

  hardDrop() {
    if (!this.canAct()) return false;
    const d = this.dropDistance();
    if (d > 0) {
      this.cur.y -= d;
      this.lastAction = 'drop';
      if (this.rules.zen) this.stats.score += d * 2;
    }
    this.emit('harddrop', { distance: d });
    this.lockPiece();
    return true;
  }

  setSoftDrop(on) {
    this.softDrop = !!on;
  }

  // ---------- 시간 진행 ----------
  gravity() {
    const r = this.rules;
    const extra = Math.max(0, this.time - r.gravityMargin) / 1000 * r.gravityIncrease;
    return Math.min(r.maxGravity, r.gravity + extra);
  }

  garbageMultiplier() {
    const r = this.rules;
    return 1 + Math.max(0, this.time - r.garbageMargin) / 1000 * r.garbageIncrease;
  }

  update(dt) {
    if (!this.started || this.dead || this.paused) return;
    this.time += dt;
    if (!this.cur) return;

    const g = this.gravity();
    const speed = this.softDrop ? Math.max(g, this.softDropSpeed) : g;
    if (speed === Infinity) {
      const d = this.dropDistance();
      if (d > 0) this.fall(d, true);
    } else {
      this.gravAcc += (speed * dt) / 1000;
      if (this.gravAcc >= 1) {
        const n = Math.floor(this.gravAcc);
        this.gravAcc -= n;
        const d = Math.min(n, this.dropDistance());
        if (d > 0) this.fall(d, this.softDrop);
        if (d < n) this.gravAcc = 0;
      }
    }

    if (this.isGrounded()) {
      this.lockTimer += dt;
      if (this.lockTimer >= this.rules.lockDelay) this.lockPiece();
    }
  }

  fall(d, soft) {
    this.cur.y -= d;
    this.lastAction = 'fall';
    if (soft && this.rules.zen) this.stats.score += d;
    if (this.cur.y < this.lowestY) {
      this.lowestY = this.cur.y;
      this.lockResets = 0;
      this.lockTimer = 0;
    }
  }

  // ---------- 스핀 판정 ----------
  isImmobile() {
    const p = this.cur;
    return this.collides(p, -1, 0) && this.collides(p, 1, 0)
      && this.collides(p, 0, 1) && this.collides(p, 0, -1);
  }

  detectSpin() {
    const p = this.cur;
    if (this.lastAction !== 'rotate') return 'none';
    if (p.type === 'T') {
      const cx = p.x + 1;
      const cy = p.y - 1;
      // 순서: 왼쪽위, 오른쪽위, 오른쪽아래, 왼쪽아래
      const corners = [
        this.occupied(cx - 1, cy + 1),
        this.occupied(cx + 1, cy + 1),
        this.occupied(cx + 1, cy - 1),
        this.occupied(cx - 1, cy - 1),
      ];
      const count = corners.filter(Boolean).length;
      if (count < 3) return 'none';
      const front = [[0, 1], [1, 2], [2, 3], [3, 0]][p.rot];
      if (corners[front[0]] && corners[front[1]]) return 'full';
      if (this.lastKick === 4 && this.lastRotation !== 2) return 'full';
      return 'mini';
    }
    if (this.rules.allSpin && p.type !== 'O' && this.isImmobile()) return 'mini';
    return 'none';
  }

  // ---------- 고정 / 줄 삭제 / 공격 ----------
  lockPiece() {
    const p = this.cur;
    if (!p) return;
    const spin = this.detectSpin();
    const cells = this.cellsOf(p);
    const code = CODE[p.type];
    for (const [x, y] of cells) this.board[y][x] = code;
    const aboveAll = cells.every(([, y]) => y >= VISIBLE);
    this.stats.pieces++;
    this.cur = null;

    const rows = [];
    for (let y = 0; y < HEIGHT; y++) {
      if (this.board[y].every((v) => v !== 0)) rows.push(y);
    }
    const lines = rows.length;
    let garbageRows = 0;
    if (lines) {
      for (const y of rows) if (this.board[y].includes(CODE.G)) garbageRows++;
      this.board = this.board.filter((_, y) => !rows.includes(y));
      while (this.board.length < HEIGHT) this.board.push(makeRow());
    }
    const pc = lines > 0 && this.board.every((r) => r.every((v) => v === 0));

    let attack = 0;
    if (lines > 0) {
      this.combo++;
      const difficult = lines >= 4 || spin !== 'none';
      if (difficult) this.b2b++;
      else this.b2b = -1;
      attack = calcAttack({
        lines, spin, b2b: this.b2b, combo: this.combo, pc,
        multiplier: this.rules.zen ? 1 : this.garbageMultiplier(),
      });
      const s = this.stats;
      s.lines += lines;
      s.garbageCleared += garbageRows;
      s.maxCombo = Math.max(s.maxCombo, this.combo);
      s.maxB2b = Math.max(s.maxB2b, this.b2b);
      if (spin !== 'none' && p.type === 'T') s.tspins++;
      if (lines >= 4) s.quads++;
      if (pc) s.allClears++;
      if (this.rules.zen) {
        let sc = SCORE_TABLE[spin][Math.min(lines, 4)];
        if (difficult && this.b2b > 0) sc *= 1.5;
        sc += 50 * Math.max(0, this.combo);
        if (pc) sc += 3500;
        s.score += Math.floor(sc);
      }
    } else {
      this.combo = -1;
      if (spin !== 'none' && this.rules.zen) this.stats.score += SCORE_TABLE[spin][0];
    }

    this.emit('lock', { type: p.type, lines, spin });
    if (lines > 0 || spin !== 'none') {
      this.emit('clear', {
        type: p.type, lines, spin, pc, attack, rows,
        b2b: lines > 0 ? this.b2b : -1,
        combo: lines > 0 ? this.combo : -1,
      });
    }

    if (attack > 0) {
      this.stats.attack += attack;
      let a = attack;
      while (a > 0 && this.incoming.length) {
        const g = this.incoming[0];
        const c = Math.min(a, g.lines);
        g.lines -= c;
        a -= c;
        this.stats.cancelled += c;
        if (g.lines === 0) this.incoming.shift();
      }
      if (attack - a > 0) this.emit('cancel', { lines: attack - a });
      if (a > 0) {
        this.stats.sent += a;
        this.emit('attack', { lines: a });
      }
    }

    if (lines === 0) {
      if (aboveAll && this.topOut('lockout')) return;
      this.applyGarbage();
      if (this.dead) return;
    }

    this.holdUsed = false;
    this.spawn(this.takeNext());
  }

  // ---------- 가비지 ----------
  receiveGarbage(lines, from = null) {
    if (this.dead || !(lines > 0)) return;
    const col = Math.floor(this.garbageRng.nextFloat() * WIDTH);
    this.incoming.push({ lines, col, readyAt: this.time + this.rules.garbageDelay, from });
    this.stats.received += lines;
    if (from != null) this.lastAttacker = from;
    this.emit('incoming', { lines, from });
  }

  incomingTotal() {
    let n = 0;
    for (const g of this.incoming) n += g.lines;
    return n;
  }

  applyGarbage() {
    let cap = this.rules.garbageCap;
    let total = 0;
    while (cap > 0 && this.incoming.length && this.incoming[0].readyAt <= this.time) {
      const g = this.incoming[0];
      const n = Math.min(cap, g.lines);
      const ok = this.insertGarbageRows(n, g.col);
      g.lines -= n;
      cap -= n;
      total += n;
      if (g.lines === 0) this.incoming.shift();
      if (!ok) break;
    }
    if (total) this.emit('garbage', { lines: total });
  }

  insertGarbageRows(n, col) {
    for (let i = 0; i < n; i++) {
      const top = this.board.pop();
      const row = makeRow().fill(CODE.G);
      row[col] = 0;
      this.board.unshift(row);
      if (top.some((v) => v !== 0)) {
        if (this.topOut('garbage')) return false;
      }
    }
    return true;
  }

  // ---------- 게임오버 ----------
  // 반환값: true면 게임이 끝남 (젠 모드는 보드를 비우고 계속)
  topOut(reason) {
    if (this.rules.zen) {
      for (const r of this.board) r.fill(0);
      this.incoming = [];
      this.b2b = -1;
      this.combo = -1;
      this.emit('zenreset', { reason });
      return false;
    }
    if (this.dead) return true;
    this.dead = true;
    this.cur = null;
    this.emit('topout', { reason });
    return true;
  }

  forceDead(reason = 'forced') {
    if (this.dead) return;
    this.dead = true;
    this.cur = null;
    this.emit('topout', { reason });
  }

  // ---------- 상태 요약 ----------
  stackHeight() {
    for (let y = HEIGHT - 1; y >= 0; y--) {
      if (this.board[y].some((v) => v !== 0)) return y + 1;
    }
    return 0;
  }

  // 상대방 화면에 보낼 보드 요약
  snapshot() {
    const h = Math.min(this.stackHeight(), 24);
    let b = '';
    for (let y = 0; y < h; y++) b += this.board[y].join('');
    const p = this.cur ? [CODE[this.cur.type], this.cur.rot, this.cur.x, this.cur.y] : null;
    return { b, p, g: this.incomingTotal(), h };
  }

  summary() {
    const s = this.stats;
    const sec = Math.max(this.time / 1000, 0.001);
    return {
      pps: Math.round((s.pieces / sec) * 100) / 100,
      apm: Math.round((s.attack / sec) * 60 * 10) / 10,
      vs: Math.round(((s.attack + s.garbageCleared) / sec) * 100 * 10) / 10,
      time: Math.round(this.time),
      lines: s.lines,
      attack: s.attack,
      pieces: s.pieces,
      kos: s.kos,
    };
  }
}

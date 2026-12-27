// 캔버스 그리기: 내 보드(홀드/넥스트/가비지 미터/통계) + 상대 미니보드
import { SHAPES, TYPE_BY_CODE, CODE } from './engine/pieces.js';
import { VISIBLE, WIDTH } from './engine/game.js';

// 자체 색상 팔레트 (I J L O S T Z G)
export const COLORS = [null, '#3ec5f0', '#5b6cf0', '#f59342', '#f5cf3d', '#46d17a', '#c45cf0', '#f0506e', '#6b7287'];

function mix(hex, toWhite, amt) {
  const n = parseInt(hex.slice(1), 16);
  const r = n >> 16;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const t = toWhite ? 255 : 0;
  return `rgb(${Math.round(r + (t - r) * amt)},${Math.round(g + (t - g) * amt)},${Math.round(b + (t - b) * amt)})`;
}

function makeSprite(code, size, dpr) {
  const cv = document.createElement('canvas');
  const S = Math.max(2, Math.round(size * dpr));
  cv.width = S;
  cv.height = S;
  const x = cv.getContext('2d');
  const base = COLORS[code];
  x.fillStyle = base;
  x.fillRect(0, 0, S, S);
  const b = Math.max(1, Math.round(S * 0.13));
  x.fillStyle = mix(base, true, 0.38);
  x.fillRect(0, 0, S, b);
  x.fillStyle = mix(base, true, 0.16);
  x.fillRect(0, b, b, S - b);
  x.fillStyle = mix(base, false, 0.38);
  x.fillRect(0, S - b, S, b);
  x.fillStyle = mix(base, false, 0.2);
  x.fillRect(S - b, 0, b, S - b);
  return cv;
}

const LINE_NAMES = ['', 'SINGLE', 'DOUBLE', 'TRIPLE', 'QUAD'];

export function describeClear(e) {
  const out = [];
  if (e.spin !== 'none') {
    out.push({ text: `${e.type}-SPIN${e.spin === 'mini' ? ' MINI' : ''}`, color: COLORS[CODE[e.type]] });
  }
  if (e.lines > 0) out.push({ text: LINE_NAMES[Math.min(e.lines, 4)], color: e.lines >= 4 ? COLORS[1] : '#ffffff' });
  if (e.b2b > 0) out.push({ text: `B2B ×${e.b2b}`, color: '#ffd166' });
  if (e.combo > 0) out.push({ text: `${e.combo} COMBO`, color: '#7cf3c8' });
  return out;
}

function fmtTime(ms) {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function bounds(type) {
  const cells = SHAPES[type][0];
  let minC = 9; let maxC = 0; let minR = 9; let maxR = 0;
  for (const [c, r] of cells) {
    minC = Math.min(minC, c); maxC = Math.max(maxC, c);
    minR = Math.min(minR, r); maxR = Math.max(maxR, r);
  }
  return { cells, minC, minR, w: maxC - minC + 1, h: maxR - minR + 1 };
}

const FONT = 'system-ui, -apple-system, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';

export class GameView {
  constructor(canvas, settings) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.settings = settings;
    this.c = 20;
    this.dpr = 1;
    this.sprites = [];
    this.action = null;
    this.flash = null;
    this.center = null;
    this.kickT = 0;
    this.kickAmt = 0;
  }

  resize(w, h) {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const COLS = 17.9;
    const ROWS = 22.6;
    const c = Math.max(6, Math.floor(Math.min(w / COLS, h / ROWS)));
    if (c === this.c && dpr === this.dpr && this.W) return;
    this.c = c;
    this.dpr = dpr;
    this.W = Math.floor(c * COLS);
    this.H = Math.floor(c * ROWS);
    this.canvas.style.width = `${this.W}px`;
    this.canvas.style.height = `${this.H}px`;
    this.canvas.width = Math.round(this.W * dpr);
    this.canvas.height = Math.round(this.H * dpr);
    this.panelW = 3.3 * c;
    this.meterX = this.panelW + 0.2 * c;
    this.meterW = 0.45 * c;
    this.bx = this.panelW + 0.85 * c;
    this.by = 2.3 * c;
    this.nx = this.bx + 10 * c + 0.4 * c;
    this.sprites = COLORS.map((col, i) => (i ? makeSprite(i, c, dpr) : null));
  }

  // ---------- 효과 ----------
  onClear(e, now) {
    const lines = describeClear(e);
    if (lines.length) this.action = { lines, t0: now };
    if (e.rows && e.rows.length) this.flash = { rows: e.rows, t0: now };
    if (e.pc) this.center = { text: 'ALL CLEAR', color: '#ffd166', t0: now, dur: 1600 };
  }

  message(text, now, color = '#ffffff', dur = 1100) {
    this.center = { text, color, t0: now, dur };
  }

  kick(now, amt) {
    this.kickT = now;
    this.kickAmt = amt;
  }

  // ---------- 그리기 ----------
  sx(x) { return this.bx + x * this.c; }
  sy(y) { return this.by + (VISIBLE - 1 - y) * this.c; }

  draw(game, now, opts = {}) {
    const { ctx } = this;
    if (!this.W) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    let oy = 0;
    if (this.kickT && now - this.kickT < 160) oy = this.kickAmt * this.c * (1 - (now - this.kickT) / 160);
    ctx.save();
    ctx.translate(0, oy);
    this.drawBoard(game, now);
    this.drawMeter(game);
    ctx.restore();
    this.drawHold(game);
    this.drawNext(game);
    this.drawStats(game, opts);
    this.drawAction(now);
    this.drawCenter(game, now, opts);
  }

  drawBoard(game, now) {
    const { ctx, c, bx, by } = this;
    const bw = 10 * c;
    const bh = 20 * c;
    const danger = !game.dead && !game.rules.zen && game.stackHeight() + game.incomingTotal() >= 15;
    ctx.fillStyle = danger ? '#1f0c16' : '#0b0f1d';
    ctx.fillRect(bx, by, bw, bh);

    ctx.strokeStyle = 'rgba(255,255,255,0.05)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1; i < 10; i++) {
      const x = Math.round(bx + i * c) + 0.5;
      ctx.moveTo(x, by);
      ctx.lineTo(x, by + bh);
    }
    for (let j = 1; j < 20; j++) {
      const y = Math.round(by + j * c) + 0.5;
      ctx.moveTo(bx, y);
      ctx.lineTo(bx + bw, y);
    }
    ctx.stroke();

    const alpha = game.dead ? 0.45 : 1;
    for (let y = 0; y < 23; y++) {
      const row = game.board[y];
      for (let x = 0; x < WIDTH; x++) if (row[x]) this.cell(x, y, row[x], alpha);
    }

    if (this.flash) {
      const t = (now - this.flash.t0) / 220;
      if (t >= 1) this.flash = null;
      else {
        ctx.fillStyle = `rgba(255,255,255,${0.75 * (1 - t)})`;
        for (const y of this.flash.rows) if (y < 22) ctx.fillRect(bx, this.sy(y), bw, c);
      }
    }

    const p = game.cur;
    if (p) {
      const code = CODE[p.type];
      if (this.settings.ghost) {
        const gy = game.ghostY();
        if (gy !== p.y) {
          ctx.globalAlpha = 0.24;
          ctx.fillStyle = COLORS[code];
          for (const [cc, r] of SHAPES[p.type][p.rot]) ctx.fillRect(this.sx(p.x + cc), this.sy(gy - r), c, c);
          ctx.globalAlpha = 0.6;
          ctx.strokeStyle = COLORS[code];
          ctx.lineWidth = 1;
          for (const [cc, r] of SHAPES[p.type][p.rot]) ctx.strokeRect(this.sx(p.x + cc) + 0.5, this.sy(gy - r) + 0.5, c - 1, c - 1);
          ctx.globalAlpha = 1;
        }
      }
      // 락 딜레이가 진행되면 살짝 어두워짐
      const lockK = game.isGrounded() ? Math.min(1, game.lockTimer / game.rules.lockDelay) : 0;
      for (const [cc, r] of SHAPES[p.type][p.rot]) this.cell(p.x + cc, p.y - r, code, 1 - lockK * 0.35);
    }

    ctx.strokeStyle = danger ? `rgba(255,80,110,${0.65 + 0.35 * Math.sin(now / 110)})` : 'rgba(210,220,255,0.35)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(bx - 1, by - 0.5 * c);
    ctx.lineTo(bx - 1, by + bh + 1);
    ctx.lineTo(bx + bw + 1, by + bh + 1);
    ctx.lineTo(bx + bw + 1, by - 0.5 * c);
    ctx.stroke();
  }

  cell(x, y, code, alpha = 1) {
    const sy = this.sy(y);
    if (sy < -this.c) return;
    if (alpha !== 1) this.ctx.globalAlpha = alpha;
    this.ctx.drawImage(this.sprites[code], this.sx(x), sy, this.c, this.c);
    if (alpha !== 1) this.ctx.globalAlpha = 1;
  }

  drawMeter(game) {
    const { ctx, c, meterX, meterW, by } = this;
    const bottom = by + 20 * c;
    ctx.fillStyle = 'rgba(255,255,255,0.07)';
    ctx.fillRect(meterX, by, meterW, 20 * c);
    let y = bottom;
    for (const g of game.incoming) {
      const h = Math.min(g.lines * c, y - by);
      if (h <= 0) break;
      ctx.fillStyle = g.readyAt <= game.time ? '#ff4d6d' : '#ffb347';
      ctx.fillRect(meterX, y - h + 1, meterW, h - 1);
      y -= h;
    }
  }

  drawPiece(type, cx, cy, size, alpha = 1) {
    const b = bounds(type);
    const code = CODE[type];
    const x0 = cx - (b.w * size) / 2;
    const y0 = cy - (b.h * size) / 2;
    this.ctx.globalAlpha = alpha;
    for (const [c, r] of b.cells) {
      this.ctx.drawImage(this.sprites[code], x0 + (c - b.minC) * size, y0 + (r - b.minR) * size, size, size);
    }
    this.ctx.globalAlpha = 1;
  }

  label(text, x, y, size, color = 'rgba(200,210,240,0.7)', align = 'left') {
    const { ctx } = this;
    ctx.font = `700 ${size}px ${FONT}`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(text, x, y);
  }

  panel(x, y, w, h) {
    const { ctx } = this;
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    const r = Math.min(8, this.c * 0.3);
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
    else ctx.rect(x, y, w, h);
    ctx.fill();
  }

  drawHold(game) {
    const { c, by, panelW } = this;
    this.label('HOLD', 0.15 * c, by - 0.3 * c, 0.55 * c);
    this.panel(0, by, panelW, 2.6 * c);
    if (game.holdType) this.drawPiece(game.holdType, panelW / 2, by + 1.3 * c, 0.66 * c, game.holdUsed ? 0.3 : 1);
  }

  drawNext(game) {
    const { c, by, nx, panelW } = this;
    this.label('NEXT', nx + 0.15 * c, by - 0.3 * c, 0.55 * c);
    this.panel(nx, by, panelW, 10.7 * c);
    game.nextPieces.forEach((t, i) => {
      this.drawPiece(t, nx + panelW / 2, by + 1.2 * c + i * 2.1 * c, (i === 0 ? 0.72 : 0.62) * c);
    });
  }

  drawStats(game, opts) {
    const { c, by } = this;
    const s = game.summary();
    const items = game.rules.zen
      ? [['점수', String(game.stats.score)], ['줄', String(s.lines)], ['PPS', s.pps.toFixed(2)], ['시간', fmtTime(game.time)]]
      : [['PPS', s.pps.toFixed(2)], ['APM', s.apm.toFixed(1)], ['KO', String(game.stats.kos)], ['시간', fmtTime(game.time)]];
    let y = by + 3.6 * c;
    for (const [k, v] of items) {
      this.label(k, 0.15 * c, y, 0.42 * c);
      this.fitText(v, 0.15 * c, y + 0.72 * c, 0.66 * c, this.panelW - 0.2 * c, '#eef2ff', 'left');
      y += 1.45 * c;
    }
    if (opts.versus && game.rules.allSpin === false) {
      this.label('T-스핀만', 0.15 * c, y, 0.36 * c);
      y += 0.8 * c;
    }
    if (opts.targetedBy > 0 && !game.dead) {
      this.fitText(`⚔ ${opts.targetedBy}명이 노림`, 0.15 * c, y + 0.2 * c, 0.48 * c, this.panelW - 0.2 * c, '#ff6b85', 'left', 800);
    }
  }

  fitText(text, x, y, size, maxW, color, align = 'center', weight = 800) {
    const { ctx } = this;
    let s = size;
    ctx.font = `${weight} ${s}px ${FONT}`;
    const w = ctx.measureText(text).width;
    if (w > maxW) {
      s = Math.max(6, (s * maxW) / w);
      ctx.font = `${weight} ${s}px ${FONT}`;
    }
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(text, x, y);
  }

  drawAction(now) {
    if (!this.action) return;
    const DUR = 1800;
    const t = now - this.action.t0;
    if (t > DUR) { this.action = null; return; }
    const { ctx, c, by, panelW } = this;
    ctx.globalAlpha = t > DUR - 500 ? (DUR - t) / 500 : 1;
    let y = by + 11.6 * c;
    for (const line of this.action.lines) {
      this.fitText(line.text, panelW / 2, y, 0.62 * c, panelW - 0.1 * c, line.color);
      y += 0.85 * c;
    }
    ctx.globalAlpha = 1;
  }

  drawCenter(game, now, opts) {
    const { ctx, c, bx, by } = this;
    const cx = bx + 5 * c;
    const cy = by + 9 * c;
    if (game.dead) {
      ctx.fillStyle = 'rgba(5,7,15,0.55)';
      ctx.fillRect(bx, by, 10 * c, 20 * c);
      this.fitText('KO', cx, cy, 2.4 * c, 9 * c, '#ff5470');
      if (opts.place) this.fitText(`${opts.place}위`, cx, cy + 1.6 * c, 1 * c, 9 * c, '#ffffff', 'center', 700);
      this.fitText(opts.deadText || '다른 사람들 경기를 보는 중…', cx, cy + 3 * c, 0.5 * c, 9.4 * c, 'rgba(220,225,245,0.85)', 'center', 600);
    }
    if (opts.countdown) {
      this.fitText(opts.countdown, cx, cy + 0.8 * c, 3 * c, 9 * c, '#ffffff');
    }
    if (opts.paused) {
      ctx.fillStyle = 'rgba(5,7,15,0.6)';
      ctx.fillRect(bx, by, 10 * c, 20 * c);
      this.fitText('일시정지', cx, cy, 1.2 * c, 9 * c, '#ffffff');
    }
    if (this.center) {
      const t = now - this.center.t0;
      if (t > this.center.dur) { this.center = null; return; }
      const k = Math.min(1, t / 120);
      ctx.globalAlpha = t > this.center.dur - 300 ? (this.center.dur - t) / 300 : 1;
      this.fitText(this.center.text, cx, by + 6 * c, (1.1 + 0.3 * (1 - k)) * c, 9.6 * c, this.center.color);
      ctx.globalAlpha = 1;
    }
  }
}

// ---------- 상대 미니보드 ----------
export class OppView {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.W = 0;
    this.H = 0;
    this.slots = new Map(); // id → 미니보드 위치 (공격 효과 좌표용)
  }

  resize(w, h) {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    w = Math.floor(w);
    h = Math.floor(h);
    if (w === this.W && h === this.H && dpr === this.dpr) return;
    this.W = w;
    this.H = h;
    this.dpr = dpr;
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.canvas.width = Math.max(1, Math.round(w * dpr));
    this.canvas.height = Math.max(1, Math.round(h * dpr));
  }

  draw(list, now) {
    const { ctx, W, H } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    this.slots.clear();
    const n = list.length;
    if (!n || W < 20 || H < 20) return;
    let best = null;
    for (let cols = 1; cols <= n; cols++) {
      const rows = Math.ceil(n / cols);
      const sw = W / cols;
      const sh = H / rows;
      const m = Math.min((sw - 6) / 11, (sh - 4) / 22);
      if (!best || m > best.m) best = { cols, sw, sh, m };
    }
    const { cols, sw, sh } = best;
    const m = Math.max(1.5, best.m);
    list.forEach((o, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const totalW = 11 * m;
      const totalH = 22 * m;
      const ox = col * sw + (sw - totalW) / 2 + m;
      const oy = row * sh + (sh - totalH) / 2 + 2 * m;
      this.drawOne(o, ox, oy, m, now);
    });
  }

  drawOne(o, x0, y0, m, now) {
    const { ctx } = this;
    const bw = 10 * m;
    const bh = 20 * m;
    this.slots.set(o.id, { x: x0, y: y0, w: bw, h: bh });
    const fontPx = Math.max(9, Math.min(15, 1.3 * m));
    ctx.font = `700 ${fontPx}px ${FONT}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    // 나를 노리는 사람은 이름이 빨간색 + ⚔
    const prefix = !o.dead && o.targetsMe ? '⚔ ' : '';
    ctx.fillStyle = o.dead ? 'rgba(200,205,225,0.45)' : o.targetsMe ? '#ff6b85' : '#e8ecf8';
    let name = prefix + o.name;
    const maxW = bw + m - (o.isMyTarget ? fontPx * 1.3 : 0);
    while (name.length > prefix.length + 1 && ctx.measureText(name).width > maxW) name = name.slice(0, -1);
    ctx.fillText(name, x0 - m, y0 - 0.5 * m);
    // 내가 노리는 상대는 🎯
    if (o.isMyTarget && !o.dead) {
      ctx.textAlign = 'right';
      ctx.fillText('🎯', x0 + bw + 0.5 * m, y0 - 0.5 * m);
      ctx.textAlign = 'left';
    }

    ctx.fillStyle = '#0b0f1d';
    ctx.fillRect(x0, y0, bw, bh);
    const b = o.b || '';
    const rows = Math.min(20, Math.floor(b.length / 10));
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < 10; x++) {
        const v = b.charCodeAt(y * 10 + x) - 48;
        if (v > 0 && v < 9) {
          ctx.fillStyle = COLORS[v];
          ctx.fillRect(x0 + x * m, y0 + (19 - y) * m, m - (m > 3 ? 0.5 : 0), m - (m > 3 ? 0.5 : 0));
        }
      }
    }
    if (o.p && !o.dead) {
      const [code, rot, px, py] = o.p;
      const type = TYPE_BY_CODE[code];
      if (type && type !== 'G' && SHAPES[type] && SHAPES[type][rot]) {
        ctx.fillStyle = COLORS[code];
        for (const [c, r] of SHAPES[type][rot]) {
          const yy = py - r;
          if (yy < 20) ctx.fillRect(x0 + (px + c) * m, y0 + (19 - yy) * m, m, m);
        }
      }
    }
    // 받을 가비지
    const g = Math.min(20, o.g || 0);
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(x0 - 0.8 * m, y0, 0.55 * m, bh);
    if (g > 0) {
      ctx.fillStyle = '#ff4d6d';
      ctx.fillRect(x0 - 0.8 * m, y0 + bh - g * m, 0.55 * m, g * m);
    }
    // 테두리: 내가 공격한 대상은 보라색, 나를 공격한 사람은 빨간색으로 잠깐 강조
    let border = o.isMyTarget && !o.dead ? 'rgba(167,139,250,0.75)' : 'rgba(210,220,255,0.28)';
    let lw = o.isMyTarget && !o.dead ? 1.5 : 1;
    if (o.flash && now - o.flash < 450) { border = '#c4b5fd'; lw = 3; }
    else if (o.hit && now - o.hit < 450) { border = '#ff5470'; lw = 3; }
    ctx.strokeStyle = border;
    ctx.lineWidth = lw;
    ctx.strokeRect(x0 - 0.5, y0 - 0.5, bw + 1, bh + 1);

    if (o.dead) {
      ctx.fillStyle = 'rgba(5,7,15,0.62)';
      ctx.fillRect(x0, y0, bw, bh);
      ctx.fillStyle = '#ff5470';
      ctx.textAlign = 'center';
      ctx.font = `900 ${Math.max(10, 3 * m)}px ${FONT}`;
      ctx.fillText('KO', x0 + bw / 2, y0 + bh / 2);
      if (o.place) {
        ctx.fillStyle = '#ffffff';
        ctx.font = `700 ${Math.max(9, 1.8 * m)}px ${FONT}`;
        ctx.fillText(`${o.place}위`, x0 + bw / 2, y0 + bh / 2 + 2.6 * m);
      }
    }
  }
}

// ---------- 공격이 날아가는 효과 (화면 전체를 덮는 투명 캔버스) ----------
export class FxLayer {
  constructor(canvas, host) {
    this.canvas = canvas;
    this.host = host;
    this.ctx = canvas.getContext('2d');
    this.items = [];
    this.W = 0;
    this.H = 0;
    this.dirty = false;
  }

  resize() {
    const r = this.host.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const w = Math.round(r.width);
    const h = Math.round(r.height);
    if (w === this.W && h === this.H && dpr === this.dpr) return;
    this.W = w;
    this.H = h;
    this.dpr = dpr;
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.canvas.width = Math.max(1, Math.round(w * dpr));
    this.canvas.height = Math.max(1, Math.round(h * dpr));
  }

  // { x0, y0, x1, y1, color, size, dur, onArrive }
  add(item) {
    this.items.push({ ...item, t0: performance.now() });
  }

  draw(now) {
    const { ctx } = this;
    if (!this.items.length) {
      if (this.dirty) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
        this.dirty = false;
      }
      return;
    }
    this.dirty = true;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    const keep = [];
    for (const it of this.items) {
      const t = (now - it.t0) / it.dur;
      if (t >= 1) {
        if (it.onArrive) it.onArrive();
        continue;
      }
      keep.push(it);
      // 위로 볼록한 곡선을 따라 이동
      const dx = it.x1 - it.x0;
      const dy = it.y1 - it.y0;
      const len = Math.hypot(dx, dy) || 1;
      const cx = (it.x0 + it.x1) / 2 + (dy / len) * len * 0.25;
      const cy = (it.y0 + it.y1) / 2 - Math.abs(dx / len) * len * 0.25 - len * 0.08;
      const at = (e) => {
        const u = 1 - e;
        return [u * u * it.x0 + 2 * u * e * cx + e * e * it.x1, u * u * it.y0 + 2 * u * e * cy + e * e * it.y1];
      };
      const ease = (v) => (v < 0.5 ? 2 * v * v : 1 - ((-2 * v + 2) ** 2) / 2);
      ctx.fillStyle = it.color;
      for (let k = 6; k >= 0; k--) {
        const e = ease(Math.max(0, t - k * 0.035));
        const [x, y] = at(e);
        ctx.globalAlpha = k === 0 ? 1 : 0.35 * (1 - k / 7);
        ctx.shadowColor = it.color;
        ctx.shadowBlur = k === 0 ? 16 : 0;
        ctx.beginPath();
        ctx.arc(x, y, it.size * (1 - k * 0.1), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.shadowBlur = 0;
      ctx.globalAlpha = 1;
    }
    this.items = keep;
  }
}

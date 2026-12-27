// 입력: 화면 버튼(멀티터치) + 키보드, DAS/ARR 처리
import { softDropSpeed } from './settings.js';

const KEYMAP = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowDown: 'soft',
  Space: 'hard',
  ArrowUp: 'cw',
  KeyX: 'cw',
  KeyZ: 'ccw',
  ControlLeft: 'ccw',
  ControlRight: 'ccw',
  KeyA: 'r180',
  KeyC: 'hold',
  ShiftLeft: 'hold',
  ShiftRight: 'hold',
};

const SLIDE_ACTS = new Set(['left', 'right', 'soft']);

export class InputController {
  constructor(settings, { onAction } = {}) {
    this.settings = settings;
    this.onAction = onAction;
    this.game = null;
    this.held = { left: false, right: false };
    this.dir = 0;
    this.dasTimer = 0;
    this.arrTimer = 0;
    this.counts = new Map();
    this.enabled = true;
  }

  attach(game) {
    this.game = game;
    this.syncSoftDrop();
  }

  syncSoftDrop() {
    if (!this.game) return;
    this.game.softDropSpeed = softDropSpeed(this.settings);
    this.game.setSoftDrop((this.counts.get('soft') || 0) > 0);
  }

  // 같은 버튼을 손가락 두 개로 눌러도 한 번만 처리
  press(act) {
    const n = (this.counts.get(act) || 0) + 1;
    this.counts.set(act, n);
    if (n === 1) this.down(act);
  }

  release(act) {
    const n = (this.counts.get(act) || 0) - 1;
    this.counts.set(act, Math.max(0, n));
    if (n === 0) this.up(act);
  }

  releaseAll() {
    for (const [act, n] of this.counts) if (n > 0) this.up(act);
    this.counts.clear();
  }

  down(act) {
    const g = this.game;
    if (this.onAction) this.onAction(act);
    if (!g || !this.enabled) {
      if (act === 'left' || act === 'right') this.startDir(act);
      return;
    }
    switch (act) {
      case 'left':
      case 'right':
        this.startDir(act);
        g.move(this.dir);
        break;
      case 'soft':
        g.softDropSpeed = softDropSpeed(this.settings);
        g.setSoftDrop(true);
        break;
      case 'hard': g.hardDrop(); break;
      case 'cw': g.rotate(1); break;
      case 'ccw': g.rotate(-1); break;
      case 'r180': g.rotate(2); break;
      case 'hold': g.hold(); break;
      default: break;
    }
  }

  up(act) {
    if (act === 'left' || act === 'right') {
      this.held[act] = false;
      const thisDir = act === 'left' ? -1 : 1;
      if (this.dir === thisDir) {
        const other = act === 'left' ? 'right' : 'left';
        this.dir = this.held[other] ? -thisDir : 0;
        this.dasTimer = 0;
        this.arrTimer = 0;
      }
    } else if (act === 'soft') {
      if (this.game) this.game.setSoftDrop(false);
    }
  }

  startDir(act) {
    this.held[act] = true;
    this.dir = act === 'left' ? -1 : 1;
    this.dasTimer = 0;
    this.arrTimer = 0;
  }

  update(dt) {
    const g = this.game;
    if (!g || this.dir === 0) return;
    const das = Number(this.settings.das) || 0;
    const arr = Number(this.settings.arr) || 0;
    const prev = this.dasTimer;
    this.dasTimer += dt;
    if (this.dasTimer < das || !this.enabled) return;
    if (arr <= 0) {
      g.shift(this.dir);
      return;
    }
    if (prev < das) {
      g.move(this.dir);
      this.arrTimer = this.dasTimer - das;
    } else {
      this.arrTimer += dt;
    }
    while (this.arrTimer >= arr) {
      this.arrTimer -= arr;
      if (!g.move(this.dir)) { this.arrTimer = 0; break; }
    }
  }

  // ---------- 키보드 ----------
  bindKeyboard(target = window, { onMenu } = {}) {
    const onDown = (e) => {
      if (e.target && e.target.closest && e.target.closest('input, select, textarea')) return;
      if (e.code === 'Escape') { if (onMenu) onMenu(); return; }
      const act = KEYMAP[e.code];
      if (!act) return;
      e.preventDefault();
      if (e.repeat) return;
      this.press(act);
    };
    const onUp = (e) => {
      const act = KEYMAP[e.code];
      if (!act) return;
      e.preventDefault();
      this.release(act);
    };
    const onBlur = () => this.releaseAll();
    target.addEventListener('keydown', onDown);
    target.addEventListener('keyup', onUp);
    window.addEventListener('blur', onBlur);
    return () => {
      target.removeEventListener('keydown', onDown);
      target.removeEventListener('keyup', onUp);
      window.removeEventListener('blur', onBlur);
    };
  }

  // ---------- 화면 버튼 ----------
  bindPads(pads) {
    const active = new Map(); // pointerId → { act, el }
    const actAt = (x, y) => {
      const el = document.elementFromPoint(x, y);
      const btn = el && el.closest ? el.closest('[data-act]') : null;
      return btn && pads.some((p) => p.contains(btn)) ? btn : null;
    };
    const pressBtn = (btn) => {
      btn.classList.add('down');
      if (this.settings.vibrate && navigator.vibrate) {
        try { navigator.vibrate(8); } catch { /* 무시 */ }
      }
      this.press(btn.dataset.act);
    };
    const releaseBtn = (btn) => {
      this.release(btn.dataset.act);
      const still = [...active.values()].some((a) => a.el === btn);
      if (!still) btn.classList.remove('down');
    };

    const onDown = (e) => {
      const btn = actAt(e.clientX, e.clientY);
      if (!btn) return;
      e.preventDefault();
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 무시 */ }
      active.set(e.pointerId, { el: btn });
      pressBtn(btn);
    };
    const onMove = (e) => {
      const cur = active.get(e.pointerId);
      if (!cur) return;
      const btn = actAt(e.clientX, e.clientY);
      if (!btn || btn === cur.el) return;
      if (!SLIDE_ACTS.has(btn.dataset.act) || !SLIDE_ACTS.has(cur.el.dataset.act)) return;
      const old = cur.el;
      cur.el = btn;
      releaseBtn(old);
      pressBtn(btn);
    };
    const onUp = (e) => {
      const cur = active.get(e.pointerId);
      if (!cur) return;
      active.delete(e.pointerId);
      releaseBtn(cur.el);
    };
    const prevent = (e) => e.preventDefault();

    for (const pad of pads) {
      pad.addEventListener('pointerdown', onDown);
      pad.addEventListener('pointermove', onMove);
      pad.addEventListener('pointerup', onUp);
      pad.addEventListener('pointercancel', onUp);
      pad.addEventListener('lostpointercapture', onUp);
      pad.addEventListener('contextmenu', prevent);
      pad.addEventListener('touchstart', prevent, { passive: false });
    }
    return () => {
      for (const pad of pads) {
        pad.removeEventListener('pointerdown', onDown);
        pad.removeEventListener('pointermove', onMove);
        pad.removeEventListener('pointerup', onUp);
        pad.removeEventListener('pointercancel', onUp);
        pad.removeEventListener('lostpointercapture', onUp);
        pad.removeEventListener('contextmenu', prevent);
        pad.removeEventListener('touchstart', prevent);
        pad.querySelectorAll('.down').forEach((b) => b.classList.remove('down'));
      }
      active.clear();
    };
  }
}

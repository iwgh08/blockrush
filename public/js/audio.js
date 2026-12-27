// 효과음: 파일 없이 WebAudio로 직접 합성
export class Sfx {
  constructor(settings) {
    this.settings = settings;
    this.ctx = null;
    this.master = null;
    this.noiseBuf = null;
    this.lastMove = 0;
  }

  unlock() {
    try {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        this.ctx = new AC();
        this.master = this.ctx.createGain();
        this.master.connect(this.ctx.destination);
        const len = Math.floor(this.ctx.sampleRate * 0.3);
        this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
        const d = this.noiseBuf.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      }
      if (this.ctx.state === 'suspended') this.ctx.resume();
    } catch { this.ctx = null; }
  }

  ok() {
    return this.settings.sound && this.ctx && this.ctx.state === 'running';
  }

  tone(freq, dur, { type = 'sine', vol = 0.25, slideTo = null, delay = 0 } = {}) {
    const ctx = this.ctx;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.03);
  }

  noise(dur, { vol = 0.3, freq = 800, delay = 0 } = {}) {
    const ctx = this.ctx;
    const t = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t);
    src.stop(t + dur + 0.02);
  }

  play(name, data = {}) {
    if (!this.ok()) return;
    this.master.gain.value = Number(this.settings.volume) || 0;
    try {
      this[`s_${name}`]?.(data);
    } catch { /* 소리 실패는 무시 */ }
  }

  s_move() {
    const now = performance.now();
    if (now - this.lastMove < 35) return;
    this.lastMove = now;
    this.tone(1200, 0.025, { type: 'triangle', vol: 0.06 });
  }

  s_rotate() { this.tone(760, 0.04, { type: 'triangle', vol: 0.1 }); }
  s_hold() { this.tone(520, 0.06, { type: 'sine', vol: 0.15, slideTo: 700 }); }
  s_lock() { this.tone(180, 0.05, { type: 'square', vol: 0.05 }); }
  s_harddrop() {
    this.noise(0.09, { vol: 0.35, freq: 900 });
    this.tone(140, 0.08, { type: 'sine', vol: 0.25, slideTo: 60 });
  }

  s_clear({ lines = 1, spin = 'none', b2b = -1, combo = -1, pc = false }) {
    const base = spin !== 'none' ? 520 : 440;
    const steps = [0, 4, 7, 12, 16].slice(0, Math.max(1, Math.min(lines, 4)) + 1);
    const lift = Math.max(0, combo) * 1;
    steps.forEach((s, i) => {
      const f = base * Math.pow(2, (s + lift) / 12);
      this.tone(f, 0.12, { type: 'triangle', vol: 0.16, delay: i * 0.035 });
    });
    if (spin !== 'none') this.tone(300, 0.18, { type: 'sawtooth', vol: 0.06, slideTo: 1200 });
    if (b2b > 0) this.tone(1760, 0.2, { type: 'sine', vol: 0.08, delay: 0.12 });
    if (pc) [0, 4, 7, 12, 16, 19, 24].forEach((s, i) => this.tone(523 * Math.pow(2, s / 12), 0.25, { type: 'triangle', vol: 0.14, delay: 0.15 + i * 0.06 }));
  }

  s_incoming() { this.tone(110, 0.12, { type: 'square', vol: 0.07, slideTo: 80 }); }
  s_garbage() { this.noise(0.18, { vol: 0.3, freq: 300 }); this.tone(90, 0.18, { type: 'sine', vol: 0.3 }); }
  s_cancel() { this.tone(900, 0.06, { type: 'sine', vol: 0.08, slideTo: 1300 }); }
  s_count() { this.tone(440, 0.12, { type: 'square', vol: 0.08 }); }
  s_go() { this.tone(880, 0.25, { type: 'square', vol: 0.09 }); }
  s_ko() { [0, 7, 12].forEach((s, i) => this.tone(660 * Math.pow(2, s / 12), 0.15, { type: 'square', vol: 0.08, delay: i * 0.07 })); }
  s_topout() { this.tone(400, 0.7, { type: 'sawtooth', vol: 0.12, slideTo: 60 }); }
  s_win() { [0, 4, 7, 12, 7, 12, 16].forEach((s, i) => this.tone(523 * Math.pow(2, s / 12), 0.2, { type: 'triangle', vol: 0.15, delay: i * 0.1 })); }
  s_reset() { this.tone(300, 0.3, { type: 'triangle', vol: 0.1, slideTo: 150 }); }
}

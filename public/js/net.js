// 서버와 WebSocket 통신. 메시지 형식: { t: '종류', ...데이터 }
// 연결이 조용히 죽는 경우(폰 잠금, 네트워크 전환)를 잡기 위해 5초마다 ping을 보내고
// 15초 동안 아무 메시지도 못 받으면 끊긴 것으로 처리한다.
const PING_MS = 5000;
const DEAD_MS = 15000;

export class Net {
  constructor() {
    this.ws = null;
    this.handlers = new Map();
    this.lastMessageAt = 0;
    this.heartbeat = null;
  }

  isOpen() {
    return !!this.ws && this.ws.readyState === WebSocket.OPEN;
  }

  connect() {
    if (this.isOpen()) return Promise.resolve();
    if (this.ws) this.abandon(false);
    return new Promise((resolve, reject) => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      let ws;
      try {
        ws = new WebSocket(`${proto}://${location.host}/ws`);
      } catch (err) {
        reject(err);
        return;
      }
      this.ws = ws;
      let opened = false;
      const timer = setTimeout(() => {
        if (!opened) {
          if (this.ws === ws) this.ws = null;
          try { ws.close(); } catch { /* 무시 */ }
          reject(new Error('timeout'));
        }
      }, 8000);
      ws.onopen = () => {
        opened = true;
        clearTimeout(timer);
        this.lastMessageAt = Date.now();
        this.startHeartbeat();
        resolve();
      };
      ws.onerror = () => {
        if (!opened) {
          clearTimeout(timer);
          if (this.ws === ws) this.ws = null;
          reject(new Error('connect failed'));
        }
      };
      ws.onclose = () => {
        clearTimeout(timer);
        if (this.ws !== ws) return;
        this.ws = null;
        this.stopHeartbeat();
        if (opened) this.dispatch({ t: 'disconnected' });
      };
      ws.onmessage = (ev) => {
        this.lastMessageAt = Date.now();
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg && typeof msg.t === 'string') this.dispatch(msg);
      };
    });
  }

  startHeartbeat() {
    this.stopHeartbeat();
    this.heartbeat = setInterval(() => {
      if (!this.isOpen()) return;
      if (Date.now() - this.lastMessageAt > DEAD_MS) {
        this.abandon(true);
        return;
      }
      this.send('ping', { at: Date.now() });
    }, PING_MS);
  }

  stopHeartbeat() {
    clearInterval(this.heartbeat);
    this.heartbeat = null;
  }

  // 현재 소켓을 버림. notify면 끊김 이벤트를 바로 보냄 (브라우저 close 대기 없이)
  abandon(notify) {
    const ws = this.ws;
    this.ws = null;
    this.stopHeartbeat();
    if (ws) {
      try { ws.close(); } catch { /* 무시 */ }
    }
    if (notify) this.dispatch({ t: 'disconnected' });
  }

  dispatch(msg) {
    const fns = this.handlers.get(msg.t);
    if (fns) for (const fn of fns) fn(msg);
  }

  on(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, []);
    this.handlers.get(type).push(fn);
  }

  send(t, data = {}) {
    if (!this.isOpen()) return false;
    try {
      this.ws.send(JSON.stringify({ t, ...data }));
      return true;
    } catch {
      return false;
    }
  }

  close() {
    this.abandon(false);
  }
}

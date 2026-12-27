import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createGameServer } from '../server/app.js';

let app;

before(async () => {
  app = await createGameServer({
    port: 0,
    host: '127.0.0.1',
    lobbyOptions: { staleMs: 400, checkMs: 50, countdownMs: 50, graceMs: 600 },
  });
});

after(async () => {
  await app.close();
});

function connect() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${app.port}/ws`);
    const inbox = [];
    const waiters = [];
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      const i = waiters.findIndex((w) => w.match(msg));
      if (i >= 0) {
        const [w] = waiters.splice(i, 1);
        clearTimeout(w.timer);
        w.resolve(msg);
      } else {
        inbox.push(msg);
      }
    });
    const c = {
      ws,
      send: (t, d = {}) => ws.send(JSON.stringify({ t, ...d })),
      next: (t, pred = () => true, ms = 2000) => {
        const match = (m) => m.t === t && pred(m);
        const i = inbox.findIndex(match);
        if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]);
        return new Promise((res, rej) => {
          const w = { match, resolve: res };
          w.timer = setTimeout(() => {
            waiters.splice(waiters.indexOf(w), 1);
            rej(new Error(`timeout waiting for ${t}`));
          }, ms);
          waiters.push(w);
        });
      },
      none: async (t, ms = 150) => {
        await new Promise((r) => setTimeout(r, ms));
        return !inbox.some((m) => m.t === t);
      },
      close: () => ws.close(),
    };
    ws.once('open', async () => {
      try {
        const w = await c.next('welcome');
        c.id = w.id;
        c.token = w.token;
        resolve(c);
      } catch (e) { reject(e); }
    });
    ws.once('error', reject);
  });
}

async function makeRoom(names) {
  const clients = [];
  for (const n of names) {
    const c = await connect();
    c.send('hello', { name: n });
    clients.push(c);
  }
  const [host, ...rest] = clients;
  host.send('create');
  const room = await host.next('room');
  for (const c of rest) {
    c.send('join', { code: room.code });
    await c.next('room', (m) => m.players.some((p) => p.id === c.id));
  }
  // 모두 최신 방 정보를 받을 때까지 대기
  for (const c of clients) await c.next('room', (m) => m.players.length === names.length, 300).catch(() => {});
  return { clients, code: room.code };
}

test('정적 파일과 healthz 응답', async () => {
  const res = await fetch(`http://127.0.0.1:${app.port}/`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /블록러시/);
  const js = await fetch(`http://127.0.0.1:${app.port}/js/engine/game.js`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /javascript/);
  const bad = await fetch(`http://127.0.0.1:${app.port}/..%2f..%2fpackage.json`);
  assert.notEqual(bad.status, 200);
  const hz = await fetch(`http://127.0.0.1:${app.port}/healthz`);
  assert.equal(await hz.text(), 'ok');
});

test('없는 방 코드로 입장하면 에러', async () => {
  const c = await connect();
  c.send('hello', { name: '테스트' });
  c.send('join', { code: 'ZZZZ' });
  const err = await c.next('error');
  assert.equal(err.code, 'not_found');
  c.close();
});

test('방 만들기 → 입장 → 시작 → 공격 전달 → KO → 종료', async () => {
  const { clients: [a, b], code } = await makeRoom(['철수', '영희']);
  assert.match(code, /^[A-Z]{4}$/);

  b.send('start'); // 방장이 아니면 무시
  assert.equal(await b.none('start'), true);

  a.send('start');
  const sa = await a.next('start');
  const sb = await b.next('start');
  assert.equal(sa.seed, sb.seed);
  assert.equal(sa.players.length, 2);

  a.send('state', { b: '8888800000', p: [6, 0, 3, 21], g: 0, h: 1, s: { pps: 1, apm: 10 } });
  const os = await b.next('ostate');
  assert.equal(os.id, a.id);
  assert.equal(os.b, '8888800000');

  a.send('attack', { lines: 4 });
  const g = await b.next('garbage');
  assert.deepEqual([g.from, g.lines], [a.id, 4]);
  const fx = await a.next('attackfx');
  assert.equal(fx.to, b.id);

  b.send('dead', { s: { pps: 0.5, apm: 3 } });
  const ko = await a.next('ko');
  assert.deepEqual([ko.id, ko.by], [b.id, a.id]);
  const end = await a.next('end');
  assert.equal(end.winner, a.id);
  assert.deepEqual(end.results.map((r) => [r.name, r.place, r.kos]), [['철수', 1, 1], ['영희', 2, 0]]);
  const room = await a.next('room', (m) => m.phase === 'lobby' && m.players.some((p) => p.wins === 1));
  assert.equal(room.players.find((p) => p.id === a.id).wins, 1);

  a.close();
  b.close();
});

test('3명: 한 명이 나가면 탈락 처리, 방장 넘겨받기', async () => {
  const { clients: [a, b, c] } = await makeRoom(['A', 'B', 'C']);
  a.send('start');
  await Promise.all([a.next('start'), b.next('start'), c.next('start')]);
  a.send('leave'); // 방장이 게임 도중 나감
  const ko = await b.next('ko');
  assert.equal(ko.id, a.id);
  const room = await b.next('room', (m) => m.players.length === 2);
  assert.equal(room.hostId, b.id);
  assert.equal(room.phase, 'playing');
  // 둘 중 한 명이 죽으면 종료
  c.send('dead', {});
  const end = await b.next('end');
  assert.equal(end.winner, b.id);
  assert.equal(end.results.length, 3);
  assert.equal(end.results[2].name, 'A');
  a.close();
  b.close();
  c.close();
});

test('모두 준비하면 자동 시작, 준비는 판이 끝나면 풀림', async () => {
  const { clients: [a, b] } = await makeRoom(['준비1', '준비2']);
  a.send('ready', { ready: true });
  const r1 = await b.next('room', (m) => m.players.some((p) => p.ready));
  assert.equal(r1.phase, 'lobby');
  assert.equal(await a.none('start'), true);
  b.send('ready', { ready: true });
  const s = await a.next('start');
  await b.next('start');
  assert.equal(s.players.length, 2);
  b.send('dead', {});
  await a.next('end');
  const room = await a.next('room', (m) => m.phase === 'lobby' && m.round === s.round);
  assert.ok(room.players.every((p) => !p.ready));
  a.close();
  b.close();
});

test('채팅: 모두에게 전달, 나중에 들어온 사람은 기록을 받음', async () => {
  const { clients: [a, b], code } = await makeRoom(['말1', '말2']);
  a.send('chat', { text: '  안녕!  ' });
  const m = await b.next('chat', (x) => !x.sys);
  assert.deepEqual([m.id, m.name, m.text], [a.id, '말1', '안녕!']);
  a.send('chat', { text: '너무 빠른 두 번째' }); // 400ms 안에 또 보내면 무시
  const spam = await b.next('chat', (x) => x.text === '너무 빠른 두 번째', 200).catch(() => null);
  assert.equal(spam, null);

  const c = await connect();
  c.send('hello', { name: '늦게옴' });
  c.send('join', { code });
  const log = await c.next('chatlog');
  assert.ok(log.messages.some((x) => x.text === '안녕!'));
  const sys = await a.next('chat', (x) => x.sys && x.text.includes('늦게옴'));
  assert.ok(sys);
  a.close();
  b.close();
  c.close();
});

test('타겟: 시작할 때 정해지고, 공격하면 다음 대상(균등)으로 바뀜', async () => {
  const { clients: [a, b, c] } = await makeRoom(['T1', 'T2', 'T3']);
  a.send('start');
  const s = await a.next('start');
  await Promise.all([b.next('start'), c.next('start')]);
  const first = s.targets[a.id];
  assert.ok([b.id, c.id].includes(first));
  a.send('attack', { lines: 2 });
  const g = await (first === b.id ? b : c).next('garbage');
  assert.equal(g.from, a.id);
  const t = await a.next('targets', (m) => m.map[a.id] && m.map[a.id] !== first);
  assert.notEqual(t.map[a.id], first);
  a.close();
  b.close();
  c.close();
});

test('재접속: 끊겼다가 같은 토큰으로 돌아오면 원래 자리, 게임도 이어서', async () => {
  const { clients: [a, b] } = await makeRoom(['안끊김', '끊김']);
  a.send('start');
  await a.next('start');
  await b.next('start');
  const oldId = b.id;
  const token = b.token;
  b.close();
  const off = await a.next('room', (m) => m.players.some((p) => p.id === oldId && !p.connected));
  assert.equal(off.phase, 'playing');

  const b2 = await connect();
  b2.send('hello', { name: '끊김', token });
  const w = await b2.next('welcome', (m) => m.resumed);
  assert.equal(w.id, oldId);
  const rs = await b2.next('resync');
  assert.deepEqual([rs.phase, rs.alive], ['playing', true]);
  await a.next('room', (m) => m.players.some((p) => p.id === oldId && p.connected));

  b2.send('state', { b: '1111000000', p: null, g: 0, h: 1 });
  const os = await a.next('ostate', (m) => m.id === oldId);
  assert.equal(os.b, '1111000000');
  a.send('attack', { lines: 3 });
  const g = await b2.next('garbage');
  assert.equal(g.lines, 3);
  a.close();
  b2.close();
});

test('재접속: 모르는 토큰이면 resume_failed', async () => {
  const c = await connect();
  c.send('hello', { name: '누구', token: 'deadbeef' });
  await c.next('resume_failed');
  c.close();
});

test('끊긴 채로 안 돌아오면 잠시 뒤 방에서 빠짐', async () => {
  const { clients: [a, b] } = await makeRoom(['남음', '떠남']);
  const goneId = b.id;
  b.close();
  await a.next('room', (m) => m.players.some((p) => p.id === goneId && !p.connected));
  const room = await a.next('room', (m) => !m.players.some((p) => p.id === goneId), 2000);
  assert.equal(room.players.length, 1);
  a.close();
});

test('상태를 계속 안 보내면 (폰 잠금 등) 자동 탈락', async () => {
  const { clients: [a, b] } = await makeRoom(['깨어있음', '잠듦']);
  a.send('start');
  await a.next('start');
  await b.next('start');
  const keepAlive = setInterval(() => a.send('state', { b: '', p: null, g: 0, h: 0 }), 100);
  const ko = await a.next('ko', () => true, 3000);
  clearInterval(keepAlive);
  assert.equal(ko.id, b.id);
  const end = await a.next('end');
  assert.equal(end.winner, a.id);
  a.close();
  b.close();
});

test('KO 노리기 타겟팅: 가장 높이 쌓인 사람에게 공격', async () => {
  const { clients: [a, b, c] } = await makeRoom(['공격', '낮음', '높음']);
  a.send('target', { mode: 'kos' });
  a.send('start');
  await Promise.all([a.next('start'), b.next('start'), c.next('start')]);
  b.send('state', { b: '', p: null, g: 0, h: 2 });
  c.send('state', { b: '', p: null, g: 0, h: 15 });
  await a.next('ostate', (m) => m.id === c.id);
  a.send('attack', { lines: 2 });
  const g = await c.next('garbage');
  assert.equal(g.from, a.id);
  assert.equal(await b.none('garbage'), true);
  a.close();
  b.close();
  c.close();
});

test('방은 최대 8명', async () => {
  const names = ['1', '2', '3', '4', '5', '6', '7', '8'];
  const { clients, code } = await makeRoom(names);
  const extra = await connect();
  extra.send('hello', { name: '9번' });
  extra.send('join', { code });
  const err = await extra.next('error');
  assert.equal(err.code, 'full');
  for (const c of [...clients, extra]) c.close();
});

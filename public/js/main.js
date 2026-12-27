// 화면 전환, 방 입장/대기실(준비·채팅), 재접속, 설정 화면, 게임 세션 연결
import { loadSettings, saveSettings, loadName, saveName, DEFAULT_SETTINGS } from './settings.js';
import { Net } from './net.js';
import { Sfx } from './audio.js';
import { GameSession, TARGET_LABELS, TARGET_MODES } from './session.js';

const $ = (sel) => document.querySelector(sel);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const settings = loadSettings();
const sfx = new Sfx(settings);
const net = new Net();

const state = {
  myId: null,
  token: null,
  fresh: null,       // 재접속 시도 중 새로 받은 id/token (실패하면 이걸 씀)
  room: null,
  session: null,
  lastResults: null,
  lastCode: '',
  chat: [],
  screen: 'home',
  settingsReturn: 'home',
  busy: false,
  reconnecting: false,
};

const screens = {
  home: $('#screen-home'),
  lobby: $('#screen-lobby'),
  game: $('#screen-game'),
  settings: $('#screen-settings'),
};

const PLAYER_COLORS = ['#3ec5f0', '#c45cf0', '#f5cf3d', '#46d17a', '#f59342', '#f0506e', '#5b6cf0', '#2dd4bf'];
const STATUS_LABEL = { playing: '게임 중', dead: '탈락', spectating: '관전 중' };
const RESUME_KEY = 'blockrush.resume';

// ---------------- 공용 UI ----------------
function show(name) {
  for (const [k, el] of Object.entries(screens)) el.classList.toggle('active', k === name);
  state.screen = name;
}

let toastTimer = 0;
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

function setBanner(on, text = '연결이 끊겼어요. 다시 연결하는 중…') {
  const b = $('#net-banner');
  b.textContent = text;
  b.hidden = !on;
}

function openModal({ title, body, buttons = [] }) {
  $('#modal-title').textContent = title;
  const b = $('#modal-body');
  b.replaceChildren();
  if (typeof body === 'string') {
    const p = document.createElement('p');
    p.textContent = body;
    b.append(p);
  } else if (body) {
    b.append(body);
  }
  $('#modal-buttons').replaceChildren(...buttons.map(({ label, primary, onClick }) => {
    const btn = document.createElement('button');
    btn.className = `btn${primary ? ' primary' : ''}`;
    btn.textContent = label;
    btn.addEventListener('click', () => {
      closeModal();
      if (onClick) onClick();
    });
    return btn;
  }));
  $('#modal').hidden = false;
}

function closeModal() {
  $('#modal').hidden = true;
}

function modalOpen() {
  return !$('#modal').hidden;
}

// ---------------- 설정 ----------------
function isTouchDevice() {
  return window.matchMedia('(pointer: coarse)').matches;
}

function showPads() {
  if (settings.showButtons === 'on') return true;
  if (settings.showButtons === 'off') return false;
  return isTouchDevice();
}

function applySettings() {
  const root = document.documentElement;
  root.style.setProperty('--btn-h', { s: '52px', m: '62px', l: '74px' }[settings.btnSize] || '62px');
  root.style.setProperty('--btn-opacity', String(settings.btnOpacity));
  screens.game.classList.toggle('swap', !!settings.swap);
  screens.game.classList.toggle('no-pads', !showPads());
}

function updateOut(key) {
  const o = document.querySelector(`[data-out="${key}"]`);
  if (!o) return;
  const v = settings[key];
  o.textContent = o.dataset.unit === '%' ? `${Math.round(v * 100)}%` : `${v}${o.dataset.unit || ''}`;
}

function syncSettingsForm() {
  document.querySelectorAll('[data-setting]').forEach((el) => {
    const key = el.dataset.setting;
    if (el.type === 'checkbox') el.checked = !!settings[key];
    else el.value = String(settings[key]);
    updateOut(key);
  });
}

function bindSettingsForm() {
  document.querySelectorAll('[data-setting]').forEach((el) => {
    const key = el.dataset.setting;
    el.addEventListener(el.type === 'range' ? 'input' : 'change', () => {
      let v;
      if (el.type === 'checkbox') v = el.checked;
      else if (el.type === 'range') v = Number(el.value);
      else v = el.value;
      settings[key] = v;
      saveSettings(settings);
      updateOut(key);
      applySettings();
      if (key === 'sound' && v) sfx.unlock();
    });
  });
  syncSettingsForm();
}

function openSettings(from) {
  state.settingsReturn = from;
  syncSettingsForm();
  show('settings');
}

// ---------------- 전체화면 / 화면 꺼짐 방지 ----------------
function maybeFullscreen() {
  if (!settings.autoFullscreen || !isTouchDevice()) return;
  const d = document;
  if (d.fullscreenElement || !d.fullscreenEnabled || !d.documentElement.requestFullscreen) return;
  d.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
}

function toggleFullscreen() {
  const d = document;
  if (d.fullscreenElement) {
    d.exitFullscreen().catch(() => {});
  } else if (d.documentElement.requestFullscreen) {
    d.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {
      toast('이 브라우저는 전체화면을 지원하지 않아요. "홈 화면에 추가"로 실행해 보세요.');
    });
  }
}

let wakeLock = null;
async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible' && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    }
  } catch { wakeLock = null; }
}

function releaseWakeLock() {
  try { if (wakeLock) wakeLock.release(); } catch { /* 무시 */ }
  wakeLock = null;
}

function userGesture() {
  sfx.unlock();
  maybeFullscreen();
}

// ---------------- 재접속 정보 (새로고침해도 같은 방으로) ----------------
function saveResume() {
  try {
    if (state.token && state.room) sessionStorage.setItem(RESUME_KEY, JSON.stringify({ token: state.token, code: state.room.code }));
  } catch { /* 무시 */ }
}

function loadResume() {
  try { return JSON.parse(sessionStorage.getItem(RESUME_KEY) || 'null'); } catch { return null; }
}

function clearResume() {
  try { sessionStorage.removeItem(RESUME_KEY); } catch { /* 무시 */ }
}

// ---------------- 접속 ----------------
function currentName() {
  return $('#name-input').value.trim().slice(0, 12) || loadName() || '플레이어';
}

function getName() {
  const n = $('#name-input').value.trim().slice(0, 12);
  if (!n) {
    toast('닉네임을 입력해 주세요');
    $('#name-input').focus();
    return null;
  }
  saveName(n);
  return n;
}

async function connectAndHello(name) {
  try {
    await net.connect();
  } catch {
    toast('서버에 연결할 수 없어요. 서버가 켜져 있는지 확인해 주세요.', 4000);
    return false;
  }
  net.send('hello', { name, targeting: settings.targeting });
  return true;
}

async function createRoom() {
  userGesture();
  const name = getName();
  if (!name || state.busy) return;
  state.busy = true;
  try {
    if (await connectAndHello(name)) net.send('create');
  } finally {
    state.busy = false;
  }
}

async function joinRoom() {
  userGesture();
  const name = getName();
  if (!name || state.busy) return;
  const code = $('#code-input').value.trim().toUpperCase();
  if (!/^[A-Z]{4}$/.test(code)) {
    toast('방 코드 4글자를 입력해 주세요');
    $('#code-input').focus();
    return;
  }
  state.busy = true;
  try {
    if (await connectAndHello(name)) net.send('join', { code });
  } finally {
    state.busy = false;
  }
}

function leaveRoom() {
  net.send('leave');
  state.room = null;
  state.lastResults = null;
  state.chat = [];
  clearResume();
  endSession();
  history.replaceState(null, '', location.pathname);
  show('home');
}

// 재접속: 토큰으로 원래 자리 복귀 시도
let resumeWaiter = null;

function waitResume(ms) {
  return new Promise((resolve) => {
    const done = (ok) => {
      clearTimeout(timer);
      if (resumeWaiter === done) resumeWaiter = null;
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), ms);
    resumeWaiter = done;
  });
}

async function tryResume(token) {
  const result = waitResume(12000);
  try {
    await net.connect();
  } catch {
    if (resumeWaiter) resumeWaiter(false);
    await result;
    return 'offline';
  }
  net.send('hello', { name: currentName(), targeting: settings.targeting, token });
  return (await result) ? 'ok' : 'failed';
}

function applyFresh() {
  if (state.fresh) {
    state.myId = state.fresh.id;
    state.token = state.fresh.token;
  }
}

function giveUp(msg) {
  const code = (state.room && state.room.code) || state.lastCode;
  state.room = null;
  state.chat = [];
  clearResume();
  endSession();
  closeModal();
  if (code) $('#code-input').value = code;
  show('home');
  toast(msg, 4000);
}

async function reconnectLoop() {
  if (state.reconnecting || !state.room) return;
  state.reconnecting = true;
  setBanner(true);
  const token = state.token;
  const deadline = Date.now() + 25000;
  let delay = 400;
  let result = 'offline';
  while (state.room && Date.now() < deadline) {
    result = await tryResume(token);
    if (result !== 'offline') break;
    await sleep(delay);
    delay = Math.min(3000, delay * 1.7);
  }
  state.reconnecting = false;
  setBanner(false);
  if (result === 'ok') {
    toast('다시 연결됐어요', 1500);
    return;
  }
  if (!state.room) return;
  applyFresh();
  giveUp(result === 'failed' ? '방에 다시 들어갈 수 없었어요. 다시 입장해 주세요.' : '서버와 연결이 끊겼어요. 다시 입장해 주세요.');
}

// ---------------- 대기실 ----------------
function badge(text, cls = '') {
  const b = document.createElement('span');
  b.className = `badge ${cls}`;
  b.textContent = text;
  return b;
}

function myPlayer() {
  return state.room ? state.room.players.find((p) => p.id === state.myId) : null;
}

function playerColor(id) {
  const i = state.room ? state.room.players.findIndex((p) => p.id === id) : -1;
  return i >= 0 ? PLAYER_COLORS[i % PLAYER_COLORS.length] : '#e8ecf8';
}

function buildResultsTable(results, compact = false) {
  const table = document.createElement('table');
  table.className = 'results';
  const head = document.createElement('tr');
  const cols = compact ? ['', '이름', 'KO', 'PPS'] : ['', '이름', 'KO', 'PPS', 'APM'];
  for (const h of cols) {
    const th = document.createElement('th');
    th.textContent = h;
    head.append(th);
  }
  table.append(head);
  for (const r of results) {
    const tr = document.createElement('tr');
    if (r.id === state.myId) tr.classList.add('me');
    if (r.place === 1) tr.classList.add('first');
    const s = r.stats || {};
    const vals = [
      r.place === 1 ? '👑' : `${r.place}`,
      r.name,
      String(r.kos ?? 0),
      Number(s.pps || 0).toFixed(2),
    ];
    if (!compact) vals.push(Number(s.apm || 0).toFixed(1));
    vals.forEach((v, i) => {
      const td = document.createElement('td');
      td.textContent = v;
      if (i === 1) td.className = 'nm';
      tr.append(td);
    });
    table.append(tr);
  }
  return table;
}

function renderLobby() {
  const r = state.room;
  if (!r) return;
  $('#room-code').textContent = r.code;
  const isHost = r.hostId === state.myId;
  const lobby = r.phase === 'lobby';

  $('#player-list').replaceChildren(...r.players.map((p, i) => {
    const li = document.createElement('li');
    if (!p.connected) li.classList.add('offline');
    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.style.background = PLAYER_COLORS[i % PLAYER_COLORS.length];
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = p.name;
    if (p.id === state.myId) {
      const me = document.createElement('span');
      me.className = 'me';
      me.textContent = '(나)';
      name.append(me);
    }
    li.append(dot, name);
    if (p.id === r.hostId) li.append(badge('방장', 'host'));
    if (!p.connected) li.append(badge('연결 끊김', 'off'));
    else if (lobby && p.ready) li.append(badge('준비 완료', 'ready'));
    else if (STATUS_LABEL[p.status]) li.append(badge(STATUS_LABEL[p.status], p.status === 'playing' ? 'live' : ''));
    const wins = document.createElement('span');
    wins.className = 'wins';
    wins.textContent = `${p.wins}승`;
    li.append(wins);
    return li;
  }));
  $('#player-count').textContent = `${r.players.length}/8`;

  const me = myPlayer();
  const ready = $('#btn-ready');
  ready.hidden = !lobby;
  ready.textContent = me && me.ready ? '준비 취소' : '준비';
  ready.classList.toggle('on', !!(me && me.ready));
  const start = $('#btn-start');
  start.hidden = !isHost || !lobby;

  const active = r.players.filter((p) => p.connected);
  const readyCount = active.filter((p) => p.ready).length;
  let hint;
  if (!lobby) hint = '게임이 진행 중이에요. 끝나면 다음 판부터 같이 해요!';
  else if (active.length < 2) hint = isHost ? '초대 링크로 친구를 불러 주세요. 혼자 연습하려면 "바로 시작"을 누르세요.' : '다른 사람을 기다리는 중…';
  else hint = `준비 ${readyCount}/${active.length} · 모두 준비하면 자동으로 시작해요`;
  $('#lobby-hint').textContent = hint;

  const as = $('#allspin-toggle');
  as.checked = r.settings && r.settings.allSpin !== false;
  as.disabled = !isHost || !lobby;
  $('#target-select').value = settings.targeting;

  const lr = $('#last-results');
  if (state.lastResults && state.lastResults.length) {
    const h = document.createElement('h4');
    h.textContent = '지난 판 결과';
    lr.replaceChildren(h, buildResultsTable(state.lastResults, true));
    lr.hidden = false;
  } else {
    lr.hidden = true;
  }
}

function renderChat(scrollToEnd = false) {
  const log = $('#chat-log');
  const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  if (!state.chat.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = '아직 대화가 없어요. 인사해 보세요 👋';
    log.replaceChildren(li);
    return;
  }
  log.replaceChildren(...state.chat.map((m) => {
    const li = document.createElement('li');
    if (m.sys) {
      li.className = 'sys';
      li.textContent = m.text;
      return li;
    }
    const who = document.createElement('span');
    who.className = 'who';
    who.style.color = playerColor(m.id);
    who.textContent = m.name;
    const text = document.createElement('span');
    text.textContent = m.text;
    li.append(who, text);
    return li;
  }));
  if (scrollToEnd || nearBottom) log.scrollTop = log.scrollHeight;
}

function sendChat(e) {
  e.preventDefault();
  const input = $('#chat-input');
  const text = input.value.trim();
  if (!text) return;
  if (!net.send('chat', { text })) {
    toast('연결이 끊겨서 보낼 수 없어요');
    return;
  }
  input.value = '';
}

async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* 아래 방법으로 */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

async function invite() {
  const code = state.room && state.room.code;
  if (!code) return;
  const url = `${location.origin}${location.pathname}?room=${code}`;
  const text = `블록러시 같이 하자! 방 코드: ${code}`;
  if (navigator.share) {
    try {
      await navigator.share({ title: '블록러시', text, url });
      return;
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
  }
  if (await copyText(url)) {
    toast('초대 링크를 복사했어요. 친구에게 붙여넣기 해 주세요!');
    return;
  }
  const box = document.createElement('div');
  const p = document.createElement('p');
  p.textContent = '아래 주소를 친구에게 보내 주세요.';
  const input = document.createElement('input');
  input.value = url;
  input.readOnly = true;
  box.append(p, input);
  openModal({ title: '초대 링크', body: box, buttons: [{ label: '닫기', primary: true }] });
  setTimeout(() => input.select(), 50);
}

function setTargeting(mode) {
  if (!TARGET_MODES.includes(mode)) return;
  settings.targeting = mode;
  saveSettings(settings);
  net.send('target', { mode });
  updateTargetChip();
  $('#target-select').value = mode;
}

function cycleTarget() {
  const i = TARGET_MODES.indexOf(settings.targeting);
  setTargeting(TARGET_MODES[(i + 1) % TARGET_MODES.length]);
  toast(`공격 대상: ${TARGET_LABELS[settings.targeting]}`, 1200);
}

function updateTargetChip() {
  $('#btn-target').textContent = `🎯 ${TARGET_LABELS[settings.targeting] || TARGET_LABELS.even}`;
}

// ---------------- 게임 ----------------
function gameEls() {
  return {
    screen: screens.game,
    title: $('#g-title'),
    boardCanvas: $('#board-canvas'),
    oppCanvas: $('#opp-canvas'),
    fxCanvas: $('#fx-canvas'),
    boardWrap: $('#board-wrap'),
    oppWrap: $('#opp-wrap'),
    pads: [...document.querySelectorAll('#screen-game .pad')],
  };
}

function endSession() {
  if (state.session) {
    state.session.destroy();
    state.session = null;
  }
  releaseWakeLock();
}

function startVersus(m) {
  const players = Array.isArray(m.players) ? m.players : [];
  if (!players.some((p) => p.id === state.myId)) return;
  closeModal();
  endSession();
  screens.game.dataset.opps = String(Math.max(0, players.length - 1));
  $('#btn-target').hidden = players.length <= 2;
  updateTargetChip();
  show('game');
  state.session = new GameSession({
    mode: 'versus',
    seed: m.seed,
    round: m.round,
    countdown: m.countdown,
    rules: m.rules || {},
    players,
    targets: m.targets || {},
    myId: state.myId,
    roomCode: state.room ? state.room.code : '',
    settings,
    sfx,
    net,
    els: gameEls(),
    callbacks: { onMenu: openGameMenu, onResults: showResults },
  });
  requestWakeLock();
}

function startZen() {
  closeModal();
  endSession();
  screens.game.dataset.opps = '0';
  $('#btn-target').hidden = true;
  show('game');
  state.session = new GameSession({
    mode: 'zen',
    settings,
    sfx,
    net,
    els: gameEls(),
    callbacks: { onMenu: openGameMenu },
  });
  requestWakeLock();
}

function openGameMenu() {
  const s = state.session;
  if (!s || modalOpen()) return;
  if (s.versus) {
    openModal({
      title: '메뉴',
      body: '대전 중에는 게임이 멈추지 않아요. 설정은 대기실에서 바꿀 수 있어요.',
      buttons: [
        { label: '계속하기', primary: true },
        {
          label: '방 나가기',
          onClick: () => openModal({
            title: '방을 나갈까요?',
            body: '지금 나가면 이번 판은 탈락 처리돼요.',
            buttons: [
              { label: '나가기', primary: true, onClick: leaveRoom },
              { label: '취소' },
            ],
          }),
        },
      ],
    });
  } else {
    s.setPaused(true);
    openModal({
      title: '일시정지',
      buttons: [
        { label: '계속하기', primary: true, onClick: () => s.setPaused(false) },
        { label: '다시 시작', onClick: startZen },
        { label: '나가기', onClick: exitZen },
      ],
    });
  }
}

function exitZen() {
  endSession();
  show(state.room ? 'lobby' : 'home');
}

function showResults(msg) {
  if (!state.session) return;
  const won = msg.winner && msg.winner === state.myId;
  const body = buildResultsTable(msg.results || []);
  openModal({
    title: won ? '🏆 승리!' : '게임 끝',
    body,
    buttons: [
      {
        label: '준비하고 대기실로',
        primary: true,
        onClick: () => {
          backToLobby();
          net.send('ready', { ready: true });
        },
      },
      { label: '대기실로', onClick: backToLobby },
    ],
  });
}

function backToLobby() {
  endSession();
  if (state.room) {
    show('lobby');
    renderLobby();
    renderChat(true);
  } else {
    show('home');
  }
}

// ---------------- 서버 메시지 ----------------
net.on('welcome', (m) => {
  if (m.resumed) {
    state.myId = m.id;
    state.token = m.token;
    if (resumeWaiter) resumeWaiter(true);
    return;
  }
  state.fresh = { id: m.id, token: m.token };
  if (!resumeWaiter) {
    state.myId = m.id;
    state.token = m.token;
  }
});

net.on('resume_failed', () => {
  if (resumeWaiter) resumeWaiter(false);
});

net.on('room', (m) => {
  const first = !state.room || state.room.code !== m.code;
  state.room = m;
  state.lastCode = m.code;
  if (first) {
    history.replaceState(null, '', `${location.pathname}?room=${m.code}`);
    $('#code-input').value = m.code;
  }
  saveResume();
  if (!state.session && state.screen !== 'settings') show('lobby');
  renderLobby();
});

net.on('chatlog', (m) => {
  state.chat = Array.isArray(m.messages) ? m.messages.slice(-60) : [];
  renderChat(true);
});

net.on('chat', (m) => {
  state.chat.push(m);
  if (state.chat.length > 60) state.chat.shift();
  renderChat(m.id === state.myId);
});

net.on('error', (m) => toast(m.message || '문제가 생겼어요'));

net.on('start', (m) => startVersus(m));

for (const t of ['ostate', 'garbage', 'attackfx', 'ko', 'targets']) {
  net.on(t, (m) => { if (state.session && state.session.versus) state.session.handle(m); });
}

net.on('end', (m) => {
  state.lastResults = m.results || null;
  if (state.session && state.session.versus) state.session.handle(m);
  else if (state.screen === 'lobby') renderLobby();
});

net.on('resync', (m) => {
  if (m.lastResults) state.lastResults = m.lastResults;
  const s = state.session;
  if (s && s.versus) {
    if (m.phase === 'playing' && m.round === s.round) {
      s.resync(m, state.room);
      return;
    }
    if (m.resultsRound === s.round && m.lastResults) {
      s.finish({ winner: m.lastWinner, results: m.lastResults });
      return;
    }
    backToLobby();
    return;
  }
  // 새로고침 등으로 게임 화면이 없어졌는데 서버에서는 아직 살아 있는 경우 → 기권 처리
  if (m.phase === 'playing' && m.alive) net.send('dead', {});
  if (state.screen === 'lobby') renderLobby();
});

net.on('disconnected', () => {
  if (state.room) reconnectLoop();
});

// ---------------- 이벤트 연결 ----------------
$('#btn-create').addEventListener('click', createRoom);
$('#btn-join').addEventListener('click', joinRoom);
$('#btn-zen').addEventListener('click', () => { userGesture(); startZen(); });
$('#btn-settings').addEventListener('click', () => openSettings('home'));
$('#btn-lobby-settings').addEventListener('click', () => openSettings('lobby'));
$('#btn-settings-back').addEventListener('click', () => {
  show(state.settingsReturn === 'lobby' && state.room ? 'lobby' : 'home');
  if (state.room) renderLobby();
});
$('#btn-settings-reset').addEventListener('click', () => {
  const targeting = settings.targeting;
  Object.assign(settings, DEFAULT_SETTINGS, { targeting });
  saveSettings(settings);
  syncSettingsForm();
  applySettings();
  toast('기본값으로 되돌렸어요');
});
$('#btn-fullscreen').addEventListener('click', toggleFullscreen);
$('#btn-leave').addEventListener('click', leaveRoom);
$('#btn-invite').addEventListener('click', invite);
$('#btn-start').addEventListener('click', () => { userGesture(); net.send('start'); });
$('#btn-ready').addEventListener('click', () => {
  userGesture();
  const me = myPlayer();
  net.send('ready', { ready: !(me && me.ready) });
});
$('#chat-form').addEventListener('submit', sendChat);
$('#target-select').addEventListener('change', (e) => setTargeting(e.target.value));
$('#allspin-toggle').addEventListener('change', (e) => net.send('settings', { allSpin: e.target.checked }));
$('#btn-menu').addEventListener('click', openGameMenu);
$('#btn-target').addEventListener('click', cycleTarget);

$('#code-input').addEventListener('input', (e) => {
  const v = e.target.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
  if (v !== e.target.value) e.target.value = v;
});
$('#code-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') joinRoom(); });
$('#name-input').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  if ($('#code-input').value.length === 4) joinRoom();
  else e.target.blur();
});

screens.game.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('gesturestart', (e) => e.preventDefault());
window.addEventListener('pointerdown', () => sfx.unlock(), { passive: true });

function checkConnection() {
  if (!state.room || state.reconnecting) return;
  if (!net.isOpen()) reconnectLoop();
  else if (Date.now() - net.lastMessageAt > 7000) net.abandon(true); // 오래 조용했으면 죽은 연결일 수 있음
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    if (state.session) requestWakeLock();
    checkConnection();
  } else if (state.session && !state.session.versus && !state.session.paused) {
    openGameMenu();
  }
});
window.addEventListener('online', checkConnection);

const coarse = window.matchMedia('(pointer: coarse)');
if (coarse.addEventListener) coarse.addEventListener('change', applySettings);

// ---------------- 시작 ----------------
$('#name-input').value = loadName();
const params = new URLSearchParams(location.search);
const roomParam = (params.get('room') || '').toUpperCase();
if (/^[A-Z]{4}$/.test(roomParam)) {
  $('#code-input').value = roomParam;
  $('#btn-join').classList.add('primary');
  $('#btn-create').classList.remove('primary');
}
if (!document.fullscreenEnabled) $('#btn-fullscreen').hidden = true;
if (params.has('debug')) { // 테스트용: ?debug 를 붙이면 상태 확인 가능
  window.__br = state;
  window.__brNet = net;
}
applySettings();
bindSettingsForm();
updateTargetChip();
renderChat();

// 새로고침했을 때 같은 탭에서 들어가 있던 방이 있으면 자동으로 복귀
const saved = loadResume();
if (saved && saved.token) {
  if (saved.code) $('#code-input').value = saved.code;
  (async () => {
    setBanner(true, '들어가 있던 방에 다시 연결하는 중…');
    const r = await tryResume(saved.token);
    setBanner(false);
    if (r !== 'ok') {
      applyFresh();
      clearResume();
    }
  })();
}

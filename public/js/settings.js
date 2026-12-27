// 기기별 설정 (localStorage, 실패해도 기본값으로 동작)
const KEY = 'blockrush.settings.v1';
const NAME_KEY = 'blockrush.name';

export const DEFAULT_SETTINGS = {
  das: 150,            // ms
  arr: 30,             // ms (0 = 벽까지 순간이동)
  sdf: '40',           // 소프트드롭 속도 (칸/초) 또는 'inf'
  showButtons: 'auto', // auto | on | off
  btnSize: 'm',        // s | m | l
  btnOpacity: 0.9,
  swap: false,         // 버튼 좌우 바꾸기
  vibrate: true,
  sound: true,
  volume: 0.6,
  ghost: true,
  autoFullscreen: true,
  targeting: 'even',
};

export function loadSettings() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch { /* 저장소 사용 불가 */ }
  return { ...DEFAULT_SETTINGS };
}

export function saveSettings(s) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* 무시 */ }
}

export function loadName() {
  try { return localStorage.getItem(NAME_KEY) || ''; } catch { return ''; }
}

export function saveName(name) {
  try { localStorage.setItem(NAME_KEY, name); } catch { /* 무시 */ }
}

export function softDropSpeed(s) {
  return s.sdf === 'inf' ? Infinity : Number(s.sdf) || 40;
}

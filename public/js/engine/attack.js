// 공격(가비지) 계산 — TETR.IO 방식.
// spin: 'none' | 'mini' | 'full'
// b2b: 이번 클리어까지 포함한 B2B 체인 (첫 어려운 클리어 = 0, 연속 두 번째 = 1 …)
// combo: 이번 클리어까지 포함한 콤보 (첫 클리어 = 0, 연속 두 번째 = 1 …)

export const ATTACK_TABLE = {
  none: [0, 0, 1, 2, 4],
  mini: [0, 0, 1, 2, 4],
  full: [0, 2, 4, 6, 10],
};

export const ALL_CLEAR_BONUS = 10;

export function b2bBonus(b2b) {
  if (b2b <= 0) return 0;
  const l = Math.log1p(b2b * 0.8);
  return Math.floor(1 + l) + (b2b === 1 ? 0 : (1 + (l % 1)) / 3);
}

export function calcAttack({ lines, spin = 'none', b2b = -1, combo = 0, pc = false, multiplier = 1 }) {
  if (lines <= 0) return 0;
  let g = ATTACK_TABLE[spin][Math.min(lines, 4)];
  g += b2bBonus(b2b);
  if (combo > 0) {
    g *= 1 + 0.25 * combo;
    if (combo > 1) g = Math.max(Math.log1p(1.25 * combo), g);
  }
  g = Math.floor(g * multiplier);
  if (pc) g += Math.floor(ALL_CLEAR_BONUS * multiplier);
  return g;
}

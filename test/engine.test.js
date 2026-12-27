import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game, HEIGHT, WIDTH } from '../public/js/engine/game.js';
import { calcAttack } from '../public/js/engine/attack.js';
import { CODE, TYPES } from '../public/js/engine/pieces.js';

// rows: 아래(y=0)부터 위로. 'X' = 채움, '.' = 빈칸
function setBoard(game, rows) {
  for (const r of game.board) r.fill(0);
  rows.forEach((str, y) => {
    [...str].forEach((ch, x) => { game.board[y][x] = ch === 'X' ? CODE.G : 0; });
  });
}

function newGame(opts = {}) {
  const g = new Game({ seed: 12345, ...opts });
  g.start();
  return g;
}

test('같은 시드면 같은 블록 순서, 7개마다 모든 종류가 한 번씩', () => {
  const a = new Game({ seed: 777 });
  const b = new Game({ seed: 777 });
  const seqA = [];
  const seqB = [];
  for (let i = 0; i < 28; i++) { seqA.push(a.takeNext()); seqB.push(b.takeNext()); }
  assert.deepEqual(seqA, seqB);
  for (let i = 0; i < 28; i += 7) {
    assert.deepEqual([...seqA.slice(i, i + 7)].sort(), [...TYPES].sort());
  }
  const c = new Game({ seed: 778 });
  const seqC = Array.from({ length: 28 }, () => c.takeNext());
  assert.notDeepEqual(seqA, seqC);
});

test('빈 보드에서 T 180도 회전은 제자리', () => {
  const g = newGame();
  g.cur = { type: 'T', rot: 0, x: 4, y: 10 };
  assert.equal(g.rotate(2), true);
  assert.deepEqual(g.cur, { type: 'T', rot: 2, x: 4, y: 10 });
  assert.equal(g.lastKick, 0);
});

test('I 블록 벽 킥 (SRS+)', () => {
  const g = newGame();
  g.cur = { type: 'I', rot: 1, x: -2, y: 10 }; // 맨 왼쪽 열에 세로로
  assert.equal(g.collides(g.cur), false);
  assert.equal(g.rotate(1), true);
  assert.deepEqual(g.cur, { type: 'I', rot: 2, x: 0, y: 10 });
  assert.equal(g.lastKick, 2);
});

test('TST 킥으로 T-스핀 트리플 → 공격 6', () => {
  const g = newGame();
  setBoard(g, [
    'X.XXXXXXXX',
    'X..XXXXXXX',
    'X.XXXXXXXX',
    '..........',
    '.X........',
  ]);
  g.cur = { type: 'T', rot: 0, x: 1, y: 4 };
  assert.equal(g.collides(g.cur), false);
  assert.equal(g.rotate(1), true);
  assert.deepEqual(g.cur, { type: 'T', rot: 1, x: 0, y: 2 });
  assert.equal(g.lastKick, 4);
  let clear = null;
  g.on('clear', (e) => { clear = e; });
  g.hardDrop();
  assert.equal(clear.lines, 3);
  assert.equal(clear.spin, 'full');
  assert.equal(clear.attack, 6);
});

test('T-스핀 미니 싱글 판정', () => {
  const g = newGame();
  setBoard(g, [
    '...XXXXXXX',
    'X.........',
  ]);
  g.cur = { type: 'T', rot: 0, x: 0, y: 1 };
  g.lastAction = 'rotate';
  g.lastKick = 0;
  let clear = null;
  g.on('clear', (e) => { clear = e; });
  g.hardDrop();
  assert.equal(clear.lines, 1);
  assert.equal(clear.spin, 'mini');
  assert.equal(clear.attack, 0);
});

test('회전 뒤 이동하면 스핀 아님', () => {
  const g = newGame();
  setBoard(g, [
    '...XXXXXXX',
    'X.........',
  ]);
  g.cur = { type: 'T', rot: 0, x: 0, y: 1 };
  g.lastAction = 'move';
  let clear = null;
  g.on('clear', (e) => { clear = e; });
  g.hardDrop();
  assert.equal(clear.spin, 'none');
});

test('공격표: 기본, B2B, 콤보, 올클리어', () => {
  assert.equal(calcAttack({ lines: 1 }), 0);
  assert.equal(calcAttack({ lines: 2 }), 1);
  assert.equal(calcAttack({ lines: 3 }), 2);
  assert.equal(calcAttack({ lines: 4, b2b: 0 }), 4);
  assert.equal(calcAttack({ lines: 4, b2b: 1 }), 5);
  assert.equal(calcAttack({ lines: 1, spin: 'full', b2b: 0 }), 2);
  assert.equal(calcAttack({ lines: 2, spin: 'full', b2b: 0 }), 4);
  assert.equal(calcAttack({ lines: 2, spin: 'full', b2b: 1 }), 5);
  assert.equal(calcAttack({ lines: 3, spin: 'full', b2b: 0 }), 6);
  assert.equal(calcAttack({ lines: 2, spin: 'mini', b2b: 0 }), 1);
  // 싱글 콤보: 0,0,1,1,1,1,2
  const singles = [0, 1, 2, 3, 4, 5, 6].map((combo) => calcAttack({ lines: 1, combo }));
  assert.deepEqual(singles, [0, 0, 1, 1, 1, 1, 2]);
  assert.equal(calcAttack({ lines: 4, b2b: 0, combo: 1 }), 5);
  assert.equal(calcAttack({ lines: 2, pc: true }), 11);
  assert.equal(calcAttack({ lines: 4, b2b: 0, multiplier: 1.5 }), 6);
});

test('B2B 체인: 테트라 연속이면 두 번째부터 +1', () => {
  const g = newGame();
  const attacks = [];
  g.on('clear', (e) => attacks.push(e.attack));
  for (let i = 0; i < 2; i++) {
    setBoard(g, ['.XXXXXXXXX', '.XXXXXXXXX', '.XXXXXXXXX', '.XXXXXXXXX', 'XX........']);
    g.cur = { type: 'I', rot: 1, x: -2, y: 3 };
    g.lastAction = 'move';
    g.hardDrop();
    g.hardDrop(); // 줄 안 지우는 블록 → 콤보는 끊기지만 B2B는 유지
  }
  assert.deepEqual(attacks, [4, 5]);
});

test('가비지 상쇄: 받을 5줄 중 테트라(4)로 4줄 상쇄', () => {
  const g = newGame();
  const sent = [];
  g.on('attack', (e) => sent.push(e.lines));
  g.receiveGarbage(5, 'enemy');
  setBoard(g, ['.XXXXXXXXX', '.XXXXXXXXX', '.XXXXXXXXX', '.XXXXXXXXX', 'XX........']);
  g.cur = { type: 'I', rot: 1, x: -2, y: 3 };
  g.lastAction = 'move';
  g.hardDrop();
  assert.equal(g.incomingTotal(), 1);
  assert.deepEqual(sent, []);
  assert.equal(g.stats.cancelled, 4);
});

test('상쇄하고 남은 공격만 보냄', () => {
  const g = newGame();
  const sent = [];
  g.on('attack', (e) => sent.push(e.lines));
  g.receiveGarbage(1, 'enemy');
  setBoard(g, ['.XXXXXXXXX', '.XXXXXXXXX', '.XXXXXXXXX', '.XXXXXXXXX', 'XX........']);
  g.cur = { type: 'I', rot: 1, x: -2, y: 3 };
  g.lastAction = 'move';
  g.hardDrop();
  assert.deepEqual(sent, [3]);
  assert.equal(g.incomingTotal(), 0);
});

test('가비지는 딜레이 후, 블록당 최대 8줄씩 올라옴', () => {
  const g = newGame();
  g.receiveGarbage(10, 'enemy');
  g.hardDrop(); // 딜레이 전 → 안 들어옴
  assert.equal(g.incomingTotal(), 10);
  assert.ok(g.board[0].every((v) => v !== CODE.G));

  g.time += 600;
  g.hardDrop();
  assert.equal(g.incomingTotal(), 2);
  const hole = g.board[0].indexOf(0);
  for (let y = 0; y < 8; y++) {
    const row = [...g.board[y]];
    assert.equal(row.filter((v) => v === CODE.G).length, WIDTH - 1, `row ${y}`);
    assert.equal(row.indexOf(0), hole);
  }
});

test('락 딜레이 리셋은 15번까지만', () => {
  const g = newGame();
  setBoard(g, []);
  g.cur.y -= g.dropDistance();
  g.lowestY = g.cur.y;
  g.lockTimer = 0;
  for (let i = 0; i < 15; i++) {
    g.update(400);
    assert.equal(g.move(i % 2 === 0 ? 1 : -1), true);
  }
  assert.equal(g.stats.pieces, 0);
  g.update(400);
  g.move(1); // 리셋 안 됨
  g.update(150);
  assert.equal(g.stats.pieces, 1);
});

test('스폰 자리가 막히면 게임오버', () => {
  const g = newGame();
  let reason = null;
  g.on('topout', (e) => { reason = e.reason; });
  for (let y = 0; y < 22; y++) g.board[y].set([0, 8, 8, 8, 8, 8, 8, 8, 8, 8]);
  g.hold();
  assert.equal(g.dead, true);
  assert.equal(reason, 'blockout');
});

test('젠 모드는 게임오버 대신 보드 리셋', () => {
  const g = newGame({ zen: true });
  for (let y = 0; y < 22; y++) g.board[y].set([0, 8, 8, 8, 8, 8, 8, 8, 8, 8]);
  g.hold();
  assert.equal(g.dead, false);
  assert.ok(g.cur);
  assert.ok(g.board.every((r) => r.every((v) => v === 0)));
});

test('올클리어 판정', () => {
  const g = newGame();
  setBoard(g, ['XXXXXX....']);
  g.cur = { type: 'I', rot: 0, x: 6, y: 1 };
  g.lastAction = 'move';
  let clear = null;
  g.on('clear', (e) => { clear = e; });
  g.hardDrop();
  assert.equal(clear.pc, true);
  assert.equal(clear.attack, 10);
});

test('스냅샷: 보드 문자열과 현재 블록', () => {
  const g = newGame();
  setBoard(g, ['XXXXX.....']);
  const s = g.snapshot();
  assert.equal(s.b, '8888800000');
  assert.equal(s.h, 1);
  assert.equal(s.p.length, 4);
  assert.equal(HEIGHT, 40);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseCard, gameView, makeBoard, SYMBOLS } from '../src/game.js';

function fresh(overrides = {}) {
  return {
    id: 'test',
    board: SYMBOLS.flatMap(symbol => [symbol, symbol]),
    first: null,
    matched: [],
    attempts: 0,
    score: 0,
    status: 'playing',
    revision: 0,
    ...overrides
  };
}

test('UT-01 – двенадцать карточек, по две каждого вида', () => {
  const board = makeBoard();
  assert.equal(board.length, 12);
  for (const symbol of SYMBOLS) assert.equal(board.filter(value => value === symbol).length, 2);
});

test('UT-02 – первый выбор сохраняется и не тратит попытку', () => {
  const { next } = chooseCard(fresh(), 0, 0);
  assert.equal(next.first, 0);
  assert.equal(next.attempts, 0);
  assert.equal(next.revision, 1);
});

test('UT-03 – совпадение даёт 100 очков за одну попытку', () => {
  const { next } = chooseCard(fresh({ first: 0 }), 1, 0);
  assert.deepEqual(next.matched, [0, 1]);
  assert.equal(next.score, 100);
  assert.equal(next.attempts, 1);
});

test('UT-04 – несовпадение закрывает пару в сохранённом состоянии', () => {
  const { next, reveal } = chooseCard(fresh({ first: 0 }), 2, 0);
  assert.equal(reveal.length, 2);
  assert.equal(next.first, null);
  assert.equal(next.attempts, 1);
  assert.equal(next.score, 0);
});

test('UT-05 – все пары найдены на последней попытке', () => {
  const matched = Array.from({ length: 10 }, (_, index) => index);
  const { next } = chooseCard(fresh({ first: 10, matched, attempts: 14 }), 11, 0);
  assert.equal(next.status, 'won');
  assert.equal(next.score, 600);
});

test('UT-06 – победа за шесть попыток даёт 690 очков', () => {
  const matched = Array.from({ length: 10 }, (_, index) => index);
  const { next } = chooseCard(fresh({ first: 10, matched, attempts: 5 }), 11, 0);
  assert.equal(next.status, 'won');
  assert.equal(next.score, 690);
});

test('UT-07 – пятнадцать попыток без всех пар приводит к поражению', () => {
  const { next } = chooseCard(fresh({ first: 0, attempts: 14 }), 2, 0);
  assert.equal(next.status, 'lost');
  assert.throws(() => chooseCard(next, 0, 1), { code: 'game_finished' });
});

test('UT-08 – повтор карточки и устаревший ход не меняют состояние', () => {
  const game = fresh({ first: 0, revision: 1 });
  assert.throws(() => chooseCard(game, 0, 1), { code: 'card_open' });
  assert.throws(() => chooseCard(game, 1, 0), { code: 'stale_game' });
  assert.throws(() => chooseCard(game, 12, 1), { code: 'card_position' });
  assert.equal(game.attempts, 0);
});

test('UT-09 – API скрывает символы закрытых карточек', () => {
  const view = gameView(fresh({ first: 2, matched: [0, 1] }));
  assert.deepEqual(view.cards.slice(0, 4).map(card => card.symbol), ['pine', 'pine', 'star', null]);
  assert.equal(view.board, undefined);
});

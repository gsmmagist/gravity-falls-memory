import { randomInt } from 'node:crypto';
import { HttpError } from './errors.js';

export const SYMBOLS = ['pine', 'star', 'lens', 'torch', 'journal', 'compass'];
export const PAIRS = SYMBOLS.length;
export const CARD_COUNT = PAIRS * 2;
export const MAX_ATTEMPTS = 15;

export function makeBoard() {
  const cards = [...SYMBOLS, ...SYMBOLS];
  for (let index = cards.length - 1; index > 0; index--) {
    const other = randomInt(index + 1);
    [cards[index], cards[other]] = [cards[other], cards[index]];
  }
  return cards;
}

export function chooseCard(game, position, revision) {
  if (!Number.isInteger(position) || position < 0 || position >= CARD_COUNT) {
    throw new HttpError(422, 'card_position', 'Нет карточки с таким номером.');
  }
  if (game.revision !== revision) {
    throw new HttpError(409, 'stale_game', 'Партия изменилась. Поле обновлено.');
  }
  if (game.status !== 'playing') {
    throw new HttpError(409, 'game_finished', 'Партия уже завершена.');
  }
  if (game.first === position || game.matched.includes(position)) {
    throw new HttpError(409, 'card_open', 'Эта карточка уже открыта.');
  }

  const next = { ...game, revision: game.revision + 1 };
  if (next.first === null) {
    next.first = position;
    return { next, reveal: [] };
  }

  const first = next.first;
  const sameSymbol = next.board[first] === next.board[position];
  next.first = null;
  next.attempts++;
  if (sameSymbol) next.matched = [...next.matched, first, position];

  if (next.matched.length === CARD_COUNT) next.status = 'won';
  else if (next.attempts === MAX_ATTEMPTS) next.status = 'lost';

  const bonus = next.status === 'won' ? (MAX_ATTEMPTS - next.attempts) * 10 : 0;
  next.score = next.matched.length * 50 + bonus;

  const reveal = sameSymbol ? [] : [first, position].map(index => ({
    position: index, symbol: next.board[index]
  }));
  return { next, reveal };
}

export function gameView(game) {
  if (!game) return null;
  return {
    id: game.id,
    status: game.status,
    revision: game.revision,
    attempts: game.attempts,
    maxAttempts: MAX_ATTEMPTS,
    pairs: game.matched.length / 2,
    totalPairs: PAIRS,
    score: game.score,
    cards: game.board.map((symbol, position) => {
      const matched = game.matched.includes(position);
      return { position, matched, symbol: matched || position === game.first ? symbol : null };
    })
  };
}

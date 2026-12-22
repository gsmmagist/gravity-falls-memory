import { randomUUID } from 'node:crypto';
import { transaction } from './db.js';
import { chooseCard, gameView, makeBoard } from './game.js';
import { HttpError } from './errors.js';

function view(row) {
  return gameView(row && { ...row, first: row.first_card });
}

export function gameHandlers(pool) {
  return {
    async start(req, res) {
      const row = await transaction(pool, async client => {
        await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [req.userId]);
        await client.query(
          "UPDATE games SET status = 'abandoned', revision = revision + 1 WHERE user_id = $1 AND status = 'playing'",
          [req.userId]
        );
        const inserted = await client.query(
          'INSERT INTO games(id, user_id, board) VALUES ($1, $2, $3) RETURNING *',
          [randomUUID(), req.userId, makeBoard()]
        );
        return inserted.rows[0];
      });
      res.status(201).json({ game: view(row) });
    },

    async move(req, res) {
      const id = req.params.id;
      const { position, revision } = req.body;
      if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) {
        throw new HttpError(422, 'game_id', 'Некорректный идентификатор партии.');
      }
      if (!Number.isInteger(position) || !Number.isInteger(revision)) {
        throw new HttpError(400, 'move_type', 'Номер карточки и версия партии должны быть целыми числами.');
      }
      if (revision < 0 || revision > 30) {
        throw new HttpError(422, 'game_revision', 'Версия партии вне допустимого диапазона.');
      }
      const result = await transaction(pool, async client => {
        const found = await client.query(
          'SELECT * FROM games WHERE id = $1 AND user_id = $2 FOR UPDATE', [id, req.userId]
        );
        if (!found.rowCount) throw new HttpError(404, 'game_missing', 'Партия не найдена.');
        const row = found.rows[0];
        const { next, reveal } = chooseCard({ ...row, first: row.first_card }, position, revision);
        await client.query(
          `UPDATE games SET first_card = $1, matched = $2, attempts = $3, revision = $4, score = $5, status = $6
           WHERE id = $7`, [next.first, next.matched, next.attempts, next.revision, next.score, next.status, id]
        );
        return { game: gameView(next), reveal };
      });
      res.json(result);
    },

    async progress(req, res) {
      const result = await pool.query(
        `SELECT (SELECT row_to_json(g) FROM games g WHERE g.user_id = $1
                           ORDER BY created_at DESC, id DESC LIMIT 1) AS latest,
                (SELECT row_to_json(t) FROM (
                  SELECT COALESCE(MAX(score) FILTER (WHERE status IN ('won', 'lost')), 0) AS "bestScore",
                         COUNT(*) FILTER (WHERE status IN ('won', 'lost'))::int AS completed,
                         COUNT(*) FILTER (WHERE status = 'won')::int AS wins
                  FROM games WHERE user_id = $1
                ) t) AS stats`, [req.userId]
      );
      const { latest, stats } = result.rows[0];
      res.json({ game: view(latest), stats });
    },

    async leaderboard(_req, res) {
      const result = await pool.query(
        `SELECT u.login, MAX(g.score) AS score
         FROM games g JOIN users u ON u.id = g.user_id WHERE g.status IN ('won', 'lost')
         GROUP BY u.id, u.login ORDER BY score DESC, u.login ASC LIMIT 10`
      );
      res.json({ players: result.rows });
    }
  };
}

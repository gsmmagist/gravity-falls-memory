import { randomUUID } from 'node:crypto';
import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import { transaction } from './db.js';
import { HttpError } from './errors.js';

const ISSUER = 'gravity-falls-memory';
const AUDIENCE = 'gravity-falls-web';
const COOKIE_NAME = 'gf_refresh';
const COOKIE_PATH = '/api/auth';

export function validateCredentials(body) {
  if (typeof body.login !== 'string' || typeof body.password !== 'string') {
    throw new HttpError(400, 'credentials_type', 'Логин и пароль должны быть строками.');
  }
  const login = body.login.trim().toLowerCase();
  if (!/^[a-z0-9_]{3,20}$/.test(login)) {
    throw new HttpError(422, 'login_format', 'Логин: от 3 до 20 латинских букв, цифр или знаков _.');
  }
  if (body.password.length < 8 || body.password.length > 64) {
    throw new HttpError(422, 'password_length', 'Пароль: от 8 до 64 символов.');
  }
  return { login, password: body.password };
}

function unauthorized() {
  return new HttpError(401, 'session_required', 'Войдите в аккаунт, чтобы продолжить.');
}

export function signToken(config, userId, sessionId, kind, seconds, refreshId) {
  const claims = { sid: sessionId, kind };
  const options = {
    algorithm: 'HS256', issuer: ISSUER, audience: AUDIENCE, subject: userId, expiresIn: seconds
  };
  if (refreshId) options.jwtid = refreshId;
  return jwt.sign(claims, config.secret, options);
}

function readToken(config, raw, kind) {
  if (!raw) throw unauthorized();
  let claims;
  try {
    claims = jwt.verify(raw, config.secret, {
      algorithms: ['HS256'], issuer: ISSUER, audience: AUDIENCE
    });
  } catch {
    throw unauthorized();
  }
  if (claims.kind !== kind || !claims.sub || !claims.sid || (kind === 'refresh' && !claims.jti)) {
    throw unauthorized();
  }
  return claims;
}

async function createSession(client, user, config) {
  const session = {
    id: randomUUID(),
    refresh_id: randomUUID(),
    expires_at: new Date(Date.now() + config.refreshSeconds * 1000)
  };
  await client.query(
    'INSERT INTO sessions(id, user_id, refresh_id, expires_at) VALUES ($1, $2, $3, $4)',
    [session.id, user.id, session.refresh_id, session.expires_at]
  );
  return { user, session };
}

export function authHandlers(pool, config) {
  const cookie = { httpOnly: true, secure: config.secureCookie, sameSite: 'strict', path: COOKIE_PATH };

  function sendSession(res, status, { user, session }) {
    const lifetime = Math.max(1, Math.floor((session.expires_at.getTime() - Date.now()) / 1000));
    const refresh = signToken(config, user.id, session.id, 'refresh', lifetime, session.refresh_id);
    const access = signToken(config, user.id, session.id, 'access', config.accessSeconds);
    res.cookie(COOKIE_NAME, refresh, { ...cookie, maxAge: lifetime * 1000 });
    res.status(status).json({ user: { id: user.id, login: user.login }, accessToken: access });
  }

  return {
    async register(req, res) {
      const { login, password } = validateCredentials(req.body);
      const hash = await argon2.hash(password, {
        type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1
      });
      const result = await transaction(pool, async client => {
        const inserted = await client.query(
          'INSERT INTO users(id, login, password_hash) VALUES ($1, $2, $3) ON CONFLICT(login) DO NOTHING RETURNING id, login',
          [randomUUID(), login, hash]
        );
        if (!inserted.rowCount) throw new HttpError(409, 'login_taken', 'Этот логин уже занят.');
        return createSession(client, inserted.rows[0], config);
      });
      sendSession(res, 201, result);
    },

    async login(req, res) {
      const { login, password } = validateCredentials(req.body);
      const result = await pool.query('SELECT id, login, password_hash FROM users WHERE login = $1', [login]);
      const user = result.rows[0];
      if (!user || !await argon2.verify(user.password_hash, password)) {
        throw new HttpError(401, 'login_failed', 'Неверный логин или пароль.');
      }
      sendSession(res, 200, await createSession(pool, user, config));
    },

    async refresh(req, res) {
      const claims = readToken(config, req.cookies[COOKIE_NAME], 'refresh');
      const result = await transaction(pool, async client => {
        const current = await client.query(
          `SELECT s.id, s.user_id, s.expires_at, u.login FROM sessions s JOIN users u ON u.id = s.user_id
           WHERE s.id = $1 AND s.user_id = $2 AND s.refresh_id = $3
             AND s.revoked_at IS NULL AND s.expires_at > now() FOR UPDATE OF s`,
          [claims.sid, claims.sub, claims.jti]
        );
        if (!current.rowCount) throw unauthorized();
        const session = { ...current.rows[0], refresh_id: randomUUID() };
        await client.query('UPDATE sessions SET refresh_id = $1 WHERE id = $2', [session.refresh_id, session.id]);
        return { user: { id: session.user_id, login: session.login }, session };
      });
      sendSession(res, 200, result);
    },

    async logout(req, res) {
      const raw = req.cookies[COOKIE_NAME];
      let claims;
      try {
        claims = readToken(config, raw, 'refresh');
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
      }
      if (claims) {
        await pool.query(
          'UPDATE sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND refresh_id = $3 AND revoked_at IS NULL',
          [claims.sid, claims.sub, claims.jti]
        );
      }
      res.clearCookie(COOKIE_NAME, cookie).status(204).end();
    },

    async requireAccess(req, _res, next) {
      const raw = req.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
      const claims = readToken(config, raw, 'access');
      const result = await pool.query(
        'SELECT 1 FROM sessions WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL AND expires_at > now()',
        [claims.sid, claims.sub]
      );
      if (!result.rowCount) throw unauthorized();
      req.userId = claims.sub;
      next();
    }
  };
}

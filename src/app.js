import { fileURLToPath } from 'node:url';
import express from 'express';
import cookieParser from 'cookie-parser';
import { authHandlers } from './auth.js';
import { HttpError } from './errors.js';
import { gameHandlers } from './games-api.js';

const staticDirectory = fileURLToPath(new URL('../public/', import.meta.url));

function bodyFields(...expected) {
  return (req, _res, next) => {
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
        Object.keys(body).length !== expected.length || !expected.every(key => Object.hasOwn(body, key))) {
      return next(new HttpError(400, 'request_fields', 'Проверьте поля запроса.'));
    }
    next();
  };
}

function route(app, method, path, ...handlers) {
  app[method](path, ...handlers);
  app.all(path, (_req, res, next) => {
    res.set('Allow', method === 'get' ? 'GET, HEAD' : method.toUpperCase());
    next(new HttpError(405, 'method_not_allowed', 'Метод для этого запроса не поддерживается.'));
  });
}

export function createApp(pool, config) {
  const app = express();
  app.disable('x-powered-by');
  app.set('json escape', true);
  app.use((_req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer'
    });
    next();
  });
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const origin = req.get('origin');
    const expected = req.protocol + '://' + req.get('host');
    if (origin && origin !== expected && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      return next(new HttpError(403, 'origin_forbidden', 'Этот источник запроса не разрешён.'));
    }
    next();
  });
  app.use('/api', express.json({ limit: '8kb' }), cookieParser());

  const auth = authHandlers(pool, config);
  const games = gameHandlers(pool);
  route(app, 'get', '/api/health', async (_req, res) => {
    await pool.query('SELECT 1');
    res.json({ status: 'ok' });
  });
  route(app, 'post', '/api/auth/register', bodyFields('login', 'password'), auth.register);
  route(app, 'post', '/api/auth/login', bodyFields('login', 'password'), auth.login);
  route(app, 'post', '/api/auth/refresh', auth.refresh);
  route(app, 'delete', '/api/auth/session', auth.logout);
  route(app, 'post', '/api/games', auth.requireAccess, games.start);
  route(app, 'patch', '/api/games/:id', auth.requireAccess, bodyFields('position', 'revision'), games.move);
  route(app, 'get', '/api/progress', auth.requireAccess, games.progress);
  route(app, 'get', '/api/leaderboard', auth.requireAccess, games.leaderboard);
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'route_missing', 'Маршрут не найден.')));
  app.use(express.static(staticDirectory));
  app.use((error, _req, res, _next) => {
    if (error instanceof HttpError) {
      return res.status(error.status).json({ error: { code: error.code, message: error.message } });
    }
    if (error.type === 'entity.parse.failed') {
      return res.status(400).json({ error: { code: 'invalid_json', message: 'Некорректный JSON.' } });
    }
    if (error instanceof URIError && error.status === 400) {
      return res.status(400).json({ error: { code: 'invalid_url', message: 'Некорректный адрес запроса.' } });
    }
    if (error.type === 'entity.too.large') {
      return res.status(413).json({ error: { code: 'body_limit', message: 'Запрос слишком большой.' } });
    }
    console.error(error);
    res.status(500).json({ error: { code: 'server_error', message: 'Сервер временно недоступен.' } });
  });
  return app;
}

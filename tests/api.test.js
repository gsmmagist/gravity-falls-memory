import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app.js';
import { signToken } from '../src/auth.js';
import { connect, migrate } from '../src/db.js';

const config = {
  secret: randomBytes(48).toString('base64url'),
  accessSeconds: 600, refreshSeconds: 3600, secureCookie: false
};
const password = 'Test phrase number 42';
let pool;
let app;

before(async () => {
  const url = process.env.TEST_DATABASE_URL;
  assert.ok(url && new URL(url).pathname.endsWith('_test'),
    'TEST_DATABASE_URL должен указывать на отдельную БД с именем *_test');
  pool = connect(url);
  await migrate(pool);
  app = createApp(pool, config);
});
beforeEach(() => pool.query('TRUNCATE users CASCADE'));
after(() => pool?.end());

async function register(login = 'forester') {
  const agent = request.agent(app);
  const response = await agent.post('/api/auth/register').send({ login, password }).expect(201);
  return {
    agent,
    token: response.body.accessToken,
    user: response.body.user,
    cookie: response.headers['set-cookie'][0].split(';')[0],
    headers: response.headers
  };
}
function bearer(operation, token) {
  return operation.set('Authorization', 'Bearer ' + token);
}
async function start(account) {
  const response = await bearer(account.agent.post('/api/games'), account.token).expect(201);
  return response.body.game;
}
function move(account, game, position) {
  return bearer(account.agent.patch('/api/games/' + game.id), account.token)
    .send({ position, revision: game.revision });
}

test('IT-01 – регистрация, Argon2id и cookie сессионного обновления', async () => {
  const account = await register('Forester');
  assert.equal(account.user.login, 'forester');
  assert.match(account.headers['set-cookie'][0], /HttpOnly; SameSite=Strict/);
  const { rows } = await pool.query('SELECT password_hash FROM users WHERE id = $1', [account.user.id]);
  assert.ok(rows[0].password_hash.startsWith('$argon2id$'));
  assert.notEqual(rows[0].password_hash, password);
});

test('IT-02 – логин, неверный пароль и дубликат логина', async () => {
  await register();
  await request(app).post('/api/auth/register').send({ login: 'FORESTER', password }).expect(409);
  await request(app).post('/api/auth/login').send({ login: 'forester', password: 'wrong-password' }).expect(401);
  await request(app).post('/api/auth/login').send({ login: 'FORESTER', password }).expect(200);
});

test('IT-03 – классы и границы логина', async () => {
  await register('abc');
  await register('a'.repeat(20));
  for (const login of ['ab', 'a'.repeat(21), 'лес']) {
    await request(app).post('/api/auth/register').send({ login, password }).expect(422);
  }
  await request(app).post('/api/auth/register').send({ login: 24, password }).expect(400);
});

test('IT-04 – без доступа, с просроченным токеном и с внешней тестовой подписью', async () => {
  const account = await register();
  const sessionId = jwt.decode(account.token).sid;
  await request(app).get('/api/progress').expect(401);
  const expired = signToken(config, account.user.id, sessionId, 'access', -1);
  await bearer(request(app).get('/api/progress'), expired).expect(401);
  const otherConfig = { ...config, secret: randomBytes(48).toString('base64url') };
  const untrusted = signToken(otherConfig, account.user.id, sessionId, 'access', 60);
  await bearer(request(app).get('/api/progress'), untrusted).expect(401);
});

test('IT-05 – ротация refresh и отзыв обоих видов доступа', async () => {
  const account = await register();
  const refreshed = await account.agent.post('/api/auth/refresh').expect(200);
  assert.notEqual(refreshed.headers['set-cookie'][0].split(';')[0], account.cookie);
  await request(app).post('/api/auth/refresh').set('Cookie', account.cookie).expect(401);
  const currentCookie = refreshed.headers['set-cookie'][0].split(';')[0];
  await account.agent.delete('/api/auth/session').expect(204);
  await request(app).post('/api/auth/refresh').set('Cookie', currentCookie).expect(401);
  await bearer(request(app).get('/api/progress'), refreshed.body.accessToken).expect(401);
  const state = await pool.query('SELECT revoked_at IS NOT NULL AS revoked FROM sessions WHERE user_id = $1', [account.user.id]);
  assert.equal(state.rows[0].revoked, true);
});

test('IT-06 – токен доступа не выполняет роль refresh', async () => {
  const account = await register();
  await request(app).post('/api/auth/refresh').set('Cookie', 'gf_refresh=' + account.token).expect(401);
});

test('IT-07 – первое открытие и прогресс сохраняются в БД', async () => {
  const account = await register();
  const initial = await start(account);
  assert.equal(initial.cards.filter(card => card.symbol !== null).length, 0);
  const changed = await move(account, initial, 0).expect(200);
  assert.equal(changed.body.game.revision, 1);
  const progress = await bearer(request(app).get('/api/progress'), account.token).expect(200);
  assert.deepEqual(progress.body.game, changed.body.game);
  const state = await pool.query('SELECT first_card, attempts FROM games WHERE id = $1', [initial.id]);
  assert.deepEqual(state.rows[0], { first_card: 0, attempts: 0 });
});

test('IT-08 – состояние двух вкладок согласуется по версии', async () => {
  const account = await register();
  const game = await start(account);
  const results = await Promise.all([move(account, game, 0), move(account, game, 1)]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  const state = await pool.query('SELECT revision, attempts FROM games WHERE id = $1', [game.id]);
  assert.deepEqual(state.rows[0], { revision: 1, attempts: 0 });
});

test('IT-09 – партия другого аккаунта недоступна', async () => {
  const owner = await register('owner');
  const other = await register('other');
  const game = await start(owner);
  await move(other, game, 0).expect(404);
  const progress = await bearer(request(app).get('/api/progress'), other.token).expect(200);
  assert.equal(progress.body.game, null);
});

test('IT-10 – API принимает выбор карточки и сам вычисляет очки', async () => {
  const account = await register();
  const game = await start(account);
  await bearer(request(app).patch('/api/games/' + game.id), account.token)
    .send({ position: 0, revision: 0, score: 690 }).expect(400);
  const progress = await bearer(request(app).get('/api/progress'), account.token).expect(200);
  assert.equal(progress.body.game.score, 0);
  assert.equal(progress.body.game.revision, 0);
});

test('IT-11 – границы номера и отсутствие обязательных полей', async () => {
  const account = await register();
  const game = await start(account);
  await move(account, game, -1).expect(422);
  await move(account, game, 12).expect(422);
  await move(account, game, '0').expect(400);
  await bearer(request(app).patch('/api/games/' + game.id), account.token)
    .send({ position: 0 }).expect(400);
  await move(account, game, 11).expect(200);
});

test('IT-12 – завершённая партия появляется в рейтинге и статистике', async () => {
  const account = await register();
  let game = await start(account);
  const { rows } = await pool.query('SELECT board FROM games WHERE id = $1', [game.id]);
  const board = rows[0].board;
  for (const symbol of new Set(board)) {
    for (const [position, value] of board.entries()) {
      if (value !== symbol) continue;
      const response = await move(account, game, position).expect(200);
      game = response.body.game;
    }
  }
  assert.equal(game.status, 'won');
  assert.equal(game.score, 690);
  const ranking = await bearer(request(app).get('/api/leaderboard'), account.token).expect(200);
  assert.deepEqual(ranking.body.players, [{ login: 'forester', score: 690 }]);
  const progress = await bearer(request(app).get('/api/progress'), account.token).expect(200);
  assert.deepEqual(progress.body.stats, { bestScore: 690, completed: 1, wins: 1 });
});

test('IT-13 – JSON, происхождение запроса и HTTP-методы', async () => {
  await request(app).post('/api/auth/register').set('Content-Type', 'application/json').send('{').expect(400);
  await request(app).post('/api/auth/register').set('Origin', 'https://other.invalid')
    .send({ login: 'forest', password }).expect(403);
  await request(app).put('/api/health').expect(405).expect('Allow', 'GET, HEAD');
  await request(app).get('/api/unknown').expect(404);
});

test('IT-14 – завершение сеанса с утратившим силу refresh', async () => {
  const account = await register();
  const sessionId = jwt.decode(account.token).sid;
  const expired = signToken(config, account.user.id, sessionId, 'refresh', -1, randomUUID());
  const response = await request(app).delete('/api/auth/session').set('Cookie', 'gf_refresh=' + expired).expect(204);
  assert.match(response.headers['set-cookie'][0], /^gf_refresh=;/);
});

test('IT-15 – испорченное URL-кодирование даёт ошибку запроса', async () => {
  const account = await register();
  await bearer(request(app).patch('/api/games/%E0%A4%A'), account.token)
    .send({ position: 0, revision: 0 }).expect(400);
});

test('IT-16 – длины пароля 7, 8, 64 и 65', async () => {
  for (const [size, expected] of [[7, 422], [8, 201], [64, 201], [65, 422]]) {
    await request(app).post('/api/auth/register')
      .send({ login: 'length_' + size, password: 'a'.repeat(size) }).expect(expected);
  }
});

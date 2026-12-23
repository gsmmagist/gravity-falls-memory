import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as tick } from 'node:timers/promises';
import { JSDOM } from 'jsdom';

const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const script = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const user = { id: 'alice', login: 'alice' };
const progress = { game: null, stats: { completed: 0, wins: 0, bestScore: 0 } };

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

function setup(handler, { denyStorage = false } = {}) {
  const dom = new JSDOM(html, { url: 'http://127.0.0.1:3000/', runScripts: 'outside-only' });
  const { window } = dom;
  if (denyStorage) {
    Object.defineProperty(window, 'localStorage', {
      get() { throw new window.DOMException('Доступ к хранилищу закрыт', 'SecurityError'); }
    });
  }
  window.AbortSignal = AbortSignal;
  window.fetch = async (path, options) => {
    if (path === '/api/auth/login') return json({ user, accessToken: 'test-access' });
    if (path === '/api/auth/session' && options.method === 'DELETE') return new Response(null, { status: 204 });
    const result = await handler(path);
    if (result) return result;
    if (path === '/api/progress') return json(progress);
    throw new Error('Неожиданный запрос в тесте: ' + path);
  };
  Promise.resolve(window.eval(script)).catch(() => {});
  const node = id => window.document.getElementById(id);
  return { window, node, close: () => window.close() };
}

async function login(view) {
  view.node('login').value = 'alice';
  view.node('password').value = 'test-password';
  view.node('auth-form').dispatchEvent(new view.window.Event('submit', { cancelable: true }));
  await tick(20);
}

test('UI-01 – клиент показывает понятное сообщение при ответе сервера без JSON', async () => {
  const view = setup(path => path === '/api/games' ? new Response('<html>Unavailable</html>', { status: 503 }) : null);
  try {
    await login(view);
    view.node('start').click();
    await tick(20);
    assert.match(view.node('notice').textContent, /Сервер временно недоступен/);
  } finally {
    view.close();
  }
});

test('UI-02 – поздний ответ рейтинга не возвращает экран после выхода', async () => {
  let resolveRanking;
  const pendingRanking = new Promise(resolve => { resolveRanking = resolve; });
  const view = setup(path => path === '/api/leaderboard' ? pendingRanking : null);
  try {
    await login(view);
    view.node('records-tab').click();
    view.node('logout').click();
    await tick(20);
    assert.equal(view.node('auth-view').hidden, false);
    resolveRanking(json({ players: [] }));
    await tick(20);
    assert.equal(view.node('auth-view').hidden, false, 'После задержанного ответа осталась форма входа');
    assert.equal(view.node('records-view').hidden, true);
  } finally {
    view.close();
  }
});

test('UI-03 – текущий вход работает при запрете локального хранилища', async () => {
  const view = setup(() => null, { denyStorage: true });
  try {
    await login(view);
    assert.equal(view.node('game-view').hidden, false);
    assert.equal(view.node('player-name').textContent, 'alice');
  } finally {
    view.close();
  }
});

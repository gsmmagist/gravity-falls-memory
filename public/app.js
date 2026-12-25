const byId = id => document.getElementById(id);
const CARD_COUNT = 12;
const symbols = {
  pine: 'ёлочка', star: 'падающая звезда', lens: 'лупа',
  torch: 'фонарик', journal: 'дневник', compass: 'компас'
};
const notice = byId('notice');
const form = byId('auth-form');
const buttons = [];

let mode = 'login';
let activeView = 'auth';
let accessToken = null;
let refreshInFlight = null;
let player = null;
let game = null;
let moving = false;

function message(text = '') {
  notice.textContent = text;
  notice.hidden = !text;
}

function rememberSession(value) {
  try {
    if (value) localStorage.setItem('gf_session', '1');
    else localStorage.removeItem('gf_session');
  } catch {
    // The active tab can still use the access token in memory.
  }
}

function hasSessionHint() {
  try {
    return localStorage.getItem('gf_session') === '1';
  } catch {
    return false;
  }
}

function authLock(work) {
  return navigator.locks ? navigator.locks.request('gf_session', work) : work();
}

async function request(path, { method = 'GET', body, retry = true } = {}) {
  const headers = {};
  if (accessToken) headers.Authorization = 'Bearer ' + accessToken;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetch('/api' + path, {
      method, headers, body: JSON.stringify(body), signal: AbortSignal.timeout(9000)
    });
  } catch {
    throw new Error('Нет связи с сервером. Проверь подключение и повтори действие.');
  }
  if (response.status === 401 && retry) {
    try {
      await refresh();
    } catch (error) {
      if (error.status === 401) guest();
      throw error;
    }
    return request(path, { method, body, retry: false });
  }
  if (response.status === 204) return null;
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    const error = new Error(data?.error?.message || 'Сервер временно недоступен. Повтори действие позже.');
    error.status = response.status;
    throw error;
  }
  return data;
}

function refresh() {
  if (!refreshInFlight) {
    refreshInFlight = authLock(async () => {
      const session = await request('/auth/refresh', { method: 'POST', retry: false });
      accessToken = session.accessToken;
      return session;
    }).finally(() => { refreshInFlight = null; });
  }
  return refreshInFlight;
}

function show(view) {
  activeView = view;
  for (const name of ['auth', 'game', 'records']) byId(name + '-view').hidden = name !== view;
  byId('navigation').hidden = view === 'auth';
  for (const name of ['game', 'records']) {
    const tab = byId(name + '-tab');
    if (name === view) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
}

function guest() {
  accessToken = null;
  player = null;
  game = null;
  rememberSession(false);
  show('auth');
}

function signedIn(session) {
  accessToken = session.accessToken;
  player = session.user;
  byId('player-name').textContent = player.login;
  rememberSession(true);
  show('game');
}

function authMode(newMode) {
  mode = newMode;
  const registration = mode === 'register';
  byId('login-mode').setAttribute('aria-pressed', String(!registration));
  byId('register-mode').setAttribute('aria-pressed', String(registration));
  byId('auth-title').textContent = registration ? 'Новый аккаунт' : 'Открыть дневник';
  byId('auth-submit').textContent = registration ? 'Зарегистрироваться' : 'Войти';
  byId('password').autocomplete = registration ? 'new-password' : 'current-password';
  message();
}

function renderGame(reveal = []) {
  byId('pair-count').textContent = game ? game.pairs + ' / ' + game.totalPairs : '0 / 6';
  byId('try-count').textContent = game ? game.maxAttempts - game.attempts : 15;
  byId('score').textContent = game?.score ?? 0;
  byId('start').textContent = game ? 'Новая партия' : 'Начать партию';
  byId('start').disabled = moving;
  const statuses = { playing: 'Партия идёт', won: 'Все пары найдены', lost: 'Попытки закончились' };
  byId('round-status').textContent = game ? statuses[game.status] ?? 'Партия прервана' : 'Начни новую партию';
  for (const [position, button] of buttons.entries()) {
    const card = game?.cards[position];
    const exposed = card?.symbol || reveal.find(item => item.position === position)?.symbol;
    const matched = Boolean(card?.matched);
    button.className = 'card';
    if (exposed) button.classList.add('is-revealed', 'picture', exposed);
    if (matched) button.classList.add('is-matched');
    const label = matched ? 'пара найдена, ' + symbols[exposed] : symbols[exposed] || 'закрыта';
    button.setAttribute('aria-label', 'Карточка ' + (position + 1) + ', ' + label);
    button.setAttribute('aria-disabled', String(moving || game?.status !== 'playing' || Boolean(card?.symbol)));
  }
}

async function loadProgress() {
  const owner = player;
  const result = await request('/progress');
  if (owner !== player) return;
  game = result.game;
  byId('best-score').textContent = result.stats.bestScore;
  byId('wins').textContent = result.stats.wins;
  byId('completed').textContent = result.stats.completed;
  renderGame();
}

async function withMove(work) {
  if (moving) return;
  moving = true;
  renderGame();
  message();
  try {
    await work();
  } catch (error) {
    if (error.status === 409) {
      try {
        await loadProgress();
      } catch (reloadError) {
        message(reloadError.message);
        return;
      }
    }
    message(error.message);
  } finally {
    moving = false;
    renderGame();
  }
}

async function playCard(position) {
  if (buttons[position].getAttribute('aria-disabled') === 'true') return;
  await withMove(async () => {
    const result = await request('/games/' + game.id, { method: 'PATCH', body: { position, revision: game.revision } });
    game = result.game;
    if (result.reveal.length) {
      renderGame(result.reveal);
      await new Promise(resolve => setTimeout(resolve, 750));
    }
  });
}

for (let index = 0; index < CARD_COUNT; index++) {
  const button = document.createElement('button');
  button.type = 'button';
  const frame = document.createElement('span');
  frame.className = 'back-mark';
  frame.setAttribute('aria-hidden', 'true');
  const mark = document.createElement('span');
  mark.className = 'compass-mark';
  frame.append(mark);
  button.append(frame);
  button.addEventListener('click', () => playCard(index));
  byId('board').append(button);
  buttons.push(button);
}
renderGame();

form.addEventListener('submit', async event => {
  event.preventDefault();
  byId('auth-submit').disabled = true;
  message();
  const body = Object.fromEntries(new FormData(form));
  try {
    const session = await request('/auth/' + mode, { method: 'POST', body, retry: false });
    signedIn(session);
    form.reset();
    await loadProgress();
  } catch (error) {
    message(error.message);
  } finally {
    byId('auth-submit').disabled = false;
  }
});

byId('login-mode').addEventListener('click', () => authMode('login'));
byId('register-mode').addEventListener('click', () => authMode('register'));
byId('start').addEventListener('click', () => withMove(async () => {
  const result = await request('/games', { method: 'POST' });
  game = result.game;
}));

async function openRecords() {
  const owner = player;
  message();
  try {
    const [result] = await Promise.all([request('/leaderboard'), loadProgress()]);
    if (owner !== player) return;
    byId('players').replaceChildren(...result.players.map((row, index) => {
      const tr = document.createElement('tr');
      for (const text of [index + 1, row.login, row.score]) {
        const td = document.createElement('td');
        td.textContent = text;
        tr.append(td);
      }
      return tr;
    }));
    byId('empty-ranking').hidden = Boolean(result.players.length);
    byId('ranking').hidden = !result.players.length;
    show('records');
  } catch (error) {
    if (owner === player) message(error.message);
  }
}

byId('game-tab').addEventListener('click', () => show('game'));
byId('back-to-game').addEventListener('click', () => show('game'));
byId('records-tab').addEventListener('click', openRecords);
byId('logout').addEventListener('click', async () => {
  try {
    await authLock(() => request('/auth/session', { method: 'DELETE', retry: false }));
    guest();
    authMode('login');
    message('Сеанс завершён.');
  } catch (error) {
    message(error.message);
  }
});

window.addEventListener('offline', () => message('Нет сети. Последнее сохранённое состояние доступно на экране.'));
window.addEventListener('online', async () => {
  message();
  if (activeView === 'auth' || moving) return;
  try {
    await loadProgress();
  } catch (error) {
    message(error.message);
  }
});

async function restore() {
  if (!hasSessionHint()) return;
  try {
    signedIn(await refresh());
    await loadProgress();
  } catch (error) {
    if (error.status === 401) guest();
    else message(error.message);
  }
}

restore();

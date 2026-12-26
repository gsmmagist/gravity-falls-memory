import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const baseUrl = process.env.QA_URL || 'http://127.0.0.1:3000';
const output = process.env.QA_OUTPUT || 'artifacts';
const sizes = [{ width: 1920, height: 1080 }, { width: 1366, height: 768 }, { width: 390, height: 844 }];
const types = [
  { channel: 'chrome', label: 'Chrome', executable: process.env.QA_CHROME },
  { channel: 'msedge', label: 'Edge', executable: process.env.QA_EDGE }
];
const password = 'Browser check 42!';
const results = [];
await mkdir(output, { recursive: true });

function options(type) {
  return type.executable ? { executablePath: type.executable } : { channel: type.channel };
}
function loginName() {
  return 'ui_' + randomBytes(5).toString('hex');
}
async function signIn(page, name, register) {
  await page.goto(baseUrl);
  if (register) await page.locator('#register-mode').click();
  await page.locator('#login').fill(name);
  await page.locator('#password').fill(password);
  await page.locator('#auth-submit').click();
  await page.locator('#game-view').waitFor({ state: 'visible' });
}
async function start(page) {
  await page.locator('#start').click();
  await page.getByText('Партия идёт', { exact: true }).waitFor();
}
function cards(page) {
  return page.locator('#board button');
}
async function mediaFits(page, viewport) {
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(width <= viewport.width, 'Есть горизонтальная прокрутка: ' + width);
}
async function check(id, work) {
  try {
    const data = await work();
    results.push({ id, status: 'Pass', ...data });
  } catch (error) {
    results.push({ id, status: 'Fail', detail: error.message });
  }
}

for (const type of types) {
  for (const viewport of sizes) {
    let browser;
    const suffix = type.channel + '-' + viewport.width;
    try {
      browser = await chromium.launch(options(type));
      const context = await browser.newContext({ viewport });
      const page = await context.newPage();
      page.setDefaultTimeout(7500);
      try {
        await check('UI-' + suffix, async () => {
          await page.goto(baseUrl);
          await page.locator('#auth-view').waitFor();
          await page.screenshot({ path: join(output, suffix + '-auth.png'), fullPage: true });
          const title = await page.locator('#auth-view h1').innerText();
          assert.equal(title.replace(/\s+/g, ' '), 'Дневник Гравити Фолз');
          await mediaFits(page, viewport);
          await signIn(page, loginName(), true);
          await start(page);
          assert.equal(await cards(page).count(), 12);
          await cards(page).nth(0).click();
          await page.locator('.card.is-revealed').waitFor();
          assert.equal(await page.locator('#try-count').innerText(), '15');
          await mediaFits(page, viewport);
          await page.screenshot({ path: join(output, suffix + '-game.png'), fullPage: true });
          await page.locator('#records-tab').click();
          await page.locator('#records-view').waitFor();
          await mediaFits(page, viewport);
          if (viewport.width === 1366) {
            await page.screenshot({ path: join(output, suffix + '-records.png'), fullPage: true });
          }
          return {
            browser: type.label,
            version: browser.version(),
            viewport: viewport.width + '×' + viewport.height,
            detail: 'Вход, игра, выбор карточки и таблица лидеров доступны. Горизонтальной прокрутки нет.'
          };
        });
      } finally {
        await context.close();
      }
    } catch (error) {
      results.push({ id: 'UI-' + suffix, status: 'Blocked', detail: error.message });
    } finally {
      await browser?.close();
    }
  }
}

const profile = await mkdtemp(join(tmpdir(), 'memory-qa-'));
const viewport = sizes[1];
let context;
try {
  context = await chromium.launchPersistentContext(profile, { ...options(types[0]), viewport });
  const page = context.pages()[0];
  page.setDefaultTimeout(8000);
  const name = loginName();
  await signIn(page, name, true);
  await start(page);
  await cards(page).nth(2).click();
  const face = page.locator('.card.is-revealed');
  await face.waitFor();
  const firstLabel = await face.getAttribute('aria-label');

  await check('UI-F5', async () => {
    await page.reload();
    await page.locator('.card.is-revealed').waitFor();
    assert.equal(await page.locator('.card.is-revealed').getAttribute('aria-label'), firstLabel);
    assert.equal(await page.locator('#try-count').innerText(), '15');
    return { detail: 'После F5 возвращена та же открытая карточка и 15 попыток.' };
  });
  await check('UI-OFFLINE', async () => {
    await context.setOffline(true);
    try {
      await cards(page).nth(4).click();
      await page.getByText('Нет связи с сервером.', { exact: false }).waitFor();
      assert.equal(await page.locator('#try-count').innerText(), '15');
    } finally {
      await context.setOffline(false);
    }
    await page.locator('.card.is-revealed').waitFor();
    assert.equal(await page.locator('.card.is-revealed').getAttribute('aria-label'), firstLabel);
    return { detail: 'Несохранённый выбор при Offline не расходует попытку. Поле читается после восстановления сети.' };
  });
  await check('UI-SLOW', async () => {
    const session = await context.newCDPSession(page);
    try {
      await session.send('Network.enable');
      await session.send('Network.emulateNetworkConditions', {
        offline: false, latency: 400, downloadThroughput: 50_000, uploadThroughput: 50_000
      });
      await cards(page).nth(4).click();
      await page.waitForFunction(() => document.querySelector('#try-count').textContent === '14');
    } finally {
      await session.send('Network.emulateNetworkConditions', {
        offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1
      });
      await session.detach();
    }
    return { detail: 'При задержке 400 мс вторая карточка принята, число попыток уменьшилось с 15 до 14.' };
  });
  await check('UI-TABS', async () => {
    const other = await context.newPage();
    try {
      await start(page);
      await other.goto(baseUrl);
      await other.getByText('Партия идёт', { exact: true }).waitFor();
      await cards(page).nth(1).click();
      await page.locator('.card.is-revealed').waitFor();
      await cards(other).nth(5).click();
      await other.getByText('Партия изменилась. Поле обновлено.', { exact: true }).waitFor();
      assert.equal(await other.locator('.card.is-revealed').getAttribute('aria-label'),
        await page.locator('.card.is-revealed').getAttribute('aria-label'));
    } finally {
      await other.close();
    }
    return { detail: 'Устаревший выбор отклонён. Вторая вкладка показывает ход первой.' };
  });
  await check('UI-REOPEN', async () => {
    await context.close();
    context = await chromium.launchPersistentContext(profile, { ...options(types[0]), viewport });
    const reopened = context.pages()[0];
    reopened.setDefaultTimeout(8000);
    await reopened.goto(baseUrl);
    await reopened.locator('.card.is-revealed').waitFor();
    assert.match(await reopened.locator('.card.is-revealed').getAttribute('aria-label'), /^Карточка 2,/);
    await reopened.locator('#logout').click();
    await reopened.locator('#auth-view').waitFor({ state: 'visible' });
    await signIn(reopened, name, false);
    await reopened.locator('.card.is-revealed').waitFor();
    assert.match(await reopened.locator('.card.is-revealed').getAttribute('aria-label'), /^Карточка 2,/);
    return { detail: 'Карточка 2 восстановлена после закрытия браузера и после нового входа.' };
  });
} catch (error) {
  results.push({ id: 'UI-SETUP', status: 'Blocked', detail: error.message });
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}

await writeFile(join(output, 'browsers.json'), JSON.stringify({
  timestamp: new Date().toISOString(), platform: process.platform, results
}, null, 2) + '\n');
for (const item of results) console.log(item.id, item.status, item.detail);
if (results.some(item => item.status !== 'Pass')) process.exitCode = 1;

import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

async function loadSecret(env) {
  if (env.JWT_SECRET) {
    if (Buffer.byteLength(env.JWT_SECRET) < 32) throw new Error('JWT_SECRET должен занимать минимум 32 байта.');
    return env.JWT_SECRET;
  }
  const secret = randomBytes(48).toString('base64url');
  if (!env.JWT_SECRET_FILE) return secret;

  try {
    await writeFile(env.JWT_SECRET_FILE, secret, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  return (await readFile(env.JWT_SECRET_FILE, 'utf8')).trim();
}

export async function readConfig(env = process.env) {
  if (!env.DATABASE_URL) throw new Error('Укажите DATABASE_URL.');
  return {
    databaseUrl: env.DATABASE_URL,
    host: env.HOST || '127.0.0.1',
    port: Number(env.PORT || 3000),
    secret: await loadSecret(env),
    secureCookie: env.SECURE_COOKIE === 'true',
    accessSeconds: 10 * 60,
    refreshSeconds: 7 * 24 * 60 * 60
  };
}

import { createApp } from './app.js';
import { readConfig } from './config.js';
import { connect, migrate } from './db.js';

const config = await readConfig();
const pool = connect(config.databaseUrl);
await migrate(pool);

const server = createApp(pool, config).listen(config.port, config.host, () => {
  console.log('Дневник Гравити Фолз: http://' + config.host + ':' + config.port);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    server.close(async () => pool.end());
  });
}

'use strict';
const path = require('path');
const { createApp } = require('./app');
const { Store } = require('./store');

const port = Number(process.env.PORT) || 3000;
// HOST=127.0.0.1 keeps a local test server off your network (and avoids a firewall prompt on Windows).
const host = process.env.HOST || undefined;
const databaseUrl = process.env.DATABASE_URL || '';
const dataFile = process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'store.json');

async function main() {
  const store = new Store({ databaseUrl, file: databaseUrl ? null : dataFile });
  await store.load();
  const { server, close } = createApp({ store });

  server.listen(port, host, () => {
    console.log(`Golpo is running on http://localhost:${port}`);
    console.log(`Saved data: ${store.label}`);
    if (!process.env.ADMIN_TOKEN) console.log('Admin page is off. Set ADMIN_TOKEN to turn it on.');
  });

  let stopping = false;
  async function shutdown() {
    if (stopping) return;
    stopping = true;
    setTimeout(() => process.exit(0), 8000).unref(); // don't hang on open connections
    try {
      await close();
      await store.close();
    } finally {
      process.exit(0);
    }
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Golpo could not start:', err.message);
  process.exit(1);
});

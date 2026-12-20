'use strict';
const path = require('path');
const { createApp } = require('./app');

const port = Number(process.env.PORT) || 3000;
// HOST=127.0.0.1 keeps a local test server off your network (and avoids a firewall prompt on Windows).
const host = process.env.HOST || undefined;
const dataFile = process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'store.json');
const { server, store } = createApp({ dataFile });

server.listen(port, host, () => {
  console.log(`Golpo is running on http://localhost:${port}`);
  if (!process.env.ADMIN_TOKEN) console.log('Admin page is off. Set ADMIN_TOKEN to turn it on.');
});

function shutdown() {
  store.flush();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

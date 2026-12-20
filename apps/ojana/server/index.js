'use strict';
const path = require('path');
const { createApp } = require('./app');

const port = Number(process.env.PORT) || 3000;
const dataFile = process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'store.json');
const { server, store } = createApp({ dataFile });

server.listen(port, () => {
  console.log(`Ojana is running on http://localhost:${port}`);
  if (!process.env.ADMIN_TOKEN) console.log('Admin page is off. Set ADMIN_TOKEN to turn it on.');
});

function shutdown() {
  store.flush();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

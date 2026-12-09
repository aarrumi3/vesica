import { createApp } from './app.js';

const { app, cfg, close } = createApp();
const server = app.listen(cfg.port, cfg.host, () => {
  console.log(`Vesica is running at http://${cfg.host}:${cfg.port}`);
  console.log(`Data directory: ${cfg.dataDir}`);
  if (cfg.host !== '127.0.0.1' && cfg.host !== 'localhost' && !cfg.cookieSecure) {
    console.warn('Warning: listening on a network interface without COOKIE_SECURE=1. Put Vesica behind HTTPS before exposing it (see docs/DEPLOY.md).');
  }
});
const stop = () => { server.close(); close(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

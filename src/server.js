import { app } from './app.js';
import { readConfig } from './config/env.js';
import { log } from './logger.js';

function start() {
  let config;
  try {
    config = readConfig(process.env);
  } catch {
    log.error('server.config_failed', { code: 'INVALID_PORT' });
    process.exitCode = 1;
    return;
  }

  const port = config.PORT;
  app.listen(port, err => {
    if (err) {
      const code = err.code === 'EADDRINUSE' ? 'PORT_IN_USE' : 'LISTEN_FAILED';
      log.error('server.listen_failed', { port, code });
      process.exitCode = 1;
      return;
    }
    log.info('server.listening', { port });
  });
}

start();

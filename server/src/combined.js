// Supervise two independent processes on a single Render web instance.
import { fork } from 'node:child_process';
import { log } from './logger.js';

const children = new Set();
let stopping = false;
function shutdown(exitCode) {
  if (stopping) return;
  stopping = true;
  process.exitCode = exitCode;
  for (const child of children) child.kill('SIGTERM');
  setTimeout(() => {
    for (const child of children) child.kill('SIGKILL');
  }, 12000).unref();
}
for (const name of ['server', 'worker']) {
  const child = fork(new URL('./' + name + '.js', import.meta.url));
  children.add(child);
  child.on('error', () => shutdown(1));
  child.once('exit', () => {
    children.delete(child);
    if (!stopping) {
      log.error('service.child_exit', { role: name });
      shutdown(1);
    }
  });
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

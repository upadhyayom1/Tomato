// Only pass stable event names and codes here. Never serialize a request or exception.
function write(level, event, { code, requestId, status, method, port } = {}) {
  const line = JSON.stringify({
    time: new Date().toISOString(), level, event, code,
    request_id: requestId, status, method, port,
  });
  if (level === 'info') console.log(line);
  else console.error(line);
}

export const log = {
  info: (event, fields) => write('info', event, fields),
  error: (event, fields) => write('error', event, fields),
  requestError(res, status, code) {
    write(status < 500 ? 'warn' : 'error', 'http.request_failed', {
      requestId: res.locals.requestId, method: res.req.method, status, code,
    });
  },
};

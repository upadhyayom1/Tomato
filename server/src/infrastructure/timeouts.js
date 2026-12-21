export async function withTimeout(promise, timeoutMs, code = 'TIMEOUT') {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(code);
      err.code = code;
      reject(err);
    }, timeoutMs);
    timer.unref?.();
  });

  // Prevent late unhandled rejections when the timeout wins the race.
  promise.catch(() => {});

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    clearTimeout(timer);
  }
}

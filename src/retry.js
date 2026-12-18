export async function delay(ms, signal) {
  signal?.throwIfAborted();
  await new Promise((resolve, reject) => {
    const cleanup = () => signal?.removeEventListener("abort", abort);
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      cleanup();
      reject(signal.reason || Error("Stopped"));
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}
export async function retry(
  operation,
  {
    retries = 2,
    signal,
    shouldRetry = () => true,
    onRetry = async () => {},
    wait = delay,
    baseDelay = 500,
    maxDelay = 60000,
  } = {},
) {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try {
      return await operation(attempt);
    } catch (error) {
      if (signal?.aborted || attempt >= retries || !shouldRetry(error))
        throw error;
      await onRetry(error, attempt + 1);
      await wait(
        error.retryAfterMs ??
          Math.min(
            maxDelay,
            (error.status === 429 ? Math.max(baseDelay, 10000) : baseDelay) *
              2 ** attempt,
          ),
        signal,
      );
    }
  }
}

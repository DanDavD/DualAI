/**
 * Tracks in-flight final quota flushes (fire-and-forget deductions on socket close)
 * so graceful shutdown can await them before process exit.
 */
const pendingFlushes = new Set<Promise<unknown>>()

export function trackQuotaFlush<T>(promise: Promise<T>): Promise<T> {
  pendingFlushes.add(promise)
  const done = (): void => {
    pendingFlushes.delete(promise)
  }
  promise.then(done, done)
  return promise
}

export async function awaitPendingQuotaFlushes(timeoutMs: number): Promise<void> {
  if (pendingFlushes.size === 0) return
  await Promise.race([
    Promise.allSettled(Array.from(pendingFlushes)),
    new Promise<void>((resolve) => setTimeout(resolve, timeoutMs).unref?.())
  ])
}

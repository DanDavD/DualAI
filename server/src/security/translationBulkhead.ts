/**
 * DUALAI ZERO-TRUST CLOUD GATEWAY - Outbound Translation Bulkhead & Semaphore
 * Enforces two-tier concurrency isolation for /v1/translate:
 * 1. Per-User Bulkhead (default 4 concurrent in-flight translations per user):
 *    prevents one rapid/stalled user from starving other live interpreters.
 * 2. Global Outbound Cap (default 56 concurrent in-flight translations):
 *    protects OpenRouter & Gemini upstream API key concurrency limits.
 *
 * Zero-Latency Guarantee: when below caps, acquire() completes synchronously in O(1) (+0ms).
 */

export class BulkheadRejectedError extends Error {
  public readonly scope: 'user' | 'global'
  public readonly retryAfterSec: number

  constructor(scope: 'user' | 'global', message: string, retryAfterSec: number = 1) {
    super(message)
    this.name = 'BulkheadRejectedError'
    this.scope = scope
    this.retryAfterSec = retryAfterSec
  }
}

export interface TranslationBulkheadOptions {
  maxPerUser?: number
  maxGlobal?: number
  maxQueueSize?: number
  maxWaitMs?: number
}

interface QueuedWaiter {
  userId: string
  resolve: (release: () => void) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
  signal?: AbortSignal
  onAbort?: () => void
}

export interface BulkheadSnapshot {
  globalInFlight: number
  maxGlobal: number
  queuedCount: number
  activeUsers: number
}

export class TranslationBulkhead {
  private readonly maxPerUser: number
  private readonly maxGlobal: number
  private readonly maxQueueSize: number
  private readonly maxWaitMs: number
  private globalInFlight: number = 0
  private readonly userInFlight: Map<string, number> = new Map()
  private readonly queue: QueuedWaiter[] = []

  constructor(options?: TranslationBulkheadOptions) {
    this.maxPerUser = Math.max(1, options?.maxPerUser ?? 4)
    this.maxGlobal = Math.max(4, options?.maxGlobal ?? 80)
    this.maxQueueSize = Math.max(8, options?.maxQueueSize ?? 160)
    this.maxWaitMs = Math.max(100, options?.maxWaitMs ?? 1800)
  }

  public getSnapshot(): BulkheadSnapshot {
    return {
      globalInFlight: this.globalInFlight,
      maxGlobal: this.maxGlobal,
      queuedCount: this.queue.length,
      activeUsers: this.userInFlight.size
    }
  }

  public isGlobalSaturated(): boolean {
    return this.globalInFlight >= this.maxGlobal
  }

  public isUserSaturated(userId: string): boolean {
    return (this.userInFlight.get(userId) ?? 0) >= this.maxPerUser
  }

  public tryAcquireImmediate(userId: string): (() => void) | null {
    if (!this.canAcquireNow(userId)) return null
    return this.takeSlot(userId)
  }

  private canAcquireNow(userId: string): boolean {
    if (this.globalInFlight >= this.maxGlobal) return false
    const currentUser = this.userInFlight.get(userId) ?? 0
    return currentUser < this.maxPerUser
  }

  private createReleaseFn(userId: string): () => void {
    let released = false
    return () => {
      if (released) return
      released = true
      this.globalInFlight = Math.max(0, this.globalInFlight - 1)
      const currentUser = this.userInFlight.get(userId) ?? 0
      if (currentUser <= 1) {
        this.userInFlight.delete(userId)
      } else {
        this.userInFlight.set(userId, currentUser - 1)
      }
      this.drainQueue()
    }
  }

  private takeSlot(userId: string): () => void {
    this.globalInFlight += 1
    this.userInFlight.set(userId, (this.userInFlight.get(userId) ?? 0) + 1)
    return this.createReleaseFn(userId)
  }

  private drainQueue(): void {
    if (this.queue.length === 0) return
    for (let i = 0; i < this.queue.length; ) {
      const waiter = this.queue[i]
      if (this.canAcquireNow(waiter.userId)) {
        this.queue.splice(i, 1)
        clearTimeout(waiter.timer)
        if (waiter.signal && waiter.onAbort) {
          waiter.signal.removeEventListener('abort', waiter.onAbort)
        }
        waiter.resolve(this.takeSlot(waiter.userId))
        if (this.globalInFlight >= this.maxGlobal) break
      } else {
        i += 1
      }
    }
  }

  public acquire(userId: string, signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      return Promise.reject(new Error('Translation request aborted before acquiring slot'))
    }

    // Fast path (+0ms): immediate O(1) slot acquisition when under per-user & global caps
    if (this.canAcquireNow(userId)) {
      return Promise.resolve(this.takeSlot(userId))
    }

    if (this.queue.length >= this.maxQueueSize) {
      const scope: 'user' | 'global' =
        (this.userInFlight.get(userId) ?? 0) >= this.maxPerUser ? 'user' : 'global'
      return Promise.reject(
        new BulkheadRejectedError(
          scope,
          scope === 'user'
            ? 'Too many simultaneous translation requests for this session. Please retry shortly.'
            : 'Translation gateway is temporarily at peak capacity. Please retry shortly.',
          1
        )
      )
    }

    return new Promise<() => void>((resolve, reject) => {
      const waiter: QueuedWaiter = {
        userId,
        resolve,
        reject,
        signal,
        timer: setTimeout(() => {
          const idx = this.queue.indexOf(waiter)
          if (idx !== -1) {
            this.queue.splice(idx, 1)
          }
          if (waiter.signal && waiter.onAbort) {
            waiter.signal.removeEventListener('abort', waiter.onAbort)
          }
          const scope: 'user' | 'global' =
            (this.userInFlight.get(userId) ?? 0) >= this.maxPerUser ? 'user' : 'global'
          reject(
            new BulkheadRejectedError(
              scope,
              scope === 'user'
                ? 'Per-user translation concurrency limit reached.'
                : 'Global translation concurrency queue timed out.',
              1
            )
          )
        }, this.maxWaitMs)
      }

      if (signal) {
        waiter.onAbort = () => {
          const idx = this.queue.indexOf(waiter)
          if (idx !== -1) {
            this.queue.splice(idx, 1)
          }
          clearTimeout(waiter.timer)
          reject(new Error('Translation request aborted while queued'))
        }
        signal.addEventListener('abort', waiter.onAbort, { once: true })
      }

      this.queue.push(waiter)
    })
  }
}

export interface DualBulkheadSnapshot {
  globalInFlight: number
  queuedCount: number
  activeUsers: number
  openRouterInFlight: number
  geminiInFlight: number
  openRouterQueued: number
  geminiQueued: number
}

/**
 * Provider-isolated translation bulkhead for 100+ simultaneous users:
 * - `userAdmission`: enforces per-user fairness (maxPerUser=4) across the whole translation pipeline.
 * - `openRouter`: dedicated outbound pool (maxGlobal=80) so OpenRouter slowdowns never starve Gemini.
 * - `gemini`: dedicated outbound pool (maxGlobal=80) for hedged & fallback translations.
 */
export class DualTranslationBulkhead {
  public readonly userAdmission: TranslationBulkhead
  public readonly openRouter: TranslationBulkhead
  public readonly gemini: TranslationBulkhead

  constructor(options?: {
    maxPerUser?: number
    maxOpenRouterGlobal?: number
    maxGeminiGlobal?: number
    maxQueueSize?: number
    maxWaitMs?: number
  }) {
    const maxPerUser = Math.max(1, options?.maxPerUser ?? 4)
    const maxOr = Math.max(8, options?.maxOpenRouterGlobal ?? 80)
    const maxGem = Math.max(8, options?.maxGeminiGlobal ?? 80)
    const maxQueue = Math.max(16, options?.maxQueueSize ?? 160)
    const maxWaitMs = Math.max(100, options?.maxWaitMs ?? 1800)

    this.userAdmission = new TranslationBulkhead({
      maxPerUser,
      maxGlobal: maxOr + maxGem,
      maxQueueSize: maxQueue * 2,
      maxWaitMs
    })
    this.openRouter = new TranslationBulkhead({
      maxPerUser: maxPerUser + 2,
      maxGlobal: maxOr,
      maxQueueSize: maxQueue,
      maxWaitMs: Math.min(1200, maxWaitMs)
    })
    this.gemini = new TranslationBulkhead({
      maxPerUser: maxPerUser + 2,
      maxGlobal: maxGem,
      maxQueueSize: maxQueue,
      maxWaitMs
    })
  }

  public getSnapshot(): DualBulkheadSnapshot {
    const admission = this.userAdmission.getSnapshot()
    const orSnap = this.openRouter.getSnapshot()
    const gemSnap = this.gemini.getSnapshot()
    return {
      globalInFlight: admission.globalInFlight,
      queuedCount: admission.queuedCount + orSnap.queuedCount + gemSnap.queuedCount,
      activeUsers: admission.activeUsers,
      openRouterInFlight: orSnap.globalInFlight,
      geminiInFlight: gemSnap.globalInFlight,
      openRouterQueued: orSnap.queuedCount,
      geminiQueued: gemSnap.queuedCount
    }
  }
}

/**
 * AggroChess 4.6.1 (GPL-3.0) in a Web Worker.
 *
 * Unlike Stockfish this build is not UCI: it is a plain WASM module whose
 * exports are called from JS (see public/engines/aggro-worker.js). Every
 * search has a wall-clock budget instead of a depth, and the engine reports
 * its own `sacrifice` flag, which is what the review pass keys off.
 *
 * Used as a *candidate generator* only: AggroChess says "here is a brutal
 * move", Stockfish still decides what it is worth.
 */
const WORKER_URL = '/engines/aggro-worker.js'

/** One-time load of the 2 MB module; the first call also pays for this. */
const READY_TIMEOUT_MS = 20_000
/** Grace on top of the search budget before a call is abandoned. */
const SEARCH_PAD_MS = 6_000

export type AggroMove = {
  uci: string
  san: string
  /** Engine score as text, engine point of view (e.g. "-0.85"). */
  score: string
  depth: number
  /** AggroChess's own flag: this move gives up material on purpose. */
  sacrifice: boolean
  swindle: boolean
  /**
   * Static exchange score in centipawns, from the engine's `move_see`. Negative
   * means the move hands over material. Needed because `sacrifice` is only set
   * for moves its sacrifice bonus produced, not for every material-losing move.
   */
  see: number
}

type Pending = {
  resolve: (value: AggroMove | null) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

let worker: Worker | null = null
let readyPromise: Promise<void> | null = null
let seq = 0
let degraded = false
const pending = new Map<number, Pending>()

function failAll(message: string) {
  for (const [, entry] of pending) {
    clearTimeout(entry.timer)
    entry.resolve(null)
  }
  pending.clear()
  if (message) degrade(message)
}

function degrade(message: string) {
  degraded = true
  worker?.terminate()
  worker = null
  readyPromise = null
  if (import.meta.env.DEV) console.warn('[aggro] disabled:', message)
}

function handleMessage(event: MessageEvent) {
  const data = event.data as
    | { type: 'ready' }
    | { type: 'think'; id?: number; none?: boolean } & Partial<AggroMove>
    | { type: 'error'; id?: number; message?: string }

  if (!data || typeof data !== 'object') return

  if (data.type === 'ready') return

  if (data.type === 'error') {
    // No id means the module failed to load at all.
    if (data.id == null) {
      degrade(data.message ?? 'AggroChess failed to load')
      return
    }
    const entry = pending.get(data.id)
    if (!entry) return
    pending.delete(data.id)
    clearTimeout(entry.timer)
    entry.resolve(null)
    return
  }

  if (data.type === 'think' && typeof data.id === 'number') {
    const entry = pending.get(data.id)
    if (!entry) return
    pending.delete(data.id)
    clearTimeout(entry.timer)
    if (data.none || !data.uci) {
      entry.resolve(null)
    } else {
      entry.resolve({
        uci: data.uci,
        san: data.san ?? '',
        score: data.score ?? '',
        depth: data.depth ?? 0,
        sacrifice: !!data.sacrifice,
        swindle: !!data.swindle,
        see: typeof data.see === 'number' ? data.see : 0,
      })
    }
  }
}

function ensureWorker(): Promise<void> | null {
  if (degraded) return null
  if (readyPromise) return readyPromise
  if (typeof Worker === 'undefined') {
    degrade('no Worker support')
    return null
  }
  readyPromise = new Promise<void>((resolve, reject) => {
    try {
      worker = new Worker(WORKER_URL)
    } catch (err) {
      reject(err instanceof Error ? err : new Error('aggro worker failed'))
      return
    }
    worker.onmessage = (event) => {
      const data = event.data as { type?: string }
      if (data?.type === 'ready') resolve()
      handleMessage(event)
    }
    worker.onerror = (event) => {
      reject(new Error(event.message || 'AggroChess worker error'))
    }
    setTimeout(() => {
      if (degraded) return
      reject(new Error('AggroChess load timed out'))
    }, READY_TIMEOUT_MS)
  }).catch((err: Error) => {
    degrade(err.message)
    throw err
  })
  return readyPromise
}

/**
 * AggroChess's preferred move in `fen`, or null when the engine is
 * unavailable / has nothing to say. Never throws: the review pass must not
 * depend on this engine.
 */
export async function aggroThink(fen: string, ms: number): Promise<AggroMove | null> {
  const ready = ensureWorker()
  if (!ready) return null
  try {
    await ready
  } catch {
    return null
  }
  const active = worker
  if (!active) return null

  const id = ++seq
  return new Promise<AggroMove | null>((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      resolve(null)
    }, ms + SEARCH_PAD_MS)
    pending.set(id, { resolve, reject: () => resolve(null), timer })
    try {
      active.postMessage({ type: 'think', id, fen, ms })
    } catch (err) {
      clearTimeout(timer)
      pending.delete(id)
      degrade(err instanceof Error ? err.message : 'postMessage failed')
      resolve(null)
    }
  })
}

export function aggroAvailable(): boolean {
  return !degraded
}

/** Drop the search history between reviews so nothing leaks across games. */
export function aggroReset(): void {
  if (!worker) return
  try {
    worker.postMessage({ type: 'clear' })
  } catch {
    // A missing worker is already reported by aggroThink.
  }
}

export function aggroTeardown(): void {
  failAll('')
  worker?.terminate()
  worker = null
  readyPromise = null
}

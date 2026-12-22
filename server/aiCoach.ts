import { streamText } from 'ai'

/**
 * Cheap DeepSeek Flash through the AI Gateway (`ai` SDK v7).
 *
 * The SDK sends reasoning as its own stream parts (`reasoning-delta`), never as
 * answer text, so thinking stays hidden from the player unless we forward it.
 *
 * Measured through the gateway on the real chat prompt:
 *   deepseek/deepseek-v4.1-flash, reasoning none     ~1.1 s  (leaks: the model
 *     writes its scratchpad into the answer channel - "No, wait, let me check
 *     the actual board..." reaches the player)
 *   deepseek/deepseek-v4.1-flash, reasoning minimal  ~3.6 s  (clean answer)
 *   deepseek/deepseek-v4.1-flash, reasoning low      ~3.6 s  (clean answer)
 *   anthropic/claude-haiku-4.5, reasoning none       ~1.5 s
 *
 * So the default is `minimal`: fast enough for the 42 s budget, and the model's
 * thinking lands in the hidden reasoning channel instead of the answer. Override
 * with AI_COACH_REASONING (none / minimal / low / medium / high /
 * provider-default) or AI_COACH_MODEL.
 */
export const EXPLAIN_MODEL =
  process.env.AI_COACH_MODEL ?? 'deepseek/deepseek-v4.1-flash'

export type CoachReasoning =
  | 'provider-default'
  | 'none'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'

const REASONING_LEVELS: readonly CoachReasoning[] = [
  'provider-default',
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
]

function parseReasoning(
  value: string | undefined,
  fallback: CoachReasoning,
): CoachReasoning {
  const level = value?.trim().toLowerCase() as CoachReasoning | undefined
  return level && REASONING_LEVELS.includes(level) ? level : fallback
}

/**
 * Default reasoning level. `minimal` keeps the scratchpad in the reasoning
 * channel (hidden); `none` pushes it into the answer text and leaks.
 */
export const COACH_REASONING: CoachReasoning = parseReasoning(
  process.env.AI_COACH_REASONING,
  'minimal',
)

/** Deeper level used when the player turns the coach's thinking on. */
export const COACH_THINKING_REASONING: CoachReasoning = parseReasoning(
  process.env.AI_COACH_THINKING,
  'low',
)

/**
 * Request-level thinking toggle. `undefined` keeps the env default, `true`
 * turns thinking up (still hidden in the UI unless the player expands it), and
 * `false` switches reasoning off completely for the fastest reply.
 */
export function resolveCoachReasoning(
  thinking: boolean | undefined,
): CoachReasoning {
  if (thinking === true) return COACH_THINKING_REASONING
  if (thinking === false) return 'none'
  return COACH_REASONING
}

/**
 * Enough for three sentences plus a short JSON wrapper. Deliberately small: if
 * reasoning is ever turned back on, a runaway think cannot silently spend 40 s
 * of the function's life before writing anything.
 */
const COACH_MAX_TOKENS = 900

function deltaText(part: { text?: unknown; delta?: unknown }): string {
  if (typeof part.text === 'string') return part.text
  if (typeof part.delta === 'string') return part.delta
  return ''
}

/**
 * At `reasoning: 'none'` the cheap model writes its scratchpad into the answer
 * channel ("No, wait, let me check the actual board. The knight on f6 attacks
 * ... No, g4 is not a knight move from f6."). These openers are the model
 * talking to itself, not an answer, so they never reach the player.
 */
const DELIBERATION_START =
  /^(we need|we must|we should|let'?s|let us|need (to )?check|need check|actually\b|wait\b|hmm\b|okay,? so\b|i need|i should|reconstruct|check\b|so the answer|first,? (we|i)\b)/i

/** Self-talk that can appear mid-sentence, not just at the start. */
const DELIBERATION_ANYWHERE =
  /\b(actually,?\s|need check|let'?s reconstruct|let us reconstruct|reconstruct (exact|the)|let me (check|look|see|verify|re-?read|recount)|let'?s (check|look|see|verify)|i (need to|should|must) (check|verify|re-?read)|wait,? (no|the|let|what|a moment)|no,? (wait|check)|check the (actual|real) board|hold on|hmm)\b/i

function isDeliberation(sentence: string): boolean {
  const text = sentence.trim()
  if (!text) return true
  return DELIBERATION_START.test(text) || DELIBERATION_ANYWHERE.test(text)
}

/**
 * Whole-answer scrub: drop every sentence that is self-talk, wherever it
 * landed. JSON replies are left alone so the object the client parses stays
 * intact.
 */
export function scrubDeliberation(text: string): string {
  if (text.trimStart().startsWith('{')) return text
  const sentences = text.split(/(?<=[.!?])\s+/)
  const kept = sentences.filter((s) => s.trim() && !isDeliberation(s))
  return kept.join(' ').trim()
}

/**
 * Emit whole sentences, dropping self-talk that leaks before the real answer.
 * Buffering one sentence keeps a leaked "Actually…" from flashing on screen.
 * JSON replies (the explain card) pass through untouched — filtering would
 * corrupt the object the client parses.
 */
export function createAnswerFilter(onDelta: (text: string) => void) {
  let buffer = ''
  let answer = ''
  let mode: 'unknown' | 'json' | 'text' = 'unknown'

  const emit = (sentence: string) => {
    const text = sentence.trim()
    if (!text) return
    // Self-talk can appear anywhere ("Actually f4 is not controlled… Need
    // check."), so drop those sentences wherever they land.
    if (isDeliberation(text)) return
    // Sentences are buffered and re-joined, so put the space back between them.
    const piece = answer && !/\s$/.test(answer) ? ` ${text}` : text
    answer += piece
    onDelta(piece)
  }

  const drain = (final: boolean) => {
    for (;;) {
      // A JSON reply must never be split on the periods inside its string.
      if (buffer.trimStart().startsWith('{')) {
        mode = 'json'
        answer += buffer
        onDelta(buffer)
        buffer = ''
        return
      }
      const match = /[.!?](?=\s|$)/.exec(buffer)
      if (!match) break
      const end = match.index + 1
      const sentence = buffer.slice(0, end)
      buffer = buffer.slice(end).replace(/^\s+/, '')
      emit(sentence)
    }
    if (final && buffer.trim()) {
      emit(buffer)
      buffer = ''
    }
  }

  return {
    push(text: string) {
      if (mode === 'unknown') {
        const head = (buffer + text).trimStart()
        if (!head) {
          buffer += text
          return
        }
        mode = head.startsWith('{') ? 'json' : 'text'
        if (mode === 'json') {
          // Flush anything buffered before the object so the JSON stays whole.
          const chunk = buffer + text
          buffer = ''
          answer += chunk
          onDelta(chunk)
          return
        }
      }
      if (mode === 'json') {
        answer += text
        onDelta(text)
        return
      }
      buffer += text
      drain(false)
    },
    end(): string {
      if (mode === 'json') return answer.trim()
      drain(true)
      return scrubDeliberation(answer.trim())
    },
  }
}

function stripAnsi(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) === 27) {
      const end = value.indexOf('m', i)
      i = end === -1 ? i : end
      continue
    }
    out += value[i]
  }
  return out.replace(/\s+/g, ' ').trim()
}

/** DeepSeek V4 thinks by default and can finish with reasoning and no answer. */
function coachError(error: unknown): Error {
  const raw = error instanceof Error ? error : new Error(String(error))
  const plain = stripAnsi(raw.message)
  if (
    raw.name === 'GatewayAuthenticationError' ||
    raw.name === 'GatewayError' ||
    /AI_GATEWAY_API_KEY|VERCEL_OIDC_TOKEN|Unauthenticated/i.test(plain)
  ) {
    return new Error(
      'AI Gateway is not authenticated. Locally, set AI_GATEWAY_API_KEY (Vercel project → AI Gateway → API keys). On Vercel, enable AI Gateway so the deployment uses VERCEL_OIDC_TOKEN.',
    )
  }
  return new Error(plain || 'Coach request failed')
}

/**
 * Total wall clock the coach may spend, retry included. Vercel kills the
 * function at maxDuration (60 s in vercel.json); a kill mid-stream reaches the
 * browser as a dropped connection (Safari: "Load failed"), so the engine must
 * always give up and answer first. Keep this well under the platform cap.
 */
const COACH_BUDGET_MS = 42_000
/** Do not start a second attempt with less than this much budget left. */
const COACH_RETRY_MIN_MS = 12_000

/**
 * Last-resort recovery: the sentence filter can drop every sentence of a real
 * answer ("Let's look at the queen…", "Actually…"), which used to surface as
 * "AI Gateway returned no text" for exactly the long questions players ask.
 * Keep the text, drop only the sentences that are unmistakably self-talk.
 */
function salvageAnswer(text: string): string {
  return scrubDeliberation(text) || text.trim()
}

/**
 * Unmistakable scratchpad markers. Two of these in one answer mean the model
 * thought out loud in the answer channel (the reasoning-off failure mode).
 */
const LEAK_MARKERS =
  /(no,?\s+(wait|check|let me)|wait,?\s+(no|the|let me|a moment)|let me (check|look|see|verify|re-?read)|check the (actual|real) board|i (need to|should) (check|verify)|stop and check)/gi

export function looksLikeLeak(text: string): boolean {
  const hits = text.match(LEAK_MARKERS)
  return (hits?.length ?? 0) >= 2
}

/** Options shared by every streamCoachAsk caller. */
export type CoachStreamOptions = {
  /** Reasoning effort for this call. Defaults to the env-level COACH_REASONING. */
  reasoning?: CoachReasoning
  /**
   * Reasoning text, kept in its own channel. Omit it to drop thinking entirely
   * (the model's scratchpad never becomes answer text).
   */
  onThinking?: (text: string) => void
}

/**
 * One model call. Returns the answer text only; reasoning parts only ever go
 * to `onThinking`, never into the answer.
 */
async function readCoachAnswer(
  prompt: string,
  signal: AbortSignal,
  onDelta: (text: string) => void,
  onThinking: ((text: string) => void) | undefined,
  reasoning: CoachReasoning,
  budgetMs: number,
): Promise<{ text: string; leaked: boolean }> {
  // Own controller so a budget timeout can be told apart from a client cancel.
  const attempt = new AbortController()
  let timedOut = false
  const onOuterAbort = () => attempt.abort()
  signal.addEventListener('abort', onOuterAbort, { once: true })
  const timer = setTimeout(() => {
    timedOut = true
    attempt.abort()
  }, Math.max(1_000, budgetMs))

  try {
    const result = streamText({
      model: EXPLAIN_MODEL,
      prompt,
      abortSignal: attempt.signal,
      maxOutputTokens: COACH_MAX_TOKENS,
      reasoning,
      // A gateway that never starts answering used to sit on the whole budget
      // and then get killed by maxDuration, which the browser sees as a dropped
      // connection. Fail fast instead, so the caller can retry inside budget.
      timeout: { firstChunkMs: 18_000 },
    })

    const filter = createAnswerFilter(onDelta)
    let rawText = ''
    for await (const part of result.stream) {
      if (part.type === 'error') throw part.error
      // Reasoning lives in its own SDK channel. It can only reach the client
      // through onThinking, so it can never corrupt the answer text.
      if (part.type === 'reasoning-delta') {
        const thought = deltaText(part)
        if (thought && onThinking) onThinking(thought)
        continue
      }
      if (part.type !== 'text-delta') continue
      const text = deltaText(part)
      if (!text) continue
      rawText += text
      filter.push(text)
    }
    let assembled = filter.end()
    if (!assembled) {
      const full = (await result.text).trim()
      rawText = full || rawText
      if (full) {
        assembled = salvageAnswer(full)
        // Nothing has been streamed yet, so emitting the salvaged text here
        // cannot duplicate anything the player already saw.
        if (assembled) onDelta(assembled)
      }
    }
    return { text: assembled, leaked: looksLikeLeak(rawText) }
  } catch (error) {
    if (timedOut) {
      throw new Error(
        'The coach ran out of time on that answer. Ask again, or split it into a smaller question.',
      )
    }
    throw error
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onOuterAbort)
  }
}

export function streamCoachAsk(
  prompt: string,
  onDelta: (text: string) => void,
  onDone: (fullText: string) => void,
  onError: (err: Error) => void,
  options: CoachStreamOptions = {},
): { cancel: () => void; done: Promise<void> } {
  const controller = new AbortController()
  const reasoning = options.reasoning ?? COACH_REASONING

  const done = (async () => {
    const started = Date.now()
    const left = () => COACH_BUDGET_MS - (Date.now() - started)
    let streamed = false
    const emit = (text: string) => {
      streamed = true
      onDelta(text)
    }
    const ask = (promptText: string, onDelta: (text: string) => void = emit) =>
      readCoachAnswer(
        promptText,
        controller.signal,
        onDelta,
        options.onThinking,
        reasoning,
        left(),
      )
    try {
      let result = await ask(prompt)
      let text = result.text
      // Thinking off is the fast path, and the one where the model sometimes
      // narrates its board check in the answer text. Repair once with thinking
      // back on: the retry is not streamed, so `done` replaces the bubble.
      if (result.leaked && reasoning === 'none' && left() > COACH_RETRY_MIN_MS) {
        try {
          const repaired = await ask(prompt, () => {})
          if (repaired.text && !repaired.leaked) {
            text = repaired.text
            result = repaired
          }
        } catch {
          // keep the scrubbed first answer
        }
      }
      // Thinking can still come back as reasoning with an empty answer.
      // One more try at the same level, never at 'none' (which leaks).
      // Only when there is budget left: a retry that overruns the platform cap
      // is what turns a slow answer into a dead connection.
      if (!text && !controller.signal.aborted && left() > COACH_RETRY_MIN_MS) {
        text = (
          await ask(
            `${prompt}\n\nThe last reply had no answer text. Reply again with the answer in the normal message.`,
          )
        ).text
      }
      if (!text) throw new Error('AI Gateway returned no text')
      console.warn(`[coach] ok in ${Date.now() - started}ms`)
      onDone(text)
    } catch (error) {
      // A stall or a dropped upstream stream before any text is worth one retry,
      // as long as the platform cap still has room.
      if (
        !streamed &&
        !controller.signal.aborted &&
        left() > COACH_RETRY_MIN_MS
      ) {
        try {
          const retried = (await ask(prompt)).text
          if (retried) {
            console.warn(`[coach] ok after retry in ${Date.now() - started}ms`)
            onDone(retried)
            return
          }
        } catch {
          // fall through to the original error
        }
      }
      console.warn(`[coach] failed after ${Date.now() - started}ms:`, String(error))
      if (controller.signal.aborted) return
      onError(coachError(error))
    }
  })()

  return {
    cancel: () => controller.abort(),
    done,
  }
}

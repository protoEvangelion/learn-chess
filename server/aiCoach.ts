import { streamText } from 'ai'

/**
 * Fast, non-reasoning model for Stockfish-grounded coaching.
 *
 * Measured through the gateway on the real chat prompt (same question, 600
 * output tokens):
 *   deepseek/deepseek-v4.1-flash        ~38 s, and with a small token budget it
 *                                       spends every token reasoning and returns
 *                                       no answer at all
 *   deepseek/deepseek-v4.1-flash-fast   5.9 s, still 464 reasoning tokens
 *   openai/gpt-4.1-mini-fast            3.4 s, no reasoning tokens
 *   anthropic/claude-haiku-4.5          2.8 s, no reasoning tokens
 *
 * A reasoning model behind a 60 s serverless cap is the whole problem: thinking
 * time is not ours to budget. Default to a model that answers immediately and
 * keep the reasoning budget at none. Override with AI_COACH_MODEL.
 */
export const EXPLAIN_MODEL =
  process.env.AI_COACH_MODEL ?? 'anthropic/claude-haiku-4.5'

/** Reasoning tokens count against maxOutputTokens and against the wall clock. */
export const COACH_REASONING = 'none' as const

/**
 * Enough for three sentences plus a short JSON wrapper. Deliberately small: a
 * provider that starts thinking cannot silently spend 40 s of the function's
 * life before writing anything.
 */
const COACH_MAX_TOKENS = 900

function deltaText(part: { text?: unknown; delta?: unknown }): string {
  if (typeof part.text === 'string') return part.text
  if (typeof part.delta === 'string') return part.delta
  return ''
}

/**
 * Some providers stream their thinking as ordinary text. These openers are
 * the model talking to itself, not an answer, so they never reach the player.
 */
const DELIBERATION_START =
  /^(we need|we must|we should|let'?s|let us|need (to )?check|need check|actually\b|wait\b|hmm\b|okay,? so\b|i need|i should|reconstruct|check\b|so the answer|first,? (we|i)\b)/i

/** Self-talk that can appear mid-sentence, not just at the start. */
const DELIBERATION_ANYWHERE =
  /\b(actually|need check|let'?s reconstruct|let us reconstruct|reconstruct exact|wait,? (no|the)|hmm)\b/i

function isDeliberation(sentence: string): boolean {
  const text = sentence.trim()
  if (!text) return true
  return DELIBERATION_START.test(text) || DELIBERATION_ANYWHERE.test(text)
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
    answer += sentence
    onDelta(sentence)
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
      return answer.trim()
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
  const sentences = text.split(/(?<=[.!?])\s+/)
  const kept = sentences.filter((s) => s.trim() && !DELIBERATION_START.test(s.trim()))
  const salvaged = kept.join(' ').trim()
  return salvaged || text.trim()
}

/**
 * One model call at low thinking. Returns the answer text only.
 * Reasoning tokens are not shown to the player.
 */
async function readCoachAnswer(
  prompt: string,
  signal: AbortSignal,
  onDelta: (text: string) => void,
  budgetMs: number,
): Promise<string> {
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
      reasoning: COACH_REASONING,
      // A gateway that never starts answering used to sit on the whole budget
      // and then get killed by maxDuration, which the browser sees as a dropped
      // connection. Fail fast instead, so the caller can retry inside budget.
      timeout: { firstChunkMs: 18_000 },
    })

    const filter = createAnswerFilter(onDelta)
    for await (const part of result.stream) {
      if (part.type === 'error') throw part.error
      // Reasoning parts are the model's private scratchpad — never forward them.
      if (part.type !== 'text-delta') continue
      const text = deltaText(part)
      if (!text) continue
      filter.push(text)
    }
    let assembled = filter.end()
    if (!assembled) {
      const full = (await result.text).trim()
      if (full) {
        assembled = salvageAnswer(full)
        // Nothing has been streamed yet, so emitting the salvaged text here
        // cannot duplicate anything the player already saw.
        if (assembled) onDelta(assembled)
      }
    }
    return assembled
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
): { cancel: () => void; done: Promise<void> } {
  const controller = new AbortController()

  const done = (async () => {
    const started = Date.now()
    const left = () => COACH_BUDGET_MS - (Date.now() - started)
    let streamed = false
    const emit = (text: string) => {
      streamed = true
      onDelta(text)
    }
    const ask = (promptText: string) =>
      readCoachAnswer(promptText, controller.signal, emit, left())
    try {
      let text = await ask(prompt)
      // Low thinking can still come back as reasoning with an empty answer.
      // One more try, still at low — never drop back to reasoning: 'none'.
      // Only when there is budget left: a retry that overruns the platform cap
      // is what turns a slow answer into a dead connection.
      if (!text && !controller.signal.aborted && left() > COACH_RETRY_MIN_MS) {
        text = await ask(
          `${prompt}\n\nThe last reply had no answer text. Reply again with the answer in the normal message.`,
        )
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
          const retried = await ask(prompt)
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

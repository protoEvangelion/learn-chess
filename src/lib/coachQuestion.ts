import { Chess } from 'chess.js'

/**
 * Coach questions arrive in whatever notation the player uses: "bxe5" for a
 * bishop capture, "0-0", "nf3". SAN is case sensitive about the piece letter,
 * so the model reads "bxe5" as the b-pawn and lectures instead of answering.
 *
 * Rewrite only tokens that match a legal move in one of `fens`, case
 * insensitively, to that move's exact SAN. Pass every position of the reviewed
 * game: the player asks "why bxe5 at move 5" while the board shows move 40, and
 * the current position knows nothing about it. Everything else is left alone,
 * so a sentence about squares or plans is never rewritten.
 */
const MOVE_LIKE =
  /(?<![\w.])(0-0-0|0-0|o-o-o|o-o|[kqrbn]?[a-h]?[1-8]?x?[a-h][1-8](?:=[kqrbn])?)[+#!?]?/gi

/** Chess.js prints castling as O-O, players type 0-0 and o-o. */
function key(value: string): string {
  return value.toLowerCase().replace(/0/g, 'o')
}

export function normalizeMoveNotation(
  question: string,
  fens: string | readonly string[],
): string {
  if (!question.trim()) return question
  const list = typeof fens === 'string' ? [fens] : fens
  const canonical = new Map<string, string>()
  for (const fen of list) {
    try {
      for (const san of new Chess(fen).moves()) {
        const k = key(san)
        if (!canonical.has(k)) canonical.set(k, san)
      }
    } catch {
      // A FEN we cannot parse simply contributes nothing.
    }
  }
  if (canonical.size === 0) return question
  return question.replace(MOVE_LIKE, (token) => {
    // The match can include a trailing "?" or "+" from the sentence.
    const suffix = /[+#!?]$/.test(token) ? token.slice(-1) : ''
    const core = suffix ? token.slice(0, -1) : token
    const hit = canonical.get(key(core))
    return hit ? `${hit}${suffix === '+' ? '' : suffix}` : token
  })
}

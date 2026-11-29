import { Chess } from 'chess.js'
import { aggroAvailable, aggroThink } from '@/lib/aggroEngine'
import { stockfishOpponent } from '@/lib/stockfishOpponent'
import type { ReviewPly } from '@/lib/gameReview'

/**
 * AggroChess is a *candidate generator*: it names a sacrificial move, and
 * Stockfish answers the only question we actually show the player, "what is
 * this worth?". Nothing here is cached or stored — the pass is cheap enough
 * to redo every review.
 */
export const AGGRO_SETTINGS = {
  /** Wall-clock budget for AggroChess (it searches on time, not depth). */
  ms: 250,
  /** Stockfish depth used to price the suggested move. */
  depth: 12,
  /** Upper bound on plies we ask about, so a long game cannot stall review. */
  maxPlies: 48,
  /**
   * A move is a sacrifice when this much material is really given up once the
   * expected reply is played. Measured: AggroChess's own flag fires on ~8% of
   * plies in its own games and almost never in a club game, which made the
   * feature invisible, and `move_see` reads a bishop-for-pawn sac as -10.
   */
  sacrificeCp: 150,
  /**
   * Only show a sacrifice Stockfish still considers playable. Some flagged
   * moves are bluffs worth -8, and an icon on those teaches nothing.
   */
  showCp: -250,
} as const

export type AggroSuggestion = {
  /** The move AggroChess would have played. */
  san: string
  uci: string
  /** AggroChess's own score, its point of view. */
  score: string
  /** Depth AggroChess reached. */
  depth: number
  /** Static exchange score of the move: negative means material given up. */
  see: number
  /** Material given up once Stockfish's expected reply is played, in cp. */
  materialLoss: number
  /** Stockfish's price for the move, from the side that plays it. */
  evalLabel: string | null
  /** Centipawns, side of the mover. Positive is good for them. */
  cp: number | null
  /** Mate in N for the mover when Stockfish sees one. */
  mate: number | null
  /** The human played this exact move. */
  played: boolean
  /** A sacrifice the human did not play. */
  missed: boolean
}

function sanKey(san: string): string {
  return san.replace(/[+#!?]+$/, '')
}

const PIECE_CP: Record<string, number> = {
  p: 100,
  n: 320,
  b: 330,
  r: 500,
  q: 900,
  k: 0,
}

/** Material on the board for one side, in centipawns (from the FEN board). */
function materialCp(fen: string, color: 'white' | 'black'): number {
  const board = fen.trim().split(/\s+/)[0] ?? ''
  let total = 0
  for (const ch of board) {
    if (!/[a-zA-Z]/.test(ch)) continue
    const isWhite = ch === ch.toUpperCase()
    if ((color === 'white') !== isWhite) continue
    total += PIECE_CP[ch.toLowerCase()] ?? 0
  }
  return total
}

function playUci(fen: string, uci: string): string | null {
  try {
    const chess = new Chess(fen)
    const moved = chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci[4] || undefined,
    })
    return moved ? chess.fen() : null
  } catch {
    return null
  }
}

function sideLabel(
  color: 'white' | 'black',
  whiteCp: number | null,
  whiteMate: number | null,
): { cp: number | null; mate: number | null; evalLabel: string | null } {
  const flip = color === 'white' ? 1 : -1
  const cp = whiteCp == null ? null : whiteCp * flip
  const mate = whiteMate == null ? null : whiteMate * flip
  if (mate != null) {
    const text = `M${Math.abs(mate)}`
    return { cp: null, mate, evalLabel: mate > 0 ? text : `-${text}` }
  }
  if (cp == null) return { cp: null, mate: null, evalLabel: null }
  const pawns = cp / 100
  const text = Math.abs(pawns).toFixed(2)
  const sign = pawns > 0 ? '+' : pawns < 0 ? '-' : ''
  return { cp, mate: null, evalLabel: sign ? `${sign}${text}` : text }
}

async function priceInStockfish(
  fen: string,
  uci: string,
  color: 'white' | 'black',
  signal?: AbortSignal,
): Promise<{
  cp: number | null
  mate: number | null
  evalLabel: string | null
  /** Material the mover is down once Stockfish's own reply is played. */
  materialLoss: number
}> {
  const after = playUci(fen, uci)
  if (!after) {
    return { cp: null, mate: null, evalLabel: null, materialLoss: 0 }
  }
  try {
    const { lines } = await stockfishOpponent.getBestMove(after, signal, {
      depth: AGGRO_SETTINGS.depth,
      multiPv: 1,
    })
    const line = lines[0]
    if (!line) {
      return { cp: null, mate: null, evalLabel: null, materialLoss: 0 }
    }
    const labelled = sideLabel(color, line.whiteCp, line.whiteMate)
    // Play the reply Stockfish expects and compare material. A real sacrifice
    // is material actually handed over, not a slow plan nobody accepts.
    const reply = playUci(after, line.uci)
    const loss = reply
      ? materialCp(fen, color) - materialCp(reply, color)
      : 0
    return { ...labelled, materialLoss: loss }
  } catch {
    return { cp: null, mate: null, evalLabel: null, materialLoss: 0 }
  }
}

/**
 * Attach one sacrifice suggestion per player ply, priced by Stockfish.
 * Opponent plies are left alone: the review is about the human's chances.
 */
export async function attachAggroMoves(
  plies: ReviewPly[],
  signal?: AbortSignal,
  onProgress?: (done: number, total: number) => void,
): Promise<ReviewPly[]> {
  const out = plies.slice()
  const candidates = out
    .map((ply, index) => ({ ply, index }))
    .filter(({ ply }) => ply.by === 'player')
    .slice(0, AGGRO_SETTINGS.maxPlies)

  let done = 0
  for (const { ply, index } of candidates) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    if (!aggroAvailable()) break
    done += 1
    onProgress?.(done, candidates.length)

    const move = await aggroThink(ply.fen, AGGRO_SETTINGS.ms)
    if (!move) continue
    const played = sanKey(move.san) === sanKey(ply.san)

    const priced = await priceInStockfish(ply.fen, move.uci, ply.color, signal)
    // A move counts as a sacrifice when the engine's own flag says so, or when
    // material is really given up once the reply is played. The flag alone is
    // too rare to rely on: it only marks moves its sacrifice bonus produced.
    const sacrifice =
      move.sacrifice ||
      priced.materialLoss >= AGGRO_SETTINGS.sacrificeCp
    if (!sacrifice) continue

    const playable =
      priced.mate != null
        ? priced.mate > 0
        : priced.cp == null || priced.cp >= AGGRO_SETTINGS.showCp
    if (!playable) continue
    const suggestion: AggroSuggestion = {
      san: move.san || move.uci,
      uci: move.uci,
      score: move.score,
      depth: move.depth,
      see: move.see,
      materialLoss: priced.materialLoss,
      evalLabel: priced.evalLabel,
      cp: priced.cp,
      mate: priced.mate,
      played,
      missed: !played,
    }
    out[index] = { ...ply, aggro: suggestion }
  }
  return out
}

/** True when the sacrifice is sound enough to call out as "brilliant". */
export function isCallableSacrifice(aggro: AggroSuggestion): boolean {
  if (!aggro.missed) return false
  if (aggro.mate != null) return aggro.mate > 0
  return aggro.cp != null && aggro.cp >= -100
}

/** Hover text for the AggroChess icon in the move list and the explorer row. */
export function aggroTooltip(
  aggro: AggroSuggestion,
  bestSan?: string,
  bestEval?: string,
): string {
  const verdict = aggro.evalLabel ? `Stockfish ${aggro.evalLabel}` : 'not scored'
  const given =
    aggro.materialLoss > 0
      ? `, ${(aggro.materialLoss / 100).toFixed(1)} pawns given up`
      : ''
  const best =
    bestSan && bestSan !== aggro.san
      ? ` Stockfish's own pick was ${bestSan}${bestEval ? ` (${bestEval})` : ''}.`
      : ''
  const priced = `${verdict} at depth ${AGGRO_SETTINGS.depth}, searching the position after the move.${best}`
  if (aggro.played) {
    return `AggroChess sacrifice, and you played it${given}. ${priced}`
  }
  return `AggroChess would have played ${aggro.san} here: a sacrifice${given}. ${priced}`
}

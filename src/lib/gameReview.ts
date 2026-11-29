import { Chess } from 'chess.js'
import type { Color } from '@logic/pieces'
import { isPawn } from '@logic/pieces/pawn'
import type { HistoryItem } from '@/state/game'
import { boardToFen, positionToSquare } from '@/lib/fenBridge'
import { mateLeadPawns } from '@/lib/evalGraphScale'
import { loadExplorerRatings, loadExplorerSpeeds } from '@/lib/explorerFilterPrefs'
import { fetchLichessExplorer } from '@/lib/lichessExplorer'
import type { AggroSuggestion } from '@/lib/aggroReview'
import {
  REVIEW_ANALYSIS,
  stockfishOpponent,
  type BestMoveResult,
} from '@/lib/stockfishOpponent'

/** Visual report classifications (v1 — no brilliant/critical/miss). */
export type MoveQualityTag =
  | 'best'
  | 'excellent'
  | 'okay'
  | 'inaccuracy'
  | 'mistake'
  | 'blunder'
  | 'theory'

/** Tags accepted by the coach /api/review payload. */
export type CoachMoveQualityTag =
  | 'best'
  | 'inaccuracy'
  | 'mistake'
  | 'blunder'

export const REPORT_TAG_ORDER: MoveQualityTag[] = [
  'best',
  'excellent',
  'okay',
  'inaccuracy',
  'mistake',
  'blunder',
  'theory',
]

export const TAG_LABEL: Record<MoveQualityTag, string> = {
  best: 'Best',
  excellent: 'Excellent',
  okay: 'Okay',
  inaccuracy: 'Inaccuracy',
  mistake: 'Mistake',
  blunder: 'Blunder',
  theory: 'Theory',
}

/**
 * Why a move got its tag, in pawns of centipawn loss. Shown as the legend
 * tooltip so the numbers on screen are never a mystery.
 */
export const TAG_RULE: Record<MoveQualityTag, string> = {
  theory:
    'Opening (first 8 plies): the engine top move, or at most 0.15 pawns worse.',
  best: 'The engine top move (or at most 0.05 pawns worse).',
  excellent: 'Lost at most 0.20 pawns against the engine top move.',
  okay: 'Lost 0.20 to 0.50 pawns against the engine top move.',
  inaccuracy: 'Lost 0.50 to 1.00 pawns against the engine top move.',
  mistake: 'Lost 1.00 to 2.00 pawns against the engine top move.',
  blunder: 'Lost 2.00 pawns or more, or missed a forced mate.',
}

/** Rough accuracy contribution per classified move (0–100). */
const TAG_ACCURACY: Record<MoveQualityTag, number> = {
  best: 100,
  excellent: 95,
  okay: 85,
  theory: 100,
  inaccuracy: 60,
  mistake: 35,
  blunder: 0,
}

/** Opening book length (plies) treated as theory when loss is tiny. */
const THEORY_PLY_CAP = 8
const THEORY_MAX_LOSS_CP = 15

/** Opener numbers for the move that was actually played. */
export type PlyExplorerStats = {
  /** Share of games in this position that played this move (0–1). */
  playRate: number
  /** Win rate for the side that played it (0–1). */
  winRate: number
  /** Games in the opener that played this move. */
  games: number
}

export type ReviewPly = {
  ply: number
  /** Full-move number (1 for both 1.e4 and 1…e5). */
  moveNo: number
  fen: string
  san: string
  by: 'player' | 'opponent'
  color: Color
  /** Opener popularity / win rate for this exact move. */
  stats?: PlyExplorerStats
  tag?: MoveQualityTag
  /** Centipawn loss for the side that moved (0 = best). */
  lossCp?: number
  /** Eval after the move, White-pov pawns (mates as a finite lead). */
  evalPawns?: number
  playedEval?: string
  bestSan?: string
  /** UCI of the engine's best move from this ply's position. */
  bestUci?: string
  bestEval?: string
  /** AggroChess sacrifice candidate for this position, priced by Stockfish. */
  aggro?: AggroSuggestion
}

export type ReviewOutcome = 'win' | 'loss' | 'draw'

export type SideCounts = Record<MoveQualityTag, number>

export type ReportSummary = {
  whiteAccuracy: number | null
  blackAccuracy: number | null
  whiteCounts: SideCounts
  blackCounts: SideCounts
  /** Eval after each ply, White-pov pawns, for the graph. */
  evalSeries: EvalSeriesPoint[]
}

/** One point per played move, White-pov pawns, plus what tagged it. */
export type EvalSeriesPoint = {
  ply: number
  pawns: number
  label?: string
  /** Quality tag of the move that produced this point. */
  tag?: MoveQualityTag
  san?: string
  moveNo?: number
  color?: Color
}

export type AnalysisReport = {
  plies: ReviewPly[]
  summary: ReportSummary
  whiteName: string | null
  blackName: string | null
  playerColor: Color
}

function emptyCounts(): SideCounts {
  return {
    best: 0,
    excellent: 0,
    okay: 0,
    inaccuracy: 0,
    mistake: 0,
    blunder: 0,
    theory: 0,
  }
}

function sideScore(line: BestMoveResult, side: Color): number | null {
  if (line.whiteMate != null) {
    const mate = side === 'white' ? line.whiteMate : -line.whiteMate
    return mate > 0 ? 10000 - mate : -10000 - mate
  }
  if (line.whiteCp == null) return null
  return side === 'white' ? line.whiteCp : -line.whiteCp
}

/**
 * Score for a position Stockfish will not search: checkmate, stalemate, or a
 * dead draw. Without this the last played move of every finished game kept no
 * eval and no tag (the engine only answers `bestmove (none)`), so the graph
 * stopped one move before the finish and the mating move went unrated.
 */
function terminalLine(fen: string, mover: Color): BestMoveResult | null {
  let chess: Chess
  try {
    chess = new Chess(fen)
  } catch {
    return null
  }
  if (!chess.isGameOver()) return null

  const base: BestMoveResult = {
    uci: '',
    from: '',
    to: '',
    evalLabel: '0.00',
    whiteCp: 0,
    whiteMate: null,
    depth: 0,
    line: '',
  }
  if (!chess.isCheckmate()) return base

  // Mate is already on the board: score it as delivered (mate in 0) for the
  // side that just moved. `#` is what the move list and graph show.
  return {
    ...base,
    whiteCp: null,
    whiteMate: mover === 'white' ? 1 : -1,
    evalLabel: '#',
  }
}

function evalToPawns(line: BestMoveResult | null): number | null {
  if (!line) return null
  if (line.whiteMate != null) {
    const lead = mateLeadPawns(line.whiteMate)
    return line.whiteMate > 0 ? lead : -lead
  }
  if (line.whiteCp == null) return null
  // Full pawn value. Chopping at ±5 made +5 and +10 draw on the same pixel.
  return line.whiteCp / 100
}

function tagFromLossCp(
  lossCp: number,
  missedMate: boolean,
  plyIndex: number,
): MoveQualityTag {
  if (missedMate) return 'blunder'
  if (lossCp >= 200) return 'blunder'
  if (lossCp >= 100) return 'mistake'
  if (lossCp >= 50) return 'inaccuracy'
  if (
    plyIndex < THEORY_PLY_CAP &&
    lossCp <= THEORY_MAX_LOSS_CP
  ) {
    return 'theory'
  }
  if (lossCp <= 5) return 'best'
  if (lossCp <= 20) return 'excellent'
  return 'okay'
}

export function toCoachTag(tag?: MoveQualityTag): CoachMoveQualityTag | undefined {
  if (!tag) return undefined
  if (tag === 'inaccuracy' || tag === 'mistake' || tag === 'blunder') return tag
  return 'best'
}

function playedUci(item: HistoryItem): string {
  const from = positionToSquare(item.from)
  const to = positionToSquare(item.to)
  const promo =
    isPawn(item.piece) && (item.to.y === 0 || item.to.y === 7) ? 'q' : ''
  return `${from}${to}${promo}`
}

function sanForMove(fen: string, item: HistoryItem): string {
  const from = positionToSquare(item.from)
  const to = positionToSquare(item.to)
  try {
    const chess = new Chess(fen)
    const played = chess.move({
      from,
      to,
      promotion: isPawn(item.piece) && (item.to.y === 0 || item.to.y === 7)
        ? 'q'
        : undefined,
    })
    return played?.san ?? `${from}→${to}`
  } catch {
    return `${from}→${to}`
  }
}

function sanForUci(fen: string, uci: string): string | undefined {
  if (uci.length < 4) return undefined
  try {
    const chess = new Chess(fen)
    const played = chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci[4],
    })
    return played?.san
  } catch {
    return undefined
  }
}

/** One row per played move: FEN before the move + SAN. */
export function buildPlyTimeline(
  history: HistoryItem[],
  playerColor: Color,
): ReviewPly[] {
  return history.map((item, i) => {
    const turn = item.piece.color
    const fen = boardToFen(item.board, turn, history.slice(0, i))
    return {
      ply: i + 1,
      moveNo: Math.floor(i / 2) + 1,
      fen,
      san: sanForMove(fen, item),
      by: turn === playerColor ? 'player' : 'opponent',
      color: turn,
    }
  })
}

/**
 * Opener popularity + win rate for every played move, using the same
 * rating/speed filters as the Explore tab. Missing positions stay undefined
 * (the move list shows a dash instead of inventing numbers).
 */
export async function attachExplorerStats(
  plies: ReviewPly[],
  signal?: AbortSignal,
): Promise<ReviewPly[]> {
  const ratings = loadExplorerRatings()
  const speeds = loadExplorerSpeeds()
  const out: ReviewPly[] = plies.slice()
  // The opener only knows book positions; stop asking once it is clearly
  // out of book (or offline) instead of firing a request per late ply.
  const MAX_PLIES = 40
  const MAX_MISSES = 6
  let misses = 0
  let next = 0

  const worker = async () => {
    while (next < Math.min(out.length, MAX_PLIES)) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      if (misses >= MAX_MISSES) return
      const index = next++
      const ply = out[index]
      try {
        const position = await fetchLichessExplorer(
          ply.fen,
          ratings,
          signal ?? new AbortController().signal,
          { speeds },
        )
        const move = position.moves.find((item) => item.san === ply.san)
        const parent = position.white + position.draws + position.black
        if (!move || parent <= 0) {
          misses += 1
          continue
        }
        const games = move.white + move.draws + move.black
        const wins = ply.color === 'white' ? move.white : move.black
        out[index] = {
          ...ply,
          stats: {
            playRate: games / parent,
            winRate: games > 0 ? wins / games : 0,
            games,
          },
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err
        misses += 1
      }
    }
  }

  await Promise.all([worker(), worker(), worker(), worker()])
  return out
}

async function evalFen(
  fen: string,
  signal?: AbortSignal,
): Promise<BestMoveResult | null> {
  try {
    const { lines } = await stockfishOpponent.getBestMove(fen, signal, {
      depth: REVIEW_ANALYSIS.depth,
      multiPv: REVIEW_ANALYSIS.multiPv,
    })
    return lines[0] ?? null
  } catch {
    return null
  }
}

export function buildReportSummary(plies: ReviewPly[]): ReportSummary {
  const whiteCounts = emptyCounts()
  const blackCounts = emptyCounts()
  const whiteScores: number[] = []
  const blackScores: number[] = []
  const evalSeries: EvalSeriesPoint[] = []

  for (const ply of plies) {
    if (ply.evalPawns != null) {
      evalSeries.push({
        ply: ply.ply,
        pawns: ply.evalPawns,
        label: ply.playedEval,
        tag: ply.tag,
        san: ply.san,
        moveNo: ply.moveNo,
        color: ply.color,
      })
    }
    if (!ply.tag) continue
    if (ply.color === 'white') {
      whiteCounts[ply.tag] += 1
      whiteScores.push(TAG_ACCURACY[ply.tag])
    } else {
      blackCounts[ply.tag] += 1
      blackScores.push(TAG_ACCURACY[ply.tag])
    }
  }

  const avg = (xs: number[]) =>
    xs.length === 0
      ? null
      : Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10

  return {
    whiteAccuracy: avg(whiteScores),
    blackAccuracy: avg(blackScores),
    whiteCounts,
    blackCounts,
    evalSeries,
  }
}

/**
 * Stockfish-tag every ply (both colors) for the visual analysis report.
 */
export async function analyzeGamePlies(
  plies: ReviewPly[],
  history: HistoryItem[],
  finalFen: string,
  onProgress: (done: number, total: number) => void,
  signal?: AbortSignal,
  /** Called with each finished ply so the report can paint while it is built. */
  onPly?: (ply: ReviewPly, done: number, total: number) => void,
): Promise<ReviewPly[]> {
  const total = plies.length
  let done = 0
  const out: ReviewPly[] = []

  for (let i = 0; i < plies.length; i++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    const ply = plies[i]
    const item = history[i]
    const side = ply.color

    const before = await evalFen(ply.fen, signal)
    const next = history[i + 1]
    const afterFen = next
      ? boardToFen(next.board, next.piece.color, history.slice(0, i + 1))
      : finalFen
    const after =
      (await evalFen(afterFen, signal)) ?? terminalLine(afterFen, side)

    done += 1
    onProgress(done, total)

    if (!before || !after) {
      out.push(ply)
      onPly?.(ply, done, total)
      continue
    }

    const uci = playedUci(item)
    const playedBest = uci === before.uci
    const scoreBefore = sideScore(before, side)
    const scoreAfter = sideScore(after, side)
    const lossCp =
      scoreBefore != null && scoreAfter != null
        ? Math.max(0, scoreBefore - scoreAfter)
        : 0
    // `#` is the mate this very move delivered, so it is never "missed".
    const missedMate =
      after.evalLabel !== '#' &&
      before.whiteMate != null &&
      (side === 'white' ? before.whiteMate > 0 : before.whiteMate < 0) &&
      after.whiteMate !== before.whiteMate

    const tag = playedBest
      ? i < THEORY_PLY_CAP
        ? 'theory'
        : 'best'
      : tagFromLossCp(lossCp, missedMate, i)

    const graded: ReviewPly = {
      ...ply,
      tag,
      lossCp,
      evalPawns: evalToPawns(after) ?? undefined,
      playedEval: after.evalLabel,
      bestSan: sanForUci(ply.fen, before.uci),
      bestUci: before.uci,
      bestEval: before.evalLabel,
    }
    out.push(graded)
    onPly?.(graded, done, total)
  }

  return out
}

/**
 * Stockfish-tag player plies only (for coach API). Opponent rows keep SAN/FEN.
 * @deprecated Prefer analyzeGamePlies for the visual report; kept for coach payload mapping.
 */
export async function analyzePlayerPlies(
  plies: ReviewPly[],
  history: HistoryItem[],
  playerColor: Color,
  finalFen: string,
  onProgress: (done: number, total: number) => void,
  signal?: AbortSignal,
): Promise<ReviewPly[]> {
  const all = await analyzeGamePlies(
    plies,
    history,
    finalFen,
    (done, total) => {
      // Remap progress to player-only count for HUD compatibility when needed
      onProgress(done, total)
    },
    signal,
  )
  return all.map((p) =>
    p.by === 'player'
      ? p
      : {
          ply: p.ply,
          moveNo: p.moveNo,
          fen: p.fen,
          san: p.san,
          by: p.by,
          color: p.color,
        },
  )
}

/**
 * Map full report plies to coach API shape. Both sides keep their tag and
 * engine move so the coach can talk about the whole move order, not just
 * the human's plies.
 */
export function pliesForCoachApi(plies: ReviewPly[]): Array<{
  ply: number
  moveNo: number
  fen: string
  san: string
  by: 'player' | 'opponent'
  color: Color
  tag?: MoveQualityTag
  playedEval?: string
  bestSan?: string
  bestEval?: string
  winRate?: number
  playRate?: number
  games?: number
  /** Sacrificial move an aggressive engine picked, already priced by Stockfish. */
  aggroSan?: string
  aggroEval?: string
  aggroSac?: boolean
  aggroMissed?: boolean
}> {
  return plies.map((p) => ({
    ply: p.ply,
    moveNo: p.moveNo,
    fen: p.fen,
    san: p.san,
    by: p.by,
    color: p.color,
    tag: p.tag,
    playedEval: p.playedEval,
    bestSan: p.bestSan,
    bestEval: p.bestEval,
    winRate: p.stats?.winRate,
    playRate: p.stats?.playRate,
    games: p.stats?.games,
    aggroSan: p.aggro?.san,
    aggroEval: p.aggro?.evalLabel ?? undefined,
    aggroSac: p.aggro ? true : undefined,
    aggroMissed: p.aggro ? p.aggro.missed : undefined,
  }))
}

/** Compact review text for analysis-report coach chat. */
export function formatReviewBriefForCoach(report: AnalysisReport): string {
  const you = report.playerColor === 'white' ? 'White' : 'Black'
  const wAcc =
    report.summary.whiteAccuracy != null
      ? `${report.summary.whiteAccuracy}%`
      : 'n/a'
  const bAcc =
    report.summary.blackAccuracy != null
      ? `${report.summary.blackAccuracy}%`
      : 'n/a'
  const pct = (value: number | undefined) =>
    typeof value === 'number' && Number.isFinite(value)
      ? `${Math.round(value * 100)}%`
      : ''

  const TAGS: Record<string, string> = {
    inaccuracy: 'I',
    mistake: 'M',
    blunder: 'X',
  }

  /** Same one-line format the review card uses, so the coach reads one dialect. */
  const tiny = (p: (typeof report.plies)[number]) => {
    const parts = [`${p.moveNo}${p.color === 'black' ? '...' : '.'}`, p.san]
    const code = p.tag ? TAGS[p.tag] : ''
    if (code) parts.push(code)
    parts.push(p.by === 'player' ? 'you' : 'opp')
    if (p.playedEval) parts.push(`e${p.playedEval}`)
    if (p.bestSan && p.bestSan !== p.san) {
      parts.push(`best:${p.bestSan}${p.bestEval ? `(${p.bestEval})` : ''}`)
    }
    if (p.aggro) {
      parts.push(
        `sac:${p.aggro.san}${p.aggro.evalLabel ? `(${p.aggro.evalLabel})` : ''}${
          p.aggro.missed ? '' : '=played'
        }`,
      )
    }
    const played = pct(p.stats?.playRate)
    const wins = pct(p.stats?.winRate)
    if (played && wins) parts.push(`o${played}/${wins}`)
    return parts.join(' ')
  }

  const notable = report.plies
    .filter(
      (p) =>
        (p.tag && p.tag in TAGS) || (p.tag === 'best' && p.by === 'player') || p.aggro,
    )
    .slice(0, 20)
    .map(tiny)

  const pgn = report.plies
    .map((p, index) => {
      const head =
        index === 0
          ? `${p.moveNo}${p.color === 'black' ? '...' : '.'}`
          : p.color === 'black'
            ? ''
            : `${p.moveNo}.`
      return head ? `${head} ${p.san}` : p.san
    })
    .join(' ')

  return [
    `You played as ${you}.`,
    `Players: ${report.whiteName ?? 'White'} vs ${report.blackName ?? 'Black'}.`,
    `Accuracy — White ${wAcc}, Black ${bAcc}.`,
    'Format: <move> <san> [I|M|X] [you|opp] e<eval> best:<move>(<eval>) sac:<move>(<eval>) o<played%>/<win%>.',
    'best = Stockfish (strongest engine). sac = the sacrifice engine (Tal-style attacker); not the best move, only mention it when its e is -1.00 or better.',
    `Full game (PGN): ${pgn}`,
    notable.length
      ? `Tagged moves:\n${notable.join('\n')}`
      : 'No tagged moves to highlight.',
  ]
    .filter(Boolean)
    .join('\n')
}

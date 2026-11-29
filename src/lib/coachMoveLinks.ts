import type { ReviewPly } from '@/lib/gameReview'

/**
 * One chunk of coach prose. `ply` is set only for move mentions that resolve to
 * a move actually played in this game, so the UI never renders a dead link.
 */
export type CoachTextPart =
  | { kind: 'text'; text: string }
  | { kind: 'move'; text: string; ply: number; label: string }

const SAN =
  '(?:O-O-O|O-O|[KQRBN][a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?|[a-h](?:x[a-h])?[1-8](?:=[QRBN])?)'

/** "12.Nf3", "12...Nf3" and bare "Nf3" in one pass. */
const MENTION_RE = new RegExp(
  `\\b(\\d{1,3})\\s*\\.{1,3}\\s*(${SAN})[+#!?]*` + `|` + `\\b(${SAN})[+#!?]*(?![\\w])`,
  'g',
)

function sanKey(san: string): string {
  return san
    .replace(/[+#!?]+/g, '')
    .replace(/^0-0-0$/i, 'O-O-O')
    .replace(/^0-0$/i, 'O-O')
    .replace(/=([kqrbn])/, (_, p: string) => `=${p.toUpperCase()}`)
}

type PlyIndex = Map<string, number[]>

function indexPlies(plies: readonly ReviewPly[]): PlyIndex {
  const index: PlyIndex = new Map()
  plies.forEach((ply, i) => {
    const key = sanKey(ply.san)
    const list = index.get(key)
    if (list) list.push(i)
    else index.set(key, [i])
  })
  return index
}

function resolve(
  plies: readonly ReviewPly[],
  index: PlyIndex,
  san: string,
  moveNo: number | null,
  wantsBlack: boolean,
): number | null {
  const candidates = index.get(sanKey(san))
  if (!candidates || candidates.length === 0) return null
  if (moveNo == null) return candidates[0]
  const exact = candidates.find(
    (i) => plies[i].moveNo === moveNo && (plies[i].color === 'black') === wantsBlack,
  )
  if (exact != null) return exact
  // Same number, but the text said "Nf3" about the other colour: still jump
  // there rather than leave the move dead.
  const byNumber = candidates.find((i) => plies[i].moveNo === moveNo)
  return byNumber ?? null
}

/**
 * Split coach text into plain runs and clickable move mentions. Moves that were
 * not played in this game stay plain text, so the card never offers a jump that
 * goes nowhere.
 */
export function coachTextParts(
  text: string,
  plies: readonly ReviewPly[],
): CoachTextPart[] {
  if (!text) return []
  const index = indexPlies(plies)
  const parts: CoachTextPart[] = []
  let cursor = 0

  const push = (part: CoachTextPart) => {
    if (part.kind === 'text' && part.text === '') return
    parts.push(part)
  }

  MENTION_RE.lastIndex = 0
  for (let match = MENTION_RE.exec(text); match; match = MENTION_RE.exec(text)) {
    const [whole, number, numberedSan, bareSan] = match
    const san = numberedSan ?? bareSan ?? ''
    if (!san) continue

    const moveNo = number ? Number(number) : null
    const wantsBlack = number ? /\.{2,}/.test(whole.slice(number.length)) : false
    const ply = resolve(plies, index, san, moveNo, wantsBlack)

    push({ kind: 'text', text: text.slice(cursor, match.index) })
    if (ply == null) {
      push({ kind: 'text', text: whole })
    } else {
      const start = whole.indexOf(san)
      // "8.Bxf7+" -> plain "8." then a clickable "Bxf7+".
      push({ kind: 'text', text: whole.slice(0, start) })
      const label = plies[ply]
      push({
        kind: 'move',
        text: whole.slice(start),
        ply: label.ply,
        label: `${label.moveNo}${label.color === 'black' ? '...' : '.'} ${label.san}`,
      })
    }
    cursor = match.index + whole.length
    // Guard against a zero-length match loop.
    if (MENTION_RE.lastIndex === match.index) MENTION_RE.lastIndex += 1
  }
  push({ kind: 'text', text: text.slice(cursor) })
  return parts
}

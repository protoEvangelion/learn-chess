import type { FC } from 'react'

type Props = {
  /** 0–100, White's share. White fills from the bottom unless `flipped`. */
  whitePercent: number
  /** Short score, e.g. "+0.20", "+0.00", "M3". */
  label: string
  /** Black sits at the bottom, so White's share fills from the top instead. */
  flipped?: boolean
}

/**
 * Vertical eval bar beside the flat board. The track is as long as the board:
 * the label is an overlay, never a flex row that would shorten the bar or
 * change the column width when the score text changes.
 */
export const EvalBar2D: FC<Props> = ({ whitePercent, label, flipped = false }) => {
  const white = Math.max(0, Math.min(100, whitePercent))
  return (
    <div
      className="board-2d-eval"
      data-flip={flipped ? 'true' : 'false'}
      role="img"
      aria-label={`Evaluation ${label}`}
    >
      <div className="board-2d-eval-track">
        <div
          className="board-2d-eval-white"
          style={{ height: `${white}%` }}
        />
      </div>
      <span className="board-2d-eval-mid" aria-hidden="true" />
      <span className="board-2d-eval-label">{label}</span>
    </div>
  )
}

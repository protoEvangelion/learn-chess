import type {
  CSSProperties,
  Dispatch,
  FC,
  PointerEvent as ReactPointerEvent,
  SetStateAction,
} from 'react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Board, Position, Tile } from '@logic/board'
import { checkIfPositionsMatch } from '@logic/board'
import type { Color, Move, Piece, PieceType } from '@logic/pieces'
import { checkIfSelectedPieceCanMoveHere } from '@logic/pieces'
import {
  PIECE_SAFETY_COLOR,
  positionKey,
  washColorForPreview,
} from '@/logic/movePreview'
import { useBoardPlay, type GameOver } from '@/components/useBoardPlay'
import { EvalBar2D } from '@/components/EvalBar2D'

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const
const DARK = '#769656'
const LIGHT = '#eeeed2'
const LAST_DARK = '#baca2b'
const LAST_LIGHT = '#f6f669'

/** Mouse needs 5px to count as a drag; a fingertip wobbles more than that. */
const DRAG_SLOP_MOUSE = 5
const DRAG_SLOP_TOUCH = 10

function spriteSrc(type: PieceType, color: Color) {
  return `/assets/pieces-2d/${type}-${color === 'white' ? 'w' : 'b'}.svg`
}

function algebraic(pos: Position) {
  return `${FILES[pos.x]}${8 - pos.y}`
}

type DragSession = {
  pointerId: number
  /** `touch`/`pen` get a wider slop and no floating preview tooltip. */
  pointerType: string
  startX: number
  startY: number
  x: number
  y: number
  moved: boolean
  reclick: boolean
  type: PieceType
  color: Color
  /** Board box sampled once at pointerdown; a drag cannot scroll or resize the board. */
  rect: DOMRect
  /** Last destination the finger was over, so hover work runs per square, not per move event. */
  hoverKey: string | null
}

/** Right-button gesture: no ghost, no hover, just a start square and the release point. */
type NoteSession = {
  pointerId: number
  from: Position
  rect: DOMRect
  /** Last square the pointer was over, so the preview redraws per square. */
  hoverKey: string | null
}

function squareFromRect(rect: DOMRect, clientX: number, clientY: number): Position | null {
  const x = clientX - rect.left
  const y = clientY - rect.top
  if (x < 0 || y < 0 || x >= rect.width || y >= rect.height) return null
  return {
    x: Math.min(7, Math.floor((x / rect.width) * 8)),
    y: Math.min(7, Math.floor((y / rect.height) * 8)),
  }
}

/** Screen square -> board square. `flipped` mirrors both axes, nothing else. */
function boardSquare(sq: Position, flipped: boolean): Position {
  return flipped ? { x: 7 - sq.x, y: 7 - sq.y } : sq
}

/** Right-click annotations. Drawn in board units (0-8) so they scale with the board. */
const BoardNotes: FC<{
  arrows: Array<{ from: Position; to: Position }>
  marks: Position[]
  preview: { from: Position; to: Position } | null
  flipped: boolean
}> = ({ arrows, marks, preview, flipped }) => {
  if (!arrows.length && !marks.length && !preview) return null
  const cx = (p: Position) => (flipped ? 7 - p.x : p.x) + 0.5
  const cy = (p: Position) => (flipped ? 7 - p.y : p.y) + 0.5
  // Head and shaft are sized against a square, so a one-square arrow still reads.
  const head = 0.4
  const headHalf = 0.31

  const arrowShape = (from: Position, to: Position, key: string) => {
    const x1 = cx(from)
    const y1 = cy(from)
    const x2 = cx(to)
    const y2 = cy(to)
    const dx = x2 - x1
    const dy = y2 - y1
    const len = Math.hypot(dx, dy) || 1
    const ux = dx / len
    const uy = dy / len
    /* Knight hops (1 x 2) get a right-angle shaft: a straight diagonal through
     * the board reads as a bishop line, never as a knight move. */
    const knight =
      (Math.abs(dx) === 2 && Math.abs(dy) === 1) ||
      (Math.abs(dx) === 1 && Math.abs(dy) === 2)
    if (!knight) {
      const tipX = x2 - ux * 0.04
      const tipY = y2 - uy * 0.04
      const baseX = tipX - ux * head
      const baseY = tipY - uy * head
      return (
        <g key={key}>
          <line
            x1={x1 + ux * 0.18}
            y1={y1 + uy * 0.18}
            x2={baseX}
            y2={baseY}
          />
          <polygon
            points={`${tipX},${tipY} ${baseX - uy * headHalf},${
              baseY + ux * headHalf
            } ${baseX + uy * headHalf},${baseY - ux * headHalf}`}
          />
        </g>
      )
    }
    // One square along the short leg, then the two-square leg into the target,
    // so the head lands pointing down the long run, not off the 1 x 2 diagonal.
    const longX = Math.abs(dx) === 2
    const sx = longX ? 0 : Math.sign(dx)
    const sy = longX ? Math.sign(dy) : 0
    const lx = longX ? Math.sign(dx) : 0
    const ly = longX ? 0 : Math.sign(dy)
    const elbowX = x1 + sx
    const elbowY = y1 + sy
    const tipX = x2 - lx * 0.04
    const tipY = y2 - ly * 0.04
    const baseX = tipX - lx * head
    const baseY = tipY - ly * head
    // Rounded 90-degree bend; a bare stroke join is too tight to read.
    const radius = 0.24
    const d = [
      `M ${x1 + sx * 0.18} ${y1 + sy * 0.18}`,
      `L ${elbowX - sx * radius} ${elbowY - sy * radius}`,
      `Q ${elbowX} ${elbowY} ${elbowX + lx * radius} ${elbowY + ly * radius}`,
      `L ${baseX} ${baseY}`,
    ].join(' ')
    return (
      <g key={key}>
        <path className="board-2d-note-shaft" d={d} />
        <polygon
          points={`${tipX},${tipY} ${baseX - ly * headHalf},${
            baseY + lx * headHalf
          } ${baseX + ly * headHalf},${baseY - lx * headHalf}`}
        />
      </g>
    )
  }

  return (
    <svg
      className="board-2d-notes"
      viewBox="0 0 8 8"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {marks.map((mark) => (
        <rect
          key={`m-${mark.x}-${mark.y}`}
          className="board-2d-note-mark"
          x={cx(mark) - 0.5}
          y={cy(mark) - 0.5}
          width={1}
          height={1}
        />
      ))}
      {arrows.map((arrow) =>
        arrowShape(arrow.from, arrow.to, `a-${arrow.from.x}-${arrow.from.y}-${arrow.to.x}-${arrow.to.y}`),
      )}
      {preview ? (
        <g className="is-preview">
          {arrowShape(preview.from, preview.to, 'preview')}
        </g>
      ) : null}
    </svg>
  )
}

export const Board2D: FC<{
  selected: Piece | null
  setSelected: (piece: Piece | null) => void
  board: Board
  setBoard: Dispatch<SetStateAction<Board>>
  moves: Move[]
  setMoves: (moves: Move[]) => void
  setGameOver: (gameOver: GameOver | null) => void
  playerColor: Color
  /** Who sits at the bottom. Black flips files and ranks. */
  seat: Color
  tipFrom?: Position | null
  tipTo?: Position | null
  wrongFrom?: Position | null
  wrongTo?: Position | null
  pendingEngineMove?: Move | null
  onEngineMoveConsumed?: () => void
  showMoveIndicators?: boolean
  readOnly?: boolean
  /** Read-only board was clicked: used to leave a browsed position. */
  onReadOnlyPointerDown?: () => void
  playBothSides?: boolean
  validateMove?: (move: Move) => boolean
  highlightMove?: { from: Position; to: Position } | null
  /** Turn the piece sprites to face the active player (two-player auto flip). */
  pieceYaw?: number
  /** 0–100, White's share for the eval bar beside the board. */
  evalWhitePercent?: number
  /** Short eval label, e.g. "+0.20" or "mate in 3". */
  evalLabel?: string
}> = ({
  selected,
  setSelected,
  board,
  setBoard,
  moves,
  setMoves,
  setGameOver,
  playerColor,
  seat,
  tipFrom = null,
  tipTo = null,
  wrongFrom = null,
  wrongTo = null,
  pendingEngineMove = null,
  onEngineMoveConsumed,
  showMoveIndicators = true,
  readOnly = false,
  onReadOnlyPointerDown,
  playBothSides = false,
  validateMove,
  highlightMove,
  pieceYaw = 0,
  evalWhitePercent = 50,
  evalLabel = '—',
}) => {
  const play = useBoardPlay({
    selected,
    setSelected,
    board,
    setBoard,
    moves,
    setMoves,
    setGameOver,
    playerColor,
    pendingEngineMove,
    onEngineMoveConsumed,
    showMoveIndicators,
    readOnly,
    playBothSides,
    validateMove,
    highlightMove,
    autoSettle: true,
  })

  const boardRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<DragSession | null>(null)
  const noteRef = useRef<NoteSession | null>(null)
  const frameRef = useRef(0)
  const ghostRef = useRef<HTMLImageElement | null>(null)
  /** Where a dragged piece was released, so its slide can start from there. */
  const dropRef = useRef<{
    to: string
    dx: number
    dy: number
    at: number
  } | null>(null)
  /** Set once per drag: mounting a ghost is the only render a drag is allowed. */
  const [ghost, setGhost] = useState<{
    type: PieceType
    color: Color
    size: number
  } | null>(null)

  /** Right-button annotations drawn over the squares. */
  const [arrows, setArrows] = useState<Array<{ from: Position; to: Position }>>(
    [],
  )
  const [marks, setMarks] = useState<Position[]>([])
  /** Arrow that follows the pointer before the right button is released. */
  const [notePreview, setNotePreview] = useState<{
    from: Position
    to: Position
  } | null>(null)

  /**
   * Slide-in of the piece that just landed. `lastMove` only changes identity
   * when the history grows, so a re-render never replays the animation.
   */
  const [slide, setSlide] = useState<{
    to: string
    dx: number
    dy: number
  } | null>(null)
  const slideSourceRef = useRef<typeof play.lastMove | undefined>(undefined)

  const flipped = seat === 'black'
  /** Whoever may pick up a piece right now; their squares swallow the gesture. */
  const sideToMove = playBothSides ? play.turn : playerColor

  const lastMove = play.lastMove
  // Layout effect: the settled board and the slide must reach the screen in the
  // same frame, or the piece flashes on its new square before animating in.
  useLayoutEffect(() => {
    const previous = slideSourceRef.current
    slideSourceRef.current = lastMove
    // First observation is the board as loaded, not a move to animate.
    if (previous === undefined || !lastMove || previous === lastMove) return
    const to = positionKey(lastMove.to)
    // Annotations belong to the position you drew them on.
    setArrows([])
    setMarks([])
    setNotePreview(null)
    const dropped = dropRef.current
    dropRef.current = null
    if (dropped && dropped.to === to && performance.now() - dropped.at < 1500) {
      if (!dropped.dx && !dropped.dy) return
      setSlide({ to, dx: dropped.dx, dy: dropped.dy })
      return
    }
    const dx = flipped
      ? lastMove.to.x - lastMove.from.x
      : lastMove.from.x - lastMove.to.x
    const dy = flipped
      ? lastMove.to.y - lastMove.from.y
      : lastMove.from.y - lastMove.to.y
    if (!dx && !dy) return
    setSlide({ to, dx, dy })
  }, [flipped, lastMove])

  /** Ghost follows the finger through the compositor, not through React. */
  const placeGhost = useCallback(
    (x: number, y: number) => {
      const el = ghostRef.current
      if (!el) return
      const yaw = pieceYaw ? ` rotate(${pieceYaw}rad)` : ''
      el.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%)${yaw}`
    },
    [pieceYaw],
  )

  const handlePreviewHoverRef = useRef(play.handlePreviewHover)
  handlePreviewHoverRef.current = play.handlePreviewHover
  const movePreviewsRef = useRef(play.movePreviews)
  movePreviewsRef.current = play.movePreviews

  /** Ghost and slide both use board columns: 1 column = 12.5cqw of `.board-2d`. */
  const slideStyle = slide
    ? ({
        '--slide-dx': `${slide.dx * 12.5}cqw`,
        '--slide-dy': `${slide.dy * 12.5}cqw`,
      } as CSSProperties)
    : undefined

  /**
   * Landing-square ring, written straight to the node. Going through React
   * state meant the ring could be a frame (or three, under load) behind the
   * pointer, and a stale ring made the drop look like it landed elsewhere.
   */
  const hoverRingRef = useRef<HTMLSpanElement | null>(null)
  const hoverAtRef = useRef<{ col: number; row: number } | null>(null)
  const paintHoverRing = useCallback((sq: Position | null) => {
    const el = hoverRingRef.current
    if (!el) return
    if (!sq) {
      if (hoverAtRef.current) el.style.opacity = '0'
      hoverAtRef.current = null
      return
    }
    const last = hoverAtRef.current
    if (last && last.col === sq.x && last.row === sq.y) return
    hoverAtRef.current = { col: sq.x, row: sq.y }
    el.style.opacity = '1'
    el.style.transform = `translate(${sq.x * 100}%, ${sq.y * 100}%)`
  }, [])

  /** Tooltip + after-move rings: square-granular, and never on the drop path. */
  const updateHover = useCallback((session: DragSession) => {
    const sq = squareFromRect(session.rect, session.x, session.y)
    const dest = sq
      ? { x: flipped ? 7 - sq.x : sq.x, y: flipped ? 7 - sq.y : sq.y }
      : null
    const key = dest ? positionKey(dest) : null
    if (key === session.hoverKey) return
    session.hoverKey = key
    const preview = key ? (movePreviewsRef.current?.get(key) ?? null) : null
    if (!preview) {
      handlePreviewHoverRef.current(null, 0, 0, null)
      return
    }
    handlePreviewHoverRef.current(
      preview,
      session.x,
      session.y,
      key,
      session.pointerType === 'mouse',
    )
  }, [flipped])

  const scheduleFrame = useCallback(() => {
    if (frameRef.current) return
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = 0
      const session = dragRef.current
      if (!session?.moved) return
      updateHover(session)
    })
  }, [updateHover])

  const endSession = useCallback(() => {
    dragRef.current = null
    if (frameRef.current) {
      cancelAnimationFrame(frameRef.current)
      frameRef.current = 0
    }
    setGhost(null)
    // The landing-square ring belongs to the gesture, not to the cursor.
    paintHoverRing(null)
  }, [paintHoverRing])

  useEffect(
    () => () => {
      if (frameRef.current) cancelAnimationFrame(frameRef.current)
    },
    [],
  )

  /**
   * Right-button annotations: drag between squares for an arrow, click one
   * square to toggle a red mark. Several of each can be up at once; the arrow
   * follows the pointer while you drag. Cleared by a move, Escape, or a
   * right-click released off the board.
   */
  const onNotePointerDown = (
    e: ReactPointerEvent<HTMLButtonElement>,
    from: Position,
  ) => {
    e.preventDefault()
    const rect = boardRef.current?.getBoundingClientRect()
    if (!rect) return
    noteRef.current = {
      pointerId: e.pointerId,
      from,
      rect,
      // Nothing is drawn until the pointer leaves `from`.
      hoverKey: positionKey(from),
    }
    setNotePreview(null)
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // Safari can drop the pointer between down and capture.
    }
  }

  /** Live arrow while the right button is down; redraws only per square. */
  const updateNotePreview = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const note = noteRef.current
    if (!note) return
    // Same coordinate space as `from`/`arrows`/`marks` (board squares), or a
    // flipped board mirrors the preview and draws one before the first drag.
    const screen = squareFromRect(note.rect, e.clientX, e.clientY)
    const sq = screen ? boardSquare(screen, flipped) : null
    const key = sq ? positionKey(sq) : null
    if (key === note.hoverKey) return
    note.hoverKey = key
    const same = !sq || (sq.x === note.from.x && sq.y === note.from.y)
    setNotePreview(same ? null : { from: note.from, to: sq })
  }

  const onNotePointerUp = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const note = noteRef.current
    if (!note || note.pointerId !== e.pointerId) return
    noteRef.current = null
    setNotePreview(null)
    const from = note.from
    const screen = squareFromRect(note.rect, e.clientX, e.clientY)
    const to = screen ? boardSquare(screen, flipped) : null
    if (!to) {
      // Released off the board: wipe the annotations.
      setArrows([])
      setMarks([])
      return
    }
    if (to.x === from.x && to.y === from.y) {
      toggleMark(from)
      return
    }
    toggleArrow(from, to)
  }

  const toggleMark = (square: Position) => {
    const key = positionKey(square)
    setMarks((current) =>
      current.some((item) => positionKey(item) === key)
        ? current.filter((item) => positionKey(item) !== key)
        : [...current, square],
    )
  }

  const toggleArrow = (from: Position, to: Position) => {
    const same = (a: Position, b: Position) =>
      a.x === b.x && a.y === b.y
    setArrows((current) =>
      current.some((item) => same(item.from, from) && same(item.to, to))
        ? current.filter(
            (item) => !(same(item.from, from) && same(item.to, to)),
          )
        : [...current, { from, to }],
    )
  }

  const clearNotes = useCallback(() => {
    setArrows([])
    setMarks([])
    setNotePreview(null)
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') clearNotes()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [clearNotes])

  const onPointerDown = (e: ReactPointerEvent<HTMLButtonElement>, tile: Tile) => {
    if (e.button === 2) {
      onNotePointerDown(e, tile.position)
      return
    }
    if (e.button !== 0) return
    // A left click anywhere on the board drops the right-click annotations.
    if (arrows.length || marks.length) clearNotes()
    if (readOnly) {
      onReadOnlyPointerDown?.()
      return
    }
    // A second finger landing mid-drag must not restart it. A different
    // pointer id means the old one is gone, so clear the stale session.
    if (dragRef.current) {
      if (dragRef.current.pointerId === e.pointerId) return
      endSession()
    }

    const reclick = !!tile.piece && selected?.getId() === tile.piece.getId()
    const started = play.startPieceDrag(tile)
    if (started && tile.piece) {
      const rect = boardRef.current?.getBoundingClientRect()
      if (!rect) return
      dragRef.current = {
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        startX: e.clientX,
        startY: e.clientY,
        x: e.clientX,
        y: e.clientY,
        moved: false,
        reclick,
        type: tile.piece.type,
        color: tile.piece.color,
        rect,
        hoverKey: null,
      }
      try {
        e.currentTarget.setPointerCapture(e.pointerId)
      } catch {
        // Safari can drop the pointer between down and capture; drag still works.
      }
      return
    }
    if (selected) play.commitSquare(tile.position)
  }

  const onPointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (noteRef.current?.pointerId === e.pointerId) {
      updateNotePreview(e)
      return
    }
    const session = dragRef.current
    if (!session || session.pointerId !== e.pointerId) return

    session.x = e.clientX
    session.y = e.clientY

    if (!session.moved) {
      const slop =
        session.pointerType === 'mouse' ? DRAG_SLOP_MOUSE : DRAG_SLOP_TOUCH
      if (Math.hypot(session.x - session.startX, session.y - session.startY) <= slop) {
        return
      }
      session.moved = true
      setGhost({
        type: session.type,
        color: session.color,
        size: session.rect.width / 8,
      })
    }

    // The piece and the ring land on the same square as the drop, so both are
    // written immediately instead of waiting for a frame. Only the tooltip and
    // the after-move rings are throttled.
    placeGhost(session.x, session.y)
    paintHoverRing(squareFromRect(session.rect, session.x, session.y))
    scheduleFrame()
  }

  const onPointerUp = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (noteRef.current?.pointerId === e.pointerId) {
      onNotePointerUp(e)
      return
    }
    const session = dragRef.current
    if (!session || session.pointerId !== e.pointerId) return
    endSession()

    const upX = e.clientX || session.x
    const upY = e.clientY || session.y

    const slop =
      session.pointerType === 'mouse' ? DRAG_SLOP_MOUSE : DRAG_SLOP_TOUCH
    const dragged =
      session.moved ||
      Math.hypot(upX - session.startX, upY - session.startY) > slop

    if (!dragged) {
      play.releaseDrag()
      if (session.reclick) play.clearSelection()
      return
    }

    // Two candidates for where the piece goes, and a legal one wins over a
    // nearer-but-useless one. A fast flick routinely releases past the target
    // (off the board, or one square over) while the piece the player was
    // aiming is still drawn on the square they meant: both points are real
    // evidence, so honour whichever actually is a move.
    const candidates = [
      { clientX: upX, clientY: upY, sq: squareFromRect(session.rect, upX, upY) },
      {
        clientX: session.x,
        clientY: session.y,
        sq: squareFromRect(session.rect, session.x, session.y),
      },
    ].filter((c) => c.sq)
    // Read the live list, not the `moves` prop: a fast flick can release in the
    // same task as the pointerdown, before React has re-rendered with the
    // piece's moves, and the prop is still the previous (empty) list.
    const legalMoves = play.movesNow()
    const legal = (sq: Position | null) =>
      !!sq &&
      legalMoves.some((m) => m.newPosition.x === sq.x && m.newPosition.y === sq.y)
    const chosen =
      candidates.find((c) => legal(c.sq)) ?? candidates[0] ?? null

    if (!chosen?.sq) {
      play.endDrag(null)
      return
    }
    const { sq } = chosen
    const size = session.rect.width / 8
    const target = { x: flipped ? 7 - sq.x : sq.x, y: flipped ? 7 - sq.y : sq.y }
    const immediate =
      play.turn === sideToMove &&
      legalMoves.some(
        (m) => m.newPosition.x === target.x && m.newPosition.y === target.y,
      )
    if (immediate) {
      // The dropped piece is already under the cursor, so the slide has to
      // start there instead of snapping back to the piece's old square.
      dropRef.current = {
        to: positionKey(target),
        // In squares; the slide converts to board units.
        dx: (chosen.clientX - (session.rect.left + (sq.x + 0.5) * size)) / size,
        dy: (chosen.clientY - (session.rect.top + (sq.y + 0.5) * size)) / size,
        at: performance.now(),
      }
    }
    play.endDrag(target)
  }

  const onPointerCancel = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (noteRef.current?.pointerId === e.pointerId) {
      noteRef.current = null
      return
    }
    const session = dragRef.current
    if (!session || session.pointerId !== e.pointerId) return
    // A cancel is the browser taking the gesture away mid-drag (a lost
    // capture, a stray OS gesture). If the piece is already drawn over a square
    // it can move to, play it instead of throwing the move away.
    const dest = session.moved
      ? squareFromRect(session.rect, session.x, session.y)
      : null
    const target = dest
      ? { x: flipped ? 7 - dest.x : dest.x, y: flipped ? 7 - dest.y : dest.y }
      : null
    const playable =
      !!target &&
      play
        .movesNow()
        .some((m) => m.newPosition.x === target.x && m.newPosition.y === target.y)
    endSession()
    if (playable && target) {
      play.endDrag(target)
      return
    }
    play.cancelDrag()
  }

  return (
    <div
      className="board-2d-wrap"
      // Right-clicking anywhere but a square (eval bar, padding) drops the
      // annotations, the way Chess.com does. Also kills the native menu.
      onContextMenu={(e) => {
        e.preventDefault()
        if (!(e.target as HTMLElement).closest('.board-2d-sq')) clearNotes()
      }}
    >
      <div className="board-2d-figure">
        <EvalBar2D
          whitePercent={evalWhitePercent}
          label={evalLabel}
          flipped={flipped}
        />
        <div
          ref={boardRef}
          className="board-2d"
          data-dragging={ghost ? 'true' : 'false'}
          role="grid"
          aria-label={
            flipped
              ? 'Chess board, Black at the bottom'
              : 'Chess board, White at the bottom'
          }
          // Long-press on a piece must not open the iOS share sheet.
          onContextMenu={(e) => e.preventDefault()}
        >
          {board.map((row) =>
            row.map((tile) => {
              const { x, y } = tile.position
              const col = flipped ? 7 - x : x
              const rowIndex = flipped ? 7 - y : y
              const dark = (x + y) % 2 === 1
              const canMoveHere = checkIfSelectedPieceCanMoveHere({
                tile,
                moves,
                selected,
              })
              const isTip =
                checkIfPositionsMatch(tile.position, tipFrom) ||
                checkIfPositionsMatch(tile.position, tipTo)
              const isCheck = checkIfPositionsMatch(tile.position, play.checkedKingPos)
              const isLastMove =
                !!play.lastMoveSquares &&
                (checkIfPositionsMatch(tile.position, play.lastMoveSquares.from) ||
                  checkIfPositionsMatch(tile.position, play.lastMoveSquares.to))
              const isWrong =
                checkIfPositionsMatch(tile.position, wrongFrom) ||
                checkIfPositionsMatch(tile.position, wrongTo)
              const isPremove =
                !!play.premove &&
                (checkIfPositionsMatch(tile.position, play.premove.from) ||
                  checkIfPositionsMatch(tile.position, play.premove.to))
              const preview = canMoveHere
                ? (play.movePreviews?.get(positionKey(canMoveHere.newPosition)) ?? null)
                : null
              const safety = play.safetyBySquare?.get(positionKey(tile.position)) ?? null
              const showLast = isLastMove && !isWrong && !isPremove
              let background = dark ? DARK : LIGHT
              if (showLast) background = dark ? LAST_DARK : LAST_LIGHT
              const coordColor = showLast
                ? '#6a7a29'
                : dark
                  ? LIGHT
                  : DARK
              const name = algebraic(tile.position)
              const piece = tile.piece
              const lifted =
                !!ghost && !!piece && play.dragPieceId === piece.getId()
              const capture = !!canMoveHere && !!piece
              const isSelected =
                !!piece && !!selected && selected.getId() === piece.getId()
              const key = positionKey(tile.position)
              const sliding = slide?.to === key

              return (
                <button
                  key={`${x}-${y}`}
                  type="button"
                  role="gridcell"
                  className="board-2d-sq"
                  data-square={name}
                  aria-label={
                    piece
                      ? `${name} ${piece.color} ${piece.type}`
                      : `${name} empty`
                  }
                  style={{
                    gridColumn: col + 1,
                    gridRow: rowIndex + 1,
                    background,
                    // Only a grabbable piece needs to own the touch gesture.
                    // Empty squares keep panning available on a zoomed board.
                    touchAction:
                      !readOnly && piece && play.canPickUp(piece.color)
                        ? 'none'
                        : undefined,
                  }}
                  data-grabbable={
                    !readOnly && piece && play.canPickUp(piece.color)
                      ? 'true'
                      : undefined
                  }
                  onPointerDown={(e) => onPointerDown(e, tile)}
                  onPointerMove={onPointerMove}
                  onPointerUp={onPointerUp}
                  onPointerCancel={onPointerCancel}
                  onPointerEnter={(e) => {
                    // Touch has no hover: the tap already selected the piece.
                    if (e.pointerType !== 'mouse') return
                    if (dragRef.current?.moved || !canMoveHere || !preview) return
                    play.handlePreviewHover(
                      preview,
                      e.clientX,
                      e.clientY,
                      positionKey(canMoveHere.newPosition),
                    )
                  }}
                  onPointerLeave={() => {
                    // A captured drag keeps every other square's leave silent.
                    if (dragRef.current?.moved) return
                    play.handlePreviewHover(null, 0, 0, null)
                  }}
                >
                  {showMoveIndicators && preview && (
                    <span
                      className="board-2d-wash"
                      style={{ background: washColorForPreview(preview) }}
                    />
                  )}
                  {isSelected && !isWrong && <span className="board-2d-sel" />}
                  {isWrong && <span className="board-2d-wash board-2d-wrong" />}
                  {isPremove && !isWrong && (
                    <span className="board-2d-wash board-2d-premove" />
                  )}
                  {isCheck && <span className="board-2d-check" />}
                  {isTip && <span className="board-2d-tip" />}
                  {play.showOppCheckRing &&
                    checkIfPositionsMatch(tile.position, play.oppKingPos) && (
                      <span className="board-2d-opp-check" />
                    )}
                  {safety && safety !== 'safe' && (
                    <span
                      className="board-2d-safety"
                      style={{ boxShadow: `inset 0 0 0 3px ${PIECE_SAFETY_COLOR[safety]}` }}
                    />
                  )}
                  {canMoveHere && !capture && <span className="board-2d-dot" />}
                  {canMoveHere && capture && <span className="board-2d-ring" />}
                  {col === 0 && (
                    <span className="board-2d-coord rank" style={{ color: coordColor }}>
                      {8 - y}
                    </span>
                  )}
                  {rowIndex === 7 && (
                    <span className="board-2d-coord file" style={{ color: coordColor }}>
                      {FILES[x]}
                    </span>
                  )}
                  {piece && (
                    <img
                      className={`board-2d-piece${lifted ? ' is-lifted' : ''}${
                        sliding ? ' is-sliding' : ''
                      }`}
                      src={spriteSrc(piece.type, piece.color)}
                      alt=""
                      draggable={false}
                      style={
                        pieceYaw || sliding
                          ? ({
                              ...slideStyle,
                              ...(pieceYaw
                                ? { '--piece-yaw': `${pieceYaw}rad` }
                                : null),
                            } as CSSProperties)
                          : undefined
                      }
                      onAnimationEnd={
                        sliding
                          ? () =>
                              setSlide((current) =>
                                current?.to === key ? null : current,
                              )
                          : undefined
                      }
                    />
                  )}
                </button>
              )
            }),
          )}
          <span ref={hoverRingRef} className="board-2d-hover" aria-hidden="true" />
          <BoardNotes
            arrows={arrows}
            marks={marks}
            preview={notePreview}
            flipped={flipped}
          />
        </div>
      </div>
      {ghost && (
        <img
          ref={(el) => {
            ghostRef.current = el
            if (el) placeGhost(dragRef.current?.x ?? 0, dragRef.current?.y ?? 0)
          }}
          className="board-2d-ghost"
          src={spriteSrc(ghost.type, ghost.color)}
          alt=""
          draggable={false}
          style={{ width: ghost.size, height: ghost.size }}
        />
      )}
    </div>
  )
}

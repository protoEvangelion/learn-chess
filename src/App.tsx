import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { Canvas, useThree } from '@react-three/fiber'
import * as THREE from 'three'
import { Environment, Stats } from '@react-three/drei'
import { copyBoard, createBoard, type Position } from '@logic/board'
import type { Board } from '@logic/board'
import type { Color, Move, Piece } from '@logic/pieces'
import { detectGameOver, getTile, movesForPiece } from '@logic/pieces'
import { BoardComponent, type GameOver } from '@/components/Board'
import { Board2D } from '@/components/Board2D'
import { GamePanel } from '@/components/GamePanel'
import { NewGameDialog } from '@/components/NewGameDialog'
import type { CoachChatMessage } from '@/components/CoachPane'
import {
  loadReviewCoachFraction,
  saveReviewCoachFraction,
} from '@/lib/coachHeight'
import { loadCoachThinking } from '@/lib/coachThinkingPref'
import { AnalysisDialog } from '@/components/AnalysisDialog'
import { DrillDialog } from '@/components/DrillDialog'
import { PanelResizeHandle } from '@/components/PanelResizeHandle'
import { PanelViewFit } from '@/components/PanelViewFit'
import {
  GradientButtonGroup,
  SeatKingIcon,
} from '@/components/ui/gradient-button-group'
import { HudEval } from '@/components/HudEval'
import { BrandMark } from '@/components/BrandMark'
import { BootScreen } from '@/components/BootScreen'
import { SettingsDrawer } from '@/components/SettingsDrawer'
import { Chess } from 'chess.js'
import { Hammer, Joystick, Maximize2, Minimize2 } from 'lucide-react'
import { Border } from '@models/Border'
import { BoardSurface, preloadBoard } from '@models/BoardSurface'
import { EvalPillar } from '@models/EvalPillar'
import { advantageFromBest, advantageFromPawns } from '@/lib/advantage'
import { RoomScene, preloadRoom } from '@models/RoomScene'
import { preloadPieceSet } from '@models/PieceModel'
import { useGameState, type HistoryItem } from '@/state/game'
import {
  boardToFen,
  fenToGame,
  fenToSetupPgn,
  pushGameToUrl,
  readFenFromUrl,
  readGameIdFromUrl,
  isAnalysisPanel,
  readLineFromUrl,
  readOpeningFromUrl,
  readPanelFromUrl,
  readPgnFromUrl,
  replaceDrillInUrl,
  replaceGameInUrl,
  replacePanelInUrl,
  squareToPosition,
  START_FEN,
  type PanelId,
  type UrlGameState,
} from '@/lib/fenBridge'
import {
  stockfishAnalysis,
  stockfishOpponent,
  type BestMoveResult,
  type StrengthLevel,
} from '@/lib/stockfishOpponent'
import { uciToSquares } from '@/lib/uci'
import { useExplorerEngineMove } from '@/lib/useExplorerEngineMove'
import { attachAggroMoves } from '@/lib/aggroReview'
import { normalizeMoveNotation } from '@/lib/coachQuestion'
import { EndGameOverlay, outcomeFromResult } from '@/EndGameOverlay'
import { parseCoachExplain } from '@/lib/coachTips'
import {
  analyzeGamePlies,
  attachExplorerStats,
  buildPlyTimeline,
  buildReportSummary,
  formatReviewBriefForCoach,
  pliesForCoachApi,
  type AnalysisReport,
  type ReviewPly,
} from '@/lib/gameReview'
import { loadLatestChessComPgn } from '@/lib/chessComLatest'
import {
  historyToPgn,
  historyToSans,
  isChessComGameUrl,
  parsePgnToImportedGame,
  playedMoveAtPly,
  positionAtPly,
  type ImportedGame,
} from '@/lib/pgnImport'
import {
  getBoardTheme,
  getPieceSet,
  getRoomTheme,
  BOARD_SCALE_KEY,
  BOARD_SCALE_STEPS,
  boardScaleAt,
  loadBoardId,
  loadBoardScaleIndex,
  loadBoardView,
  loadMuted,
  loadPieceSetId,
  loadRoomId,
  loadBestMoveDelaySec,
  loadShowBestMove,
  loadShowFps,
  loadShowMoveIndicators,
  loadShowDrillSquares,
  DRILL_SQUARES_KEY,
  loadVolume,
  loadAutoFlip,
  AUTO_FLIP_KEY,
  type AutoFlipMode,
} from '@/lib/themes'
import { unlockSfx } from '@/lib/sfx'
import { formatViewForThemes, getLiveView } from '@/lib/viewDebug'
import {
  clearDefaultCamera,
  hasDefaultCamera,
  saveDefaultCamera,
  loadDefaultCamera,
} from '@/lib/cameraPrefs'
import {
  applyPanelLayoutCss,
  loadPanelWidth,
} from '@/lib/panelWidth'
import { useCompactLayout } from '@/lib/useMediaQuery'
import { DRILL_LINES } from '@/lib/drills/italian'
import type { DrillLine, DrillOpeningId, DrillProgress } from '@/lib/drills/types'
import {
  drillOpeningId,
  drillPlyPreview,
  loadDrillOpening,
  saveDrillOpening,
} from '@/lib/drills/types'
import {
  expectedSan,
  hintForPly,
  historyItemMatchesSan,
  isPlayerPly,
  recommendPhrase,
  sanToBoardMove,
  squaresForSan,
} from '@/lib/drills/engine'
import {
  loadDrillProgress,
  recordLineClear,
  saveDrillProgress,
} from '@/lib/drills/progress'
import { fetchOpeningCard, type OpeningCard } from '@/lib/openingCard'
import {
  computerShouldReply,
  pgnIsReviewGame,
  userMovesEitherSide,
  type GameMode,
} from '@/lib/playMode'
import './App.css'

const STRENGTH_KEY = 'chess-3d:strength'
const COLOR_KEY = 'chess-3d:playerColor'
const GAME_MODE_KEY = 'chess-3d:gameMode'
const CHESSCOM_USER_KEY = 'chess-3d:chessComUsername'

function loadStrength(): StrengthLevel {
  const raw = Number(localStorage.getItem(STRENGTH_KEY) ?? 3)
  if (raw >= 1 && raw <= 8) return raw as StrengthLevel
  return 3
}

function loadPlayerColor(): Color {
  return localStorage.getItem(COLOR_KEY) === 'black' ? 'black' : 'white'
}

function loadGameMode(): GameMode {
  return localStorage.getItem(GAME_MODE_KEY) === 'pvp' ? 'pvp' : 'computer'
}

function loadChessComUsername(): string {
  return localStorage.getItem(CHESSCOM_USER_KEY) ?? ''
}

const DEFAULT_CAMERA_POS: [number, number, number] = [0, 12, 9]
const DEFAULT_CAMERA_TARGET: [number, number, number] = [0, 0, 0]

/** Push camera to the active room's preset (or saved default) when the room changes. */
function RoomCamera({
  roomId,
  position,
  fov,
  target,
}: {
  roomId: string
  position: [number, number, number]
  fov: number
  target: [number, number, number]
}) {
  const { camera, controls } = useThree()
  // Layout so PanelViewFit (sibling) sees the new framing in the same commit.
  // Only roomId: inline fallback arrays must not re-snap the camera on every click/re-render.
  useLayoutEffect(() => {
    const saved = loadDefaultCamera(roomId)
    const pos = saved?.position ?? position
    const tgt = saved?.target ?? target
    camera.position.set(...pos)
    if ('fov' in camera) {
      ;(camera as typeof camera & { fov: number }).fov = fov
      ;(
        camera as typeof camera & { updateProjectionMatrix: () => void }
      ).updateProjectionMatrix()
    }
    camera.lookAt(...tgt)
    const orbit = controls as { target?: THREE.Vector3; update?: () => void } | null
    if (orbit?.target) {
      orbit.target.set(...tgt)
      orbit.update?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: room switch only
  }, [camera, controls, roomId])
  return null
}

async function mintGameId(signal?: AbortSignal): Promise<string> {
  const res = await fetch('/api/game-id', { method: 'POST', signal })
  if (!res.ok) throw new Error(`Failed to create gameId (${res.status})`)
  const data = (await res.json()) as { gameId?: string }
  if (!data.gameId) throw new Error('No gameId returned')
  return data.gameId
}

/** Win, loss, or draw for the recap. Unknown stays unknown so the coach is not told a fake result. */
function reviewOutcomeForCoach(
  gameOver: GameOver | null,
  playerColor: Color,
  result: string | null,
): 'win' | 'loss' | 'draw' | 'unknown' {
  const ended = outcomeFromResult(gameOver, playerColor)
  if (ended === 'win' || ended === 'loss' || ended === 'draw') return ended
  if (result === '1-0') return playerColor === 'white' ? 'win' : 'loss'
  if (result === '0-1') return playerColor === 'black' ? 'win' : 'loss'
  if (result === '1/2-1/2') return 'draw'
  return 'unknown'
}

/** Read the coach SSE stream and return the parsed explanation card. */
async function readCoachExplanation(res: Response): Promise<string> {
  if (!res.ok || !res.body) throw new Error(`Review failed (${res.status})`)
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let assembled = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const parts = buffer.split('\n')
    buffer = parts.pop() ?? ''
    for (const line of parts) {
      if (!line.startsWith('data:')) continue
      const payload = JSON.parse(line.slice(5).trim()) as {
        type: string
        text?: string
        error?: string
      }
      if (payload.type === 'delta' && payload.text) {
        assembled += payload.text
      } else if (payload.type === 'done') {
        if (payload.text) assembled = payload.text
      } else if (payload.type === 'error') {
        throw new Error(payload.error || 'Review failed')
      }
    }
  }
  const explained = parseCoachExplain(assembled)
  if (!explained?.explanation) {
    throw new Error('Coach reply was not in the expected format')
  }
  return explained.explanation
}

/**
 * The function has 60 s on Vercel. A long question can hit that cap, and the
 * killed response reaches the browser as a dropped connection - Safari words
 * it "Load failed", Chrome "Failed to fetch". Show the player what happened.
 */
function friendlyFetchError(err: unknown): string | null {
  const raw = err instanceof Error ? err.message : ''
  if (
    err instanceof TypeError ||
    /load failed|failed to fetch|network ?error|fetch failed|terminated|socket|connection/i.test(
      raw,
    )
  ) {
    return 'The coach lost the connection before it finished. Ask again, or try a shorter question.'
  }
  return null
}

function gameOverFromBoard(board: Board, turn: Color): GameOver | null {
  const kind = detectGameOver(board, turn)
  if (kind === 'checkmate') {
    return { type: 'checkmate', winner: turn === 'white' ? 'black' : 'white' }
  }
  if (kind === 'stalemate') return { type: 'stalemate', winner: 'white' }
  return null
}

type BootState = {
  board: Board
  imported: ImportedGame | null
  gameOver: GameOver | null
  playerColor: Color | null
}

function bootFromPgn(pgn: string): BootState | null {
  try {
    const imported = parsePgnToImportedGame(pgn, {
      chessComUsername: loadChessComUsername() || null,
    })
    if (imported.history.length === 0) {
      useGameState.setState({
        turn: imported.turn,
        history: [],
        movingTo: null,
      })
      return {
        board: imported.finalBoard,
        imported: null,
        gameOver: gameOverFromBoard(imported.finalBoard, imported.turn),
        playerColor: null,
      }
    }
    useGameState.setState({
      turn: imported.turn,
      history: imported.history,
      movingTo: null,
    })
    return {
      board: imported.finalBoard,
      imported,
      gameOver: imported.gameOver,
      playerColor: imported.playerColor,
    }
  } catch {
    return null
  }
}

function bootFromFen(fen: string): BootState | null {
  const parsed = fenToGame(fen)
  if (!parsed) return null
  useGameState.setState({
    turn: parsed.turn,
    history: parsed.history,
    movingTo: null,
  })
  return {
    board: parsed.board,
    imported: null,
    gameOver: gameOverFromBoard(parsed.board, parsed.turn),
    playerColor: null,
  }
}

function computeBoot(): BootState {
  const empty: BootState = {
    board: createBoard(),
    imported: null,
    gameOver: null,
    playerColor: null,
  }
  if (typeof window === 'undefined') return empty
  const panel = readPanelFromUrl()
  if (panel === 'drill') return empty
  const pgn = readPgnFromUrl()
  if (pgn) {
    const fromPgn = bootFromPgn(pgn)
    if (fromPgn) {
      // A real imported game (or My Games) stays a locked review. Our own
      // live-game PGNs only have "?" names, so a refresh keeps them playable.
      if (fromPgn.imported && pgnIsReviewGame(pgn, panel)) return fromPgn
      // Live game: keep the saved color instead of the PGN's White fallback.
      const hasColorHeader = /\[PlayerColor\s+"/i.test(pgn)
      return {
        ...fromPgn,
        imported: null,
        playerColor: hasColorHeader ? fromPgn.playerColor : null,
      }
    }
  }
  const fen = readFenFromUrl()
  if (fen) {
    const fromFen = bootFromFen(fen)
    if (fromFen) return fromFen
  }
  return empty
}

type ExploreLineTarget = {
  sans: string[]
  play?: string
}

function pgnFromSanPath(sans: string[]): string | null {
  if (sans.length === 0) return null
  const chess = new Chess()
  for (const san of sans) {
    try {
      if (!chess.move(san)) return null
    } catch {
      return null
    }
  }
  return chess.pgn({ maxWidth: 0 })
}

function pgnFromUciPath(play: string): string | null {
  const ucis = play.split(',').filter(Boolean)
  if (ucis.length === 0) return null
  const chess = new Chess()
  for (const uci of ucis) {
    const from = uci.slice(0, 2)
    const to = uci.slice(2, 4)
    const promotion = uci.length > 4 ? uci.slice(4, 5) : undefined
    try {
      const played = chess.move({
        from,
        to,
        promotion,
      })
      if (!played) return null
    } catch {
      return null
    }
  }
  return chess.pgn({ maxWidth: 0 })
}

function syncVisualViewport(announceResize: boolean, lastHeight: { current: number }) {
  const vv = window.visualViewport
  const height = Math.round(vv?.height ?? window.innerHeight)
  const offsetTop = vv?.offsetTop ?? 0
  document.documentElement.style.setProperty('--app-height', `${height}px`)
  const host = document.getElementById('root')
  if (host) host.style.transform = offsetTop ? `translateY(${offsetTop}px)` : ''
  if (window.scrollX !== 0 || window.scrollY !== 0) window.scrollTo(0, 0)
  if (announceResize && height !== lastHeight.current) {
    lastHeight.current = height
    requestAnimationFrame(() => {
      window.dispatchEvent(new Event('resize'))
    })
    return
  }
  lastHeight.current = height
}

export default function App() {
  const bootRef = useRef<BootState | null>(null)
  if (!bootRef.current) bootRef.current = computeBoot()
  const boot = bootRef.current

  const [board, setBoard] = useState<Board>(boot.board)
  const [selected, setSelected] = useState<Piece | null>(null)
  const [moves, setMoves] = useState<Move[]>([])
  const [gameOver, setGameOver] = useState<GameOver | null>(boot.gameOver)
  const [endgameDismissed, setEndgameDismissed] = useState(!!boot.imported || !!boot.gameOver)
  const [playerColor, setPlayerColor] = useState<Color>(
    boot.playerColor ?? loadPlayerColor(),
  )
  const [strength, setStrength] = useState<StrengthLevel>(loadStrength)
  const [gameMode, setGameMode] = useState<GameMode>(loadGameMode)
  const [autoFlip, setAutoFlip] = useState<AutoFlipMode>(loadAutoFlip)
  const [analysis, setAnalysis] = useState<{
    fen: string
    lines: BestMoveResult[]
  } | null>(null)
  const [moveOptionIndex, setMoveOptionIndex] = useState(0)
  const [analysisStatus, setAnalysisStatus] = useState<
    'idle' | 'loading' | 'error'
  >('idle')
  const [analysisError, setAnalysisError] = useState<string | null>(null)
  const [coachExplanation, setCoachExplanation] = useState<string | null>(null)
  const [coachStatus, setCoachStatus] = useState<'idle' | 'loading' | 'error'>(
    'idle',
  )
  const [coachError, setCoachError] = useState<string | null>(null)
  const [coachChat, setCoachChat] = useState<CoachChatMessage[]>([])
  // Read inside callbacks that must not re-create on every message.
  const coachChatRef = useRef(coachChat)
  coachChatRef.current = coachChat
  const [gameCoachFraction, setGameCoachFraction] = useState(
    loadReviewCoachFraction,
  )
  const [coachDraft, setCoachDraft] = useState('')
  const [coachChatStatus, setCoachChatStatus] = useState<
    'idle' | 'loading' | 'error'
  >('idle')
  const [coachChatError, setCoachChatError] = useState<string | null>(null)
  const [coachReviewMode, setCoachReviewMode] = useState(false)
  const [reviewBusy, setReviewBusy] = useState(false)
  const [reviewProgress, setReviewProgress] = useState<string | null>(null)
  const [reviewError, setReviewError] = useState<string | null>(null)
  const [reviewImport, setReviewImport] = useState<ImportedGame | null>(
    boot.imported,
  )
  const [scrubIndex, setScrubIndex] = useState(boot.imported?.history.length ?? 0)
  /** Arrow-key browse through the live game. Null means "showing the live board". */
  const [browsePly, setBrowsePly] = useState<number | null>(null)
  const [analysisReport, setAnalysisReport] = useState<AnalysisReport | null>(
    null,
  )
  const [importDraft, setImportDraft] = useState('')
  const [chessComUsername, setChessComUsername] = useState(loadChessComUsername)
  const [importBusy, setImportBusy] = useState(false)
  const [importError, setImportError] = useState<string | null>(null)
  const [importStatus, setImportStatus] = useState<string | null>(null)
  const [opponentThinking, setOpponentThinking] = useState(false)
  const [pendingEngineMove, setPendingEngineMove] = useState<Move | null>(null)
  const [heldEngineMove, setHeldEngineMove] = useState<Move | null>(null)
  const heldEngineMoveRef = useRef<Move | null>(null)
  const [gameId, setGameId] = useState<string | null>(() => readGameIdFromUrl())
  const [boardId, setBoardId] = useState(loadBoardId)
  const [boardView, setBoardView] = useState(loadBoardView)
  /** Flat board can drop its stage margins and fill the whole viewport. */
  const [boardExpanded, setBoardExpanded] = useState(false)
  const [boardScaleIndex, setBoardScaleIndexState] = useState(loadBoardScaleIndex)
  const boardScale = boardScaleAt(boardScaleIndex)
  /** Phones: the panel is a bottom sheet, so the board keeps the full width. */
  const compactLayout = useCompactLayout()
  const setBoardScaleIndex = (next: number | ((current: number) => number)) => {
    setBoardScaleIndexState((current) => {
      const resolved = typeof next === 'function' ? next(current) : next
      const clamped = Math.max(0, Math.min(BOARD_SCALE_STEPS.length - 1, resolved))
      localStorage.setItem(BOARD_SCALE_KEY, String(boardScaleAt(clamped)))
      return clamped
    })
  }
  const [pieceSetId, setPieceSetId] = useState(loadPieceSetId)
  const [roomId, setRoomId] = useState(loadRoomId)
  const [muted, setMutedState] = useState(loadMuted)
  const [volume, setVolumeState] = useState(loadVolume)
  const [showBestMove, setShowBestMove] = useState(loadShowBestMove)
  const showBestMoveRef = useRef(showBestMove)
  showBestMoveRef.current = showBestMove
  const [bestMoveDelaySec, setBestMoveDelaySec] = useState(loadBestMoveDelaySec)
  const [bestMoveDelayElapsed, setBestMoveDelayElapsed] = useState(false)
  const [showFps, setShowFps] = useState(loadShowFps)
  const [showMoveIndicators, setShowMoveIndicators] = useState(
    loadShowMoveIndicators,
  )
  const [panel, setPanel] = useState<PanelId | null>(() => readPanelFromUrl())
  const settingsOpen = panel === 'settings'
  const gameOpen = panel === 'game'
  const analysisOpen = isAnalysisPanel(panel)
  const analysisTab = panel === 'my-games' ? 'games' : 'explore'
  const drillOpen = panel === 'drill'
  const rightPanelOpen =
    settingsOpen || gameOpen || analysisOpen || drillOpen
  const [panelWidth, setPanelWidth] = useState(loadPanelWidth)
  const [panelFitEpoch, setPanelFitEpoch] = useState(0)

  useEffect(() => {
    applyPanelLayoutCss(panelWidth)
  }, [panelWidth])

  // Refit on load, panel open, and theme swaps (room camera / board footprint).
  useEffect(() => {
    if (!rightPanelOpen) return
    setPanelFitEpoch((n) => n + 1)
    const t = window.setTimeout(() => setPanelFitEpoch((n) => n + 1), 120)
    return () => window.clearTimeout(t)
  }, [rightPanelOpen, roomId, boardId, pieceSetId, drillOpen])

  const onPanelWidthChange = useCallback((w: number) => {
    setPanelWidth(w)
    applyPanelLayoutCss(w)
  }, [])

  const onPanelResizeEnd = useCallback((w: number) => {
    setPanelWidth(w)
    applyPanelLayoutCss(w)
    setPanelFitEpoch((n) => n + 1)
  }, [])

  const [orbitDragMode, setOrbitDragMode] = useState<'move' | 'rotate' | 'pan'>(
    'move',
  )
  const skipEngineOnce = useRef(false)
  const startAsBlackRef = useRef(false)
  const [newGameOpen, setNewGameOpen] = useState(false)
  /** Explore line to apply once the board is idle. SAN path wins; UCI is the fallback. */
  const exploreLineRef = useRef<ExploreLineTarget | null>(null)
  const viewportHeightRef = useRef(-1)

  useEffect(() => {
    const apply = () => syncVisualViewport(true, viewportHeightRef)
    syncVisualViewport(false, viewportHeightRef)
    const onVisible = () => {
      if (document.visibilityState === 'visible') apply()
    }
    window.addEventListener('orientationchange', apply)
    window.addEventListener('pageshow', apply)
    document.addEventListener('visibilitychange', onVisible)
    window.visualViewport?.addEventListener('resize', apply)
    window.visualViewport?.addEventListener('scroll', apply)
    return () => {
      window.removeEventListener('orientationchange', apply)
      window.removeEventListener('pageshow', apply)
      document.removeEventListener('visibilitychange', onVisible)
      window.visualViewport?.removeEventListener('resize', apply)
      window.visualViewport?.removeEventListener('scroll', apply)
    }
  }, [])
  const coachAbortRef = useRef<AbortController | null>(null)
  const coachChatAbortRef = useRef<AbortController | null>(null)
  /** Ephemeral drill session id — never written to the URL; reminted per line. */
  const drillChatGameIdRef = useRef<string | null>(null)
  const reviewAbortRef = useRef<AbortController | null>(null)
  const syncingFromUrlRef = useRef(false)
  const applyUrlPgnRef = useRef<(pgn: string) => boolean>(() => false)
  const urlReadyRef = useRef(false)
  const urlHistoryIndexRef = useRef(0)
  const gameIdRef = useRef<string | null>(gameId)
  gameIdRef.current = gameId
  const [urlHistoryIndex, setUrlHistoryIndex] = useState(0)
  const exploreFutureRef = useRef<
    { item: HistoryItem; boardAfter: ReturnType<typeof copyBoard>; turnAfter: Color }[]
  >([])
  const steppingLineRef = useRef(false)
  const [exploreFutureCount, setExploreFutureCount] = useState(0)
  const fpsParentRef = useRef<HTMLDivElement>(null)

  const [drillLine, setDrillLine] = useState<DrillLine | null>(null)
  const [drillOpening, setDrillOpening] = useState<DrillOpeningId>(() => {
    const fromUrl = readOpeningFromUrl()
    if (fromUrl) return fromUrl
    const lineId = readLineFromUrl()
    const fromLine = lineId ? DRILL_LINES.find((l) => l.id === lineId) : undefined
    if (fromLine) return drillOpeningId(fromLine)
    return loadDrillOpening()
  })
  const [drillPlyIndex, setDrillPlyIndex] = useState(0)
  const [drillStatus, setDrillStatus] = useState<
    'idle' | 'playing' | 'complete'
  >('idle')
  const [drillProgress, setDrillProgress] = useState<DrillProgress>(() =>
    loadDrillProgress(),
  )
  const [drillWrongFlash, setDrillWrongFlash] = useState(false)
  const [drillHintRevealed, setDrillHintRevealed] = useState(false)
  const [showDrillSquares, setShowDrillSquares] = useState(loadShowDrillSquares)
  const [drillMistake, setDrillMistake] = useState<{
    from: { x: number; y: number }
    to: { x: number; y: number }
    expectedSan: string
  } | null>(null)
  const [drillMistakes, setDrillMistakes] = useState(false)
  const drillWrongTimerRef = useRef<number | null>(null)
  const drillLiveSnapshotRef = useRef<{
    board: Board
    turn: Color
    history: HistoryItem[]
    playerColor: Color
    gameOver: GameOver | null
  } | null>(null)
  const [drillReview, setDrillReview] = useState<{
    history: HistoryItem[]
    finalBoard: Board
    turn: Color
  } | null>(null)
  /** Temporary danger/idea line on the board; restore snapshot to keep drilling. */
  const [drillPreview, setDrillPreview] = useState<{
    resumeBoard: Board
    resumeTurn: Color
    resumeHistory: HistoryItem[]
    sans: string[]
  } | null>(null)
  /** Undone drill plies for forward scrub while still playing. */
  const drillFutureRef = useRef<
    { item: HistoryItem; boardAfter: Board; turnAfter: Color }[]
  >([])
  const [drillFutureCount, setDrillFutureCount] = useState(0)
  const [openingCard, setOpeningCard] = useState<OpeningCard | null>(null)
  const [openingCardStatus, setOpeningCardStatus] = useState<
    'idle' | 'loading' | 'ready' | 'error'
  >('idle')
  const openingCardReqRef = useRef(0)
  const startDrillLineRef = useRef<(lineId: string) => void>(() => {})


  const turn = useGameState((s) => s.turn)
  const resetTurn = useGameState((s) => s.resetTurn)
  const history = useGameState((s) => s.history)
  const resetHistory = useGameState((s) => s.resetHistory)
  const popHistory = useGameState((s) => s.popHistory)
  const setMovingTo = useGameState((s) => s.setMovingTo)
  const movingTo = useGameState((s) => s.movingTo)

  // Browsing an old position is read-only: the game state (`board`, `turn`) is
  // untouched, only what the board renders and the FEN it analyses follow.
  const liveBrowseIndex =
    !reviewImport && !drillOpen && browsePly != null && browsePly < history.length
      ? browsePly
      : null
  const browsing = liveBrowseIndex != null
  const shownBoard = browsing ? history[liveBrowseIndex].board : board
  const shownTurn = browsing ? history[liveBrowseIndex].piece.color : turn

  const fenHistory =
    reviewImport != null
      ? history.slice(0, scrubIndex)
      : drillStatus === 'complete' && drillReview
        ? drillReview.history.slice(0, drillPlyIndex)
        : browsing
          ? history.slice(0, liveBrowseIndex)
          : history
  const playedSans = useMemo(
    () => historyToSans(reviewImport != null ? history.slice(0, scrubIndex) : history),
    [history, reviewImport, scrubIndex],
  )
  const fen = useMemo(
    () => boardToFen(shownBoard, shownTurn, fenHistory),
    [shownBoard, shownTurn, fenHistory],
  )
  const sharePgn = useMemo(() => {
    if (reviewImport?.pgn) return reviewImport.pgn
    return historyToPgn(history) || fenToSetupPgn(fen)
  }, [fen, history, reviewImport])
  const analysisPgn = useMemo(() => {
    if (reviewImport?.pgn) return reviewImport.pgn
    const future = exploreFutureRef.current.map((step) => step.item)
    return historyToPgn([...history, ...future]) || fenToSetupPgn(fen)
  }, [fen, history, reviewImport, exploreFutureCount])

  // Ignore analysis from a previous FEN (avoids one-frame stale lines after a move).
  const lines =
    analysis && analysis.fen === fen && analysisStatus === 'idle'
      ? analysis.lines
      : []
  const clampedOptionIndex =
    lines.length === 0 ? 0 : Math.min(moveOptionIndex, lines.length - 1)
  const best = lines[clampedOptionIndex] ?? null
  // Review scrubbing has no live search (the engine is busy grading the game),
  // so the bar reads the eval the grading pass already stored for that ply.
  // Clicks on the move list therefore move the bar instantly.
  const reviewAdvantage = useMemo(() => {
    if (!reviewImport || !analysisReport) return null
    if (scrubIndex <= 0) return advantageFromPawns(0, '+0.00')
    const ply = analysisReport.plies[scrubIndex - 1]
    if (!ply || ply.evalPawns == null) return null
    return advantageFromPawns(ply.evalPawns, ply.playedEval ?? null)
  }, [analysisReport, reviewImport, scrubIndex])
  const advantage = useMemo(
    () => reviewAdvantage ?? advantageFromBest(best),
    [best, reviewAdvantage],
  )
  // Two-player auto flip: turn the whole view to whoever is to move. The
  // "pieces" variant keeps the view still and turns the piece models instead.
  const autoFlipBoardSeat: Color | null =
    autoFlip === 'board' && gameMode === 'pvp' && !reviewImport && !drillOpen
      ? turn
      : null
  const preferredSeat: Color =
    autoFlipBoardSeat ??
    reviewImport?.playerColor ??
    (drillOpen && drillLine?.side ? drillLine.side : playerColor)
  const [viewSeat, setViewSeat] = useState<Color>(preferredSeat)
  const [seatSpinning, setSeatSpinning] = useState(false)
  useEffect(() => {
    setViewSeat(preferredSeat)
  }, [preferredSeat])
  const seatYaw = viewSeat === 'black' ? Math.PI : 0
  const pieceYaw =
    autoFlip === 'pieces' &&
    gameMode === 'pvp' &&
    !reviewImport &&
    !drillOpen &&
    turn !== viewSeat
      ? Math.PI
      : 0
  const explorerTip = useExplorerEngineMove(fen, viewSeat)
  const explorerReady =
    explorerTip.fen === fen && explorerTip.status !== 'loading'
  const explorerSquares = useMemo(() => {
    if (!explorerReady || !explorerTip.bestUci) return null
    const squares = uciToSquares(explorerTip.bestUci)
    if (!squares) return null
    return {
      from: squareToPosition(squares.from),
      to: squareToPosition(squares.to),
    }
  }, [explorerReady, explorerTip.bestUci])
  const analysisReadyForFen =
    analysisStatus === 'idle' &&
    !!analysis &&
    analysis.fen === fen &&
    lines.length > 0

  const [fenDraft, setFenDraft] = useState(fen)

  useEffect(() => {
    setFenDraft(fen)
  }, [fen])

  useEffect(() => {
    // A visit with no game and no position must not grow a query string.
    // gameId is written when a game is created (New game, import, coach).
    if (!gameId && !sharePgn.trim()) return
    const id = gameId ?? ''
    if (reviewImport) {
      // Scrubbing shouldn't flood browser history — the URL keeps the full game PGN.
      replaceGameInUrl(sharePgn, id, urlHistoryIndexRef.current)
      return
    }
    if (!urlReadyRef.current) {
      urlReadyRef.current = true
      replaceGameInUrl(sharePgn, id, 0)
      urlHistoryIndexRef.current = 0
      setUrlHistoryIndex(0)
      return
    }
    if (syncingFromUrlRef.current) {
      syncingFromUrlRef.current = false
      replaceGameInUrl(sharePgn, id, urlHistoryIndexRef.current)
      return
    }
    const nextIdx = urlHistoryIndexRef.current + 1
    if (pushGameToUrl(sharePgn, id, nextIdx)) {
      urlHistoryIndexRef.current = nextIdx
      setUrlHistoryIndex(nextIdx)
    }
  }, [sharePgn, gameId, reviewImport])

  useEffect(() => {
    return useGameState.subscribe((state, prev) => {
      if (state.history === prev.history) return
      if (steppingLineRef.current) {
        steppingLineRef.current = false
        return
      }
      if (exploreFutureRef.current.length === 0) return
      exploreFutureRef.current = []
      setExploreFutureCount(0)
    })
  }, [])

  useEffect(() => {
    if (!gameOver) setEndgameDismissed(false)
  }, [gameOver])

  const applyFen = useCallback((raw: string) => {
    const parsed = fenToGame(raw)
    if (!parsed) return false
    setBoard(parsed.board)
    useGameState.setState({
      turn: parsed.turn,
      history: parsed.history,
      movingTo: null,
    })
    setSelected(null)
    setMoves([])
    setGameOver(null)
    setEndgameDismissed(false)
    setPendingEngineMove(null)
    setAnalysis(null)
    setMoveOptionIndex(0)
    setReviewImport(null)
    setScrubIndex(0)
    setAnalysisReport(null)
    setCoachExplanation(null)
    setCoachStatus('idle')
    setCoachError(null)
    setCoachChat([])
    setCoachChatStatus('idle')
    setCoachChatError(null)
    setCoachReviewMode(false)
    skipEngineOnce.current = false
    return true
  }, [])

  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      const state = event.state as UrlGameState | null
      const pgnFromUrl = readPgnFromUrl() ?? state?.pgn ?? ''
      const fenFromUrl = readFenFromUrl() ?? state?.fen ?? ''
      const idFromUrl = readGameIdFromUrl() ?? state?.gameId ?? gameIdRef.current
      syncingFromUrlRef.current = true
      const idx = typeof state?.idx === 'number' ? state.idx : 0
      urlHistoryIndexRef.current = idx
      setUrlHistoryIndex(idx)
      if (idFromUrl && idFromUrl !== gameIdRef.current) setGameId(idFromUrl)
      setPanel(readPanelFromUrl() ?? state?.panel ?? null)
      const appliedPgn = pgnFromUrl ? applyUrlPgnRef.current(pgnFromUrl) : false
      if (!appliedPgn) applyFen(fenFromUrl || START_FEN)
      const lineRef = readLineFromUrl() ?? state?.line ?? null
      const opening = readOpeningFromUrl() ?? state?.opening ?? null
      const panelNow = readPanelFromUrl() ?? state?.panel ?? null
      if (panelNow === 'drill') {
        if (opening === 'italian' || opening === 'caro-kann') {
          setDrillOpening(opening)
        }
        if (
          lineRef &&
          (!opening || opening === 'italian' || opening === 'caro-kann')
        ) {
          startDrillLineRef.current(lineRef)
        }
      }
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [applyFen])

  const onAnalysisTab = useCallback((next: 'explore' | 'games') => {
    const id: PanelId = next === 'games' ? 'my-games' : 'explore'
    setPanel(id)
    replacePanelInUrl(id)
  }, [])

  const openPanel = useCallback((next: PanelId | null) => {
    setPanel(next)
    // Re-open drill with the remembered line in the URL (and picker).
    if (next === 'drill' && drillLine) {
      const opening = drillOpeningId(drillLine)
      setDrillOpening(opening)
      replaceDrillInUrl(opening, drillLine.id)
      return
    }
    replacePanelInUrl(next)
    // Game panel needs gameId in the URL for session resume.
    if (next === 'game' && gameId) {
      replaceGameInUrl(sharePgn, gameId, urlHistoryIndexRef.current)
    }
  }, [drillLine, sharePgn, gameId])

  // Delay best-move arrow after analysis is ready (coach tip 3 still shows immediately).
  useEffect(() => {
    setBestMoveDelayElapsed(false)
    if (!showBestMove || !analysisReadyForFen) return
    // The delay is thinking time on your turn. On the other side, show the
    // arrow as soon as the search finishes.
    if (bestMoveDelaySec <= 0 || turn !== playerColor) {
      setBestMoveDelayElapsed(true)
      return
    }
    const timer = window.setTimeout(
      () => setBestMoveDelayElapsed(true),
      bestMoveDelaySec * 1000,
    )
    return () => window.clearTimeout(timer)
  }, [fen, showBestMove, bestMoveDelaySec, analysisReadyForFen, turn, playerColor])

  const showBestArrow = showBestMove && bestMoveDelayElapsed

  const drillHintSquares = useMemo(() => {
    if (
      !drillLine ||
      drillStatus !== 'playing' ||
      !isPlayerPly(drillPlyIndex, drillLine.side ?? 'white')
    ) {
      return null
    }
    const san = expectedSan(drillLine, drillPlyIndex)
    if (!san) return null
    return squaresForSan(board, history, turn, san)
  }, [board, drillLine, drillPlyIndex, drillStatus, history, turn])

  const reviewHighlight = useMemo(() => {
    if (!reviewImport) return undefined
    return playedMoveAtPly(reviewImport.history, scrubIndex)
  }, [reviewImport, scrubIndex])

  /** Browsing a live game marks the move that led to the shown position. */
  const browseHighlight = useMemo(() => {
    if (liveBrowseIndex == null || liveBrowseIndex <= 0) return null
    const ply = history[liveBrowseIndex - 1]
    return ply ? { from: ply.from, to: ply.to } : null
  }, [history, liveBrowseIndex])

  const reviewArrow = useMemo(() => {
    if (!reviewImport || !analysisReport || scrubIndex <= 0) return null
    // scrubIndex is the position after the selected move, so that move's
    // engine best is the previous ply.
    const uci = analysisReport.plies[scrubIndex - 1]?.bestUci
    if (!uci || uci.length < 4) return null
    return {
      from: squareToPosition(uci.slice(0, 2)),
      to: squareToPosition(uci.slice(2, 4)),
    }
  }, [analysisReport, reviewImport, scrubIndex])
  const [previewArrow, setPreviewArrow] = useState<{
    from: Position
    to: Position
  } | null>(null)
  const stockfishSquares =
    showBestArrow && best
      ? { from: squareToPosition(best.from), to: squareToPosition(best.to) }
      : null
  // Explorer engine move owns the green squares. While that request is still
  // out, leave them blank so Stockfish, the drill book, and the review arrow
  // cannot flash a different move. After the explorer answers with no saved
  // score, those older tips are the fallback.
  const fallbackSquares = explorerReady
    ? (drillHintSquares ?? reviewArrow ?? stockfishSquares)
    : null
  // The setting hides every green recommendation rectangle. The explorer
  // engine move owns them in live play; the drill book and review arrow are
  // study aids, so they stay visible even when the setting is off. Drills
  // have their own toggle that hides every green rectangle in the drill panel.
  const recommendationSquares =
    drillOpen && !showDrillSquares
      ? null
      : showBestMove
        ? (explorerSquares ?? fallbackSquares)
        : (drillHintSquares ?? reviewArrow ?? null)
  const tipFrom = previewArrow?.from ?? recommendationSquares?.from ?? null
  const tipTo = previewArrow?.to ?? recommendationSquares?.to ?? null
  // ★ is the saved explorer-engine move. Green squares still fall back to
  // the book, the review arrow, or Stockfish when that score is missing.
  // The explorer table follows the side the board is viewed from.
  const recommendedUci = explorerReady ? explorerTip.perspectiveBestUci : null

  const endOutcome = outcomeFromResult(gameOver, playerColor)
  const scrubbingImport =
    !!reviewImport && scrubIndex < reviewImport.history.length
  const terminalOver = !!gameOver && !scrubbingImport
  const drillActive = drillStatus === 'playing' || drillStatus === 'complete'
  const reviewing = !!reviewImport
  // Computer answers only in a live game. Browse and review leave the move to you.
  const computerReplies = computerShouldReply({
    mode: gameMode,
    panel,
    reviewing,
    drillActive,
    gameOver: !!gameOver,
  })
  const playBothSides = userMovesEitherSide({ mode: gameMode, panel, reviewing })

  // Best-move search runs for whoever is to move. It uses its own Stockfish
  // instance so the opponent's reply is not stuck behind this deeper search.
  // Skip the other side when the arrow is off — the coach only needs your turn.
  useEffect(() => {
    if (terminalOver || drillOpen || reviewImport) {
      setAnalysis(null)
      setMoveOptionIndex(0)
      setAnalysisStatus('idle')
      return
    }
    // Two-player games have no “your turn”: search for both colors.
    if (!playBothSides && turn !== playerColor && !showBestMove) {
      setAnalysis(null)
      setMoveOptionIndex(0)
      setAnalysisStatus('idle')
      return
    }
    // Drop previous position’s move immediately so coach/arrow never use a stale best.
    setAnalysis(null)
    setMoveOptionIndex(0)
    setAnalysisStatus('loading')
    setAnalysisError(null)

    const analyzedFen = fen
    const controller = new AbortController()
    let cancelled = false
    const timer = window.setTimeout(async () => {
      try {
        const result = await stockfishAnalysis.getBestMove(
          analyzedFen,
          controller.signal,
        )
        if (cancelled) return
        setAnalysis({ fen: analyzedFen, lines: result.lines })
        setMoveOptionIndex(0)
        setAnalysisStatus('idle')
      } catch (err) {
        if (cancelled || (err instanceof DOMException && err.name === 'AbortError'))
          return
        setAnalysis(null)
        setMoveOptionIndex(0)
        setAnalysisStatus('error')
        setAnalysisError(
          err instanceof Error ? err.message : 'Failed to get best move',
        )
      }
    }, 250)
    return () => {
      cancelled = true
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [
    fen,
    terminalOver,
    turn,
    playerColor,
    playBothSides,
    drillOpen,
    reviewImport,
    showBestMove,
  ])

  // Wipe position-specific tips when the board changes (keep chat).
  // Imported review scrubbing / coach review mode must keep the recap.
  useEffect(() => {
    coachAbortRef.current?.abort()
    coachAbortRef.current = null
    if (coachReviewMode || reviewImport) return
    setCoachExplanation(null)
    setCoachStatus('idle')
    setCoachError(null)
    setCoachReviewMode(false)
    reviewAbortRef.current?.abort()
  }, [fen, coachReviewMode, reviewImport])

  // Opponent Stockfish replies — live games only. See computerShouldReply.
  useEffect(() => {
    // Browsing an earlier position pauses the engine: it must not answer the
    // position you are looking at, and it resumes when you return to live.
    if (!computerReplies || movingTo || pendingEngineMove || browsing) {
      // Studying a line: drop a queued free-play reply. A drill preview
      // stays queued so the danger line can still play itself.
      if (analysisOpen && pendingEngineMove && !drillActive && !drillOpen) {
        setPendingEngineMove(null)
      }
      return
    }
    if (turn === playerColor) return
    // A URL with no position stays the initial board. Stockfish must not
    // play White's first move and then write that pgn onto the empty link.
    if (history.length === 0 && !readPgnFromUrl() && !readFenFromUrl()) {
      if (!(startAsBlackRef.current && playerColor === 'black')) return
      startAsBlackRef.current = false
    }
    if (skipEngineOnce.current) {
      skipEngineOnce.current = false
      return
    }

    let cancelled = false
    setOpponentThinking(true)
    const timer = window.setTimeout(async () => {
      try {
        const engineMove = await stockfishOpponent.getMove(fen, strength)
        if (cancelled) return
        const from = squareToPosition(engineMove.from)
        const to = squareToPosition(engineMove.to)
        const pieceTile = getTile(board, from)
        if (!pieceTile?.piece) {
          setOpponentThinking(false)
          return
        }
        const legal = movesForPiece({
          piece: pieceTile.piece,
          board,
          propagateDetectCheck: true,
        })
        const match = legal.find(
          (m) => m.newPosition.x === to.x && m.newPosition.y === to.y,
        )
        if (!match) {
          setOpponentThinking(false)
          return
        }
        // Keep the reply in hand until that side's best-move arrow is on the board.
        if (showBestMoveRef.current) {
          heldEngineMoveRef.current = match
          setHeldEngineMove(match)
          return
        }
        setPendingEngineMove(match)
      } catch {
        /* ignore */
      } finally {
        if (!cancelled && !heldEngineMoveRef.current) setOpponentThinking(false)
      }
    }, 400)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
      setOpponentThinking(false)
      heldEngineMoveRef.current = null
      setHeldEngineMove(null)
    }
  }, [
    turn,
    playerColor,
    history,
    fen,
    strength,
    board,
    gameOver,
    movingTo,
    pendingEngineMove,
    reviewImport,
    drillActive,
    drillOpen,
    analysisOpen,
    showBestMove,
    computerReplies,
    browsing,
  ])

  // Switching to two players mid-game must drop any queued engine reply.
  useEffect(() => {
    if (gameMode !== 'pvp') return
    heldEngineMoveRef.current = null
    setHeldEngineMove(null)
    setPendingEngineMove(null)
    setOpponentThinking(false)
  }, [gameMode])

  // Play the held reply once the green recommendation is on the board.
  // An explorer engine move counts. Stockfish is only the fallback.
  useEffect(() => {
    if (!heldEngineMove) return
    const release = () => {
      const move = heldEngineMove
      heldEngineMoveRef.current = null
      setHeldEngineMove(null)
      setOpponentThinking(false)
      setPendingEngineMove(move)
    }
    if (!showBestMove || analysisStatus === 'error') {
      release()
      return
    }
    if (explorerSquares) {
      const timer = window.setTimeout(release, 800)
      return () => window.clearTimeout(timer)
    }
    if (!explorerReady || !showBestArrow) return
    const timer = window.setTimeout(release, 800)
    return () => window.clearTimeout(timer)
  }, [
    heldEngineMove,
    showBestMove,
    showBestArrow,
    analysisStatus,
    explorerReady,
    explorerSquares,
  ])

  // Leaving Drill restores the game you paused, and keeps the selected line
  // in the picker. Explorer is the exception: an in-progress drill stays on
  // the board so both panels show the same position. The coach thread is
  // shared with Explorer, so a panel switch does not clear it.
  useEffect(() => {
    if (drillOpen) return
    if (
      (panel === 'explore' || panel === 'analysis') &&
      drillLiveSnapshotRef.current
    ) {
      return
    }
    const snap = drillLiveSnapshotRef.current
    drillLiveSnapshotRef.current = null
    if (snap) {
      setBoard(copyBoard(snap.board))
      useGameState.setState({
        turn: snap.turn,
        history: snap.history,
        movingTo: null,
      })
      setPlayerColor(snap.playerColor)
      setGameOver(snap.gameOver)
      setPendingEngineMove(null)
      setSelected(null)
      setMoves([])
      skipEngineOnce.current = true
    }
    setDrillPlyIndex(0)
    setDrillStatus('idle')
    setDrillHintRevealed(false)
    setDrillWrongFlash(false)
    setDrillMistake(null)
    setDrillMistakes(false)
    setDrillReview(null)
    setDrillPreview(null)
    drillFutureRef.current = []
    setDrillFutureCount(0)
    if (drillWrongTimerRef.current != null) {
      window.clearTimeout(drillWrongTimerRef.current)
      drillWrongTimerRef.current = null
    }
  }, [drillOpen, panel])

  // After each completed ply in a drill, advance index / finish line
  useEffect(() => {
    if (!drillLine || drillStatus !== 'playing' || movingTo) return
    if (drillMistake || drillPreview) return
    if (history.length !== drillPlyIndex + 1) return

    // Either side just moved. The book move is required; a wrong one lands,
    // then the coach asks to try again. The computer does not play Black.
    const expected = expectedSan(drillLine, drillPlyIndex)
    const last = history[history.length - 1]
    if (
      expected &&
      last &&
      !historyItemMatchesSan(last, history.slice(0, -1), expected)
    ) {
      drillFutureRef.current = []
      setDrillFutureCount(0)
      setDrillMistakes(true)
      setDrillMistake({
        from: last.from,
        to: last.to,
        expectedSan: expected,
      })
      return
    }

    // New play (not scrub-forward) clears the redo buffer.
    if (drillFutureRef.current.length > 0) {
      drillFutureRef.current = []
      setDrillFutureCount(0)
    }

    const next = drillPlyIndex + 1
    if (next >= drillLine.moves.length) {
      setDrillPlyIndex(next)
      setDrillStatus('complete')
      setDrillHintRevealed(false)
      setPendingEngineMove(null)
      setDrillReview({
        history: [...history],
        finalBoard: copyBoard(board),
        turn,
      })
      if (!drillMistakes) {
        const updated = recordLineClear(drillProgress, drillLine.id)
        setDrillProgress(updated)
        saveDrillProgress(updated)
      } else if (!drillProgress.discovered.includes(drillLine.id)) {
        const updated: DrillProgress = {
          ...drillProgress,
          discovered: [...drillProgress.discovered, drillLine.id],
        }
        setDrillProgress(updated)
        saveDrillProgress(updated)
      }
      return
    }
    setDrillPlyIndex(next)
    setDrillHintRevealed(false)
  }, [
    board,
    drillLine,
    drillStatus,
    drillPlyIndex,
    drillMistake,
    drillMistakes,
    drillPreview,
    drillProgress,
    history,
    movingTo,
    turn,
  ])
  // Drill opponent: play their book moves so the human only moves their side.
  // Without this, a Caro-Kann line starts on White's move and looks stuck.
  useEffect(() => {
    if (!drillLine || drillStatus !== 'playing') return
    if (drillMistake || drillPreview) return
    if (movingTo || pendingEngineMove) return
    if (isPlayerPly(drillPlyIndex, drillLine.side ?? 'white')) return
    if (history.length !== drillPlyIndex) return
    const san = expectedSan(drillLine, drillPlyIndex)
    if (!san) return
    const timer = window.setTimeout(() => {
      const move = sanToBoardMove(board, history, turn, san)
      if (move) setPendingEngineMove(move)
    }, 600)
    return () => window.clearTimeout(timer)
  }, [
    board,
    drillLine,
    drillMistake,
    drillPlyIndex,
    drillPreview,
    drillStatus,
    history,
    movingTo,
    pendingEngineMove,
    turn,
  ])

  // Danger/idea preview plays its own short line. That is a button the
  // person pressed, not Black answering a game.
  useEffect(() => {
    if (!drillPreview) return
    if (movingTo || pendingEngineMove) return
    const applied = history.length - drillPreview.resumeHistory.length
    if (applied < 0 || applied >= drillPreview.sans.length) return
    const san = drillPreview.sans[applied]
    const delayMs = applied === 0 ? 0 : 1000
    const timer = window.setTimeout(() => {
      const move = sanToBoardMove(board, history, turn, san)
      if (move) setPendingEngineMove(move)
    }, delayMs)
    return () => window.clearTimeout(timer)
  }, [board, drillPreview, history, movingTo, pendingEngineMove, turn])

  const validateDrillMove = useCallback(
    (_move: Move) => {
      if (!drillLine || drillStatus !== 'playing') return true
      if (drillMistake || drillPreview) return false
      // Either color may move on its turn. A wrong book move lands, then
      // the coach asks to try again.
      return true
    },
    [drillLine, drillMistake, drillPreview, drillStatus],
  )

  function startDrillPreview() {
    if (drillPreview || drillMistake || drillStatus !== 'playing') return
    if (!drillLine) return
    const sans = drillPlyPreview(drillLine.moves[drillPlyIndex])
    if (!sans) return
    setSelected(null)
    setMoves([])
    setPendingEngineMove(null)
    setGameOver(null)
    setEndgameDismissed(true)
    setDrillPreview({
      resumeBoard: copyBoard(board),
      resumeTurn: turn,
      resumeHistory: [...history],
      sans,
    })
  }

  function exitDrillPreview() {
    if (!drillPreview) return
    skipEngineOnce.current = true
    setPendingEngineMove(null)
    setSelected(null)
    setMoves([])
    setGameOver(null)
    setEndgameDismissed(true)
    setBoard(copyBoard(drillPreview.resumeBoard))
    useGameState.setState({
      history: drillPreview.resumeHistory,
      turn: drillPreview.resumeTurn,
      movingTo: null,
    })
    setDrillPreview(null)
  }

  function retryDrillMistake() {
    if (!drillMistake || history.length === 0) return
    const last = history[history.length - 1]
    skipEngineOnce.current = true
    setBoard(copyBoard(last.board))
    popHistory()
    useGameState.setState({ turn: last.piece.color, movingTo: null })
    setDrillMistake(null)
    setDrillWrongFlash(false)
    setSelected(null)
    setMoves([])
    setPendingEngineMove(null)
  }

  function clearCoachThread() {
    coachAbortRef.current?.abort()
    coachAbortRef.current = null
    coachChatAbortRef.current?.abort()
    coachChatAbortRef.current = null
    setCoachChat([])
    setCoachChatStatus('idle')
    setCoachChatError(null)
    setCoachExplanation(null)
    setCoachStatus('idle')
    setCoachError(null)
    setCoachReviewMode(false)
  }

  function startDrillLine(lineId: string) {
    const line =
      DRILL_LINES.find((l) => l.id === lineId) ??
      DRILL_LINES.find((l) => l.name === lineId) ??
      null
    if (!line) return
    if (!drillLiveSnapshotRef.current) {
      drillLiveSnapshotRef.current = {
        board: copyBoard(board),
        turn,
        history: [...history],
        playerColor,
        gameOver,
      }
    }
    skipEngineOnce.current = true
    // Fresh chat UI + ephemeral session for this line (does not survive refresh).
    clearCoachThread()
    drillChatGameIdRef.current = null
    setReviewImport(null)
    setScrubIndex(0)
    setAnalysisReport(null)
    setBoard(createBoard())
    setSelected(null)
    setMoves([])
    setGameOver(null)
    setEndgameDismissed(true)
    setMovingTo(null)
    setPendingEngineMove(null)
    resetHistory()
    resetTurn()
    setPlayerColor(line.side ?? 'white')
    const opening = drillOpeningId(line)
    setDrillOpening(opening)
    saveDrillOpening(opening)
    setDrillLine(line)
    setDrillPlyIndex(0)
    setDrillStatus('playing')
    setDrillMistakes(false)
    setDrillHintRevealed(false)
    setDrillWrongFlash(false)
    setDrillMistake(null)
    setDrillReview(null)
    setDrillPreview(null)
    drillFutureRef.current = []
    setDrillFutureCount(0)
    setPanel('drill')
    replaceDrillInUrl(drillOpeningId(line), line.id)

    const req = ++openingCardReqRef.current
    // Keep the hand-authored summary visible; upgrade blurb when Turso/cache returns.
    setOpeningCard(null)
    setOpeningCardStatus('loading')
    void fetchOpeningCard(line)
      .then((card) => {
        if (openingCardReqRef.current !== req) return
        setOpeningCard(card)
        setOpeningCardStatus('ready')
      })
      .catch(() => {
        if (openingCardReqRef.current !== req) return
        setOpeningCard(null)
        setOpeningCardStatus('error')
      })
  }

  // Restore drill opening/line from the URL (refresh / shared link).
  startDrillLineRef.current = startDrillLine
  const drillBootstrapped = useRef(false)
  useEffect(() => {
    if (drillBootstrapped.current) return
    drillBootstrapped.current = true
    if (readPanelFromUrl() !== 'drill') return
    const opening = readOpeningFromUrl()
    if (opening) setDrillOpening(opening)
    const lineRef = readLineFromUrl()
    if (!lineRef) return
    if (opening && opening !== 'italian' && opening !== 'caro-kann') return
    startDrillLineRef.current(lineRef)
  }, [])

  function selectDrillOpening(next: DrillOpeningId) {
    setDrillOpening(next)
    saveDrillOpening(next)
    const current = drillLine
    const fits = current != null && drillOpeningId(current) === next
    if (!fits) {
      setDrillLine(null)
      setDrillStatus('idle')
      setDrillPlyIndex(0)
      setDrillHintRevealed(false)
      setDrillWrongFlash(false)
      setDrillMistake(null)
      setDrillMistakes(false)
      setDrillReview(null)
      setDrillPreview(null)
      drillFutureRef.current = []
      setDrillFutureCount(0)
      setPendingEngineMove(null)
      setOpeningCard(null)
      setOpeningCardStatus('idle')
      clearCoachThread()
    }
    replaceDrillInUrl(next, fits && current ? current.id : null)
  }

  function restartDrill() {
    if (drillLine) startDrillLine(drillLine.id)
  }

  function scrubDrillTo(index: number) {
    if (movingTo || !drillLine) return

    if (drillStatus === 'complete') {
      if (!drillReview) return
      const next = Math.max(0, Math.min(index, drillReview.history.length))
      const pos = positionAtPly(drillReview, next)
      setDrillPlyIndex(next)
      setBoard(pos.board)
      useGameState.setState({
        turn: pos.turn,
        history: drillReview.history.slice(0, next),
        movingTo: null,
      })
      setSelected(null)
      setMoves([])
      setPendingEngineMove(null)
      return
    }

    if (drillStatus !== 'playing') return

    let hist = history
    let boardNow = board
    let turnNow = turn
    if (drillPreview) {
      hist = drillPreview.resumeHistory
      boardNow = drillPreview.resumeBoard
      turnNow = drillPreview.resumeTurn
      setDrillPreview(null)
    }

    const future = drillFutureRef.current
    const total = hist.length + future.length
    const next = Math.max(0, Math.min(index, total))

    skipEngineOnce.current = true
    setPendingEngineMove(null)
    setSelected(null)
    setMoves([])
    setDrillMistake(null)
    setDrillWrongFlash(false)
    setDrillHintRevealed(false)
    setGameOver(null)

    if (next === hist.length) {
      setBoard(copyBoard(boardNow))
      useGameState.setState({ history: hist, turn: turnNow, movingTo: null })
      setDrillPlyIndex(next)
      setDrillFutureCount(future.length)
      return
    }

    if (next < hist.length) {
      const kept = hist.slice(0, next)
      const removed = hist.slice(next)
      for (let i = removed.length - 1; i >= 0; i -= 1) {
        const item = removed[i]
        future.unshift({
          item,
          boardAfter:
            i === removed.length - 1
              ? copyBoard(boardNow)
              : copyBoard(removed[i + 1].board),
          turnAfter:
            i === removed.length - 1 ? turnNow : removed[i + 1].piece.color,
        })
        boardNow = item.board
        turnNow = item.piece.color
      }
      setBoard(copyBoard(boardNow))
      useGameState.setState({ history: kept, turn: turnNow, movingTo: null })
    } else {
      const kept = hist.slice()
      while (kept.length < next && future.length > 0) {
        const step = future.shift()
        if (!step) break
        kept.push(step.item)
        boardNow = step.boardAfter
        turnNow = step.turnAfter
      }
      setBoard(copyBoard(boardNow))
      useGameState.setState({ history: kept, turn: turnNow, movingTo: null })
    }

    drillFutureRef.current = future
    setDrillFutureCount(future.length)
    setDrillPlyIndex(next)
  }
  const askCoach = useCallback(async () => {
    if (coachStatus === 'loading') return
    // Only after analysis for THIS fen is ready — never the opponent’s turn.
    if (turn !== playerColor) return
    if (
      analysisStatus !== 'idle' ||
      !analysis ||
      analysis.fen !== fen ||
      analysis.lines.length === 0
    ) {
      return
    }

    const engineLines = analysis.lines
    coachAbortRef.current?.abort()
    const controller = new AbortController()
    coachAbortRef.current = controller
    setCoachStatus('loading')
    setCoachError(null)
    setCoachExplanation(null)

    try {
      let id = gameId
      if (!id) {
        id = await mintGameId(controller.signal)
        setGameId(id)
        replaceGameInUrl(sharePgn, id, urlHistoryIndexRef.current)
      }

      const fullmove = fen.split(/\s+/)[5] ?? '?'
      const { Chess } = await import('chess.js')
      const options = []
      for (const line of engineLines) {
        let moveLabel = `${line.from} → ${line.to}`
        try {
          const chess = new Chess(fen)
          const played = chess.move({
            from: line.from,
            to: line.to,
            promotion: line.uci.length > 4 ? line.uci[4] : undefined,
          })
          if (!played) continue
          moveLabel = `${played.san} (${line.from} → ${line.to})`
        } catch {
          continue
        }
        options.push({
          bestMove: `${line.uci} = ${moveLabel}`,
          from: line.from,
          to: line.to,
          evalLabel: line.evalLabel,
          line: line.line,
        })
      }

      if (options.length === 0) {
        throw new Error(
          'Analysis moves don’t match this position yet — try again',
        )
      }

      const res = await fetch('/api/explain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          fen,
          options,
          gameId: id,
          plyHint: `about move ${fullmove}, White=${turn === 'white' ? 'to play' : 'waiting'}, Black=${turn === 'black' ? 'to play' : 'waiting'} (${turn} to play; ${history.length} plies recorded this session)`,
          openingLineId: drillOpen && drillLine ? drillLine.id : undefined,
        }),
      })
      if (!res.ok || !res.body) throw new Error(`Explain failed (${res.status})`)

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let assembled = ''
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const parts = buffer.split('\n')
        buffer = parts.pop() ?? ''
        for (const line of parts) {
          if (!line.startsWith('data:')) continue
          const payload = JSON.parse(line.slice(5).trim()) as {
            type: string
            text?: string
            error?: string
          }
          if (payload.type === 'delta' && payload.text) {
            assembled += payload.text
          } else if (payload.type === 'done') {
            if (payload.text) assembled = payload.text
          } else if (payload.type === 'error') {
            throw new Error(payload.error || 'Explain failed')
          }
        }
      }

      const explained = parseCoachExplain(assembled)
      if (!explained?.explanation) {
        throw new Error('Coach reply was not in the expected format')
      }
      setCoachExplanation(explained.explanation)
      setCoachStatus('idle')
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return
      setCoachStatus('error')
      setCoachError(err instanceof Error ? err.message : 'Ask coach failed')
    }
  }, [
    analysis,
    analysisStatus,
    coachStatus,
    fen,
    gameId,
    sharePgn,
    history.length,
    playerColor,
    turn,
    drillOpen,
    drillLine,
  ])

  const sendCoachChat = useCallback(
    async (question: string) => {
      // Sloppy notation ("bxe5" for a bishop capture) is read as a pawn move and
      // gets lectured about instead of answered, so fix any token that matches a
      // legal move before it reaches the model.
      const q = normalizeMoveNotation(
        question.trim(),
        analysisReport ? [fen, ...analysisReport.plies.map((ply) => ply.fen)] : fen,
      )
      if (!q || coachChatStatus === 'loading') return
      const analysisCoach = analysisOpen && !!analysisReport
      const exploreStudy = panel === 'explore' || panel === 'analysis'
      if (
        gameMode !== 'pvp' &&
        !coachReviewMode &&
        !drillOpen &&
        !exploreStudy &&
        !analysisCoach &&
        !reviewImport &&
        turn !== playerColor
      )
        return

      coachChatAbortRef.current?.abort()
      const controller = new AbortController()
      coachChatAbortRef.current = controller

      // A double-fired send (a row button plus a form submit) used to leave an
      // empty bubble in the thread. Ignore a repeat of the last question while
      // it is still being answered.
      const prior = coachChatRef.current[coachChatRef.current.length - 1]
      if (prior?.role === 'user' && prior.text === q) return

      const userId = `u-${Date.now()}`
      const assistantId = `a-${Date.now()}`
      setCoachChat((prev) => [
        ...prev,
        { id: userId, role: 'user', text: q },
        { id: assistantId, role: 'assistant', text: '' },
      ])
      setCoachChatStatus('loading')
      setCoachChatError(null)

      try {
        let id: string
        const drillSession =
          !!drillLine && (drillStatus === 'playing' || drillStatus === 'complete')
        if (drillOpen || drillSession) {
          // Drill chats are ephemeral — never reuse free-play gameId or write to URL.
          id = drillChatGameIdRef.current ?? (await mintGameId(controller.signal))
          drillChatGameIdRef.current = id
        } else {
          id = gameId ?? (await mintGameId(controller.signal))
          if (!gameId) {
            setGameId(id)
            replaceGameInUrl(sharePgn, id, urlHistoryIndexRef.current)
          }
        }

        const openingCatalog = analysisCoach
          ? DRILL_LINES.map((line) => ({
              id: line.id,
              name: line.name,
              eco: line.eco,
              summary: line.summary,
              moves: line.moves.map((m) => m.san).join(' '),
            }))
          : undefined

        const res = await fetch('/api/coach-chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            gameId: id,
            fen,
            question: q,
            bestMove: best
              ? `${best.uci} (${best.from} → ${best.to})`
              : undefined,
            evalLabel: best?.evalLabel,
            explanation: coachExplanation ?? undefined,
            engineLines: lines.slice(0, 3).map((l) => ({
              uci: l.uci,
              from: l.from,
              to: l.to,
              evalLabel: l.evalLabel,
            })),
            openingLineId:
              drillLine &&
              (drillOpen ||
                drillStatus === 'playing' ||
                drillStatus === 'complete')
                ? drillLine.id
                : undefined,
            linePly: drillLine ? drillPlyIndex : undefined,
            linePgn: drillLine
              ? drillLine.moves
                  .slice(0, drillPlyIndex)
                  .map((m, i) =>
                    i % 2 === 0 ? `${Math.floor(i / 2) + 1}.${m.san}` : m.san,
                  )
                  .join(' ')
              : undefined,
            lineNext: drillLine?.moves[drillPlyIndex]?.san,
            openingCatalog,
            reviewBrief: analysisReport
              ? formatReviewBriefForCoach(analysisReport)
              : reviewImport
                ? `You played as ${reviewImport.playerColor === 'white' ? 'White' : 'Black'}.`
                : undefined,
            playerColor:
              analysisReport?.playerColor ?? reviewImport?.playerColor,
            messages: coachChat.slice(-8).map(({ role, text }) => ({
              role,
              text,
            })),
            thinking: loadCoachThinking(),
          }),
        })
        if (!res.ok || !res.body) {
          throw new Error(`Chat failed (${res.status})`)
        }

        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        let assembled = ''
        let thoughts = ''
        let sawDone = false
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const parts = buffer.split('\n')
          buffer = parts.pop() ?? ''
          for (const line of parts) {
            if (!line.startsWith('data:')) continue
            const payload = JSON.parse(line.slice(5).trim()) as {
              type: string
              text?: string
              error?: string
            }
            if (payload.type === 'delta' && payload.text) {
              assembled += payload.text
              const snapshot = assembled
              setCoachChat((prev) =>
                prev.map((m) =>
                  m.id === assistantId ? { ...m, text: snapshot } : m,
                ),
              )
            } else if (payload.type === 'thinking' && payload.text) {
              // Hidden scratchpad: kept beside the answer, never in it.
              thoughts += payload.text
              const snapshot = thoughts
              setCoachChat((prev) =>
                prev.map((m) =>
                  m.id === assistantId ? { ...m, thinking: snapshot } : m,
                ),
              )
            } else if (payload.type === 'done') {
              sawDone = true
              if (payload.text) assembled = payload.text
              const snapshot = assembled
              setCoachChat((prev) =>
                prev.map((m) =>
                  m.id === assistantId ? { ...m, text: snapshot } : m,
                ),
              )
            } else if (payload.type === 'error') {
              throw new Error(payload.error || 'Chat failed')
            }
          }
        }

        if (!assembled.trim()) {
          throw new Error(
            sawDone
              ? 'The coach had nothing to add. Ask again.'
              : 'The coach timed out before it answered. Ask again, or try a shorter question.',
          )
        }
        setCoachChatStatus('idle')
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return
        setCoachChatStatus('error')
        setCoachChatError(
          friendlyFetchError(err) ??
            (err instanceof Error ? err.message : 'Chat failed'),
        )
        setCoachChat((prev) =>
          prev.filter((m) => m.id !== assistantId || m.text.trim()),
        )
      }
    },
    [
      analysisOpen,
      analysisReport,
      best,
      coachChatStatus,
      gameMode,
      coachChat,
      coachExplanation,
      coachReviewMode,
      fen,
      gameId,
      sharePgn,
      lines,
      playerColor,
      turn,
      drillOpen,
      drillLine,
      drillStatus,
      panel,
      reviewImport,
    ],
  )

  const reviewGame = useCallback(
    async (override?: {
      playerColor?: Color
      fen?: string
      whiteName?: string | null
      blackName?: string | null
      session?: ImportedGame
    }) => {
      const hist =
        override?.session?.history ?? useGameState.getState().history
      if (reviewBusy || hist.length === 0) return
      const color =
        override?.playerColor ??
        override?.session?.playerColor ??
        reviewImport?.playerColor ??
        playerColor
      setPlayerColor(color)
      localStorage.setItem(COLOR_KEY, color)
      const reviewFen =
        override?.fen ??
        override?.session?.finalFen ??
        reviewImport?.finalFen ??
        fen
      const whiteName =
        override?.whiteName ??
        override?.session?.whiteName ??
        reviewImport?.whiteName ??
        null
      const blackName =
        override?.blackName ??
        override?.session?.blackName ??
        reviewImport?.blackName ??
        null

      reviewAbortRef.current?.abort()
      const controller = new AbortController()
      reviewAbortRef.current = controller
      setReviewBusy(true)
      setReviewError(null)
      setReviewProgress('Building move list…')
      setAnalysisReport(null)
      clearCoachThread()

      let session = override?.session ?? reviewImport
      if (!session) {
        session = {
          history: hist,
          finalBoard: board,
          turn,
          playerColor: color,
          gameOver,
          finalFen: reviewFen,
          whiteName,
          blackName,
          whiteElo: null,
          blackElo: null,
          result: null,
          pgn: historyToPgn(hist) || fenToSetupPgn(reviewFen),
        }
      }
      setReviewImport(session)
      setScrubIndex(session.history.length)

      setEndgameDismissed(true)
      openPanel('my-games')

      try {
        const plies = buildPlyTimeline(hist, color)
        setReviewProgress(`Analyzing moves 0/${plies.length}…`)

        // Progressive report: publish what has been graded so far so the move
        // list and eval graph paint while the engine is still working, and the
        // board/charts stay usable instead of staring at a spinner.
        setCoachExplanation(null)
        setCoachStatus('loading')
        const painted: ReviewPly[] = []
        let lastPaint = 0
        const publish = (force = false) => {
          const now = performance.now()
          if (!force && now - lastPaint < 120) return
          lastPaint = now
          setAnalysisReport({
            plies: painted.slice(),
            summary: buildReportSummary(painted),
            whiteName,
            blackName,
            playerColor: color,
          })
        }
        const paintPly = (ply: ReviewPly, done: number, total: number) => {
          painted.push(ply)
          publish(done === total)
        }

        // The sacrifice pass runs at the same time as the rating pass: two
        // separate WASM workers, so the aggro searches overlap with Stockfish
        // instead of doubling the wait. Its Stockfish pricing calls queue
        // behind the rating calls on the shared engine, which is fine - there
        // are only a handful of them.
        let aggroDone = 0
        let aggroTotal = 0
        const aggroPromise = attachAggroMoves(
          plies,
          controller.signal,
          (done, total) => {
            aggroDone = done
            aggroTotal = total
          },
        )

        const ratingProgress = (done: number, total: number) => {
          setReviewProgress(
            aggroTotal > 0 && done < total
              ? `Analyzing moves ${done}/${total} - sacrifices ${aggroDone}/${aggroTotal}`
              : `Analyzing moves ${done}/${total}`,
          )
        }

        const [tagged, withAggro] = await Promise.all([
          analyzeGamePlies(
            plies,
            hist,
            reviewFen,
            ratingProgress,
            controller.signal,
            paintPly,
          ),
          aggroPromise,
        ])

        // Both passes return one entry per ply in the same order, so the aggro
        // flags can be merged by index onto the tagged plies.
        const merged = tagged.map((ply, index) => {
          const aggro = withAggro[index]?.aggro
          return aggro ? { ...ply, aggro } : ply
        })

        setReviewProgress('Reading opener stats…')
        const withStats = await attachExplorerStats(merged, controller.signal)

        const summary = buildReportSummary(withStats)
        const report: AnalysisReport = {
          plies: withStats,
          summary,
          whiteName,
          blackName,
          playerColor: color,
        }
        setAnalysisReport(report)
        setCoachExplanation(null)
        setCoachError(null)
        setCoachStatus('loading')
        setReviewBusy(false)
        setReviewProgress(null)

        try {
          let id = gameId
          if (!id) {
            id = await mintGameId(controller.signal)
            if (controller.signal.aborted) return
            setGameId(id)
            replaceGameInUrl(sharePgn, id, urlHistoryIndexRef.current)
          }
          const res = await fetch('/api/review', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
              gameId: id,
              playerColor: color,
              outcome: reviewOutcomeForCoach(
                session.gameOver,
                color,
                session.result,
              ),
              playerElo:
                color === 'white' ? session.whiteElo : session.blackElo,
              plies: pliesForCoachApi(withStats),
            }),
          })
          const explanation = await readCoachExplanation(res)
          if (controller.signal.aborted) return
          setCoachExplanation(explanation)
          setCoachStatus('idle')
        } catch (err) {
          if (controller.signal.aborted) return
          if (err instanceof DOMException && err.name === 'AbortError') return
          setCoachStatus('error')
          setCoachError(
            friendlyFetchError(err) ??
              (err instanceof Error ? err.message : 'Game review failed'),
          )
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return
        setReviewBusy(false)
        setReviewProgress(null)
        const msg = err instanceof Error ? err.message : 'Review failed'
        setReviewError(msg)
      }
    },
    [
      board,
      fen,
      gameId,
      gameOver,
      openPanel,
      playerColor,
      reviewBusy,
      reviewImport,
      sharePgn,
      turn,
    ],
  )

  const applyImportedGame = useCallback(
    (imported: ImportedGame) => {
      setReviewImport(imported)
      setScrubIndex(imported.history.length)
      setPlayerColor(imported.playerColor)
      localStorage.setItem(COLOR_KEY, imported.playerColor)
      useGameState.setState({
        history: imported.history,
        turn: imported.turn,
        movingTo: null,
      })
      setBoard(imported.finalBoard)
      setSelected(null)
      setMoves([])
      setGameOver(imported.gameOver)
      setEndgameDismissed(true)
      setPendingEngineMove(null)
      setAnalysis(null)
      setMoveOptionIndex(0)
      setCoachExplanation(null)
      setCoachStatus('idle')
      setCoachError(null)
      setCoachChat([])
      setCoachChatStatus('idle')
      setCoachChatError(null)
      setCoachReviewMode(false)
      setAnalysisReport(null)
      skipEngineOnce.current = true
    },
    [],
  )

  applyUrlPgnRef.current = (raw: string) => {
    try {
      const imported = parsePgnToImportedGame(raw, {
        preferColor: playerColor,
        chessComUsername: chessComUsername.trim() || null,
      })
      if (imported.history.length === 0) {
        applyFen(imported.finalFen)
        return true
      }
      const panelNow = readPanelFromUrl()
      // Explore, Analysis, and Drill stay playable. My Games and a real
      // imported game (named players / PlayerColor header) stay locked.
      if (pgnIsReviewGame(raw, panelNow)) {
        applyImportedGame(imported)
        return true
      }
      setReviewImport(null)
      setScrubIndex(0)
      setAnalysisReport(null)
      setBoard(imported.finalBoard)
      useGameState.setState({
        turn: imported.turn,
        history: imported.history,
        movingTo: null,
      })
      setGameOver(imported.gameOver)
      setEndgameDismissed(!!imported.gameOver)
      setSelected(null)
      setMoves([])
      setPendingEngineMove(null)
      setAnalysis(null)
      skipEngineOnce.current = true
      return true
    } catch {
      return false
    }
  }

  const bootReviewStarted = useRef(false)
  useEffect(() => {
    if (bootReviewStarted.current) return
    const imported = boot.imported
    if (!imported || (readPanelFromUrl() !== 'analysis' && readPanelFromUrl() !== 'my-games')) {
      bootReviewStarted.current = true
      return
    }
    bootReviewStarted.current = true
    void reviewGame({
      playerColor: imported.playerColor,
      fen: imported.finalFen,
      whiteName: imported.whiteName,
      blackName: imported.blackName,
      session: imported,
    })
  }, [boot.imported, reviewGame])

  const scrubIndexRef = useRef(scrubIndex)
  scrubIndexRef.current = scrubIndex

  const scrubTo = useCallback(
    (index: number) => {
      if (!reviewImport) return
      const next = Math.max(0, Math.min(index, reviewImport.history.length))
      const pos = positionAtPly(reviewImport, next)
      setScrubIndex(next)
      setPreviewArrow(null)
      setBoard(pos.board)
      useGameState.setState({ turn: pos.turn, movingTo: null })
      setSelected(null)
      setMoves([])
      setPendingEngineMove(null)
    },
    [reviewImport],
  )

  /**
   * Left/right arrow stepping. Review scrubs the imported game, a finished
   * drill scrubs the drill line, and a live game browses its own history
   * read-only. `delta` is in plies.
   */
  const scrubDrillToRef = useRef(scrubDrillTo)
  scrubDrillToRef.current = scrubDrillTo
  const stepGame = useCallback(
    (delta: number) => {
      if (reviewImport) {
        scrubTo(scrubIndex + delta)
        return
      }
      if (drillOpen && drillStatus === 'complete') {
        scrubDrillToRef.current(drillPlyIndex + delta)
        return
      }
      if (drillOpen || history.length === 0) return
      setBrowsePly((current) => {
        const live = history.length
        const next = (current ?? live) + delta
        // Stepping past the last move returns to the live board.
        if (next >= live) return null
        return Math.max(0, next)
      })
    },
    [
      drillOpen,
      drillPlyIndex,
      drillStatus,
      history.length,
      reviewImport,
      scrubIndex,
      scrubTo,
    ],
  )

  // Any position you browse is read-only: drop the live selection and its dots.
  useEffect(() => {
    if (!browsing) return
    setSelected(null)
    setMoves([])
  }, [browsing])

  // A new game (or an emptied history) must not leave the board browsing.
  useEffect(() => {
    if (browsePly == null) return
    if (history.length === 0) setBrowsePly(null)
    else if (browsePly > history.length) setBrowsePly(history.length)
  }, [browsePly, history.length])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && browsing) {
        const target = event.target instanceof HTMLElement ? event.target : null
        // An open dialog owns Escape.
        if (!target?.closest('[role="dialog"]')) setBrowsePly(null)
        return
      }
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target instanceof HTMLElement ? event.target : null
      const tag = target?.tagName
      if (
        target?.isContentEditable ||
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT'
      ) {
        return
      }
      // A focused popup or a drag handle owns its own arrow keys.
      if (
        target?.closest(
          '[role="listbox"], [role="menu"], [role="combobox"], [role="slider"], [role="separator"], [data-slot="select-content"], [data-slot="slider"]',
        )
      ) {
        return
      }
      event.preventDefault()
      stepGame(event.key === 'ArrowLeft' ? -1 : 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [browsing, stepGame])

  const previewReviewMove = useCallback(
    (move: { fen: string; san: string } | null) => {
      if (!reviewImport) return
      if (!move) {
        const pos = positionAtPly(reviewImport, scrubIndexRef.current)
        setPreviewArrow(null)
        setBoard(pos.board)
        useGameState.setState({ turn: pos.turn, movingTo: null })
        setSelected(null)
        setMoves([])
        return
      }
      try {
        const chess = new Chess(move.fen)
        const played = chess.move(move.san)
        if (!played) return
        const after = fenToGame(chess.fen())
        if (!after) return
        setPreviewArrow({
          from: squareToPosition(played.from),
          to: squareToPosition(played.to),
        })
        setBoard(after.board)
        useGameState.setState({ turn: after.turn, movingTo: null })
        setSelected(null)
        setMoves([])
      } catch {
        // Leave the board on the move that was played in the game.
      }
    },
    [reviewImport],
  )

  const importGame = useCallback(async () => {
    const raw = importDraft.trim()
    const username = chessComUsername.trim()
    if ((!raw && !username) || importBusy) return
    setImportBusy(true)
    setImportError(null)
    setImportStatus(null)

    try {
      let pgn = raw
      let knownColor: Color | null = null
      if (!raw) {
        setImportStatus('Fetching your latest chess.com game…')
        const latest = await loadLatestChessComPgn(username)
        pgn = latest.pgn
        knownColor = latest.playerColor
      } else if (isChessComGameUrl(raw)) {
        setImportStatus('Fetching chess.com game…')
        const res = await fetch('/api/import-chesscom', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            url: raw,
            username: username || undefined,
          }),
        })
        const data = (await res.json()) as {
          pgn?: string
          playerColor?: Color | null
          error?: string
        }
        if (!res.ok || !data.pgn) {
          throw new Error(data.error || `Import failed (${res.status})`)
        }
        pgn = data.pgn
        knownColor =
          data.playerColor === 'white' || data.playerColor === 'black'
            ? data.playerColor
            : null
      }

      setImportStatus('Parsing PGN…')
      const imported = parsePgnToImportedGame(pgn, {
        preferColor: playerColor,
        chessComUsername: username || null,
        playerColor: knownColor ?? undefined,
      })
      if (imported.history.length === 0) {
        throw new Error('PGN has no moves')
      }

      setImportStatus('Loading board…')
      applyImportedGame(imported)

      let id: string | null = null
      try {
        id = await mintGameId()
      } catch {
        id = null
      }
      urlHistoryIndexRef.current = 0
      setUrlHistoryIndex(0)
      urlReadyRef.current = true
      // The share-URL effect writes the game once: `setGameId` re-runs it with
      // the minted id. Calling replaceGameInUrl here as well raced that effect
      // and pushed an extra history entry per import.
      if (id) setGameId(id)

      setImportStatus(null)
      setImportDraft('')
      // Kick the review off without waiting for it: the modal closes and the
      // board is already scrubbable while the engine grades plies behind a
      // progress line in My Games.
      void reviewGame({
        playerColor: imported.playerColor,
        fen: imported.finalFen,
        whiteName: imported.whiteName,
        blackName: imported.blackName,
        session: imported,
      }).catch((err: unknown) => {
        setReviewError(err instanceof Error ? err.message : 'Review failed')
      })
    } catch (err) {
      setImportStatus(null)
      setImportError(err instanceof Error ? err.message : 'Import failed')
    } finally {
      setImportBusy(false)
    }
  }, [
    applyImportedGame,
    chessComUsername,
    importBusy,
    importDraft,
    playerColor,
    reviewGame,
  ])

  async function reset(color: Color = playerColor, mode: GameMode = gameMode) {
    let id = gameId
    try {
      id = await mintGameId()
    } catch {
      id = null
    }

    setPlayerColor(color)
    localStorage.setItem(COLOR_KEY, color)
    setGameMode(mode)
    localStorage.setItem(GAME_MODE_KEY, mode)
    startAsBlackRef.current = mode === 'computer' && color === 'black'
    skipEngineOnce.current = false
    syncingFromUrlRef.current = true
    urlReadyRef.current = true
    urlHistoryIndexRef.current = 0
    setUrlHistoryIndex(0)
    setGameId(id)
    if (id) replaceGameInUrl('', id, 0)

    setBoard(createBoard())
    setSelected(null)
    setMoves([])
    setGameOver(null)
    setEndgameDismissed(false)
    setMovingTo(null)
    setPendingEngineMove(null)
    setAnalysis(null)
    setMoveOptionIndex(0)
    setCoachExplanation(null)
    setCoachStatus('idle')
    setCoachError(null)
    setCoachChat([])
    setCoachChatStatus('idle')
    setCoachChatError(null)
    setCoachReviewMode(false)
    setReviewBusy(false)
    setReviewProgress(null)
    setReviewError(null)
    setReviewImport(null)
    setScrubIndex(0)
    setAnalysisReport(null)
    setImportError(null)
    setImportStatus(null)
    reviewAbortRef.current?.abort()
    resetHistory()
    resetTurn()
  }

  function onFenChange(next: string) {
    setFenDraft(next)
  }

  function onFenCommit() {
    const next = fenDraft.trim()
    if (!next || next === fen) return
    if (!applyFen(next)) setFenDraft(fen)
  }

  function onStrengthChange(level: StrengthLevel) {
    setStrength(level)
    localStorage.setItem(STRENGTH_KEY, String(level))
  }

  function onGameModeChange(mode: GameMode) {
    setGameMode(mode)
    localStorage.setItem(GAME_MODE_KEY, mode)
  }

  function onAutoFlipChange(mode: AutoFlipMode) {
    setAutoFlip(mode)
    localStorage.setItem(AUTO_FLIP_KEY, mode)
  }

  function stepLiveLine(index: number) {
    if (movingTo || reviewImport) return
    const future = exploreFutureRef.current
    const total = history.length + future.length
    const next = Math.max(0, Math.min(index, total))
    if (next === history.length) return
    steppingLineRef.current = true
    if (next < history.length) {
      let boardNow = board
      let turnNow = turn
      const kept = history.slice(0, next)
      const removed = history.slice(next)
      for (let i = removed.length - 1; i >= 0; i -= 1) {
        const item = removed[i]
        future.unshift({
          item,
          boardAfter: i === removed.length - 1 ? copyBoard(boardNow) : copyBoard(removed[i + 1].board),
          turnAfter: i === removed.length - 1 ? turnNow : removed[i + 1].piece.color,
        })
        boardNow = item.board
        turnNow = item.piece.color
      }
      setBoard(copyBoard(boardNow))
      useGameState.setState({ history: kept, turn: turnNow, movingTo: null })
    } else {
      const kept = history.slice()
      let boardNow = board
      let turnNow = turn
      while (kept.length < next && future.length > 0) {
        const step = future.shift()
        if (!step) break
        kept.push(step.item)
        boardNow = step.boardAfter
        turnNow = step.turnAfter
      }
      setBoard(copyBoard(boardNow))
      useGameState.setState({ history: kept, turn: turnNow, movingTo: null })
    }
    exploreFutureRef.current = future
    setExploreFutureCount(future.length)
    setSelected(null)
    setMoves([])
    setPendingEngineMove(null)
  }

  const onEngineMoveConsumed = useCallback(() => {
    setPendingEngineMove(null)
  }, [])

  const status = useMemo(() => {
    if (reviewBusy && reviewProgress) return reviewProgress
    if (terminalOver) {
      if (gameOver?.type === 'draw' || gameOver?.type === 'stalemate') {
        return 'Draw'
      }
      if (gameOver?.winner) {
        return `${gameOver.winner} wins (${gameOver.type})`
      }
      return 'Game over'
    }
    if (reviewImport) {
      return `Review · ply ${scrubIndex}/${reviewImport.history.length} · ${turn} to move`
    }
    if (drillOpen && drillStatus === 'playing' && drillLine) {
      return `Drill · ${drillLine.name} · ply ${drillPlyIndex + 1}/${drillLine.moves.length}`
    }
    if (drillOpen && drillStatus === 'complete' && drillLine) {
      return `Drill complete · ${drillLine.name}`
    }
    if (opponentThinking) return `Opponent thinking…`
    return `${turn} to move`
  }, [
    gameOver,
    opponentThinking,
    reviewBusy,
    reviewImport,
    reviewProgress,
    scrubIndex,
    terminalOver,
    turn,
    drillOpen,
    drillStatus,
    drillLine,
    drillPlyIndex,
  ])

  const boardTheme = useMemo(() => getBoardTheme(boardId), [boardId])
  const pieceSet = useMemo(
    () => getPieceSet(drillOpen ? 'flat' : pieceSetId),
    [drillOpen, pieceSetId],
  )
  const roomTheme = useMemo(() => getRoomTheme(roomId), [roomId])

  useEffect(() => {
    preloadBoard(boardTheme)
    preloadPieceSet(pieceSet)
    preloadRoom(roomTheme)
  }, [boardTheme, pieceSet, roomTheme])

  const dumpView = useCallback(() => {
    const snap = getLiveView()
    if (!snap) {
      console.warn('No view snapshot yet — orbit the board once.')
      return
    }
    const text = formatViewForThemes(snap)
    console.log(text)
    console.log('JSON', snap)
    void navigator.clipboard?.writeText(text).then(
      () => console.log('Copied themes snippet to clipboard'),
      () => undefined,
    )
  }, [])

  const [defaultAngleStatus, setDefaultAngleStatus] = useState<string | null>(
    null,
  )
  const [defaultAngleSaved, setDefaultAngleSaved] = useState(() =>
    hasDefaultCamera(roomId),
  )
  useEffect(() => {
    setDefaultAngleSaved(hasDefaultCamera(roomId))
    setDefaultAngleStatus(null)
  }, [roomId])

  const setDefaultAngle = useCallback(() => {
    const snap = getLiveView()
    if (!snap) {
      setDefaultAngleStatus('Orbit the board once, then try again.')
      return
    }
    saveDefaultCamera(roomId, snap.cameraPosition, snap.cameraTarget)
    setDefaultAngleSaved(true)
    setDefaultAngleStatus('Default angle saved for this room.')
    setPanelFitEpoch((n) => n + 1)
  }, [roomId])

  const clearDefaultAngle = useCallback(() => {
    clearDefaultCamera(roomId)
    setDefaultAngleSaved(false)
    setDefaultAngleStatus('Cleared — using the room’s built-in camera.')
    setPanelFitEpoch((n) => n + 1)
  }, [roomId])

  const applyExploreLine = useCallback(() => {
    const target = exploreLineRef.current
    if (!target) return
    if (movingTo) return
    const pgn =
      pgnFromSanPath(target.sans) ??
      (target.play ? pgnFromUciPath(target.play) : null)
    exploreLineRef.current = null
    if (!pgn) return
    let imported: ImportedGame
    try {
      imported = parsePgnToImportedGame(pgn, { preferColor: playerColor })
    } catch {
      return
    }
    setReviewImport(null)
    setScrubIndex(0)
    setAnalysisReport(null)
    setBoard(imported.finalBoard)
    useGameState.setState({
      turn: imported.turn,
      history: imported.history,
      movingTo: null,
    })
    setGameOver(imported.gameOver)
    setEndgameDismissed(!!imported.gameOver)
    setSelected(null)
    setMoves([])
    setPendingEngineMove(null)
    setAnalysis(null)
    skipEngineOnce.current = imported.turn !== playerColor
  }, [movingTo, playerColor])

  useEffect(() => {
    applyExploreLine()
  }, [applyExploreLine])

  function playExploreLine(sans: string[], play?: string) {
    if (sans.length === 0) return
    exploreLineRef.current = { sans, play }
    applyExploreLine()
  }

  return (
    <div className="app" onPointerDown={() => unlockSfx()}>
      <BootScreen enabled={boardView === '3d'} />
      {endOutcome && !endgameDismissed && !drillOpen && (
        <EndGameOverlay
          outcome={endOutcome}
          pvp={gameMode === 'pvp'}
          winner={gameOver?.winner ?? null}
          onNewGame={() => setNewGameOpen(true)}
          onDismiss={() => setEndgameDismissed(true)}
          onReviewGame={() => void reviewGame()}
          canReview={history.length > 0 && !importBusy}
          reviewBusy={reviewBusy}
          reviewProgress={reviewProgress}
          reviewError={reviewError}
        />
      )}

      <NewGameDialog
        open={newGameOpen}
        mode={gameMode}
        onClose={() => setNewGameOpen(false)}
        onPick={(color, mode) => {
          setNewGameOpen(false)
          void reset(color, mode)
        }}
      />

      <SettingsDrawer
        open={settingsOpen}
        onClose={() => openPanel(null)}
        boardId={boardId}
        boardView={boardView}
        pieceSetId={pieceSetId}
        roomId={roomId}
        muted={muted}
        volume={volume}
        strength={strength}
        gameMode={gameMode}
        autoFlip={autoFlip}
        fen={fenDraft}
        showBestMove={showBestMove}
        bestMoveDelaySec={bestMoveDelaySec}
        showFps={showFps}
        showMoveIndicators={showMoveIndicators}
        onBoardChange={setBoardId}
        onBoardViewChange={setBoardView}
        onPieceSetChange={setPieceSetId}
        onRoomChange={setRoomId}
        onMutedChange={setMutedState}
        onVolumeChange={setVolumeState}
        onStrengthChange={onStrengthChange}
        onGameModeChange={onGameModeChange}
        onAutoFlipChange={onAutoFlipChange}
        onFenChange={onFenChange}
        onFenCommit={onFenCommit}
        onDumpView={dumpView}
        onSetDefaultAngle={setDefaultAngle}
        onClearDefaultAngle={clearDefaultAngle}
        hasDefaultAngle={defaultAngleSaved}
        defaultAngleStatus={defaultAngleStatus}
        onShowBestMoveChange={setShowBestMove}
        onBestMoveDelaySecChange={setBestMoveDelaySec}
        onShowFpsChange={setShowFps}
        onShowMoveIndicatorsChange={setShowMoveIndicators}
        panelWidth={panelWidth}
        onPanelWidthChange={onPanelWidthChange}
        onPanelResizeEnd={onPanelResizeEnd}
      />

      <AnalysisDialog
        open={analysisOpen}
        onClose={() => openPanel(null)}
        onApplyFen={(nextFen) => applyFen(nextFen)}
        report={analysisReport}
        scrubIndex={scrubIndex}
        onScrubTo={scrubTo}
        analyzing={reviewBusy}
        analyzeProgress={reviewProgress}
        analyzeError={reviewError}
        coachExplanation={coachExplanation}
        coachStatus={coachStatus}
        coachError={coachError}
        coachChat={coachChat}
        coachChatStatus={coachChatStatus}
        coachChatError={coachChatError}
        onSendCoachChat={sendCoachChat}
        coachDraft={coachDraft}
        onCoachDraftChange={setCoachDraft}
        chessComUsername={chessComUsername}
        onChessComUsernameChange={(username) => {
          setChessComUsername(username)
          localStorage.setItem(CHESSCOM_USER_KEY, username)
        }}
        importDraft={importDraft}
        onImportDraftChange={setImportDraft}
        onImportGame={() => void importGame()}
        importBusy={importBusy}
        importError={importError}
        importStatus={importStatus}
        onReviewCurrent={() => void reviewGame()}
        canReviewCurrent={history.length > 0 && !importBusy}
        panelWidth={panelWidth}
        onPanelWidthChange={onPanelWidthChange}
        onPanelResizeEnd={onPanelResizeEnd}
        onPreviewMove={previewReviewMove}
        onPlaySan={playExploreLine}
        playedSans={playedSans}
        recommendedUci={recommendedUci}
        worstUci={explorerReady ? explorerTip.perspectiveWorstUci : null}
        perspective={viewSeat}
        linePly={history.length}
        lineLength={history.length + exploreFutureCount}
        onLineStep={stepLiveLine}
        tab={analysisTab}
        onTabChange={onAnalysisTab}
        pgn={analysisPgn}
      />

      <DrillDialog
        open={drillOpen}
        onClose={() => openPanel(null)}
        line={drillLine}
        plyIndex={drillPlyIndex}
        hint={
          drillLine
            ? hintForPly(drillLine, Math.min(drillPlyIndex, drillLine.moves.length - 1))
            : `Pick a line to start practicing the ${
                drillOpening === 'caro-kann' ? 'Caro-Kann' : 'Italian Opening'
              }.`
        }
        fen={fen}
        stepAligned={drillStatus !== 'playing' || history.length === drillPlyIndex}
        wrongFlash={drillWrongFlash || !!drillMistake}
        mistakeMessage={
          drillMistake
            ? `While fine, this course recommends playing ${recommendPhrase(drillMistake.expectedSan)}.`
            : null
        }
        onTryAgain={drillMistake ? retryDrillMistake : undefined}
        progress={drillProgress}
        openingId={drillOpening}
        onSelectOpening={selectDrillOpening}
        onSelectLine={startDrillLine}
        onRestart={restartDrill}
        onShowHint={() => setDrillHintRevealed(true)}
        hintRevealed={drillHintRevealed}
        showSquares={showDrillSquares}
        onShowSquaresChange={(show) => {
          localStorage.setItem(DRILL_SQUARES_KEY, show ? '1' : '0')
          setShowDrillSquares(show)
        }}
        status={drillStatus}
        celebrate={drillStatus === 'complete' && !drillMistakes}
        onScrubPly={scrubDrillTo}
        scrubPly={
          drillStatus === 'complete' ? drillPlyIndex : history.length
        }
        scrubMax={
          drillStatus === 'complete'
            ? (drillReview?.history.length ?? 0)
            : history.length + drillFutureCount
        }
        panelWidth={panelWidth}
        onPanelWidthChange={onPanelWidthChange}
        onPanelResizeEnd={onPanelResizeEnd}
        openingCardBlurb={openingCard?.blurb ?? null}
        openingCardStatus={openingCardStatus}
        coachExplanation={coachExplanation}
        coachStatus={coachStatus}
        coachError={coachError}
        coachChat={coachChat}
        coachChatStatus={coachChatStatus}
        coachChatError={coachChatError}
        onSendCoachChat={sendCoachChat}
        coachDraft={coachDraft}
        onCoachDraftChange={setCoachDraft}
        previewActive={Boolean(drillPreview)}
        previewBusy={
          Boolean(
            drillPreview &&
              history.length - drillPreview.resumeHistory.length <
                drillPreview.sans.length,
          ) || Boolean(drillPreview && (movingTo || pendingEngineMove))
        }
        onStartPreview={startDrillPreview}
        onExitPreview={exitDrillPreview}
      />

      <GamePanel
        open={gameOpen}
        onClose={() => openPanel(null)}
        onNewGame={() => setNewGameOpen(true)}
        history={fenHistory}
        playerColor={playerColor}
        reviewMode={coachReviewMode}
        panelWidth={panelWidth}
        onPanelWidthChange={onPanelWidthChange}
        onPanelResizeEnd={onPanelResizeEnd}
        coachExplanation={coachExplanation}
        coachStatus={coachStatus}
        coachError={coachError}
        coachChat={coachChat}
        coachChatStatus={coachChatStatus}
        coachChatError={coachChatError}
        coachDraft={coachDraft}
        onCoachDraftChange={setCoachDraft}
        onSendCoachChat={sendCoachChat}
        coachChatReady={
          gameMode === 'pvp' ||
          turn === playerColor ||
          !!reviewImport ||
          coachReviewMode
        }
        coachFraction={gameCoachFraction}
        onCoachFractionChange={setGameCoachFraction}
        onCoachFractionCommit={saveReviewCoachFraction}
      />

      <div className="layout">
          <section
          className="stage"
          data-board-seat={viewSeat}
          data-board-view={boardView}
          data-board-scale={boardScale}
          data-board-expand={
            boardView === '2d' && boardExpanded ? 'true' : 'false'
          }
          data-panel-open={rightPanelOpen ? 'true' : 'false'}
          data-fen={fen}
          style={{ ['--board-scale' as string]: String(boardScale) }}
        >
          <header className="hud">
            <div className="hud-cluster">
              <div className="hud-brand">
                <BrandMark title={`Analysis · ${status}`} />
                <span className="sr-only">{status}</span>
              </div>
              <div
                className="fps-slot"
                ref={fpsParentRef}
                hidden={!showFps}
                aria-hidden={!showFps}
              />
              <HudEval fen={fen} />
            </div>
            <div className="hud-orbit">
              <GradientButtonGroup
                layoutGroupId="hud-orbit"
                ariaLabel="Camera drag mode"
                activeId={orbitDragMode}
                items={[
                  {
                    id: 'move',
                    label: 'Drag pieces',
                    icon: (
                      <svg
                        width="18"
                        height="18"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.75"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M4 4l7.07 17 2.51-7.39L21 11.07 4 4z" />
                      </svg>
                    ),
                    onClick: () => setOrbitDragMode('move'),
                  },
                  {
                    id: 'rotate',
                    label: 'Drag to rotate',
                    icon: (
                      <svg
                        width="18"
                        height="18"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.75"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M21 12a9 9 0 1 1-3.5-7.1" />
                        <path d="M21 3v6h-6" />
                      </svg>
                    ),
                    onClick: () => setOrbitDragMode('rotate'),
                  },
                  {
                    id: 'pan',
                    label: 'Drag to pan',
                    icon: (
                      <svg
                        width="18"
                        height="18"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.75"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M5 9l-3 3 3 3" />
                        <path d="M9 5l3-3 3 3" />
                        <path d="M15 19l-3 3-3-3" />
                        <path d="M19 9l3 3-3 3" />
                        <path d="M2 12h20" />
                        <path d="M12 2v20" />
                      </svg>
                    ),
                    onClick: () => setOrbitDragMode('pan'),
                  },
                  {
                    id: 'board-expand',
                    label: boardExpanded
                      ? 'Exit full screen'
                      : 'Full-screen board',
                    icon: boardExpanded ? (
                      <Minimize2 size={18} strokeWidth={1.75} aria-hidden="true" />
                    ) : (
                      <Maximize2 size={18} strokeWidth={1.75} aria-hidden="true" />
                    ),
                    onClick: () => setBoardExpanded((open) => !open),
                  },
                  {
                    id: 'board-smaller',
                    label: 'Smaller board',
                    disabled: boardScaleIndex <= 0,
                    icon: (
                      <svg
                        width="18"
                        height="18"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.75"
                        strokeLinecap="round"
                        aria-hidden="true"
                      >
                        <path d="M5 12h14" />
                      </svg>
                    ),
                    onClick: () => setBoardScaleIndex((current) => current - 1),
                  },
                  {
                    id: 'seat',
                    label:
                      viewSeat === 'white'
                        ? 'View from Black'
                        : 'View from White',
                    icon: (
                      <SeatKingIcon
                        color={viewSeat}
                        spinning={seatSpinning}
                      />
                    ),
                    onClick: () => {
                      setSeatSpinning(true)
                      setViewSeat((s) => (s === 'white' ? 'black' : 'white'))
                      setPanelFitEpoch((n) => n + 1)
                      window.setTimeout(() => setSeatSpinning(false), 560)
                    },
                  },
                  {
                    id: 'board-larger',
                    label: 'Larger board',
                    disabled: boardScaleIndex >= BOARD_SCALE_STEPS.length - 1,
                    icon: (
                      <svg
                        width="18"
                        height="18"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.75"
                        strokeLinecap="round"
                        aria-hidden="true"
                      >
                        <path d="M12 5v14" />
                        <path d="M5 12h14" />
                      </svg>
                    ),
                    onClick: () => setBoardScaleIndex((current) => current + 1),
                  },
                ].filter(
                  (item) =>
                    item.id === 'seat' ||
                    item.id === 'board-smaller' ||
                    item.id === 'board-larger' ||
                    (boardView === '2d'
                      ? item.id === 'board-expand'
                      : item.id !== 'board-expand'),
                )}
              />
            </div>
            <div className="hud-actions">
              <GradientButtonGroup
                layoutGroupId="hud-game"
                ariaLabel="Game actions"
                activeId={
                  isAnalysisPanel(panel) ? 'analysis' : (panel ?? undefined)
                }
                items={[
                  {
                    id: 'analysis',
                    label: 'Analysis',
                    icon: (
                      <svg
                        width="18"
                        height="18"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.75"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M4 19V5" />
                        <path d="M4 19h16" />
                        <path d="M8 15v-3" />
                        <path d="M12 15V8" />
                        <path d="M16 15v-6" />
                      </svg>
                    ),
                    onClick: () =>
                      openPanel(isAnalysisPanel(panel) ? null : 'explore'),
                  },
                  {
                    id: 'drill',
                    label: 'Drill',
                    icon: (
                      <Hammer
                        size={18}
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                    ),
                    onClick: () =>
                      openPanel(panel === 'drill' ? null : 'drill'),
                  },
                  {
                    id: 'game',
                    label: 'Game',
                    icon: (
                      <Joystick
                        size={18}
                        strokeWidth={2.25}
                        aria-hidden="true"
                      />
                    ),
                    onClick: () => {
                      if (coachStatus === 'error') {
                        setCoachStatus('idle')
                        setCoachError(null)
                      }
                      openPanel(panel === 'game' ? null : 'game')
                    },
                  },
                  {
                    id: 'settings',
                    label: 'Settings',
                    icon: (
                      <svg
                        width="18"
                        height="18"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.75"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
                        <circle cx="12" cy="12" r="3" />
                      </svg>
                    ),
                    onClick: () =>
                      openPanel(panel === 'settings' ? null : 'settings'),
                  },
                ]}
              />
            </div>
          </header>

          {boardView === '2d' ? (
            <Board2D
              selected={selected}
              setSelected={setSelected}
              board={shownBoard}
              setBoard={setBoard}
              moves={moves}
              setMoves={setMoves}
              setGameOver={setGameOver}
              playerColor={playerColor}
              seat={viewSeat}
              tipFrom={tipFrom}
              tipTo={tipTo}
              wrongFrom={drillMistake?.from ?? null}
              wrongTo={drillMistake?.to ?? null}
              pendingEngineMove={pendingEngineMove}
              onEngineMoveConsumed={onEngineMoveConsumed}
              showMoveIndicators={showMoveIndicators}
              readOnly={
                !!reviewImport ||
                drillStatus === 'complete' ||
                !!drillMistake ||
                !!drillPreview ||
                browsing
              }
              onReadOnlyPointerDown={
                browsing ? () => setBrowsePly(null) : undefined
              }
              playBothSides={playBothSides}
              pieceYaw={pieceYaw}
              evalWhitePercent={advantage?.whitePercent ?? 50}
              evalLabel={
                advantage
                  ? advantage.detail.replace('mate in ', 'M')
                  : '—'
              }
              validateMove={
                drillStatus === 'playing' ? validateDrillMove : undefined
              }
              highlightMove={browsing ? browseHighlight : reviewHighlight}
            />
          ) : (
          <Canvas
            shadows={{ type: THREE.PCFShadowMap }}
            dpr={[1, 1.5]}
            gl={{ antialias: true, powerPreference: 'high-performance' }}
            camera={{
              position: roomTheme.cameraPosition ?? DEFAULT_CAMERA_POS,
              fov: roomTheme.cameraFov ?? 40,
            }}
          >
            {showFps && (
              <Stats
                className="fps-meter"
                parent={fpsParentRef as React.RefObject<HTMLElement>}
              />
            )}
            <RoomCamera
              roomId={roomTheme.id}
              position={roomTheme.cameraPosition ?? DEFAULT_CAMERA_POS}
              fov={roomTheme.cameraFov ?? 40}
              target={roomTheme.boardOffset ?? DEFAULT_CAMERA_TARGET}
            />
            <PanelViewFit
              // Phones dock the panel as a bottom sheet and shrink the stage
              // rather than cutting a strip out of the frame. Squeezing the
              // camera into a 150px column overflowed the board off-screen.
              active={rightPanelOpen && !compactLayout}
              panelWidth={compactLayout ? 0 : panelWidth}
              fitEpoch={panelFitEpoch}
              boardOrigin={roomTheme.boardOffset ?? DEFAULT_CAMERA_TARGET}
              sceneKey={`${roomId}:${boardId}:${pieceSetId}:${drillOpen ? 'drill' : 'play'}`}
              roomId={roomId}
              seatYaw={seatYaw}
              boardScale={boardScale}
            />
            <color attach="background" args={[roomTheme.background]} />
            <Environment files={roomTheme.hdr} environmentIntensity={0.6} />
            <RoomScene theme={roomTheme} />
            <group position={roomTheme.boardOffset ?? DEFAULT_CAMERA_TARGET}>
              <BoardSurface theme={boardTheme} />
              {boardTheme.showProceduralBorder && (
                <Border
                  color={boardTheme.frame?.color}
                  emissive={boardTheme.frame?.emissive}
                  label={boardTheme.frame?.label}
                  labelOutline={boardTheme.frame?.labelOutline}
                />
              )}
              <EvalPillar
                whitePercent={advantage?.whitePercent ?? 50}
                label={
                  advantage
                    ? advantage.detail
                    : analysisStatus === 'loading'
                      ? '…'
                      : '—'
                }
                seatYaw={seatYaw}
              />
              <BoardComponent
                selected={selected}
                setSelected={setSelected}
                board={board}
                setBoard={setBoard}
                moves={moves}
                setMoves={setMoves}
                setGameOver={setGameOver}
                playerColor={playerColor}
                tipFrom={tipFrom}
                tipTo={tipTo}
                wrongFrom={drillMistake?.from ?? null}
                wrongTo={drillMistake?.to ?? null}
                pendingEngineMove={pendingEngineMove}
                onEngineMoveConsumed={onEngineMoveConsumed}
                boardTheme={boardTheme}
                pieceSet={pieceSet}
                roomTheme={roomTheme}
                boardId={boardId}
                pieceSetId={pieceSetId}
                orbitDragMode={orbitDragMode}
                showMoveIndicators={showMoveIndicators}
                readOnly={
                  !!reviewImport ||
                  drillStatus === 'complete' ||
                  !!drillMistake ||
                  !!drillPreview
                }
                playBothSides={playBothSides}
                pieceYaw={pieceYaw}
                validateMove={
                  drillStatus === 'playing' ? validateDrillMove : undefined
                }
                highlightMove={reviewHighlight}
              />
            </group>
          </Canvas>
          )}
        </section>
      </div>
    </div>
  )
}

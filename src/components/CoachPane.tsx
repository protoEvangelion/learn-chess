import {
  useEffect,
  useRef,
  useState,
  type FC,
  type FormEvent,
  type ReactNode,
} from 'react'
import { PixelButton } from '@/components/ui/PixelButton'
import {
  loadCoachThinking,
  saveCoachThinking,
} from '@/lib/coachThinkingPref'

export type CoachChatMessage = {
  id: string
  role: 'user' | 'assistant'
  text: string
  /** Hidden reasoning from the model, shown only when the player expands it. */
  thinking?: string
}

/** Collapsed scratchpad above an answer. Hidden by default, one click to read. */
const CoachThinking: FC<{ text: string }> = ({ text }) => (
  <details className="coach-thinking">
    <summary className="coach-thinking-summary">Thinking</summary>
    <div className="coach-thinking-body">{text}</div>
  </details>
)

/** Toggle that turns the model's thinking on (slower) or off (fastest). */
const ThinkToggle: FC<{
  on: boolean
  onChange: (on: boolean) => void
  disabled?: boolean
}> = ({ on, onChange, disabled }) => (
  <PixelButton
    ghost
    type="button"
    className="coach-think-toggle"
    aria-pressed={on}
    aria-label="Let the coach think before answering"
    title={
      on
        ? 'Thinking on: the coach reasons silently before answering'
        : 'Thinking off: fastest reply, the coach may think out loud'
    }
    disabled={disabled}
    onClick={() => onChange(!on)}
  >
    Think
  </PixelButton>
)

type Props = {
  explanation: string | null
  coachStatus: 'idle' | 'loading' | 'error'
  coachError: string | null
  chatMessages: CoachChatMessage[]
  chatStatus: 'idle' | 'loading' | 'error'
  chatError: string | null
  onSendChat: (question: string) => void
  isPlayerTurn: boolean
  /** Post-game recap: allow chat regardless of turn. */
  reviewMode?: boolean
  /** Practice: always allow chat (wrong-move coaching). */
  drillMode?: boolean
  emptyHint?: string
  /** Input only, until the user has started a thread. */
  compact?: boolean
  /** Shared with the other panel so an unsent question survives the switch. */
  draft?: string
  onDraftChange?: (value: string) => void
  /**
   * Optional rich-text renderer, used by the review to make played moves in the
   * prose clickable. Defaults to plain text so other surfaces are unchanged.
   */
  renderText?: (text: string) => ReactNode
}

/**
 * Skeleton card shown while the coach writes.
 *
 * This used to be `border-beam`, which runs a requestAnimationFrame loop that
 * writes ~27 CSS custom properties 30 times a second for as long as it is on
 * screen. During a game import the recap can stay "loading" for a minute, so
 * that loop repainted the panel forever (and read as a blinking box). The glow
 * here is a pure CSS opacity pulse, which the compositor animates off the main
 * thread.
 */
const CoachLoadingCard: FC<{
  label: string
  lines: number[]
}> = ({ label, lines }) => (
  <div className="coach-loading-card" aria-busy="true" aria-label={label}>
    <p className="coach-loading-label">{label}</p>
    <div className="coach-skel-block">
      {lines.map((width) => (
        <div key={width} className={`coach-skel-line w-${width}`} />
      ))}
    </div>
  </div>
)

/** Chat-first coach UI — optional explain card + thread. */
export const CoachPane: FC<Props> = ({
  explanation,
  coachStatus,
  coachError,
  chatMessages,
  chatStatus,
  chatError,
  onSendChat,
  isPlayerTurn,
  reviewMode = false,
  drillMode = false,
  emptyHint,
  compact = false,
  draft: draftProp,
  onDraftChange,
  renderText,
}) => {
  const [localDraft, setLocalDraft] = useState('')
  const draft = onDraftChange ? (draftProp ?? '') : localDraft
  function setDraft(value: string) {
    if (onDraftChange) onDraftChange(value)
    else setLocalDraft(value)
  }
  const threadRef = useRef<HTMLDivElement>(null)
  const [thinkingOn, setThinkingOn] = useState(loadCoachThinking)

  function setThinking(on: boolean) {
    setThinkingOn(on)
    saveCoachThinking(on)
  }

  useEffect(() => {
    const el = threadRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [chatMessages, chatStatus])

  const chatBusy = chatStatus === 'loading'
  const chatReady = reviewMode || drillMode || isPlayerTurn
  const askBusy = coachStatus === 'loading'

  function submitChat(e?: FormEvent) {
    e?.preventDefault()
    const q = draft.trim()
    if (!q || !chatReady || chatBusy) return
    setDraft('')
    onSendChat(q)
  }

  if (compact) {
    // Review dock: the recap is the first chat message, above the input.
    const showRecap = reviewMode && (explanation || askBusy)
    return (
      <div className="coach-pane is-compact">
        {coachError ? <p className="error">{coachError}</p> : null}
        {showRecap ? (
          <div className="coach-chat-thread is-dock-thread" ref={threadRef}>
            {explanation ? (
              <div className="coach-chat-bubble is-assistant is-recap">
                {explanation}
              </div>
            ) : (
              <CoachLoadingCard
                label="Writing recap"
                lines={[92, 78, 64]}
              />
            )}
          </div>
        ) : null}
        <form className="coach-chat-form" onSubmit={submitChat}>
          <input
            type="text"
            className="coach-chat-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={
              chatReady ? 'Ask the coach…' : 'Waiting for your turn…'
            }
            disabled={!chatReady || chatBusy}
            aria-label="Question for the coach"
            autoComplete="off"
          />
          <ThinkToggle
            on={thinkingOn}
            onChange={setThinking}
            disabled={chatBusy}
          />
          <PixelButton
            type="submit"
            disabled={!chatReady || chatBusy || !draft.trim()}
            aria-label="Send"
          >
            Send
          </PixelButton>
        </form>
      </div>
    )
  }

  return (
    <div className="coach-pane">
      {coachError && <p className="error">{coachError}</p>}

      {!reviewMode && !drillMode && !isPlayerTurn && (
        <p className="coach-status">
          Waiting for the opponent… coach resumes on your turn.
        </p>
      )}

      {askBusy && !explanation && !reviewMode && (
        <CoachLoadingCard
          label={reviewMode ? 'Writing recap' : 'Drafting tips'}
          lines={[92, 78, 64, 88, 70]}
        />
      )}

      {/* Live tips stay a card; the post-game recap is the first chat message. */}
      {explanation && !reviewMode && (
        <div className="coach-panel coach-explain-card">
          <p className="coach-loading-label">Coach</p>
          <p className="coach-explain-body">
            {renderText ? renderText(explanation) : explanation}
          </p>
        </div>
      )}

      <section className="coach-chat" aria-label="Ask the coach">
        <div className="coach-chat-thread" ref={threadRef}>
          {reviewMode && explanation ? (
            <div className="coach-chat-bubble is-assistant is-recap">
              {renderText ? renderText(explanation) : explanation}
            </div>
          ) : null}
          {reviewMode && askBusy && !explanation ? (
            <CoachLoadingCard
              label="Writing recap"
              lines={[92, 78, 64]}
            />
          ) : null}
          {chatMessages.length === 0 &&
            !(reviewMode && (explanation || askBusy)) &&
            emptyHint !== '' && (
              <p className="coach-chat-empty">
                {emptyHint ??
                  (chatReady
                    ? 'e.g. “Why this piece?” or “What if they take?”'
                    : 'Waiting for your turn…')}
              </p>
            )}
          {chatMessages.map((m) => (
            <div
              key={m.id}
              className={[
                'coach-chat-bubble',
                m.role === 'user' ? 'is-user' : 'is-assistant',
              ].join(' ')}
            >
              {m.role === 'assistant' && m.thinking ? (
                <CoachThinking text={m.thinking} />
              ) : null}
              {m.text
                ? renderText
                  ? renderText(m.text)
                  : m.text
                : chatBusy
                  ? '…'
                  : ''}
            </div>
          ))}
        </div>
        {chatError && <p className="error">{chatError}</p>}
      </section>

      <form className="coach-chat-form" onSubmit={submitChat}>
        <input
          type="text"
          className="coach-chat-input"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={
            chatReady ? 'Ask the coach…' : 'Waiting for your turn…'
          }
          disabled={!chatReady || chatBusy}
          aria-label="Question for the coach"
          autoComplete="off"
        />
        <ThinkToggle
          on={thinkingOn}
          onChange={setThinking}
          disabled={chatBusy}
        />
        <PixelButton
          type="submit"
          disabled={!chatReady || chatBusy || !draft.trim()}
          aria-label="Send"
        >
          Send
        </PixelButton>
      </form>
    </div>
  )
}

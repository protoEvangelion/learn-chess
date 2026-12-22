export const COACH_THINKING_KEY = 'chess-3d:coachThinking'

/**
 * "Think first" toggle for coach questions. On by default: the model's
 * reasoning stays in its hidden channel and the visible answer is cleaner.
 * Turning it off asks for the fastest reply, with no thinking at all.
 */
export function loadCoachThinking(): boolean {
  try {
    const raw = localStorage.getItem(COACH_THINKING_KEY)
    return raw === null ? true : raw === '1'
  } catch {
    return true
  }
}

export function saveCoachThinking(on: boolean) {
  try {
    localStorage.setItem(COACH_THINKING_KEY, on ? '1' : '0')
  } catch {
    // Storage can be blocked in private mode; the toggle still works in-session.
  }
}

import { useEffect, useState } from 'react'

/**
 * Live `matchMedia` result. Used for layout decisions that CSS alone cannot
 * make (the 3D camera has to know whether the panel is a side drawer or a
 * bottom sheet). One listener, no resize-event churn.
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window === 'undefined' ? false : window.matchMedia(query).matches,
  )

  useEffect(() => {
    const list = window.matchMedia(query)
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches)
    setMatches(list.matches)
    list.addEventListener('change', onChange)
    return () => list.removeEventListener('change', onChange)
  }, [query])

  return matches
}

/**
 * Phone/portrait-shell layout: panels dock to the bottom as sheets instead of
 * squeezing the board into a side strip. Matches the `max-width: 767px` block
 * in App.css.
 */
export const COMPACT_QUERY = '(max-width: 767px)'

export function useCompactLayout(): boolean {
  return useMediaQuery(COMPACT_QUERY)
}

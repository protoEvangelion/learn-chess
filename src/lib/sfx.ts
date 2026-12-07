import { Howl } from 'howler'
import { loadMuted, loadVolume, MUTE_KEY, VOLUME_KEY } from '@/lib/themes'

export type SfxId = 'move' | 'capture' | 'check' | 'gameOver'

const sources: Record<SfxId, string> = {
  move: '/sfx/move.wav?v=3',
  capture: '/sfx/capture.wav?v=3',
  check: '/sfx/check.wav?v=3',
  gameOver: '/sfx/gameOver.wav?v=3',
}

/** Relative levels — short pops need more headroom than the old wood taps. */
const gain: Record<SfxId, number> = {
  move: 0.6,
  capture: 0.7,
  check: 0.65,
  gameOver: 0.45,
}

let muted = loadMuted()
let volume = loadVolume()
const cache = new Map<SfxId, Howl>()

function mixVolume(id: SfxId) {
  return volume * gain[id]
}

function getHowl(id: SfxId): Howl {
  let h = cache.get(id)
  if (!h) {
    h = new Howl({ src: [sources[id]], volume: mixVolume(id), preload: true })
    cache.set(id, h)
  }
  return h
}

export function setMuted(next: boolean) {
  muted = next
  localStorage.setItem(MUTE_KEY, next ? '1' : '0')
}

export function setVolume(next: number) {
  volume = Math.min(1, Math.max(0, next))
  localStorage.setItem(VOLUME_KEY, String(volume))
  for (const [id, h] of cache) h.volume(mixVolume(id))
}

export function getMuted() {
  return muted
}

export function getVolume() {
  return volume
}

export function playSfx(id: SfxId) {
  if (muted) return
  const h = getHowl(id)
  h.volume(mixVolume(id))
  // Tiny pitch jitter on the piece sounds: identical repeats sound robotic,
  // chess.com varies every knock slightly.
  if (id === 'move' || id === 'capture') h.rate(0.97 + Math.random() * 0.06)
  h.play()
}

/** Warm-load clips after first gesture. */
export function unlockSfx() {
  for (const id of Object.keys(sources) as SfxId[]) getHowl(id)
}

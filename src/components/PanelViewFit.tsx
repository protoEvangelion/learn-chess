import { useLayoutEffect, useRef } from 'react'
import { useThree } from '@react-three/fiber'
import * as THREE from 'three'
import { loadDefaultCamera } from '@/lib/cameraPrefs'

type OrbitLike = {
  target: THREE.Vector3
  update: () => void
  minDistance?: number
  maxDistance?: number
}

type Baseline = {
  position: THREE.Vector3
  target: THREE.Vector3
}

const BOARD_HALF = 4.2

function boardCorners(origin: THREE.Vector3): THREE.Vector3[] {
  const pts: THREE.Vector3[] = []
  for (const x of [-BOARD_HALF, BOARD_HALF]) {
    for (const z of [-BOARD_HALF, BOARD_HALF]) {
      pts.push(new THREE.Vector3(origin.x + x, origin.y, origin.z + z))
      pts.push(new THREE.Vector3(origin.x + x, origin.y + 1.2, origin.z + z))
    }
  }
  return pts
}

function seatOffset(offset: THREE.Vector3, seatYaw: number) {
  if (!seatYaw) return offset
  const c = Math.cos(seatYaw)
  const s = Math.sin(seatYaw)
  const x = offset.x * c - offset.z * s
  const z = offset.x * s + offset.z * c
  offset.x = x
  offset.z = z
  return offset
}

function projectBounds(
  cam: THREE.Camera,
  points: THREE.Vector3[],
  width: number,
  height: number,
) {
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  const v = new THREE.Vector3()
  for (const p of points) {
    v.copy(p).project(cam)
    const sx = (v.x * 0.5 + 0.5) * width
    const sy = (-v.y * 0.5 + 0.5) * height
    minX = Math.min(minX, sx)
    maxX = Math.max(maxX, sx)
    minY = Math.min(minY, sy)
    maxY = Math.max(maxY, sy)
  }
  return {
    minX,
    maxX,
    minY,
    maxY,
    midX: (minX + maxX) / 2,
    midY: (minY + maxY) / 2,
    w: maxX - minX,
    h: maxY - minY,
  }
}

/**
 * Refit the orbit camera so the board fills the free strip beside a right
 * drawer. The orbit hinge stays on the board center. The framing shift is a
 * camera view offset (the picture slides in the frame; the hinge does not).
 * `seatYaw` of π turns that same hinge so Black sits on the near side.
 * Restores the pre-panel view when the drawer closes.
 */
export function PanelViewFit({
  active,
  panelWidth,
  fitEpoch,
  boardOrigin,
  sceneKey,
  roomId,
  seatYaw = 0,
  boardScale = 1,
}: {
  active: boolean
  panelWidth: number
  fitEpoch: number
  boardOrigin: [number, number, number]
  /** Room / board / pieces — clears baseline so fit restarts from the new framing. */
  sceneKey: string
  roomId: string
  /** Radians around the board center. π seats the camera on Black's side. */
  seatYaw?: number
  /** Saved board size. 1 is the original framing. */
  boardScale?: number
}) {
  const { camera, controls, size, invalidate, gl } = useThree()
  const baseline = useRef<Baseline | null>(null)
  const lastSceneKey = useRef(sceneKey)
  const framingKeyRef = useRef('')
  /** Room orbit limit, captured before a fit is allowed to zoom past it. */
  const roomMaxDistance = useRef<number | null>(null)

  useLayoutEffect(() => {
    const cam = camera as THREE.PerspectiveCamera
    const orbit = controls as OrbitLike | null
    if (!cam?.isPerspectiveCamera) return

    const framingKey = [
      active ? '1' : '0',
      panelWidth,
      sceneKey,
      roomId,
      seatYaw,
      size.width,
      size.height,
      fitEpoch,
    ].join('|')
    const framingChanged = framingKeyRef.current !== framingKey
    framingKeyRef.current = framingKey
    // Size clicks must not yank an orbited camera back to the saved angle.
    if ((!active || panelWidth <= 0) && !framingChanged) return

    cam.clearViewOffset()
    if (active && panelWidth > 0) cam.zoom = 1

    const fullW = Math.max(1, size.width)
    const fullH = Math.max(1, size.height)

    if (lastSceneKey.current !== sceneKey) {
      lastSceneKey.current = sceneKey
      baseline.current = null
    }

    if (!active || panelWidth <= 0) {
      cam.clearViewOffset()
      // Hand the orbit limit back once the drawer is gone.
      if (orbit && roomMaxDistance.current != null) {
        orbit.maxDistance = roomMaxDistance.current
        roomMaxDistance.current = null
      }
      if (seatYaw && orbit?.target) {
        // Keep the White-side snapshot and sit on Black's side. Closing the
        // drawer must not spin an imported Black game back to White.
        if (!baseline.current) {
          const pref = loadDefaultCamera(roomId)
          baseline.current = {
            position: pref
              ? new THREE.Vector3(...pref.position)
              : cam.position.clone(),
            target: pref
              ? new THREE.Vector3(...pref.target)
              : orbit.target.clone(),
          }
        }
        const origin = new THREE.Vector3(...boardOrigin)
        const offset = seatOffset(
          baseline.current.position.clone().sub(baseline.current.target),
          seatYaw,
        )
        orbit.target.copy(origin)
        cam.position.copy(origin).add(offset)
        cam.lookAt(origin)
        orbit.update()
      } else {
        if (baseline.current && orbit) {
          cam.position.copy(baseline.current.position)
          orbit.target.copy(baseline.current.target)
          orbit.update()
        }
        baseline.current = null
      }
      cam.updateProjectionMatrix()
      invalidate()
      ;(window as unknown as { __boardFit?: unknown }).__boardFit = {
        active: false,
        ok: true,
        seatYaw,
        cameraZ: cam.position.z,
      }
      return
    }

    if (!orbit?.target) {
      const t = window.setTimeout(() => invalidate(), 48)
      return () => window.clearTimeout(t)
    }

    if (!baseline.current) {
      baseline.current = {
        position: cam.position.clone(),
        target: orbit.target.clone(),
      }
    }

    const pw = Math.min(Math.max(0, panelWidth), fullW * 0.72)
    const margin = 36
    const freeLeft = margin
    const freeRight = fullW - pw - margin
    const freeMidX = (freeLeft + freeRight) / 2
    const freeMidY = fullH * 0.52
    const freeAvailW = Math.max(80, freeRight - freeLeft)
    const freeAvailH = Math.max(80, fullH - margin * 2)

    const origin = new THREE.Vector3(...boardOrigin)
    const corners = boardCorners(origin)
    const base = baseline.current

    const pref = loadDefaultCamera(roomId)
    const anglePos = pref
      ? new THREE.Vector3(...pref.position)
      : base.position
    const angleTarget = pref
      ? new THREE.Vector3(...pref.target)
      : base.target

    // Hinge stays on the board. Saved angles are the White-side seat;
    // seatYaw turns that offset around the board (π = Black's side).
    orbit.target.copy(origin)
    let offset = anglePos.clone().sub(angleTarget)
    if (offset.lengthSq() < 1e-8) {
      offset = base.position.clone().sub(base.target)
    }
    seatOffset(offset, seatYaw)

    const minD = orbit.minDistance ?? 2
    if (roomMaxDistance.current == null) {
      roomMaxDistance.current = orbit.maxDistance ?? 80
    }
    const roomMax: number = roomMaxDistance.current ?? 80
    // The free strip beside the drawer is often narrower than the room's
    // orbit limit allows for. Without this headroom the loop pinned at
    // maxDistance, the board spilled under the drawer, and every room looked
    // "half cropped" on tablets. The limit is restored when the panel closes.
    const maxD = roomMax * 2
    offset.setLength(
      THREE.MathUtils.clamp(offset.length(), minD, maxD),
    )

    cam.clearViewOffset()
    // Scale 1 is the original free-strip framing. Larger steps move the
    // camera closer (the board may meet the drawer). A fit clamp used to
    // pin 1.12, 1.24, and 1.36 to the same distance.
    const targetW = freeAvailW * 0.92 * boardScale
    const targetH = freeAvailH * 0.9 * boardScale
    for (let i = 0; i < 18; i++) {
      cam.position.copy(origin).add(offset)
      cam.lookAt(origin)
      cam.updateProjectionMatrix()
      cam.updateMatrixWorld(true)

      const b = projectBounds(cam, corners, fullW, fullH)
      const scale = Math.max(b.w / targetW, b.h / targetH)
      if (scale <= 1.02 && scale >= 0.96) break
      offset.multiplyScalar(THREE.MathUtils.clamp(scale, 0.72, 1.55))
      offset.setLength(THREE.MathUtils.clamp(offset.length(), minD, maxD))
    }

    cam.position.copy(origin).add(offset)
    cam.lookAt(origin)
    // Let the user orbit from here without the control snapping back in.
    if (orbit.maxDistance != null) {
      orbit.maxDistance = Math.max(roomMax, offset.length())
    }
    // Slide the picture so the board sits in the free strip. The orbit
    // target stays `origin`, so a drag still spins around the board center.
    const viewX = fullW / 2 - freeMidX
    const viewY = fullH / 2 - freeMidY
    if (Math.abs(viewX) >= 0.5 || Math.abs(viewY) >= 0.5) {
      cam.setViewOffset(fullW, fullH, viewX, viewY, fullW, fullH)
    }
    cam.updateProjectionMatrix()
    orbit.update()
    invalidate()

    cam.updateMatrixWorld(true)
    const final = projectBounds(cam, corners, fullW, fullH)
    const ok =
      final.minX >= freeLeft - 12 &&
      final.maxX <= freeRight + 12 &&
      Math.abs(final.midX - freeMidX) < 48
    ;(window as unknown as { __boardFit?: unknown }).__boardFit = {
      active: true,
      seatYaw,
      cameraZ: cam.position.z,
      panelWidth: pw,
      freeLeft,
      freeRight,
      freeMidX,
      board: final,
      ok,
      midErr: final.midX - freeMidX,
      canvas: {
        cssW: fullW,
        cssH: fullH,
        bufW: gl.domElement.width,
        bufH: gl.domElement.height,
      },
    }
  }, [
    active,
    panelWidth,
    fitEpoch,
    boardOrigin,
    sceneKey,
    roomId,
    seatYaw,
    boardScale,
    camera,
    controls,
    size.width,
    size.height,
    invalidate,
    gl,
  ])

  // Panel-closed size is camera.zoom. 1 is the original framing, and the
  // saved step is the zoom itself so 0.7 through 1.36 each change the picture.
  // A "largest zoom that still fits" clamp used to pin the bigger steps (and
  // every step on a narrow stage) to one zoom, so the buttons looked dead.
  // The open-panel path above bakes the same scale into distance and leaves zoom at 1.
  useLayoutEffect(() => {
    const cam = camera as THREE.PerspectiveCamera
    if (!cam?.isPerspectiveCamera) return
    if (active && panelWidth > 0) return
    if (Math.abs(cam.zoom - boardScale) < 0.001) return
    cam.zoom = boardScale
    cam.updateProjectionMatrix()
    invalidate()
  }, [active, panelWidth, boardScale, camera, invalidate])

  return null
}

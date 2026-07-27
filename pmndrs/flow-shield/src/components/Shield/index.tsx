import { extend, type ThreeEvent } from '@react-three/fiber'
import { useCallback, useRef } from 'react'
import { useFrame } from '@react-three/fiber'

import { ShieldMaterial } from './shaderMaterial'
import { MAX_HITS } from './const'

const Material = extend(ShieldMaterial)

export default function Shield() {
  const materialRef = useRef<ShieldMaterial>(null)

  const timeRef = useRef(0)
  const hitIdxRef = useRef(0)
  const lifeRef = useRef(1.0)
  const hitDamageRef = useRef(10)

  // ── Click → spawn hit in ring buffer ─────────────────────────────────────
  const handleClick = useCallback((e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation()
    if (!materialRef.current) return

    // e.point is world-space; worldToLocal gives object space,
    // matching vObjPos (position attribute) in the vertex shader.
    const localPoint = e.object.worldToLocal(e.point.clone())

    const idx = hitIdxRef.current % MAX_HITS
    hitIdxRef.current++

    const u = materialRef.current.uniforms
    u.uHitPos.value[idx].copy(localPoint)
    u.uHitTime.value[idx] = timeRef.current

    lifeRef.current = Math.max(0, lifeRef.current - hitDamageRef.current / 100)
  }, [])

  // ── Per-frame ─────────────────────────────────────────────────────────────
  useFrame((state, delta) => {
    if (!materialRef.current) return

    timeRef.current = state.clock.elapsedTime
    materialRef.current.uniforms.uTime.value = timeRef.current
  })
  return (
    <mesh onClick={handleClick}>
      <sphereGeometry args={[1.8, 64, 64]} />
      <Material ref={materialRef} />
    </mesh>
  )
}

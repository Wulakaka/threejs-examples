import { extend } from '@react-three/fiber'
import { useRef } from 'react'
import { useFrame } from '@react-three/fiber'

import { ShieldMaterial } from './shaderMaterial'

const Material = extend(ShieldMaterial)

export default function Shield() {
  const materialRef = useRef<ShieldMaterial>(null)

  const timeRef = useRef(0)

  // ── Per-frame ─────────────────────────────────────────────────────────────
  useFrame((state, delta) => {
    if (!materialRef.current) return

    timeRef.current = state.clock.elapsedTime
    materialRef.current.uniforms.uTime.value = timeRef.current
  })
  return (
    <mesh>
      <sphereGeometry args={[1.8, 64, 64]} />
      <Material ref={materialRef} />
    </mesh>
  )
}

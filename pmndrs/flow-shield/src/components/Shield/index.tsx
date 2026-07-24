import { extend } from '@react-three/fiber'

import { ShieldMaterial } from './shaderMaterial'

const Material = extend(ShieldMaterial)

export default function Shield() {
  return (
    <mesh>
      <sphereGeometry args={[1.8, 64, 64]} />
      <Material />
    </mesh>
  )
}

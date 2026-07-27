import { OrbitControls } from '@react-three/drei'
import Shield from '../Shield'
import PostProcessing from './PostProcessing'

function Scene() {
  return (
    <>
      <ambientLight intensity={0.4} />
      <directionalLight position={[5, 8, 3]} intensity={1.5} castShadow />

      <Shield posYOverride={0} />

      {/* Tells R3F these are the default controls for the camera */}
      <OrbitControls makeDefault />
      <PostProcessing />
    </>
  )
}

export default Scene

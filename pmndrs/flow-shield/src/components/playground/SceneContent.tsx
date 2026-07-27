import { OrbitControls } from '@react-three/drei'
import Shield from '../Shield'
import PostProcessing from './PostProcessing'
import SceneEnvironment from './SceneEnvironment'
import GridFloor from './GridFloor'

export type SceneMode = 'Background' | 'Frame'

interface SceneContentProps {
  showGrid: boolean
  mode: SceneMode
}

function Scene({ showGrid, mode }: SceneContentProps) {
  return (
    <>
      <ambientLight intensity={0.4} />
      <directionalLight position={[5, 8, 3]} intensity={1.5} castShadow />

      <SceneEnvironment />
      {showGrid && <GridFloor mode={mode} />}

      <Shield />

      {/* Tells R3F these are the default controls for the camera */}
      <OrbitControls makeDefault />
      <PostProcessing />
    </>
  )
}

export default Scene

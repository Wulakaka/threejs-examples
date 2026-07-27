import { Canvas } from '@react-three/fiber'
import { Leva } from 'leva'

import SceneContent from './components/playground/SceneContent'

function App() {
  return (
    <>
      <Leva />
      <Canvas>
        <SceneContent />
      </Canvas>
    </>
  )
}

export default App

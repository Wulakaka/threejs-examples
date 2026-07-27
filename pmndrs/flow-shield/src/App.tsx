import { Canvas } from '@react-three/fiber'
import { Leva } from 'leva'

import Scene from './components/Scene'

function App() {
  return (
    <>
      <Leva />
      <Canvas>
        <Scene />
      </Canvas>
    </>
  )
}

export default App

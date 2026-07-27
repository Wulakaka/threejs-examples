import { Canvas } from '@react-three/fiber'
import { Leva, useControls } from 'leva'

import SceneContent from './components/playground/SceneContent'
import { useState } from 'react'

function App() {
  const [showGrid, setShowGrid] = useState(true)

  const { mode } = useControls(
    'Scene',
    {
      mode: {
        value: 'Background',
        options: ['Background', 'Frame'],
        label: 'Mode'
      }
    },
    { collapsed: true }
  )

  return (
    <>
      <Leva />
      <Canvas>
        <SceneContent showGrid={showGrid} mode={mode} glbUrl={null} />
      </Canvas>
    </>
  )
}

export default App

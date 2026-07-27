'use client'

import { Environment } from '@react-three/drei'
import { useControls, folder } from 'leva'

type EnvPreset = 'apartment' | 'city' | 'dawn' | 'forest' | 'lobby' | 'night' | 'park' | 'studio' | 'sunset' | 'warehouse'

export default function SceneEnvironment() {
  const { preset, bgBlurriness, bgIntensity, envIntensity } = useControls('Scene', {
    Environment: folder(
      {
        preset: {
          value: 'park' as EnvPreset,
          options: ['apartment', 'city', 'dawn', 'forest', 'lobby', 'night', 'park', 'studio', 'sunset', 'warehouse'] as EnvPreset[],
          label: 'Preset'
        },
        bgBlurriness: { value: 0.9, min: 0, max: 1, step: 0.01, label: 'Bg Blur' },
        bgIntensity: { value: 0.1, min: 0, max: 2, step: 0.05, label: 'Bg Intensity' },
        envIntensity: { value: 0.3, min: 0, max: 3, step: 0.05, label: 'Env Intensity' }
      },
      { collapsed: true }
    )
  })

  return (
    <Environment
      preset={preset}
      background={true}
      backgroundBlurriness={bgBlurriness}
      backgroundIntensity={bgIntensity}
      environmentIntensity={envIntensity}
    />
  )
}

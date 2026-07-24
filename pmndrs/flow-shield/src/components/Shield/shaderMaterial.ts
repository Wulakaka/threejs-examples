import * as THREE from 'three'
import fragmentShader from './shaders/fragment.glsl?raw'
import vertexShader from './shaders/vertex.glsl?raw'

function createUniforms() {
  return {
    uFresnelPower: { value: 1.8 },
    uFresnelStrength: { value: 1.75 }
  }
}

export class ShieldMaterial extends THREE.ShaderMaterial {
  constructor() {
    super({
      uniforms: createUniforms(),
      vertexShader,
      fragmentShader,
      // Allows alpha blending so we can see objects inside the shield
      transparent: true,
      // Prevents the transparent shield from being depth blocking
      depthWrite: false,
      // Adds the shield color on top of the scene for a brighter glow
      blending: THREE.AdditiveBlending
    })
  }
}

import * as THREE from "three";
import {extend} from "@react-three/fiber";
import fragmentShader from "./shaders/fragment.glsl?raw";
import vertexShader from "./shaders/vertex.glsl?raw";

class ShieldMaterial extends THREE.ShaderMaterial {
  constructor() {
    super({
      uniforms: {
        uTime: {value: 0},
        uColor: {value: new THREE.Color("#26aeff")},
      },
      vertexShader,
      fragmentShader,
      // Allows alpha blending so we can see objects inside the shield
      transparent: true,
      // Prevents the transparent shield from being depth blocking
      depthWrite: false,
      // Adds the shield color on top of the scene for a brighter glow
      blending: THREE.AdditiveBlending,
    });
  }
}

const Material = extend(ShieldMaterial);

export default function Shield() {
  return (
    <mesh>
      <sphereGeometry args={[1.8, 64, 64]} />
      <Material />
    </mesh>
  );
}

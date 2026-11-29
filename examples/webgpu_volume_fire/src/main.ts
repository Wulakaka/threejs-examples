import * as THREE from "three/webgpu";
import {
  vec3,
  vec4,
  uvec3,
  float,
  Fn,
  uniform,
  texture3D,
  textureStore,
  instanceIndex,
  screenCoordinate,
  pass,
  smoothstep,
  mix,
  min,
  max,
  floor,
  mx_noise_float,
  storage,
  storageTexture,
  If,
  cameraPosition,
  hue,
  Loop,
  positionWorld,
  positionLocal,
  interleavedGradientNoise,
  frameId,
  fract,
  saturation,
  cos,
  sin,
  atan,
} from "three/tsl";

import {snoise, snoiseVec3} from "three/addons/tsl/math/curlNoise.js";
import {ImprovedNoise} from "three/addons/math/ImprovedNoise.js";

import {gaussianBlur} from "three/addons/tsl/display/GaussianBlurNode.js";
import {bloom} from "three/addons/tsl/display/BloomNode.js";

import {Inspector} from "three/addons/inspector/Inspector.js";

import {OrbitControls} from "three/addons/controls/OrbitControls.js";
import {DragControls} from "three/addons/controls/DragControls.js";
import {TeapotGeometry} from "three/addons/geometries/TeapotGeometry.js";

import WebGPU from "three/addons/capabilities/WebGPU.js";

// if (WebGPU.isAvailable() === false) {
// 如果 WebGPU 不可用，则进入错误处理分支。
//   document.body.appendChild(WebGPU.getErrorMessage());
//   将 WebGPU 不可用的错误提示节点添加到页面。

//   throw new Error("No WebGPU support");
//   抛出错误：当前环境不支持 WebGPU。
// }

// ---------------------------------------------------------------
// Globals
// 全局变量
// ---------------------------------------------------------------

const GRID_SIZE_X = 100;
const GRID_SIZE_Y = 100;
const GRID_SIZE_Z = 200;
const CELL_COUNT = GRID_SIZE_X * GRID_SIZE_Y * GRID_SIZE_Z;
const PRESSURE_ITERATIONS = 2; // Jacobi iterations (keep even!) // default 6
const VOLUME_WORLD_SIZE_X = 12;
const VOLUME_WORLD_SIZE_Y = 12;
const VOLUME_WORLD_SIZE_Z = 24;
// 体积盒子对角线长度
const VOLUME_WORLD_SIZE_DIAGONAL = Math.sqrt(
  VOLUME_WORLD_SIZE_X ** 2 +
    VOLUME_WORLD_SIZE_Y ** 2 +
    VOLUME_WORLD_SIZE_Z ** 2,
);
const uVolumeWorldSize = uniform(
  new THREE.Vector3(
    VOLUME_WORLD_SIZE_X,
    VOLUME_WORLD_SIZE_Y,
    VOLUME_WORLD_SIZE_Z,
  ),
);
// TODO 这里做什么用
const TEXEL_X = 1 / GRID_SIZE_X;
const TEXEL_Y = 1 / GRID_SIZE_Y;
const TEXEL_Z = 1 / GRID_SIZE_Z;

let renderer: THREE.WebGPURenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  controls: OrbitControls;
let volumetricMesh, teapot, keyLight, pointLight: THREE.PointLight;
let renderPipeline;
let denoiseStrength;
let params;
let uKeyLightPos;

let teapotVerticesBuffer, vertexCount;
const prevTeapotPos = new THREE.Vector3();

// sim textures 模拟纹理
// 速度纹理
let velTexA: THREE.Storage3DTexture, velTexB: THREE.Storage3DTexture; // velocity field (xyz)
let dyeTexA: THREE.Storage3DTexture, dyeTexB: THREE.Storage3DTexture; // x = density (smoke), y = temperature (fire)
// 散度纹理
let divTex: THREE.Storage3DTexture; // divergence
// 用于流体模拟的压力纹理
let pressTexA: THREE.Storage3DTexture, pressTexB: THREE.Storage3DTexture; // pressure (Jacobi ping-pong)
let dyeTexNode: THREE.Texture3DNode,
  dyeTexWriteNode: THREE.Texture3DNode,
  curlNoiseTex: THREE.Storage3DTexture,
  curlNoiseTexNode: THREE.Texture3DNode;

// compute passes
// 计算通道
let advectVelocityPass,
  divergencePass,
  jacobiPassAB,
  jacobiPassBA,
  projectPass,
  advectDyePass,
  emitTeapotPass,
  computeCurlNoisePass;

// sim uniforms
// 模拟相关 uniform
const uDt = uniform(0.016);
const uTime = uniform(0);

// 浮力 热空气提升
const uBuoyancy = uniform(3.0); // hot air rises
// 烟雾重量 下沉
const uWeight = uniform(0.15); // smoke weight (pulls down)
// 气体湍流
const uTurbulence = uniform(3.2); // noise force strength
// 湍流衰减
const uTurbulenceDecay = uniform(0.1); // turbulence decay rate over age
// 噪声频率
const uTurbFrequency = uniform(10.0); // noise force frequency
// 速度衰减
const uVelDamping = uniform(0.25); // velocity dissipation /s

// 温度冷却
const uCooling = uniform(1.0); // temperature cooling /s (default for 1.0s lifespan)
// 烟雾消散
const uDissipation = uniform(0.4); // smoke dissipation /s (default for 2.5s lifespan)

// 触发密度？
const uEmitDensity = uniform(7.0);
// 触发温度？
const uEmitTemperature = uniform(5.5);

// 茶壶矩阵
const uTeapotMatrix = uniform(new THREE.Matrix4());
// 茶壶速度
const uTeapotSpeed = uniform(0.0);
// 在移动时缩放火焰和烟雾发射
const uMotionBoost = uniform(0.25); // scales fire and smoke emission when moving
// 茶壶速度
const uTeapotVelocity = uniform(new THREE.Vector3());
// 在移动时风的强度
const uWindStrength = uniform(6.5); // strength of the wind effect when moving
// 茶壶位置
const uTeapotPosition = uniform(new THREE.Vector3());

// render uniforms
// 火焰强度
const uFireIntensity = uniform(40.0);
// 茶壶发射强度
const uTeapotEmissiveIntensity = uniform(0.2);
// 火焰增长强度
const uFireGlowSpread = uniform(5.0);
// 阴影吸收
const uShadowAbsorption = uniform(2.0);
// 阴影散射
const uShadowAmbient = uniform(0.5);
const uFireStartColor = uniform(new THREE.Color(0xffe68c));
const uFireMidColor = uniform(new THREE.Color(0xff7305));
const uFireEndColor = uniform(new THREE.Color(0xff0000));
const uFireHue = uniform(0.0);
// 不对称？
const uAsymmetry = uniform(0.0);
// 粉末强度
const uPowderStrength = uniform(0.59);
// 多重散射
const uMultiScattering = uniform(1.0);
// 点光体积强度
const uPointLightVolumeIntensity = uniform(2.0);
// 点光表面强度
const uPointLightSurfaceIntensity = uniform(10.0);
// 光近距离强度
const uLightNearIntensity = uniform(10.0);
// 光远距离强度
const uLightFarIntensity = uniform(15.0);
// 光近距离
const uLightFarDistance = uniform(10.0);
// 点光投影半径
const uPointLightProjectionRadius = uniform(20.0);
// 点光投影频率
const uPointLightProjectionFrequency = uniform(0.2);
// 点光投影噪声衰减
const uPointLightProjectionNoiseFade = uniform(17.0);
// 点光投影中心衰减
const uPointLightProjectionCenterFade = uniform(3.25);

// 火焰高度
const uFlameHeight = uniform(3.5);
// 摇摆？
const uSway = uniform(new THREE.Vector3());
// 摇曳，闪烁
const uFlicker = uniform(1.0);
// 颜色噪声
const uColorNoise = uniform(0.0);
// cpu噪声
const cpuNoise = new ImprovedNoise();

init();

// ---------------------------------------------------------------
// Storage 3D textures (the "voxels")
// 3D 存储纹理（体素网格）
// ---------------------------------------------------------------

// 创建一个 Storage3DTexture
function createStorage3D(name: string) {
  const texture = new THREE.Storage3DTexture(
    GRID_SIZE_X,
    GRID_SIZE_Y,
    GRID_SIZE_Z,
  );
  texture.name = name;
  texture.format = THREE.RGBAFormat;
  texture.type = THREE.HalfFloatType; // rgba16float -> storage-writable + linearly filterable
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.wrapR = THREE.ClampToEdgeWrapping;

  return texture;
}

// ---------------------------------------------------------------
// 由计算内核共享的 TSL 辅助函数
// TSL helpers shared by the compute kernels
// ---------------------------------------------------------------

// 通过 instanceIndex (1D) 获取体素坐标 (3D)
// instanceIndex (1D) -> voxel coordinate (3D)
const getVoxelCoord = (id: THREE.Node<"uint">) => {
  const x = id.mod(GRID_SIZE_X);
  const y = id.div(GRID_SIZE_X).mod(GRID_SIZE_Y);
  const z = id.div(GRID_SIZE_X * GRID_SIZE_Y);

  return uvec3(x, y, z);
};

// 体素坐标 -> 归一化 uvw (在单元格中心)
// voxel coordinate -> normalized uvw at the cell center
const coordToUVW = (coord: THREE.Node<"uvec3">) =>
  vec3(coord)
    .add(0.5)
    .div(vec3(GRID_SIZE_X, GRID_SIZE_Y, GRID_SIZE_Z));

// ---------------------------------------------------------------
// 流体模拟 - 计算内核
// Fluid simulation - compute kernels
// ---------------------------------------------------------------

function createComputePasses() {
  // 0) 预计算卷曲噪声到 3D 存储纹理
  // 0) Precompute curl noise into 3D storage texture
  computeCurlNoisePass = Fn(() => {
    const coord = getVoxelCoord(instanceIndex);
    // 归一化坐标
    const uvw = coordToUVW(coord);

    const freq = uTurbFrequency; // 10.0
    const e = float(0.1).div(freq); // 0.01
    const dx = vec3(e, 0.0, 0.0);
    const dy = vec3(0.0, e, 0.0);
    const dz = vec3(0.0, 0.0, e);

    // 映射 uvw 到体积盒子坐标再除以尺寸Y
    const p = uvw.mul(
      vec3(
        VOLUME_WORLD_SIZE_X / VOLUME_WORLD_SIZE_Y,
        1.0,
        VOLUME_WORLD_SIZE_Z / VOLUME_WORLD_SIZE_Y,
      ),
    );
    // 噪声向量 vec3
    const p_x0 = snoiseVec3(p.sub(dx).mul(freq));
    const p_x1 = snoiseVec3(p.add(dx).mul(freq));
    const p_y0 = snoiseVec3(p.sub(dy).mul(freq));
    const p_y1 = snoiseVec3(p.add(dy).mul(freq));
    const p_z0 = snoiseVec3(p.sub(dz).mul(freq));
    const p_z1 = snoiseVec3(p.add(dz).mul(freq));

    const x = p_y1.z.sub(p_y0.z).sub(p_z1.y).add(p_z0.y);
    const y = p_z1.x.sub(p_z0.x).sub(p_x1.z).add(p_x0.z);
    const z = p_x1.y.sub(p_x0.y).sub(p_y1.x).add(p_y0.x);

    // 这里的 x / y / z 是用中心差分近似旋度各分量时得到的“未缩放差值”。
    // Here x / y / z are the unscaled curl component differences from central differencing.
    // 中心差分公式需要除以 2e，因此最终要乘以 1.0 / (2.0 * e)。
    // Central differences require division by 2e, so we multiply by 1.0 / (2.0 * e).
    // 当前 e = 0.1，因此缩放系数正好是 5.0。
    // With e = 0.1, the scale factor is exactly 5.0.
    // Analytical curlNoise multiplier is 1.0 / (2.0 * e) = 5.0 (since e = 0.1)
    // 解析形式的 curlNoise 缩放系数为 1.0 / (2.0 * e) = 5.0（当 e = 0.1 时）。
    const noiseVal = vec3(x, y, z).mul(5.0);

    textureStore(curlNoiseTex, coord, vec4(noiseVal, 0.0)).toWriteOnly();
  })()
    .compute(CELL_COUNT)
    .setName("computeCurlNoise");

  // 1) 平流速度+外力（浮力、重量、湍流）
  // 1) Advect velocity + external forces (buoyancy, weight, turbulence)
  //    读取：velTexA、dyeTexNode -> 写入：velTexB
  //    read: velTexA, dyeTexNode -> write: velTexB

  advectVelocityPass = Fn(() => {
    const coord = getVoxelCoord(instanceIndex);
    const uvw = coordToUVW(coord);

    const vel = texture3D(velTexA, uvw, 0).xyz;

    // semi-Lagrangian advection: look back along the velocity
    // 半拉格朗日平流：沿速度场反向回溯采样。
    const velUVW = vel.div(uVolumeWorldSize);
    const prevPos = uvw.sub(velUVW.mul(uDt));
    const newVel = texture3D(velTexA, prevPos, 0).xyz.toVar();

    const dye = dyeTexNode.sample(uvw).level(0);
    const density = dye.r;
    const temperature = dye.g;
    const age = dye.b;

    // buoyancy (hot rises) vs smoke weight (cold falls)
    // 浮力（热上升）与烟雾重量（冷下沉）的对抗。
    const buoyancyForce = temperature
      .mul(uBuoyancy)
      .sub(density.mul(uWeight))
      .mul(VOLUME_WORLD_SIZE_Y);
    newVel.addAssign(vec3(0, buoyancyForce, 0).mul(uDt));

    // turbulence: divergence-free noise force
    // 湍流：使用无散度噪声力。
    // 1) Thermal/Convective turbulence: stronger where it's hot, decaying over age
    const thermalNoisePos = uvw.add(
      vec3(0, age.negate().mul(0.6), age.mul(0.13)).div(uTurbFrequency),
    );
    const decay = age.mul(uTurbulenceDecay.negate()).exp();
    const thermalTurbulence = curlNoiseTexNode
      .sample(thermalNoisePos)
      .level(0)
      .xyz.mul(uTurbulence)
      .mul(temperature)
      .mul(decay);

    // 2) Ambient/Atmospheric turbulence: lower frequency, weaker, acts on the smoke density (even when cooled down)
    //    using uTime so it animates continuously regardless of age
    //    使用 uTime 驱动，保证与年龄无关的连续动画。
    const ambientNoisePos = uvw
      .mul(0.5)
      .add(vec3(0, uTime.mul(0.25), uTime.mul(0.06)).div(uTurbFrequency));
    const ambientTurbulence = curlNoiseTexNode
      .sample(ambientNoisePos)
      .level(0)
      .xyz.mul(uTurbulence.mul(0.2))
      .mul(density);

    const turbulence = thermalTurbulence
      .add(ambientTurbulence)
      .mul(VOLUME_WORLD_SIZE_Y);
    newVel.addAssign(turbulence.mul(uDt));

    // damping
    // 阻尼
    newVel.mulAssign(max(float(1).sub(uVelDamping.mul(uDt)), 0));

    // Wind effect: bounding sphere around teapot
    // 风场影响：在茶壶周围使用包围球生效。
    const worldPos = uvw
      .sub(0.5)
      .mul(uVolumeWorldSize)
      .add(vec3(0, VOLUME_WORLD_SIZE_Y / 2, 0));
    const dist = worldPos.distance(uTeapotPosition);
    const teapotRadius = float(1.0);

    If(dist.lessThan(teapotRadius), () => {
      const ratio = dist.div(teapotRadius);
      const falloff = smoothstep(0.0, 1.0, float(1.0).sub(ratio));

      // Wind turbulence scales with uTurbulence and teapot speed, using curlNoise
      // 风湍流使用 curlNoise，并按 uTurbulence 与茶壶速度进行缩放。
      const windNoisePos = uvw.add(
        vec3(0.0, uTime.mul(0.5), 0.0).div(uTurbFrequency),
      );
      const windTurbulence = curlNoiseTexNode
        .sample(windNoisePos)
        .level(0)
        .xyz.mul(uTurbulence)
        .mul(uTeapotSpeed);

      const windVel = uTeapotVelocity
        .mul(uWindStrength)
        .add(windTurbulence)
        .mul(uDt)
        .mul(falloff);

      newVel.addAssign(windVel);
    });

    // fade velocity near the volume borders (soft boundary condition)
    // 在体积边界附近衰减速度（软边界条件）。
    const edge = min(uvw, vec3(1).sub(uvw));
    const boundary = smoothstep(0.0, 0.08, min(edge.x, min(edge.y, edge.z)));
    newVel.mulAssign(boundary);

    textureStore(velTexB, coord, vec4(newVel, 0)).toWriteOnly();
  })()
    .compute(CELL_COUNT)
    .setName("advectVelocity");

  // 2) Divergence of the advected velocity
  //    read: velTexB -> write: divTex
  //    读取：velTexB -> 写入：divTex

  divergencePass = Fn(() => {
    const coord = getVoxelCoord(instanceIndex);
    const uvw = coordToUVW(coord);

    const vR = texture3D(velTexB, uvw.add(vec3(TEXEL_X, 0, 0)), 0).x;
    const vL = texture3D(velTexB, uvw.sub(vec3(TEXEL_X, 0, 0)), 0).x;
    const vU = texture3D(velTexB, uvw.add(vec3(0, TEXEL_Y, 0)), 0).y;
    const vD = texture3D(velTexB, uvw.sub(vec3(0, TEXEL_Y, 0)), 0).y;
    const vF = texture3D(velTexB, uvw.add(vec3(0, 0, TEXEL_Z)), 0).z;
    const vB = texture3D(velTexB, uvw.sub(vec3(0, 0, TEXEL_Z)), 0).z;

    const divergence = vR.sub(vL).add(vU.sub(vD)).add(vF.sub(vB)).mul(0.5);

    textureStore(divTex, coord, vec4(divergence, 0, 0, 0)).toWriteOnly();
  })()
    .compute(CELL_COUNT)
    .setName("divergence");

  // 3) Jacobi pressure solve (ping-pong A <-> B)

  const jacobi = (pressRead, pressWrite, name) =>
    Fn(() => {
      const coord = getVoxelCoord(instanceIndex);
      const uvw = coordToUVW(coord);

      const pR = texture3D(pressRead, uvw.add(vec3(TEXEL_X, 0, 0)), 0).x;
      const pL = texture3D(pressRead, uvw.sub(vec3(TEXEL_X, 0, 0)), 0).x;
      const pU = texture3D(pressRead, uvw.add(vec3(0, TEXEL_Y, 0)), 0).x;
      const pD = texture3D(pressRead, uvw.sub(vec3(0, TEXEL_Y, 0)), 0).x;
      const pF = texture3D(pressRead, uvw.add(vec3(0, 0, TEXEL_Z)), 0).x;
      const pB = texture3D(pressRead, uvw.sub(vec3(0, 0, TEXEL_Z)), 0).x;

      const divergence = texture3D(divTex, uvw, 0).x;

      const pressure = pR
        .add(pL)
        .add(pU)
        .add(pD)
        .add(pF)
        .add(pB)
        .sub(divergence)
        .div(6);

      textureStore(pressWrite, coord, vec4(pressure, 0, 0, 0)).toWriteOnly();
    })()
      .compute(CELL_COUNT)
      .setName(name);

  jacobiPassAB = jacobi(pressTexA, pressTexB, "jacobiAB");
  jacobiPassBA = jacobi(pressTexB, pressTexA, "jacobiBA");

  // 4) Project: subtract pressure gradient -> divergence-free velocity
  //    read: velTexB, pressTexA -> write: velTexA (final velocity of the frame)
  //    读取：velTexB、pressTexA -> 写入：velTexA（本帧最终速度）

  projectPass = Fn(() => {
    const coord = getVoxelCoord(instanceIndex);
    const uvw = coordToUVW(coord);

    const pR = texture3D(pressTexA, uvw.add(vec3(TEXEL_X, 0, 0)), 0).x;
    const pL = texture3D(pressTexA, uvw.sub(vec3(TEXEL_X, 0, 0)), 0).x;
    const pU = texture3D(pressTexA, uvw.add(vec3(0, TEXEL_Y, 0)), 0).x;
    const pD = texture3D(pressTexA, uvw.sub(vec3(0, TEXEL_Y, 0)), 0).x;
    const pF = texture3D(pressTexA, uvw.add(vec3(0, 0, TEXEL_Z)), 0).x;
    const pB = texture3D(pressTexA, uvw.sub(vec3(0, 0, TEXEL_Z)), 0).x;

    const gradient = vec3(pR.sub(pL), pU.sub(pD), pF.sub(pB)).mul(0.5);

    const vel = texture3D(velTexB, uvw, 0).xyz.sub(gradient);

    textureStore(velTexA, coord, vec4(vel, 0)).toWriteOnly();
  })()
    .compute(CELL_COUNT)
    .setName("project");

  // 5) Advect density / temperature
  //    read: dyeTexNode, velTexA -> write: dyeTexWriteNode
  //    读取：dyeTexNode、velTexA -> 写入：dyeTexWriteNode

  advectDyePass = Fn(() => {
    const coord = getVoxelCoord(instanceIndex);
    const uvw = coordToUVW(coord);

    const vel = texture3D(velTexA, uvw, 0).xyz;
    const velUVW = vel.div(uVolumeWorldSize);
    const prevPos = uvw.sub(velUVW.mul(uDt));

    const dye = dyeTexNode.sample(prevPos).level(0);

    const density = dye.r
      .mul(max(float(1).sub(uDissipation.mul(uDt)), 0))
      .toVar();
    const temperature = dye.g
      .mul(max(float(1).sub(uCooling.mul(uDt)), 0))
      .toVar();

    // Nearest neighbor lookup for age to prevent numerical diffusion
    // 年龄通道使用最近邻采样，避免数值扩散。
    const gridDims = vec3(GRID_SIZE_X, GRID_SIZE_Y, GRID_SIZE_Z);
    const nearestUVW = floor(prevPos.mul(gridDims)).add(0.5).div(gridDims);
    const age = dyeTexNode.sample(nearestUVW).level(0).b.add(uDt).toVar();

    temperature.assign(temperature.clamp(0, 12));

    If(density.lessThanEqual(0.01), () => {
      age.assign(0.0);
    });

    textureStore(
      dyeTexWriteNode,
      coord,
      vec4(density, temperature, age, 1.0),
    ).toWriteOnly();
  })()
    .compute(CELL_COUNT)
    .setName("advectDye");

  // 6) Emit density/temperature from teapot vertices
  //    write: dyeTexWriteNode
  //    写入：dyeTexWriteNode

  emitTeapotPass = Fn(() => {
    const vertexPos = teapotVerticesBuffer.element(instanceIndex);
    const worldPos = uTeapotMatrix.mul(vec4(vertexPos, 1.0)).xyz;

    // Map world position to volume box UVW space [0..1]
    // 将世界坐标映射到体积盒 UVW 空间 [0..1]。
    const uvw = worldPos
      .sub(vec3(0, VOLUME_WORLD_SIZE_Y / 2, 0))
      .div(uVolumeWorldSize)
      .add(0.5);

    // Check boundary
    // 边界检查
    If(
      uvw.x
        .greaterThanEqual(0)
        .and(uvw.x.lessThanEqual(1))
        .and(uvw.y.greaterThanEqual(0))
        .and(uvw.y.lessThanEqual(1))
        .and(uvw.z.greaterThanEqual(0))
        .and(uvw.z.lessThanEqual(1)),
      () => {
        const coord = uvec3(
          uvw.mul(vec3(GRID_SIZE_X, GRID_SIZE_Y, GRID_SIZE_Z)),
        );

        // Add flicker / animated noise based on local vertex position
        // 基于局部顶点位置加入闪烁/动态噪声。
        const flicker = mx_noise_float(
          vertexPos
            .mul(9.0)
            .add(vec3(0.0, uTime.negate().mul(2.5), uTime.mul(0.7))),
        )
          .mul(0.5)
          .add(0.5);

        // Baseline emission depends on temperature rate (0 if temperature is 0)
        // 基础发射量由温度速率决定（温度为 0 时发射为 0）。
        const baseEmission = uEmitTemperature
          .greaterThan(0.0)
          .select(float(1.0), float(0.0));

        // Movement-based emission (boost) scales with speed
        // 运动驱动的发射增强随速度缩放。
        const movementEmission = uTeapotSpeed.mul(uMotionBoost);

        // Unified emission factor (includes movement boost)
        // 统一发射系数（包含运动增强）。
        const emissionFactor = baseEmission.add(movementEmission);

        const densityVal = uEmitDensity
          .mul(float(1 / 120))
          .mul(flicker.mul(0.85).add(0.15))
          .mul(emissionFactor);

        If(densityVal.greaterThan(0.0), () => {
          const tempVal = uEmitTemperature
            .mul(float(1 / 120))
            .mul(flicker.mul(0.85).add(0.15))
            .mul(emissionFactor);

          // Read current dye and add emission
          // 读取当前染料值并叠加发射量。
          const currentDye = dyeTexNode.sample(uvw).level(0);
          const newDensity = currentDye.r.add(densityVal);
          const newTemp = currentDye.g.add(tempVal).clamp(0.0, 12.0);

          const currentAge = currentDye.b;
          const newAge = mix(
            currentAge,
            float(0.0),
            densityVal.div(max(newDensity, 0.001)),
          );

          textureStore(
            dyeTexWriteNode,
            coord,
            vec4(newDensity, newTemp, newAge, 1.0),
          ).toWriteOnly();
        });
      },
    );
  })()
    .compute(vertexCount)
    .setName("emitTeapot");
}

// ---------------------------------------------------------------
// Init
// 初始化
// ---------------------------------------------------------------

function init() {
  renderer = new THREE.WebGPURenderer();
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setAnimationLoop(animate);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 2;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.transmitted = true;
  renderer.inspector = new Inspector();
  document.body.appendChild(renderer.domElement);

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x000000);

  camera = new THREE.PerspectiveCamera(
    60,
    window.innerWidth / window.innerHeight,
    0.1,
    100,
  );
  camera.position.set(14, 5.5, 4.4);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(
    0,
    -VOLUME_WORLD_SIZE_Y / 2 + 3.6 + VOLUME_WORLD_SIZE_Y / 2,
    0,
  );
  controls.maxDistance = 40;
  controls.minDistance = 2;
  controls.update();

  // Simulation resources
  // 模拟资源

  velTexA = createStorage3D("velocity A");
  velTexB = createStorage3D("velocity B");
  dyeTexA = createStorage3D("dye A");
  dyeTexB = createStorage3D("dye B");
  divTex = createStorage3D("divergence");
  pressTexA = createStorage3D("pressure A");
  pressTexB = createStorage3D("pressure B");
  curlNoiseTex = createStorage3D("curlNoise");
  curlNoiseTex.wrapS = THREE.RepeatWrapping;
  curlNoiseTex.wrapT = THREE.RepeatWrapping;
  curlNoiseTex.wrapR = THREE.RepeatWrapping;

  dyeTexNode = texture3D(dyeTexA);
  dyeTexWriteNode = storageTexture(dyeTexB).toWriteOnly();
  curlNoiseTexNode = texture3D(curlNoiseTex);

  // Teapot geometry & storage buffer for compute stage
  // 茶壶几何体与计算阶段使用的存储缓冲区
  const teapotGeometry = new TeapotGeometry(0.8, 28);
  teapotGeometry.computeBoundingBox();
  const teapotMinY = teapotGeometry.boundingBox.min.y;
  vertexCount = teapotGeometry.attributes.position.count;
  teapotVerticesBuffer = storage(
    teapotGeometry.attributes.position,
    "vec3",
    vertexCount,
  ).toReadOnly();

  createComputePasses();

  // Precompute curl noise on the GPU
  // 在 GPU 上预计算卷曲噪声
  renderer.computeAsync(computeCurlNoisePass);

  // Volumetric material - ray marches the simulated 3D texture
  // 体积材质：对模拟得到的 3D 纹理执行光线步进

  const volumetricMaterial = new THREE.VolumeNodeMaterial();
  volumetricMaterial.steps = 16;
  volumetricMaterial.transparent = true;
  volumetricMaterial.blending = THREE.AdditiveBlending;
  volumetricMaterial.depthWrite = false;

  // Dithering to reduce banding
  // 抖动处理以减轻色带
  volumetricMaterial.offsetNode = fract(
    interleavedGradientNoise(screenCoordinate).add(
      float(frameId).mul(0.618033988749895),
    ),
  );

  // blackbody-style fire ramp: start color -> mid color -> end color
  // 黑体风格火焰渐变：起始色 -> 中间色 -> 结束色
  const fireRamp = Fn(([t]) => {
    const color = vec3(0).toVar();
    color.assign(
      mix(vec3(0.0, 0.0, 0.0), uFireEndColor, smoothstep(0.05, 0.35, t)),
    );
    color.assign(mix(color, uFireMidColor, smoothstep(0.35, 0.65, t)));
    color.assign(mix(color, uFireStartColor, smoothstep(0.65, 1.0, t)));

    return color;
  });

  const henyeyGreenstein = Fn(([cosTheta, g]) => {
    const g2 = g.mul(g);
    const denom = float(1.0).add(g2).sub(float(2.0).mul(g).mul(cosTheta));
    const oneMinusG2 = float(1.0).sub(g2);
    // Normalization constant 1 / (4 * PI) is approx 0.079577
    // 归一化常数 1 / (4 * PI) 约为 0.079577
    return oneMinusG2.div(denom.pow(1.5)).mul(0.079577);
  });

  const getVolumeSample = ({positionRay}) => {
    // volume box is shifted up -> map ray position to uvw [0..1]
    // 体积盒整体上移，因此需将光线位置映射到 uvw [0..1]
    const uvw = positionRay
      .sub(vec3(0, VOLUME_WORLD_SIZE_Y / 2, 0))
      .div(uVolumeWorldSize)
      .add(0.5)
      .toVar();

    // 1) Domain Warping: distort coordinates using velocity field over time to make smoke wispy (Option A)
    const noiseDistortion = texture3D(velTexA, uvw, 0)
      .xyz.div(uVolumeWorldSize)
      .mul(0.15);
    const distortedUVW = uvw.add(noiseDistortion).clamp(0.0, 1.0).toVar();

    const sample = dyeTexNode.sample(distortedUVW).level(0);

    const density = sample.r;
    const age = sample.b;
    const temperature = sample.g;

    // 2) High-frequency detail noise modulation (using simplex noise instead of mx_noise)
    const detailNoise = snoise(
      positionRay.mul(5.5).add(vec3(0, age.mul(0.8).negate(), 0)),
    );
    density.mulAssign(detailNoise.mul(0.35).add(0.85));

    // soften the box edges
    // 软化盒体边缘
    const edge = min(distortedUVW, vec3(1).sub(distortedUVW));
    density.mulAssign(smoothstep(0.0, 0.06, min(edge.x, min(edge.y, edge.z))));

    return {density, temperature, age, distortedUVW};
  };

  volumetricMaterial.scatteringNode = Fn(({positionRay}) => {
    const {density} = getVolumeSample({positionRay});

    // 3) Key-light Self-Shadowing: raymarch towards uKeyLightPos
    const lightDir = uKeyLightPos.sub(positionRay).normalize();
    const shadowDensitySum = float(0.0).toVar();
    const shadowStepSize = 0.35;

    for (let i = 0; i < 2; i++) {
      // default 5
      // 默认值为 5

      const stepDist = (i + 0.5) * shadowStepSize;
      const shadowPos = positionRay.add(lightDir.mul(stepDist));
      const shadowUVW = shadowPos
        .sub(vec3(0, VOLUME_WORLD_SIZE_Y / 2, 0))
        .div(uVolumeWorldSize)
        .add(0.5);

      // Fade out shadow density near the volume borders to avoid edge artifacts
      // 在体积边界附近衰减阴影密度，避免边缘伪影。
      const shadowEdge = min(shadowUVW, vec3(1).sub(shadowUVW));
      const shadowFade = smoothstep(
        0.0,
        0.06,
        min(shadowEdge.x, min(shadowEdge.y, shadowEdge.z)),
      );

      const shadowSample = texture3D(dyeTexA, shadowUVW, 0).r.mul(shadowFade);
      shadowDensitySum.addAssign(shadowSample);
    }

    // Calculate optical thickness (tau)
    // 计算光学厚度（tau）
    const tau = shadowDensitySum.mul(shadowStepSize).mul(uShadowAbsorption);
    const beer = tau.negate().exp();

    // Multiple Scattering Approximation (Octave 2): lower absorption (e.g. 0.25x) and scaled down contribution (0.5x)
    // 多重散射近似（第二层）：更低吸收（如 0.25 倍）与更小贡献（0.5 倍）。
    const multiScatter = tau.mul(0.25).negate().exp().mul(0.5);

    // Blend between single and multiple scattering
    // 在单次散射与多重散射之间混合
    const baseTransmittance = mix(
      beer,
      beer.add(multiScatter),
      uMultiScattering,
    );

    // Apply Beer's Law Powder Effect to simulate edge self-shadowing details
    // 应用比尔定律的粉末效应，模拟边缘自阴影细节。
    const powder = float(1.0).sub(tau.mul(2.0).negate().exp());
    const finalTransmittance = mix(
      baseTransmittance,
      baseTransmittance.mul(powder),
      uPowderStrength,
    );

    // Apply ambient light in shadowed regions
    // 在阴影区域加入环境光
    const lightTransmittance = finalTransmittance
      .add(uShadowAmbient)
      .clamp(0.0, 1.0);

    // Henyey-Greenstein Phase Function for directional scattering
    // Henyey-Greenstein 相函数，用于方向性散射。
    const viewDir = cameraPosition.sub(positionRay).normalize();
    const cosTheta = viewDir.dot(lightDir).clamp(-1.0, 1.0);
    const phase = henyeyGreenstein(cosTheta, uAsymmetry);

    // Apply shadowing and phase function only to the smoke scattering
    // 阴影与相函数仅作用于烟雾散射项。
    // Multiply phase function by 4 * PI (approx 12.56637) to maintain standard lighting scale
    // 相函数乘以 4 * PI（约 12.56637），保持标准光照尺度。
    const smokeScattering = vec3(density)
      .mul(lightTransmittance)
      .mul(phase.mul(12.56637));

    return smokeScattering;
  });

  volumetricMaterial.scatteringEmissiveNode = Fn(({positionRay}) => {
    const {density, temperature} = getVolumeSample({positionRay});

    // fire "emission" (boosted scattering tinted by temperature)
    // 火焰“发光”项（按温度着色并增强散射）。
    // Control the spread of the fire core (inverted: higher spread = lower power)
    // 控制火焰核心扩散（反向关系：扩散越高，幂次越低）。
    const firePower = float(6.0).sub(uFireGlowSpread);
    const fire = fireRamp(temperature.clamp(0, 1))
      .mul(temperature.pow(firePower))
      .mul(uFireIntensity);

    // Apply hue rotation to the fire color
    // 对火焰颜色应用色相旋转
    const fireColor = hue(fire, uFireHue);

    // Simulate the spotlight distance attenuation (with a constant intensity of 400) to restore the original color/brightness
    // 模拟聚光灯距离衰减（使用常量强度 400）以还原原始颜色/亮度。
    const distance = positionRay.sub(uKeyLightPos).length();
    const attenuation = float(400.0).div(distance.pow(2.0));

    return fireColor.mul(density.add(0.15)).mul(attenuation);
  });

  const volumeCastShadow = Fn(() => {
    const startPos = positionWorld;
    const lightDir = positionWorld.sub(cameraPosition).normalize();

    const steps = uniform("int").onRenderUpdate(
      ({material, object}) =>
        material.steps ||
        (object && object.material && object.material.steps) ||
        volumetricMaterial.steps,
    );
    const maxDistance = float(VOLUME_WORLD_SIZE_DIAGONAL); // Diagonal of volume box
    const stepSize = maxDistance.div(steps).toVar();
    const rayDir = lightDir.toVar();

    const distTravelled = float(0.0).toVar();
    const transmittance = float(1.0).toVar();

    Loop(steps, () => {
      const positionRay = startPos.add(rayDir.mul(distTravelled));

      const {density} = getVolumeSample({positionRay});

      const absorption = density.mul(uShadowAbsorption).mul(0.01);
      const falloff = absorption.negate().mul(stepSize).exp();

      transmittance.mulAssign(falloff);

      distTravelled.addAssign(stepSize);
    });

    // If the ray is completely transparent, discard the fragment
    // 若光线完全透明，则丢弃该片元。
    transmittance.greaterThanEqual(0.99).discard();

    const shadowOpacity = transmittance.oneMinus();

    return vec4(vec3(0), shadowOpacity.mul(5));
  });

  volumetricMesh = new THREE.Mesh(
    new THREE.BoxGeometry(
      VOLUME_WORLD_SIZE_X,
      VOLUME_WORLD_SIZE_Y,
      VOLUME_WORLD_SIZE_Z,
    ),
    volumetricMaterial,
  );
  volumetricMesh.position.y = VOLUME_WORLD_SIZE_Y / 2 + 0.4;
  volumetricMesh.receiveShadow = true;
  scene.add(volumetricMesh);

  const shadowMaterial = new THREE.VolumeNodeMaterial();
  shadowMaterial.steps = volumetricMaterial.steps;
  shadowMaterial.offsetNode = volumetricMaterial.offsetNode;
  shadowMaterial.castShadowNode = volumeCastShadow();
  shadowMaterial.shadowSide = THREE.FrontSide;
  shadowMaterial.colorWrite = false;
  shadowMaterial.depthWrite = false;
  shadowMaterial.blending = THREE.CustomBlending;
  shadowMaterial.blendEquation = THREE.AddEquation;
  shadowMaterial.blendSrc = THREE.ZeroFactor;
  shadowMaterial.blendDst = THREE.OneMinusSrcAlphaFactor;
  shadowMaterial.blendEquationAlpha = THREE.AddEquation;
  shadowMaterial.blendSrcAlpha = THREE.OneFactor;
  shadowMaterial.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;

  const volumetricShadowMesh = new THREE.Mesh(
    new THREE.BoxGeometry(
      VOLUME_WORLD_SIZE_X,
      VOLUME_WORLD_SIZE_Y,
      VOLUME_WORLD_SIZE_Z,
    ),
    shadowMaterial,
  );
  volumetricShadowMesh.position.y = VOLUME_WORLD_SIZE_Y / 2 + 0.4;
  volumetricShadowMesh.castShadow = true;
  scene.add(volumetricShadowMesh);

  // Floor
  // 地面

  const floorPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(80, 80),
    new THREE.MeshStandardMaterial({color: 0x111115, roughness: 0.8}),
  );
  floorPlane.rotation.x = -Math.PI / 2;
  floorPlane.position.y =
    -VOLUME_WORLD_SIZE_Y / 2 + 0.4 + VOLUME_WORLD_SIZE_Y / 2 + 0.4;
  floorPlane.receiveShadow = true;
  scene.add(floorPlane);

  // Teapot - opaque object inside the smoke, to visualize volumetric transparency / occlusion
  // 茶壶：位于烟雾中的不透明物体，用于观察体积透明与遮挡效果。

  teapot = new THREE.Mesh(
    teapotGeometry,
    new THREE.MeshStandardMaterial({
      color: 0x000000,
      roughness: 1.0,
      metalness: 1.0,
    }),
  );
  //teapot.castShadow = true;
  // 茶壶投射阴影（当前注释掉）
  teapot.receiveShadow = true;
  teapot.position.set(0, floorPlane.position.y - teapotMinY, 0);
  teapot.visible = true;
  scene.add(teapot);

  prevTeapotPos.copy(teapot.position);
  teapot.updateMatrixWorld();
  uTeapotMatrix.value.copy(teapot.matrixWorld);
  uTeapotPosition.value.copy(teapot.position);

  const isVolume = Fn(({material}) => {
    const isVolumeMaterial = material && material.isVolumeNodeMaterial;

    return float(isVolumeMaterial ? 1.0 : 0.0);
  })();

  const pointLightColor = Fn(() => {
    // Shading point position in world space
    // 世界空间中的着色点位置
    const P = positionWorld;

    // Light source bottom position (teapot position)
    // 光源底部位置（茶壶位置）
    const A = uTeapotPosition;

    // 1. Flame column height
    const H = vec3(0.0, uFlameHeight, 0.0); // Direction of vertical propagation

    // Calculate closest point on vertical segment (displaced by sway)
    // 计算竖直线段上的最近点（包含摇摆位移）。
    const V = P.sub(A);
    const t = V.dot(H).div(H.dot(H)).clamp(0.0, 1.0);
    const C = A.add(uSway).add(H.mul(t));
    const distToSegment = P.sub(C).length();

    // Calculate soft cylindrical attenuation (with flame thickness radius r = 1.2)
    // 计算柔和的圆柱衰减（火焰厚度半径 r = 1.2）。
    const r = float(1.2);
    const softAttenuation = float(1.0).div(
      distToSegment.pow(2.0).add(r.pow(2.0)),
    );

    // Recreate standard PointLight distance attenuation for correction/cancellation
    // 重建标准 PointLight 距离衰减，用于校正/抵消。
    const distToLight = P.sub(A).length();
    const decayExponent = float(2.0); // Must match PointLight's decay value in the constructor
    const defaultAttenuation = distToLight
      .pow(decayExponent)
      .max(0.01)
      .reciprocal();

    // Correction factor to cancel the default point light attenuation and apply volumetric/capsule decay
    // 校正因子：抵消默认点光衰减，并应用体积/胶囊衰减。
    // We only cancel the decay when rendering the volume so standard surfaces keep their physical 1/d^2 falloff.
    // 仅在渲染体积时抵消衰减，保证普通表面仍保持物理上的 1/d^2 衰减。
    const attenuationCorrection = isVolume
      .equal(1.0)
      .select(softAttenuation.div(defaultAttenuation), float(1.0));

    // Choose intensity based on whether we are shading the volume (smoke) or solid surfaces (reflection)
    // 根据当前着色对象（体积烟雾或实体表面反射）选择光强。
    const currentIntensity = isVolume
      .equal(1.0)
      .select(uPointLightVolumeIntensity, uPointLightSurfaceIntensity);

    // 4. Color temperature oscillation: shift color tone slightly over time (uniform for volume)
    const colorT = uEmitTemperature
      .div(8.34)
      .mul(0.5)
      .add(0.2)
      .add(uColorNoise)
      .clamp(0.0, 1.0);
    const fireColor = fireRamp(colorT);
    const coloredFire = hue(saturation(fireColor, uSaturation), uFireHue);

    // 5. Projected fire light color on surfaces
    // Calculate relative XZ position from teapot center
    // 计算相对于茶壶中心的 XZ 平面位置
    const relP = P.xz.sub(A.xz);
    const angle = atan(relP.y, relP.x);
    const distXZ = relP.length();

    // Radial ray/spoke noise that rotates/flickers over time
    // 随时间旋转/闪烁的径向射线（辐条）噪声
    const freqScale = uPointLightProjectionFrequency;
    const angleNoise = mx_noise_float(
      vec3(
        cos(angle).mul(float(1.5).mul(freqScale)),
        sin(angle).mul(float(1.5).mul(freqScale)),
        uTime.mul(0.6),
      ),
    )
      .mul(0.5)
      .add(0.5);

    // Fade out the angle spoke noise near the center to prevent the atan(0,0) seam singularity
    // 在中心区域淡化角向辐条噪声，避免 atan(0,0) 的接缝奇点。
    const centerFadeFactor = smoothstep(
      0.0,
      uPointLightProjectionCenterFade,
      distXZ,
    );
    const cleanAngleNoise = mix(float(1.0), angleNoise, centerFadeFactor);

    // Spatial noise moving outwards/upwards (convective fire behavior)
    // 向外/向上移动的空间噪声（对流火焰行为）。
    const noiseCoord1 = vec3(
      P.x.mul(float(0.6).mul(freqScale)),
      uTime.mul(1.2),
      P.z.mul(float(0.6).mul(freqScale)),
    );
    const projN1 = mx_noise_float(noiseCoord1).mul(0.5).add(0.5);

    const noiseCoord2 = vec3(
      P.x.mul(float(1.5).mul(freqScale)),
      uTime.mul(2.5),
      P.z.mul(float(1.5).mul(freqScale)),
    );
    const projN2 = mx_noise_float(noiseCoord2).mul(0.5).add(0.5);

    // Combine the noises
    // 组合噪声
    const projNoise = projN1.mul(0.65).add(projN2.mul(0.35));

    // Modulate by radial spoke pattern
    // 通过径向辐条模式进行调制
    const projectionIntensity = projNoise.mul(
      cleanAngleNoise.mul(0.5).add(0.5),
    );

    // Fade out the noise over distance (blend to uniform 1.0)
    // 随距离衰减噪声（逐渐混合到均匀值 1.0）。
    const noiseFadeFactor = distToSegment
      .div(uPointLightProjectionNoiseFade)
      .clamp(0.0, 1.0);
    const finalIntensity = mix(
      projectionIntensity,
      float(1.0),
      noiseFadeFactor,
    );

    // Create a radial temperature gradient from the fire center to project colors realistically
    // 从火焰中心构建径向温度梯度，以更真实地投射颜色。
    const radialTemp = float(1.0)
      .sub(distToSegment.div(uPointLightProjectionRadius))
      .clamp(0.0, 1.0);

    // Map the radial temperature and noise to the fire colors (Start, Mid, End)
    // 将径向温度与噪声映射到火焰颜色（起始/中段/末端）。
    const colorTProj = radialTemp.mul(finalIntensity).clamp(0.0, 1.0);
    const fireColorProj = fireRamp(colorTProj);
    const coloredFireProj = hue(
      saturation(fireColorProj, uSaturation),
      uFireHue,
    );

    // Select either uniform fire color (volume) or projected fire color (surface)
    // 选择统一火焰色（体积）或投影火焰色（表面）。
    const finalFireColor = isVolume
      .equal(1.0)
      .select(coloredFire, coloredFireProj);

    // Scale intensity by uEmitTemperature (relative to its default 8.34) using Stefan-Boltzmann law (T^4)
    // 根据 uEmitTemperature（相对默认值 8.34）按斯特藩-玻尔兹曼定律（T^4）缩放强度。
    // to make it physically correct (radiant energy is proportional to T^4)
    // 使其更符合物理规律（辐射能量与 T^4 成正比）。
    const tempScale = uEmitTemperature.div(8.34).max(0.0);
    const tempFactor = tempScale.pow(4.0);

    // Scale by uEmitDensity (relative to default 11.02) to represent fire/smoke size
    // 按 uEmitDensity（相对默认值 11.02）缩放，以表示火焰/烟雾体量。
    const densityScale = uEmitDensity.div(11.02).max(0.0);

    // Smooth fade-in of point light intensity during the first 3 seconds of the simulation
    // 在模拟前 3 秒对点光强度做平滑淡入。
    const fadeIn = smoothstep(0.0, 3.0, uTime);

    const baseColor = finalFireColor
      .mul(tempFactor)
      .mul(densityScale)
      .mul(uFireIntensity)
      .mul(currentIntensity)
      .mul(uFlicker)
      .mul(fadeIn);

    // Blend between near and far light intensity scales
    // 在近距离与远距离光强缩放之间混合
    const distRatio = distToSegment.div(uLightFarDistance).clamp(0.0, 1.0);
    const distanceScale = mix(
      uLightNearIntensity,
      uLightFarIntensity,
      smoothstep(0.0, 1.0, distRatio),
    );

    // Apply distance-based scaling only when shading the volumetric smoke
    // 仅在体积烟雾着色时应用基于距离的缩放。
    const finalScale = isVolume.equal(1.0).select(distanceScale, float(1.0));

    return baseColor.mul(attenuationCorrection).mul(finalScale);
  })();

  pointLight = new THREE.PointLight(0xffffff, 1, 100, 2);
  pointLight.colorNode = pointLightColor;
  pointLight.position.set(0, 0, 0);
  pointLight.castShadow = false;
  teapot.add(pointLight);

  // DragControls to drag the teapot
  // 使用 DragControls 拖拽茶壶

  const dragControls = new DragControls([teapot], camera, renderer.domElement);
  dragControls.rotateSpeed = 0;

  dragControls.addEventListener("dragstart", function () {
    controls.enabled = false;
  });

  dragControls.addEventListener("drag", function () {
    // Constraint to volume box boundaries
    // 约束在体积盒边界内
    const limitX = VOLUME_WORLD_SIZE_X / 2 - 1.5;
    const limitZ = VOLUME_WORLD_SIZE_Z / 2 - 1.5;
    teapot.position.x = Math.max(-limitX, Math.min(limitX, teapot.position.x));
    teapot.position.y = Math.max(
      floorPlane.position.y - teapotMinY,
      Math.min(VOLUME_WORLD_SIZE_Y - 1.5, teapot.position.y),
    );
    teapot.position.z = Math.max(-limitZ, Math.min(limitZ, teapot.position.z));
  });

  dragControls.addEventListener("dragend", function () {
    controls.enabled = true;
  });

  // Key light - white spot with shadow, so the smoke receives/shows shadows clearly
  // 主光源：带阴影的白色聚光灯，用于让烟雾清晰接收/显示阴影。

  keyLight = new THREE.SpotLight(0xffffff, 1000);
  keyLight.position.set(
    -3 * (VOLUME_WORLD_SIZE_X / 8),
    6 * (VOLUME_WORLD_SIZE_Y / 8) + VOLUME_WORLD_SIZE_Y / 2 + 0.4,
    3 * (VOLUME_WORLD_SIZE_Z / 8),
  );
  keyLight.angle = Math.PI / 5;
  keyLight.penumbra = 1;
  keyLight.decay = 2;
  keyLight.distance = 0;
  keyLight.castShadow = true;
  keyLight.shadow.intensity = 0.98;
  keyLight.shadow.mapSize.width = 1024;
  keyLight.shadow.mapSize.height = 1024;
  keyLight.shadow.camera.near = 1;
  const maxVolumeSize = Math.max(
    VOLUME_WORLD_SIZE_X,
    VOLUME_WORLD_SIZE_Y,
    VOLUME_WORLD_SIZE_Z,
  );
  keyLight.shadow.camera.far = 20 * (maxVolumeSize / 8);
  keyLight.shadow.bias = -0.001;
  keyLight.shadow.focus = 1;
  keyLight.target.position.set(1, 0, 0);
  scene.add(keyLight);
  scene.add(keyLight.target);

  uKeyLightPos = uniform(keyLight.position);

  // Render Pipeline (same structure as the volumetric example)
  // 渲染管线（结构与体积示例一致）

  renderPipeline = new THREE.RenderPipeline(renderer);

  // Layers
  // 图层

  const LAYER_VOLUMETRIC_LIGHTING = 10;

  const volumetricLayer = new THREE.Layers();
  volumetricLayer.disableAll();
  volumetricLayer.enable(LAYER_VOLUMETRIC_LIGHTING);

  volumetricMesh.layers.disableAll();
  volumetricMesh.layers.enable(LAYER_VOLUMETRIC_LIGHTING);

  keyLight.layers.enable(LAYER_VOLUMETRIC_LIGHTING);
  pointLight.layers.enable(LAYER_VOLUMETRIC_LIGHTING);

  // Scene Pass
  // 场景通道

  const scenePass = pass(scene, camera).toInspector("Scene");
  scenePass.name = "Scene Pass";

  // Volumetric Lighting Pass
  // 体积光照通道

  const volumetricPass = pass(scene, camera).toInspector("Volumetric Lighting");
  volumetricPass.name = "Volumetric Lighting";
  volumetricPass.setLayers(volumetricLayer);
  volumetricPass.setResolutionScale(0.5);

  // Compose and Denoise
  // 合成与降噪

  denoiseStrength = uniform(0.5);
  const uSaturation = uniform(1.1);

  teapot.material.emissiveNode = Fn(() => {
    // Lava flow animation using local position for stability when dragging
    // 使用局部坐标驱动熔岩流动画，拖拽时更稳定。
    const p = positionLocal.mul(0.5);
    const flow = vec3(0.0, uTime.negate(), 0.0);

    // 3 Octaves of MaterialX Noise for organic fractal pattern
    const n1 = mx_noise_float(p.add(flow)).mul(0.5).add(0.5);
    const p2 = p.mul(2.0).sub(flow.mul(1.5));
    const n2 = mx_noise_float(p2.add(vec3(n1.mul(0.4))))
      .mul(0.5)
      .add(0.5);
    const p3 = p.mul(4.0).add(flow.mul(2.5));
    const n3 = mx_noise_float(p3).mul(0.5).add(0.5);

    const noiseVal = n1.mul(0.5).add(n2.mul(0.35)).add(n3.mul(0.15));

    // Apply power function to create sharp glowing lava veins and wide dark crust regions
    // 通过幂函数形成清晰发光岩浆纹理与更大暗色外壳区域。
    const lavaT = noiseVal.pow(2.5).clamp(0.0, 1.0);

    // Use fireRamp to map the lava temperature to the blackbody-like fire colors
    // 用 fireRamp 将熔岩温度映射为类黑体火焰颜色。
    const fireColor = fireRamp(lavaT.add(0.1));
    const coloredFire = hue(saturation(fireColor, uSaturation), uFireHue);

    const tempScale = uEmitTemperature.div(8.34).max(0.0);
    const tempFactor = tempScale.pow(4.0);
    const densityScale = uEmitDensity.div(11.02).max(0.0);
    const fadeIn = smoothstep(0.0, 3.0, uTime);

    // Combine fire parameters with teapot emissive intensity and temporal flicker
    // 将火焰参数与茶壶自发光强度、时间闪烁共同组合。
    // Boosted by 10.0 to make the glowing cracks stand out clearly on the dark surface
    // 额外增强到 10.0，使暗色表面上的发光裂纹更清晰。
    return coloredFire
      .mul(tempFactor)
      .mul(densityScale)
      .mul(uFireIntensity)
      .mul(uFlicker)
      .mul(fadeIn)
      .mul(uTeapotEmissiveIntensity);
  })();

  params = {
    resolution: volumetricPass.getResolutionScale(),
    denoise: true,
    simulate: true,
    fireStartColor: "#ffe68c",
    fireMidColor: "#ff7305",
    fireEndColor: "#ff0000",
    fireHue: 0,
    simSpeed: 1.2,
    smokeLifespan: 3.5,
    fireLifespan: 1.3,
    turbulence: 3.2,
    toneMapping: "ACESFilmic",
    exposure: 2.0,
    bloom: true,
    bloomStrength: 0.1,
    bloomRadius: 1.0,
    bloomThreshold: 0.5,
  };

  const blurredVolumetricPass = gaussianBlur(
    volumetricPass,
    denoiseStrength,
    1,
  ).toInspector("Blurred Volumetric");

  // GUI
  // 图形参数面板

  const gui = renderer.inspector.createParameters("Fire Simulation");

  gui.add(params, "simulate").name("Simulate Fluid");
  gui.add(params, "simSpeed", 0.0, 2.0, 0.01).name("Simulation Speed");
  gui
    .add(params, "resolution", 0.1, 1)
    .name("Render Resolution")
    .onChange((resolution) => {
      volumetricPass.setResolutionScale(resolution);
    });

  // Quality & Denoise Folder
  // 质量与降噪面板
  const qualityFolder = gui.addFolder("Quality & Denoise");
  qualityFolder
    .add(volumetricMaterial, "steps", 4, 42, 1)
    .name("Raymarch Steps");
  qualityFolder
    .add(params, "denoise")
    .name("Denoise Enabled")
    .onChange(updatePostProcessing);
  qualityFolder.add(denoiseStrength, "value", 0, 1).name("Denoise Strength");

  // Bloom Folder
  // 泛光面板
  const bloomFolder = gui.addFolder("Bloom");
  bloomFolder
    .add(params, "bloom")
    .name("Bloom Enabled")
    .onChange(updatePostProcessing);
  bloomFolder
    .add(params, "bloomStrength", 0.0, 3.0, 0.01)
    .name("Bloom Strength")
    .onChange((value) => {
      if (bloomPass) bloomPass.strength.value = value;
    });
  bloomFolder
    .add(params, "bloomRadius", 0.0, 1.0, 0.01)
    .name("Bloom Radius")
    .onChange((value) => {
      if (bloomPass) bloomPass.radius.value = value;
    });
  bloomFolder
    .add(params, "bloomThreshold", 0.0, 1.0, 0.01)
    .name("Bloom Threshold")
    .onChange((value) => {
      if (bloomPass) bloomPass.threshold.value = value;
    });

  let bloomPass = null;

  function updatePostProcessing() {
    let volumetric = volumetricPass;

    if (params.denoise) {
      volumetric = blurredVolumetricPass;
    }

    const volumetricRGB = volumetric.rgb;
    const adjustedVolumetricRGB = saturation(volumetricRGB, uSaturation);
    const adjustedVolumetric = vec4(adjustedVolumetricRGB, volumetric.a).mul(
      0.5,
    );

    const scenePassColor = scenePass
      .max(adjustedVolumetric)
      .add(adjustedVolumetric);

    let output = scenePassColor;

    if (params.bloom) {
      if (bloomPass !== null) {
        bloomPass.dispose();
      }

      bloomPass = bloom(scenePassColor);
      bloomPass.threshold.value = params.bloomThreshold;
      bloomPass.strength.value = params.bloomStrength;
      bloomPass.radius.value = params.bloomRadius;

      output = scenePassColor.add(bloomPass);
    } else if (bloomPass !== null) {
      bloomPass.dispose();
      bloomPass = null;
    }

    renderPipeline.outputNode = output;
    renderPipeline.needsUpdate = true;
  }

  updatePostProcessing();

  // Volume Visuals Folder
  // 体积视觉面板
  const volumeVisuals = gui.addFolder("Volume Visuals");
  //volumeVisuals.add( uFireIntensity, 'value', 0, 20 ).name( 'Fire Intensity' );
  // 体积视觉中可选的火焰强度参数（当前注释掉）
  volumeVisuals
    .add(uFireGlowSpread, "value", 1.0, 5.0, 0.1)
    .name("Glow Spread");
  volumeVisuals.add(params, "fireHue", 0, 360, 1).name("Fire Hue Shift");
  volumeVisuals.add(uSaturation, "value", 0.0, 2.0, 0.05).name("Saturation");
  volumeVisuals.addColor(params, "fireStartColor").name("Fire Start Color");
  volumeVisuals.addColor(params, "fireMidColor").name("Fire Mid Color");
  volumeVisuals.addColor(params, "fireEndColor").name("Fire End Color");

  // Emitter Controls Folder
  // 发射器控制面板
  const emitterControls = gui.addFolder("Emitter Controls");
  emitterControls.add(uEmitTemperature, "value", 0, 8).name("Temperature Rate");
  emitterControls.add(uEmitDensity, "value", 0, 20).name("Density Rate");
  emitterControls
    .add(uMotionBoost, "value", 0.0, 0.4, 0.01)
    .name("Movement Boost");
  emitterControls
    .add(uWindStrength, "value", 0.0, 50.0, 0.01)
    .name("Movement Wind Strength");
  emitterControls
    .add(uTeapotEmissiveIntensity, "value", 0.0, 1.0, 0.001)
    .name("Teapot Emissive");

  // Scattering & Shadows Folder
  // 散射与阴影面板
  const scatteringShadows = gui.addFolder("Scattering & Shadows");
  scatteringShadows
    .add(uAsymmetry, "value", -0.99, 0.99, 0.01)
    .name("Phase Asymmetry (g)");
  scatteringShadows
    .add(uPowderStrength, "value", 0.0, 1.0, 0.01)
    .name("Powder Effect");
  scatteringShadows
    .add(uMultiScattering, "value", 0.0, 1.0, 0.01)
    .name("Multi Scattering");
  scatteringShadows
    .add(uShadowAbsorption, "value", 0, 10)
    .name("Shadow Absorption");
  scatteringShadows.add(uShadowAmbient, "value", 0, 1.0).name("Shadow Ambient");

  // Fluid Physics Folder
  // 流体物理面板
  const fluidPhysics = gui.addFolder("Fluid Physics");
  fluidPhysics.add(uBuoyancy, "value", 0, 10).name("Buoyancy (Rise)");
  fluidPhysics.add(uVelDamping, "value", 0, 2).name("Velocity Damping");
  fluidPhysics
    .add(params, "fireLifespan", 0.5, 10.0, 0.1)
    .name("Fire Lifespan");
  fluidPhysics
    .add(params, "smokeLifespan", 1.0, 100.0, 0.5)
    .name("Smoke Lifespan");
  fluidPhysics.add(params, "turbulence", 0, 5).name("Turbulence Strength");
  fluidPhysics
    .add(uTurbulenceDecay, "value", 0.0, 1.0, 0.01)
    .name("Turbulence Decay");
  fluidPhysics.add(uTurbFrequency, "value", 1, 10).name("Turbulence Frequency");

  // Scene Lights Folder
  // 场景灯光面板
  const sceneLights = gui.addFolder("Scene Lights");
  sceneLights
    .add(keyLight, "intensity", 0, 1500, 1)
    .name("Key Light Intensity");
  sceneLights
    .add(uPointLightVolumeIntensity, "value", 0.0, 2.0, 0.001)
    .name("Light Smoke");
  sceneLights
    .add(uLightNearIntensity, "value", 0.0, 20.0, 0.05)
    .name("Light Near Scale");
  sceneLights
    .add(uLightFarIntensity, "value", 0.0, 20.0, 0.05)
    .name("Light Far Scale");
  sceneLights
    .add(uPointLightSurfaceIntensity, "value", 0.0, 20.0, 0.001)
    .name("Light Reflection");
  sceneLights
    .add(uPointLightProjectionRadius, "value", 1.0, 30.0, 0.1)
    .name("Proj Light Radius");
  sceneLights
    .add(uPointLightProjectionFrequency, "value", 0.1, 1.0, 0.01)
    .name("Proj Light Freq");
  sceneLights
    .add(uPointLightProjectionNoiseFade, "value", 1.0, 30.0, 0.1)
    .name("Proj Noise Fade Dist");
  sceneLights
    .add(uPointLightProjectionCenterFade, "value", 0.1, 5.0, 0.05)
    .name("Proj Center Fade");

  // Tone Mapping & Exposure Folder
  // 色调映射与曝光面板
  const toneMappingOptions = {
    None: THREE.NoToneMapping,
    Linear: THREE.LinearToneMapping,
    Reinhard: THREE.ReinhardToneMapping,
    Cineon: THREE.CineonToneMapping,
    ACESFilmic: THREE.ACESFilmicToneMapping,
    AgX: THREE.AgXToneMapping,
    Neutral: THREE.NeutralToneMapping,
  };

  const toneMappingFolder = gui.addFolder("Tone Mapping & Exposure");
  toneMappingFolder
    .add(params, "toneMapping", Object.keys(toneMappingOptions))
    .name("Tone Mapping")
    .onChange((value) => {
      renderer.toneMapping = toneMappingOptions[value];
    });
  toneMappingFolder
    .add(params, "exposure", 0.1, 2.0, 0.05)
    .name("Exposure")
    .onChange((value) => {
      renderer.toneMappingExposure = value;
    });

  window.addEventListener("resize", onWindowResize);
}

function onWindowResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();

  renderer.setSize(window.innerWidth, window.innerHeight);
}

// ---------------------------------------------------------------
// Animation loop
// 动画循环
// ---------------------------------------------------------------

let simulationTime = 0;
let lastTime = performance.now();
let simAccumulator = 0;

function updateTemporalUniforms(time) {
  uTime.value = time % 1000;

  const heightNoise = cpuNoise.noise(0, time * 2.5, 0);
  uFlameHeight.value = 3.5 + heightNoise * 0.8;

  const swayX = cpuNoise.noise(time * 3.5, 0, 0) * 0.4;
  const swayZ = cpuNoise.noise(0, 0, time * 3.5) * 0.4;
  uSway.value.set(swayX, 0, swayZ);

  const slowNoise = cpuNoise.noise(0, time * 0.8, 0);
  const fastNoise = cpuNoise.noise(0, time * 15.0, 0);
  uFlicker.value = slowNoise * 0.12 + fastNoise * 0.06 + 0.82;

  const colorNoise = cpuNoise.noise(time * 5.0, time * 5.0, 0) * 0.08;
  uColorNoise.value = colorNoise;

  teapot.rotation.y = time * 0.25;
  teapot.updateMatrixWorld();
  uTeapotMatrix.value.copy(teapot.matrixWorld);
}

function animate() {
  const currentTime = performance.now();
  const delta = Math.min((currentTime - lastTime) * 0.001, 1 / 30);
  lastTime = currentTime;

  // Calculate teapot speed and velocity vector for wind effect
  // 计算茶壶速度与速度向量，用于风场效果。
  const currentPos = teapot.position;
  const dist = currentPos.distanceTo(prevTeapotPos);
  const speed = delta > 0 ? dist / delta : 0;

  const teapotVel = new THREE.Vector3();
  if (delta > 0) {
    teapotVel.subVectors(currentPos, prevTeapotPos).multiplyScalar(1 / delta);
  }

  prevTeapotPos.copy(currentPos);

  uTeapotSpeed.value = speed;
  uTeapotVelocity.value.copy(teapotVel);
  uTeapotPosition.value.copy(currentPos);

  if (params.simulate && params.simSpeed > 0) {
    const dt = delta * params.simSpeed;
    simAccumulator += dt;

    const stepTime = 1 / 120;
    const simStep = stepTime * params.simSpeed;

    const maxAccumulator = simStep * 8;
    if (simAccumulator > maxAccumulator) {
      simAccumulator = maxAccumulator;
    }

    uDt.value = simStep;
    uTurbulence.value =
      params.simSpeed > 0 ? params.turbulence / Math.sqrt(params.simSpeed) : 0;

    if (params.smokeLifespan >= 100.0) {
      uDissipation.value = 0.0;
    } else {
      uDissipation.value = 1.0 / params.smokeLifespan;
    }

    uCooling.value = 1.0 / params.fireLifespan;

    while (simAccumulator >= simStep) {
      simulationTime += simStep;
      updateTemporalUniforms(simulationTime);

      // --- fluid simulation steps (compute shaders) ---

      renderer.compute(advectVelocityPass); // reads dyeTexNode, writes velTexB
      renderer.compute(divergencePass); // velB -> div

      for (let i = 0; i < PRESSURE_ITERATIONS; i++) {
        renderer.compute(i % 2 === 0 ? jacobiPassAB : jacobiPassBA);
      }

      renderer.compute(projectPass); // velB - grad(p) -> velA
      renderer.compute(advectDyePass); // reads dyeTexNode, writes dyeTexWriteNode
      renderer.compute(emitTeapotPass); // inject from teapot vertices -> dyeTexWriteNode

      // Ping-pong dye textures
      // 乒乓交换染料纹理
      const temp = dyeTexNode.value;
      dyeTexNode.value = dyeTexWriteNode.value;
      dyeTexWriteNode.value = temp;

      simAccumulator -= simStep;
    }
  } else {
    updateTemporalUniforms(simulationTime);
  }

  // Update point light range dynamically based on temperature, density (fire size) and fire intensity
  // 根据温度、密度（火焰尺寸）和火焰强度动态更新点光范围。
  const tempRatio = uEmitTemperature.value / 8.34;
  const densityRatio = uEmitDensity.value / 11.02;
  const intensityRatio = uFireIntensity.value / 5.63;
  const sizeFactor = Math.sqrt(tempRatio * densityRatio * intensityRatio);

  // Smooth fade-in factor over the first 3 seconds of the simulation
  // 模拟前 3 秒的平滑淡入因子。
  const t = Math.min(Math.max(simulationTime / 3.0, 0.0), 1.0);
  const fadeIn = t * t * (3.0 - 2.0 * t);

  pointLight.distance = Math.max(
    0.01,
    40.0 * Math.max(0.2, sizeFactor) * fadeIn,
  );

  uFireStartColor.value.set(params.fireStartColor);
  uFireMidColor.value.set(params.fireMidColor);
  uFireEndColor.value.set(params.fireEndColor);
  uFireHue.value = THREE.MathUtils.degToRad(params.fireHue);

  renderPipeline.render();
}

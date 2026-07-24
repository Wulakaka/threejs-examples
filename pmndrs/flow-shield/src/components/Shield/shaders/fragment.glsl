uniform float uFresnelPower;
uniform float uFresnelStrength;
uniform float uHexScale;
uniform float uEdgeWidth;
uniform float uTime;
uniform float uFlashSpeed;
uniform float uFlashIntensity;
varying vec3 vNormal;
varying vec3 vViewDir;
varying vec3 vObjPos;

// ── Hex grid ────────────────────────────────────────────────────────────────
float hexPattern(vec2 p) {
  p *= uHexScale;
  const vec2 s = vec2(1., 1.7320508);
  vec4 hC = floor(vec4(p, p - vec2(0.5, 1.)) / s.xyxy) + 0.5;
  vec4 h = vec4(p - hC.xy * s, p - (hC.zw + 0.5) * s);
  vec2 cell = (dot(h.xy, h.xy) < dot(h.zw, h.zw)) ? h.xy : h.zw;
  cell = abs(cell);
  float d = max(dot(cell, s * 0.5), cell.x);
  return smoothstep(0.5 - uEdgeWidth, 0.5, d);
}

vec2 hexCellId(vec2 p) {
  p *= uHexScale;
  const vec2 s = vec2(1., 1.7320508);
  vec4 hC = floor(vec4(p, p - vec2(0.5, 1.)) / s.xyxy) + 0.5;
  vec4 h = vec4(p - hC.xy * s, p - (hC.zw + 0.5) * s);
  return (dot(h.xy, h.xy) < dot(h.zw, h.zw)) ? hC.xy : hC.zw + 0.5;
}

float cellFlash(vec2 cellId) {
  float rnd = fract(sin(dot(cellId, vec2(127.1, 311.7))) * 43758.5453);
  float phase = rnd * 6.2831;
  float speed = 0.5 + rnd * 1.5;
  return smoothstep(0.6, 1.0, sin(uTime * uFlashSpeed * speed + phase)) * uFlashIntensity;
}

void main() {

  // ── Fresnel ───────────────────────────────────────────────────────────────
  float fresnel = pow(1.0 - dot(vNormal, vViewDir), uFresnelPower) * uFresnelStrength;

  // ── Hex: cube-face select + seam fade ────────────────────────────────────
  // One projection per fragment (no overlap). Near the 45° seam
  // between cube faces, hexFade drives hex opacity to 0 so neither
  // a ghost grid NOR a hard discontinuity is visible.
  //   dominance = 1.0  → face center → full hex
  //   dominance ≈ 0.71 → 45° seam   → hex fades to 0
  // 每个片元只因应用一个投影（没有重叠）。在立方体面之间的 45° 接缝附近，hexFade 将 hex 不透明度驱动为 0，因此既看不到幽灵网格，也看不到硬不连续性。
  //  dominance = 1.0  → 面中心 → 完整的六边形
  //  dominance ≈ 0.71(也就是cos(45°) = 根号2除以2) → 45° 接缝 → 六边形淡出为 0
  vec3 absN = abs(normalize(vObjPos));
  float dominance = max(absN.x, max(absN.y, absN.z));
  float hexFade = smoothstep(0.65, 0.85, dominance);

  vec2 faceUV;
  if(absN.x >= absN.y && absN.x >= absN.z) {
    faceUV = vObjPos.yz;   // ±X face
  } else if(absN.y >= absN.z) {
    faceUV = vObjPos.xz;   // ±Y face
  } else {
    faceUV = vObjPos.xy;   // ±Z face
  }

  float hex = hexPattern(faceUV) * hexFade;
  vec2 cId = hexCellId(faceUV);
  // 闪烁效果
  float flash = cellFlash(cId) * hexFade;

  gl_FragColor = vec4(0.0, 0.0, 0.0, flash);
}
varying vec3 vNormal;
varying vec3 vViewDir;
varying vec3 vObjPos;

void main() {
  // vObjPos 是顶点在对象空间中的位置，用于在片段着色器中进行进一步的计算
  vObjPos = position;

  // normalMatrix 是模型矩阵的逆转置矩阵，用于将法线从模型空间转换到世界空间
  vNormal = normalize(normalMatrix * normal);

  vec4 modelPosition = modelMatrix * vec4(position, 1.0);

  // viewPosition 是相机空间中的顶点位置，计算视线方向
  vec4 viewPosition = viewMatrix * modelPosition;

  // vViewDir 是从顶点到相机的方向向量，归一化后用于计算菲涅尔效应
  vViewDir = normalize(-viewPosition.xyz);
  gl_Position = projectionMatrix * viewPosition;
}
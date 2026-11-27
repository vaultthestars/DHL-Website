/**
 * WebGL2 family-tree 3D renderer — instanced spheres + edge lines.
 * Orbit camera (yaw/pitch) matches the spelling-bee consolidate feel.
 */

export type TreeGlBox = {
  x: number;
  y: number;
  z: number;
  /** Diameter on each axis (spheres use equal w/h/d). */
  w: number;
  h: number;
  d: number;
  r: number;
  g: number;
  b: number;
  a: number;
  /** 1 = selected/path highlight */
  lit: number;
};

export type TreeGlEdge = {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  r: number;
  g: number;
  b: number;
  a: number;
  thickness: number;
};

const VERT = `#version 300 es
in vec3 aCorner;
in vec3 aPos;
in vec3 aSize;
in vec4 aColor;
in float aLit;

uniform vec2 uResolution;
uniform float uYaw;
uniform float uPitch;
uniform float uScale;
uniform vec3 uOrigin;

out vec4 vColor;

void main() {
  // aCorner is a unit-sphere direction (-1..1).
  vec3 local = aCorner * aSize * 0.5;
  vec3 p = vec3(aPos.x, aPos.y, aPos.z) - uOrigin + local;

  float cy = cos(uYaw);
  float sy = sin(uYaw);
  vec3 p1 = vec3(p.x * cy + p.z * sy, p.y, -p.x * sy + p.z * cy);

  float cp = cos(uPitch);
  float sp = sin(uPitch);
  vec3 p2 = vec3(p1.x, p1.y * cp - p1.z * sp, p1.y * sp + p1.z * cp);

  float nx = (p2.x * uScale) / (uResolution.x * 0.5);
  // Flip Y so world +Y reads downward on screen (tree grows down).
  float ny = (-p2.y * uScale) / (uResolution.y * 0.5);
  // Depth cue — farther = higher nz (drawn behind)
  float nz = clamp(p2.z * 0.0018, -0.95, 0.95);

  // Sphere lighting in camera space
  vec3 n1 = vec3(aCorner.x * cy + aCorner.z * sy, aCorner.y, -aCorner.x * sy + aCorner.z * cy);
  vec3 n2 = vec3(n1.x, n1.y * cp - n1.z * sp, n1.y * sp + n1.z * cp);
  float shade = 0.42 + 0.58 * max(dot(normalize(n2), normalize(vec3(0.25, 0.65, 0.7))), 0.0);

  // Soft depth fade like spelling-bee consolidate edges
  float depthFade = clamp(0.42 + 0.58 * (0.5 - p2.z * 0.0012), 0.2, 1.0);

  vec3 rgb = min(aColor.rgb * shade, vec3(1.0));
  float alpha = aColor.a * depthFade;
  if (aLit > 0.5) {
    rgb = mix(rgb, vec3(1.0, 0.92, 0.55), 0.4);
    alpha = max(alpha, 0.98);
    nz = clamp(nz - 0.03, -0.95, 0.95);
  }

  gl_Position = vec4(nx, ny, nz, 1.0);
  vColor = vec4(rgb, alpha);
}
`;

const FRAG = `#version 300 es
precision mediump float;
in vec4 vColor;
out vec4 outColor;
void main() {
  outColor = vColor;
}
`;

const LINE_VERT = `#version 300 es
in vec3 aPos;
in vec4 aColor;
uniform vec2 uResolution;
uniform float uYaw;
uniform float uPitch;
uniform float uScale;
uniform vec3 uOrigin;
out vec4 vColor;
void main() {
  vec3 p = aPos - uOrigin;
  float cy = cos(uYaw);
  float sy = sin(uYaw);
  vec3 p1 = vec3(p.x * cy + p.z * sy, p.y, -p.x * sy + p.z * cy);
  float cp = cos(uPitch);
  float sp = sin(uPitch);
  vec3 p2 = vec3(p1.x, p1.y * cp - p1.z * sp, p1.y * sp + p1.z * cp);
  float nx = (p2.x * uScale) / (uResolution.x * 0.5);
  float ny = (-p2.y * uScale) / (uResolution.y * 0.5);
  float nz = clamp(p2.z * 0.0018, -0.95, 0.95);
  float depthFade = clamp(0.42 + 0.58 * (0.5 - p2.z * 0.0012), 0.18, 1.0);
  gl_Position = vec4(nx, ny, nz, 1.0);
  vColor = vec4(aColor.rgb, aColor.a * depthFade);
}
`;

function compile(gl: WebGL2RenderingContext, type: number, src: string) {
  const sh = gl.createShader(type);
  if (!sh) {
    throw new Error("WebGL shader alloc failed");
  }
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(sh) || "compile failed";
    gl.deleteShader(sh);
    throw new Error(info);
  }
  return sh;
}

function link(gl: WebGL2RenderingContext, vert: string, frag: string) {
  const vs = compile(gl, gl.VERTEX_SHADER, vert);
  const fs = compile(gl, gl.FRAGMENT_SHADER, frag);
  const prog = gl.createProgram();
  if (!prog) {
    throw new Error("WebGL program alloc failed");
  }
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog) || "link failed";
    gl.deleteProgram(prog);
    throw new Error(info);
  }
  return prog;
}

/** Lat-long unit sphere as triangle list. aCorner = unit direction. */
function sphereCorners(latBands = 14, lonBands = 20): Float32Array {
  const verts: number[] = [];
  const push = (theta: number, phi: number) => {
    const x = Math.sin(theta) * Math.cos(phi);
    const y = Math.cos(theta);
    const z = Math.sin(theta) * Math.sin(phi);
    verts.push(x, y, z);
  };
  for (let lat = 0; lat < latBands; lat += 1) {
    const t0 = (lat / latBands) * Math.PI;
    const t1 = ((lat + 1) / latBands) * Math.PI;
    for (let lon = 0; lon < lonBands; lon += 1) {
      const p0 = (lon / lonBands) * Math.PI * 2;
      const p1 = ((lon + 1) / lonBands) * Math.PI * 2;
      push(t0, p0);
      push(t1, p0);
      push(t1, p1);
      push(t0, p0);
      push(t1, p1);
      push(t0, p1);
    }
  }
  return new Float32Array(verts);
}

const SPHERE_VERT_COUNT = 14 * 20 * 6;

const FLOATS_PER_INSTANCE = 3 + 3 + 4 + 1; // pos, size, color, lit

export class FamilyTreeGlRenderer {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private lineProgram: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private lineVao: WebGLVertexArrayObject;
  private cornerBuf: WebGLBuffer;
  private instanceBuf: WebGLBuffer;
  private lineBuf: WebGLBuffer;
  private instanceCapacity = 0;
  private lineCapacity = 0;
  private sphereVertCount = SPHERE_VERT_COUNT;
  private uResolution: WebGLUniformLocation;
  private uYaw: WebGLUniformLocation;
  private uPitch: WebGLUniformLocation;
  private uScale: WebGLUniformLocation;
  private uOrigin: WebGLUniformLocation;
  private lineUResolution: WebGLUniformLocation;
  private lineUYaw: WebGLUniformLocation;
  private lineUPitch: WebGLUniformLocation;
  private lineUScale: WebGLUniformLocation;
  private lineUOrigin: WebGLUniformLocation;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      antialias: true,
      premultipliedAlpha: false,
    });
    if (!gl) {
      throw new Error("WebGL2 unavailable");
    }
    this.gl = gl;
    this.program = link(gl, VERT, FRAG);
    this.lineProgram = link(gl, LINE_VERT, FRAG);
    const vao = gl.createVertexArray();
    const lineVao = gl.createVertexArray();
    const cornerBuf = gl.createBuffer();
    const instanceBuf = gl.createBuffer();
    const lineBuf = gl.createBuffer();
    if (!vao || !lineVao || !cornerBuf || !instanceBuf || !lineBuf) {
      throw new Error("WebGL buffer alloc failed");
    }
    this.vao = vao;
    this.lineVao = lineVao;
    this.cornerBuf = cornerBuf;
    this.instanceBuf = instanceBuf;
    this.lineBuf = lineBuf;

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, cornerBuf);
    const sphere = sphereCorners();
    this.sphereVertCount = sphere.length / 3;
    gl.bufferData(gl.ARRAY_BUFFER, sphere, gl.STATIC_DRAW);
    const aCorner = gl.getAttribLocation(this.program, "aCorner");
    gl.enableVertexAttribArray(aCorner);
    gl.vertexAttribPointer(aCorner, 3, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuf);
    const stride = FLOATS_PER_INSTANCE * 4;
    const aPos = gl.getAttribLocation(this.program, "aPos");
    const aSize = gl.getAttribLocation(this.program, "aSize");
    const aColor = gl.getAttribLocation(this.program, "aColor");
    const aLit = gl.getAttribLocation(this.program, "aLit");
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, stride, 0);
    gl.vertexAttribDivisor(aPos, 1);
    gl.enableVertexAttribArray(aSize);
    gl.vertexAttribPointer(aSize, 3, gl.FLOAT, false, stride, 12);
    gl.vertexAttribDivisor(aSize, 1);
    gl.enableVertexAttribArray(aColor);
    gl.vertexAttribPointer(aColor, 4, gl.FLOAT, false, stride, 24);
    gl.vertexAttribDivisor(aColor, 1);
    gl.enableVertexAttribArray(aLit);
    gl.vertexAttribPointer(aLit, 1, gl.FLOAT, false, stride, 40);
    gl.vertexAttribDivisor(aLit, 1);

    gl.bindVertexArray(lineVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, lineBuf);
    const laPos = gl.getAttribLocation(this.lineProgram, "aPos");
    const laColor = gl.getAttribLocation(this.lineProgram, "aColor");
    const lineStride = 7 * 4;
    gl.enableVertexAttribArray(laPos);
    gl.vertexAttribPointer(laPos, 3, gl.FLOAT, false, lineStride, 0);
    gl.enableVertexAttribArray(laColor);
    gl.vertexAttribPointer(laColor, 4, gl.FLOAT, false, lineStride, 12);
    gl.bindVertexArray(null);

    this.uResolution = gl.getUniformLocation(this.program, "uResolution")!;
    this.uYaw = gl.getUniformLocation(this.program, "uYaw")!;
    this.uPitch = gl.getUniformLocation(this.program, "uPitch")!;
    this.uScale = gl.getUniformLocation(this.program, "uScale")!;
    this.uOrigin = gl.getUniformLocation(this.program, "uOrigin")!;
    this.lineUResolution = gl.getUniformLocation(this.lineProgram, "uResolution")!;
    this.lineUYaw = gl.getUniformLocation(this.lineProgram, "uYaw")!;
    this.lineUPitch = gl.getUniformLocation(this.lineProgram, "uPitch")!;
    this.lineUScale = gl.getUniformLocation(this.lineProgram, "uScale")!;
    this.lineUOrigin = gl.getUniformLocation(this.lineProgram, "uOrigin")!;

    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }

  resize(width: number, height: number, dpr: number) {
    const gl = this.gl;
    const canvas = gl.canvas as HTMLCanvasElement;
    canvas.width = Math.max(1, Math.floor(width * dpr));
    canvas.height = Math.max(1, Math.floor(height * dpr));
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    gl.viewport(0, 0, canvas.width, canvas.height);
  }

  private uploadInstances(boxes: TreeGlBox[]) {
    const gl = this.gl;
    const data = new Float32Array(boxes.length * FLOATS_PER_INSTANCE);
    for (let i = 0; i < boxes.length; i += 1) {
      const b = boxes[i];
      const o = i * FLOATS_PER_INSTANCE;
      data[o] = b.x;
      data[o + 1] = b.y;
      data[o + 2] = b.z;
      data[o + 3] = b.w;
      data[o + 4] = b.h;
      data[o + 5] = b.d;
      data[o + 6] = b.r;
      data[o + 7] = b.g;
      data[o + 8] = b.b;
      data[o + 9] = b.a;
      data[o + 10] = b.lit;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuf);
    if (boxes.length > this.instanceCapacity) {
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      this.instanceCapacity = boxes.length;
    } else {
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
    }
  }

  private uploadLines(edges: TreeGlEdge[]) {
    const gl = this.gl;
    // 2 verts per edge × 7 floats
    const data = new Float32Array(edges.length * 14);
    for (let i = 0; i < edges.length; i += 1) {
      const e = edges[i];
      const o = i * 14;
      data[o] = e.ax;
      data[o + 1] = e.ay;
      data[o + 2] = e.az;
      data[o + 3] = e.r;
      data[o + 4] = e.g;
      data[o + 5] = e.b;
      data[o + 6] = e.a;
      data[o + 7] = e.bx;
      data[o + 8] = e.by;
      data[o + 9] = e.bz;
      data[o + 10] = e.r;
      data[o + 11] = e.g;
      data[o + 12] = e.b;
      data[o + 13] = e.a;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineBuf);
    if (edges.length * 2 > this.lineCapacity) {
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      this.lineCapacity = edges.length * 2;
    } else {
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
    }
  }

  render(
    boxes: TreeGlBox[],
    edges: TreeGlEdge[],
    opts: {
      width: number;
      height: number;
      yaw: number;
      pitch: number;
      scale: number;
      originX: number;
      originY: number;
      originZ: number;
    }
  ) {
    const gl = this.gl;
    gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
    // Warm dark paper like the bee consolidate stage
    gl.clearColor(0.09, 0.07, 0.045, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    if (edges.length) {
      this.uploadLines(edges);
      gl.useProgram(this.lineProgram);
      gl.uniform2f(this.lineUResolution, opts.width, opts.height);
      gl.uniform1f(this.lineUYaw, opts.yaw);
      gl.uniform1f(this.lineUPitch, opts.pitch);
      gl.uniform1f(this.lineUScale, opts.scale);
      gl.uniform3f(
        this.lineUOrigin,
        opts.originX,
        opts.originY,
        opts.originZ
      );
      gl.lineWidth(2);
      gl.bindVertexArray(this.lineVao);
      gl.drawArrays(gl.LINES, 0, edges.length * 2);
      gl.bindVertexArray(null);
    }

    if (boxes.length) {
      this.uploadInstances(boxes);
      gl.useProgram(this.program);
      gl.uniform2f(this.uResolution, opts.width, opts.height);
      gl.uniform1f(this.uYaw, opts.yaw);
      gl.uniform1f(this.uPitch, opts.pitch);
      gl.uniform1f(this.uScale, opts.scale);
      gl.uniform3f(this.uOrigin, opts.originX, opts.originY, opts.originZ);
      gl.bindVertexArray(this.vao);
      gl.drawArraysInstanced(
        gl.TRIANGLES,
        0,
        this.sphereVertCount,
        boxes.length
      );
      gl.bindVertexArray(null);
    }
  }

  destroy() {
    const gl = this.gl;
    gl.deleteBuffer(this.cornerBuf);
    gl.deleteBuffer(this.instanceBuf);
    gl.deleteBuffer(this.lineBuf);
    gl.deleteVertexArray(this.vao);
    gl.deleteVertexArray(this.lineVao);
    gl.deleteProgram(this.program);
    gl.deleteProgram(this.lineProgram);
  }
}

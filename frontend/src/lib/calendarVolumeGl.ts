/**
 * Orthographic WebGL2 volume renderer — instanced quads/boxes.
 * Slice index is stored in geometry; depthStep/focusIndex are uniforms so
 * depth & focus sliders never rebuild the buffer.
 */

export type VolumeQuad = {
  /** Slice-local X (center). */
  x: number;
  /** Slice-local Y (center). */
  y: number;
  /** Slice index (front). May be fractional for column bias. */
  z: number;
  w: number;
  h: number;
  /** Depth in slice units (0 = flat plate; ~0.9 = almost to next slice). */
  d: number;
  r: number;
  g: number;
  b: number;
  a: number;
  /** >=0 for event pick ids; -1 for structure. */
  eventIndex: number;
};

const VERT = `#version 300 es
in vec3 aCorner;
in vec3 aPos;
in vec3 aSize;
in vec4 aColor;
// -1 = structure; 0 = event dim; 1 = event lit (people-graph hover)
in float aLit;

uniform vec2 uResolution;
uniform float uDepthStep;
uniform float uFocusIndex;
uniform float uYaw;
uniform float uPitch;
uniform float uScale;
uniform float uHighlightActive;

out vec4 vColor;

void main() {
  // aPos.z = slice index; aSize.z = depth in slice units
  vec3 local = vec3(
    (aCorner.x - 0.5) * aSize.x,
    (aCorner.y - 0.5) * aSize.y,
    aCorner.z * aSize.z
  );
  float sliceZ = aPos.z + local.z;
  // Newer slices toward camera (negate so index 0 / oldest sits in back)
  vec3 p = vec3(
    aPos.x + local.x,
    aPos.y + local.y,
    (uFocusIndex - sliceZ) * uDepthStep
  );

  float cy = cos(uYaw);
  float sy = sin(uYaw);
  vec3 p1 = vec3(p.x * cy + p.z * sy, p.y, -p.x * sy + p.z * cy);

  float cp = cos(uPitch);
  float sp = sin(uPitch);
  vec3 p2 = vec3(p1.x, p1.y * cp - p1.z * sp, p1.y * sp + p1.z * cp);

  float nx = (p2.x * uScale) / (uResolution.x * 0.5);
  float ny = (-p2.y * uScale) / (uResolution.y * 0.5);
  float nz = clamp(p2.z * 0.002, -0.95, 0.95);

  gl_Position = vec4(nx, ny, nz, 1.0);
  // Soft face shading — bright face toward camera (aCorner.z=0 after Z flip)
  float shade = 1.12;
  if (aCorner.z > 0.99) {
    shade = 0.78;
  } else if (aCorner.x < 0.01 || aCorner.x > 0.99) {
    shade = 0.92;
  } else if (aCorner.y < 0.01 || aCorner.y > 0.99) {
    shade = 1.0;
  }
  vec3 rgb = min(aColor.rgb * shade, vec3(1.0));
  float alpha = aColor.a;
  // Live focus highlight for flat structure (wires) — tracks uFocusIndex
  if (aSize.z < 0.05) {
    float focusDist = abs(aPos.z - uFocusIndex);
    float onFocus = 1.0 - smoothstep(0.0, 0.65, focusDist);
    rgb = mix(rgb, vec3(0.6, 0.82, 1.0), onFocus * 0.9);
    alpha = mix(alpha, max(alpha, 0.95), onFocus);
  }
  // People-graph hover: boost matching events, dim the rest (structure untouched)
  if (uHighlightActive > 0.5 && aLit >= 0.0) {
    if (aLit > 0.5) {
      rgb = mix(rgb, vec3(0.7, 0.88, 1.0), 0.55);
      alpha = max(alpha, 0.98);
      // Pull lit events slightly toward camera in depth
      nz = clamp(nz - 0.02, -0.95, 0.95);
      gl_Position = vec4(nx, ny, nz, 1.0);
    } else {
      rgb *= 0.22;
      alpha *= 0.28;
    }
  }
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

function compile(gl: WebGL2RenderingContext, type: number, src: string) {
  const sh = gl.createShader(type);
  if (!sh) {
    throw new Error("WebGL shader alloc failed");
  }
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) || "compile error";
    gl.deleteShader(sh);
    throw new Error(log);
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
    const log = gl.getProgramInfoLog(prog) || "link error";
    gl.deleteProgram(prog);
    throw new Error(log);
  }
  return prog;
}

/** Unit-cube faces as triangle list (36 verts). */
function buildCubeCorners(): Float32Array {
  // Each face: 2 tris, corners in 0..1
  const faces: number[][] = [
    // front z=0
    [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 1, 0],
    // back z=1
    [0, 0, 1, 0, 1, 1, 1, 0, 1, 1, 0, 1, 0, 1, 1, 1, 1, 1],
    // left x=0
    [0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 1],
    // right x=1
    [1, 0, 0, 1, 0, 1, 1, 1, 0, 1, 1, 0, 1, 0, 1, 1, 1, 1],
    // bottom y=0
    [0, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 1],
    // top y=1
    [0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1, 1],
  ];
  const out = new Float32Array(36 * 3);
  let o = 0;
  for (const f of faces) {
    for (let i = 0; i < f.length; i += 1) {
      out[o] = f[i];
      o += 1;
    }
  }
  return out;
}

export function projectOrtho(
  x: number,
  y: number,
  sliceZ: number,
  focusIndex: number,
  depthStep: number,
  yaw: number,
  pitch: number,
  scale: number,
  resW: number,
  resH: number
): { sx: number; sy: number; depth: number } {
  const p = {
    x,
    y,
    // Match shader: newer toward camera
    z: (focusIndex - sliceZ) * depthStep,
  };
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const p1 = {
    x: p.x * cy + p.z * sy,
    y: p.y,
    z: -p.x * sy + p.z * cy,
  };
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const p2 = {
    x: p1.x,
    y: p1.y * cp - p1.z * sp,
    z: p1.y * sp + p1.z * cp,
  };
  return {
    sx: resW * 0.5 + p2.x * scale,
    // Match shader ny = -p2.y (screen Y grows downward)
    sy: resH * 0.5 - p2.y * scale,
    depth: p2.z,
  };
}

export class CalendarVolumeGl {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private cornerBuf: WebGLBuffer;
  private instanceBuf: WebGLBuffer;
  private count = 0;
  private quads: VolumeQuad[] = [];
  /** CPU mirror of instance buffer (11 floats / quad) for cheap lit updates. */
  private instanceData: Float32Array = new Float32Array(0);
  private uResolution: WebGLUniformLocation;
  private uDepthStep: WebGLUniformLocation;
  private uFocusIndex: WebGLUniformLocation;
  private uYaw: WebGLUniformLocation;
  private uPitch: WebGLUniformLocation;
  private uScale: WebGLUniformLocation;
  private uHighlightActive: WebGLUniformLocation;
  private depthStep = 22;
  private focusIndex = 0;
  private highlightActive = false;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", {
      antialias: true,
      alpha: false,
      premultipliedAlpha: false,
      powerPreference: "high-performance",
    });
    if (!gl) {
      throw new Error("WebGL2 unavailable");
    }
    this.gl = gl;
    this.program = link(gl, VERT, FRAG);
    const vao = gl.createVertexArray();
    const cornerBuf = gl.createBuffer();
    const instanceBuf = gl.createBuffer();
    if (!vao || !cornerBuf || !instanceBuf) {
      throw new Error("WebGL buffer alloc failed");
    }
    this.vao = vao;
    this.cornerBuf = cornerBuf;
    this.instanceBuf = instanceBuf;

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, cornerBuf);
    gl.bufferData(gl.ARRAY_BUFFER, buildCubeCorners(), gl.STATIC_DRAW);
    const aCorner = gl.getAttribLocation(this.program, "aCorner");
    gl.enableVertexAttribArray(aCorner);
    gl.vertexAttribPointer(aCorner, 3, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuf);
    // pos.xyz, size.xyz, color.rgba, lit = 11 floats
    const stride = 11 * 4;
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

    gl.bindVertexArray(null);

    this.uResolution = gl.getUniformLocation(this.program, "uResolution")!;
    this.uDepthStep = gl.getUniformLocation(this.program, "uDepthStep")!;
    this.uFocusIndex = gl.getUniformLocation(this.program, "uFocusIndex")!;
    this.uYaw = gl.getUniformLocation(this.program, "uYaw")!;
    this.uPitch = gl.getUniformLocation(this.program, "uPitch")!;
    this.uScale = gl.getUniformLocation(this.program, "uScale")!;
    this.uHighlightActive = gl.getUniformLocation(this.program, "uHighlightActive")!;

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0.039, 0.039, 0.039, 1);
  }

  setQuads(quads: VolumeQuad[]) {
    this.quads = quads;
    this.count = quads.length;
    const data = new Float32Array(quads.length * 11);
    for (let i = 0; i < quads.length; i += 1) {
      const q = quads[i];
      const o = i * 11;
      data[o] = q.x;
      data[o + 1] = q.y;
      data[o + 2] = q.z;
      data[o + 3] = q.w;
      data[o + 4] = q.h;
      data[o + 5] = Math.max(0.002, q.d);
      data[o + 6] = q.r;
      data[o + 7] = q.g;
      data[o + 8] = q.b;
      data[o + 9] = q.a;
      // Structure = -1 (ignore highlight); events start unlit
      data[o + 10] = q.eventIndex < 0 ? -1 : 0;
    }
    this.instanceData = data;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
  }

  /**
   * Toggle people-hover highlight without rebuilding positions/colors.
   * litEventIndices: occurrence indices that should glow; empty clears.
   */
  setHighlight(litEventIndices: Set<number> | null) {
    const active = !!(litEventIndices && litEventIndices.size);
    this.highlightActive = active;
    const data = this.instanceData;
    if (!data.length) {
      return;
    }
    for (let i = 0; i < this.quads.length; i += 1) {
      const q = this.quads[i];
      const o = i * 11 + 10;
      if (q.eventIndex < 0) {
        data[o] = -1;
      } else if (!active) {
        data[o] = 0;
      } else {
        data[o] = litEventIndices!.has(q.eventIndex) ? 1 : 0;
      }
    }
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
  }

  setDepthStep(depthStep: number) {
    this.depthStep = depthStep;
  }

  setFocusIndex(focusIndex: number) {
    this.focusIndex = focusIndex;
  }

  resize(cssW: number, cssH: number, dpr: number) {
    const gl = this.gl;
    const canvas = gl.canvas as HTMLCanvasElement;
    const w = Math.max(1, Math.floor(cssW * dpr));
    const h = Math.max(1, Math.floor(cssH * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    gl.viewport(0, 0, w, h);
  }

  render(opts: {
    cssW: number;
    cssH: number;
    yaw: number;
    pitch: number;
    scale: number;
    depthStep?: number;
    focusIndex?: number;
  }) {
    if (opts.depthStep != null) {
      this.depthStep = opts.depthStep;
    }
    if (opts.focusIndex != null) {
      this.focusIndex = opts.focusIndex;
    }
    const gl = this.gl;
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!this.count) {
      return;
    }
    gl.useProgram(this.program);
    gl.uniform2f(this.uResolution, opts.cssW, opts.cssH);
    gl.uniform1f(this.uDepthStep, this.depthStep);
    gl.uniform1f(this.uFocusIndex, this.focusIndex);
    gl.uniform1f(this.uYaw, opts.yaw);
    gl.uniform1f(this.uPitch, opts.pitch);
    gl.uniform1f(this.uScale, opts.scale);
    gl.uniform1f(this.uHighlightActive, this.highlightActive ? 1 : 0);
    gl.bindVertexArray(this.vao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 36, this.count);
    gl.bindVertexArray(null);
  }

  pick(
    sx: number,
    sy: number,
    opts: {
      cssW: number;
      cssH: number;
      yaw: number;
      pitch: number;
      scale: number;
      depthStep: number;
      focusIndex: number;
    }
  ): number | null {
    let best: { eventIndex: number; depth: number } | null = null;
    for (const q of this.quads) {
      if (q.eventIndex < 0) {
        continue;
      }
      const midZ = q.z + q.d * 0.5;
      const c = projectOrtho(
        q.x,
        q.y,
        midZ,
        opts.focusIndex,
        opts.depthStep,
        opts.yaw,
        opts.pitch,
        opts.scale,
        opts.cssW,
        opts.cssH
      );
      const hw = (q.w * opts.scale) / 2;
      const hh = (q.h * opts.scale) / 2;
      if (
        sx >= c.sx - hw &&
        sx <= c.sx + hw &&
        sy >= c.sy - hh &&
        sy <= c.sy + hh
      ) {
        if (!best || c.depth < best.depth) {
          best = { eventIndex: q.eventIndex, depth: c.depth };
        }
      }
    }
    return best ? best.eventIndex : null;
  }

  /** Project a slice-local point for overlay labels. */
  projectLabel(
    x: number,
    y: number,
    sliceIndex: number,
    opts: {
      cssW: number;
      cssH: number;
      yaw: number;
      pitch: number;
      scale: number;
      depthStep: number;
      focusIndex: number;
    }
  ) {
    return projectOrtho(
      x,
      y,
      sliceIndex,
      opts.focusIndex,
      opts.depthStep,
      opts.yaw,
      opts.pitch,
      opts.scale,
      opts.cssW,
      opts.cssH
    );
  }

  destroy() {
    const gl = this.gl;
    gl.deleteBuffer(this.cornerBuf);
    gl.deleteBuffer(this.instanceBuf);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program);
  }
}

/** Push a wireframe rectangle as 4 thin flat boxes. */
export function pushWireRect(
  out: VolumeQuad[],
  x: number,
  y: number,
  w: number,
  h: number,
  z: number,
  thickness: number,
  r: number,
  g: number,
  b: number,
  a: number
) {
  const t = Math.max(0.5, thickness);
  const flat = 0.01;
  out.push(
    {
      x: x + w / 2,
      y: y + t / 2,
      z,
      w,
      h: t,
      d: flat,
      r,
      g,
      b,
      a,
      eventIndex: -1,
    },
    {
      x: x + w / 2,
      y: y + h - t / 2,
      z,
      w,
      h: t,
      d: flat,
      r,
      g,
      b,
      a,
      eventIndex: -1,
    },
    {
      x: x + t / 2,
      y: y + h / 2,
      z,
      w: t,
      h,
      d: flat,
      r,
      g,
      b,
      a,
      eventIndex: -1,
    },
    {
      x: x + w - t / 2,
      y: y + h / 2,
      z,
      w: t,
      h,
      d: flat,
      r,
      g,
      b,
      a,
      eventIndex: -1,
    }
  );
}

/** Solid event block extruded toward the next slice. */
export function pushEventBox(
  out: VolumeQuad[],
  x: number,
  y: number,
  w: number,
  h: number,
  z: number,
  depth: number,
  r: number,
  g: number,
  b: number,
  a: number,
  eventIndex: number
) {
  out.push({
    x: x + w / 2,
    y: y + h / 2,
    z,
    w,
    h,
    d: Math.max(0.05, depth),
    r,
    g,
    b,
    a,
    eventIndex,
  });
}

export function hslToRgb(
  h: number,
  s: number,
  l: number
): { r: number; g: number; b: number } {
  const sat = s / 100;
  const lit = l / 100;
  const c = (1 - Math.abs(2 * lit - 1)) * sat;
  const hp = h / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0;
  let g = 0;
  let b = 0;
  if (hp >= 0 && hp < 1) {
    r = c;
    g = x;
  } else if (hp < 2) {
    r = x;
    g = c;
  } else if (hp < 3) {
    g = c;
    b = x;
  } else if (hp < 4) {
    g = x;
    b = c;
  } else if (hp < 5) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }
  const m = lit - c / 2;
  return { r: r + m, g: g + m, b: b + m };
}

export function colorForSummaryRgb(summary: string): {
  r: number;
  g: number;
  b: number;
} {
  let hash = 0;
  for (let i = 0; i < summary.length; i += 1) {
    hash = (hash * 33 + summary.charCodeAt(i)) >>> 0;
  }
  const hue = hash % 360;
  const sat = 55 + (hash % 25);
  const lit = 42 + (hash % 18);
  return hslToRgb(hue, sat, lit);
}

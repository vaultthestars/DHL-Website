/**
 * Orthographic WebGL2 mosaic renderer — instanced flat quads in world space.
 * Scroll is a uniform (uScroll) so panning never rebuilds the buffer.
 */

export type MosaicQuad = {
  /** World-space center X. */
  x: number;
  /** World-space center Y. */
  y: number;
  w: number;
  h: number;
  r: number;
  g: number;
  b: number;
  a: number;
  /** >=0 for event pick ids; -1 for structure. */
  eventIndex: number;
};

const VERT = `#version 300 es
in vec2 aCorner;
in vec2 aPos;
in vec2 aSize;
in vec4 aColor;
// -1 = structure; 0 = event dim; 1 = event lit
in float aLit;

uniform vec2 uResolution;
uniform vec2 uScroll;
uniform float uHighlightActive;

out vec4 vColor;

void main() {
  vec2 world = aPos + (aCorner - 0.5) * aSize;
  vec2 screen = world - uScroll;
  float nx = (screen.x / uResolution.x) * 2.0 - 1.0;
  float ny = 1.0 - (screen.y / uResolution.y) * 2.0;
  gl_Position = vec4(nx, ny, 0.0, 1.0);
  vec3 rgb = aColor.rgb;
  float alpha = aColor.a;
  if (uHighlightActive > 0.5 && aLit >= 0.0) {
    if (aLit > 0.5) {
      rgb = mix(rgb, vec3(0.7, 0.88, 1.0), 0.5);
      alpha = max(alpha, 0.98);
    } else {
      rgb *= 0.22;
      alpha *= 0.3;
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

/** Unit quad corners (2 tris). */
function buildQuadCorners(): Float32Array {
  return new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]);
}

export class CalendarMosaicGl {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private cornerBuf: WebGLBuffer;
  private instanceBuf: WebGLBuffer;
  private count = 0;
  private quads: MosaicQuad[] = [];
  private instanceData: Float32Array = new Float32Array(0);
  private uResolution: WebGLUniformLocation;
  private uScroll: WebGLUniformLocation;
  private uHighlightActive: WebGLUniformLocation;
  private scrollX = 0;
  private scrollY = 0;
  private highlightActive = false;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", {
      antialias: false,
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
    gl.bufferData(gl.ARRAY_BUFFER, buildQuadCorners(), gl.STATIC_DRAW);
    const aCorner = gl.getAttribLocation(this.program, "aCorner");
    gl.enableVertexAttribArray(aCorner);
    gl.vertexAttribPointer(aCorner, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuf);
    // pos.xy, size.xy, color.rgba, lit = 9 floats
    const stride = 9 * 4;
    const aPos = gl.getAttribLocation(this.program, "aPos");
    const aSize = gl.getAttribLocation(this.program, "aSize");
    const aColor = gl.getAttribLocation(this.program, "aColor");
    const aLit = gl.getAttribLocation(this.program, "aLit");
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, stride, 0);
    gl.vertexAttribDivisor(aPos, 1);
    gl.enableVertexAttribArray(aSize);
    gl.vertexAttribPointer(aSize, 2, gl.FLOAT, false, stride, 8);
    gl.vertexAttribDivisor(aSize, 1);
    gl.enableVertexAttribArray(aColor);
    gl.vertexAttribPointer(aColor, 4, gl.FLOAT, false, stride, 16);
    gl.vertexAttribDivisor(aColor, 1);
    gl.enableVertexAttribArray(aLit);
    gl.vertexAttribPointer(aLit, 1, gl.FLOAT, false, stride, 32);
    gl.vertexAttribDivisor(aLit, 1);
    gl.bindVertexArray(null);

    this.uResolution = gl.getUniformLocation(this.program, "uResolution")!;
    this.uScroll = gl.getUniformLocation(this.program, "uScroll")!;
    this.uHighlightActive = gl.getUniformLocation(this.program, "uHighlightActive")!;

    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0.039, 0.039, 0.039, 1);
  }

  setQuads(quads: MosaicQuad[]) {
    this.quads = quads;
    this.count = quads.length;
    const data = new Float32Array(quads.length * 9);
    for (let i = 0; i < quads.length; i += 1) {
      const q = quads[i];
      const o = i * 9;
      data[o] = q.x;
      data[o + 1] = q.y;
      data[o + 2] = q.w;
      data[o + 3] = q.h;
      data[o + 4] = q.r;
      data[o + 5] = q.g;
      data[o + 6] = q.b;
      data[o + 7] = q.a;
      data[o + 8] = q.eventIndex < 0 ? -1 : 0;
    }
    this.instanceData = data;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
  }

  setHighlight(litEventIndices: Set<number> | null) {
    const active = !!(litEventIndices && litEventIndices.size);
    this.highlightActive = active;
    const data = this.instanceData;
    if (!data.length) {
      return;
    }
    for (let i = 0; i < this.quads.length; i += 1) {
      const q = this.quads[i];
      const o = i * 9 + 8;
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

  setScroll(x: number, y: number) {
    this.scrollX = x;
    this.scrollY = y;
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

  render(opts: { cssW: number; cssH: number; scrollX?: number; scrollY?: number }) {
    if (opts.scrollX != null) {
      this.scrollX = opts.scrollX;
    }
    if (opts.scrollY != null) {
      this.scrollY = opts.scrollY;
    }
    const gl = this.gl;
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!this.count) {
      return;
    }
    gl.useProgram(this.program);
    gl.uniform2f(this.uResolution, opts.cssW, opts.cssH);
    gl.uniform2f(this.uScroll, this.scrollX, this.scrollY);
    gl.uniform1f(this.uHighlightActive, this.highlightActive ? 1 : 0);
    gl.bindVertexArray(this.vao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.count);
    gl.bindVertexArray(null);
  }

  pick(sx: number, sy: number, scrollX: number, scrollY: number): number | null {
    const worldX = sx + scrollX;
    const worldY = sy + scrollY;
    let best: number | null = null;
    // Later quads paint on top — scan back-to-front for events
    for (let i = this.quads.length - 1; i >= 0; i -= 1) {
      const q = this.quads[i];
      if (q.eventIndex < 0) {
        continue;
      }
      const halfW = q.w * 0.5;
      const halfH = q.h * 0.5;
      if (
        worldX >= q.x - halfW &&
        worldX <= q.x + halfW &&
        worldY >= q.y - halfH &&
        worldY <= q.y + halfH
      ) {
        best = q.eventIndex;
        break;
      }
    }
    return best;
  }

  destroy() {
    const gl = this.gl;
    gl.deleteBuffer(this.cornerBuf);
    gl.deleteBuffer(this.instanceBuf);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program);
  }
}

export function densityRgb(
  hue: number,
  density: number,
  litBase = 18
): { r: number; g: number; b: number } {
  const lit = litBase + density * 28;
  const sat = 25 + density * 45;
  const s = sat / 100;
  const l = lit / 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = hue / 60;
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
  const m = l - c / 2;
  return { r: r + m, g: g + m, b: b + m };
}

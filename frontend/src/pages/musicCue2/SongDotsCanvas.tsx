import React, { useEffect, useRef } from "react";
import { MUSIC_CUE_2_PALETTE_RGB } from "./palette";
import type { SongDot } from "./types";

type ViewTransform = {
  /** World center under the viewport. */
  cx: number;
  cy: number;
  /** World units visible along the shorter canvas side. */
  scale: number;
};

type SongDotsCanvasProps = {
  dots: SongDot[];
  hoveredId: string | null;
  onHover: (songId: string | null, screenX: number, screenY: number) => void;
  onSelect: (songId: string | null) => void;
};

const VERT_SRC = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_pos;
layout(location = 1) in float a_colorIndex;
uniform vec2 u_resolution;
uniform vec2 u_center;
uniform float u_scale;
uniform float u_pointSize;
uniform float u_dpr;
out float v_colorIndex;
void main() {
  vec2 world = a_pos;
  float halfMin = min(u_resolution.x, u_resolution.y) * 0.5;
  vec2 pixel = (world - u_center) * (halfMin / u_scale) + u_resolution * 0.5;
  vec2 clip = (pixel / u_resolution) * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  gl_PointSize = u_pointSize * u_dpr;
  v_colorIndex = a_colorIndex;
}
`;

const FRAG_SRC = `#version 300 es
precision mediump float;
uniform vec3 u_palette[8];
in float v_colorIndex;
out vec4 outColor;
void main() {
  vec2 c = gl_PointCoord - vec2(0.5);
  float d = dot(c, c);
  if (d > 0.25) {
    discard;
  }
  // Soft edge for thin minimalist dots.
  float alpha = smoothstep(0.25, 0.12, d);
  int idx = int(v_colorIndex + 0.5);
  idx = clamp(idx, 0, 7);
  vec3 rgb = u_palette[idx] / 255.0;
  outColor = vec4(rgb, alpha);
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error("Could not create shader.");
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) ?? "shader compile failed";
    gl.deleteShader(shader);
    throw new Error(info);
  }
  return shader;
}

function createProgram(gl: WebGL2RenderingContext): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
  const program = gl.createProgram();
  if (!program) {
    throw new Error("Could not create program.");
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program) ?? "program link failed";
    gl.deleteProgram(program);
    throw new Error(info);
  }
  return program;
}

function worldFromScreen(
  sx: number,
  sy: number,
  width: number,
  height: number,
  view: ViewTransform
): { x: number; y: number } {
  const halfMin = Math.min(width, height) * 0.5;
  const x = view.cx + ((sx - width * 0.5) * view.scale) / halfMin;
  const y = view.cy + ((sy - height * 0.5) * view.scale) / halfMin;
  return { x, y };
}

export const SongDotsCanvas: React.FC<SongDotsCanvasProps> = ({
  dots,
  hoveredId,
  onHover,
  onSelect,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const glRef = useRef<WebGL2RenderingContext | null>(null);
  const programRef = useRef<WebGLProgram | null>(null);
  const bufferRef = useRef<WebGLBuffer | null>(null);
  const uniformsRef = useRef<{
    resolution: WebGLUniformLocation | null;
    center: WebGLUniformLocation | null;
    scale: WebGLUniformLocation | null;
    pointSize: WebGLUniformLocation | null;
    dpr: WebGLUniformLocation | null;
    palette: WebGLUniformLocation | null;
  } | null>(null);
  const viewRef = useRef<ViewTransform>({ cx: 0.5, cy: 0.5, scale: 0.55 });
  const dotsRef = useRef(dots);
  const positionsRef = useRef<Float32Array | null>(null);
  const countRef = useRef(0);
  const rafRef = useRef(0);
  const needsDrawRef = useRef(true);
  const draggingRef = useRef(false);
  const movedRef = useRef(false);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const hoverIdRef = useRef<string | null>(null);

  dotsRef.current = dots;

  // Upload vertex buffer whenever the song set changes.
  useEffect(() => {
    const count = dots.length;
    countRef.current = count;
    if (count === 0) {
      positionsRef.current = null;
      needsDrawRef.current = true;
      return;
    }
    // Interleaved: x, y, colorIndex
    const data = new Float32Array(count * 3);
    for (let i = 0; i < count; i += 1) {
      const dot = dots[i];
      const base = i * 3;
      data[base] = dot.x;
      data[base + 1] = dot.y;
      data[base + 2] = dot.colorIndex;
    }
    positionsRef.current = data;

    const gl = glRef.current;
    const buffer = bufferRef.current;
    if (gl && buffer) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    }
    needsDrawRef.current = true;
  }, [dots]);

  useEffect(() => {
    hoverIdRef.current = hoveredId;
    needsDrawRef.current = true;
  }, [hoveredId]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }

    const gl = canvas.getContext("webgl2", {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "high-performance",
    });
    if (!gl) {
      return;
    }
    glRef.current = gl;

    let program: WebGLProgram;
    try {
      program = createProgram(gl);
    } catch {
      return;
    }
    programRef.current = program;

    const buffer = gl.createBuffer();
    bufferRef.current = buffer;

    uniformsRef.current = {
      resolution: gl.getUniformLocation(program, "u_resolution"),
      center: gl.getUniformLocation(program, "u_center"),
      scale: gl.getUniformLocation(program, "u_scale"),
      pointSize: gl.getUniformLocation(program, "u_pointSize"),
      dpr: gl.getUniformLocation(program, "u_dpr"),
      palette: gl.getUniformLocation(program, "u_palette"),
    };

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 1);

    const data = positionsRef.current;
    if (buffer && data) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    }

    const resize = () => {
      const parent = canvas.parentElement;
      const cssW = parent?.clientWidth || window.innerWidth;
      const cssH = parent?.clientHeight || window.innerHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(cssW * dpr));
      canvas.height = Math.max(1, Math.floor(cssH * dpr));
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      gl.viewport(0, 0, canvas.width, canvas.height);
      needsDrawRef.current = true;
    };

    const draw = () => {
      rafRef.current = requestAnimationFrame(draw);
      if (!needsDrawRef.current) {
        return;
      }
      needsDrawRef.current = false;

      const prog = programRef.current;
      const buf = bufferRef.current;
      const uniforms = uniformsRef.current;
      if (!prog || !buf || !uniforms) {
        return;
      }

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cssW = canvas.clientWidth;
      const cssH = canvas.clientHeight;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT);

      const count = countRef.current;
      if (count <= 0) {
        return;
      }

      gl.useProgram(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 12, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 12, 8);

      const view = viewRef.current;
      gl.uniform2f(uniforms.resolution, cssW, cssH);
      gl.uniform2f(uniforms.center, view.cx, view.cy);
      gl.uniform1f(uniforms.scale, view.scale);
      // Dense libraries → slightly smaller points.
      const pointSize = count > 4000 ? 2.4 : count > 1500 ? 3.0 : 3.6;
      gl.uniform1f(uniforms.pointSize, pointSize);
      gl.uniform1f(uniforms.dpr, dpr);

      const flatPalette = new Float32Array(8 * 3);
      for (let i = 0; i < 8; i += 1) {
        const [r, g, b] = MUSIC_CUE_2_PALETTE_RGB[i];
        flatPalette[i * 3] = r;
        flatPalette[i * 3 + 1] = g;
        flatPalette[i * 3 + 2] = b;
      }
      if (uniforms.palette) {
        gl.uniform3fv(uniforms.palette, flatPalette);
      }

      gl.drawArrays(gl.POINTS, 0, count);
    };

    resize();
    needsDrawRef.current = true;
    rafRef.current = requestAnimationFrame(draw);

    const onResize = () => resize();
    window.addEventListener("resize", onResize);

    return () => {
      cancelAnimationFrame(rafRef.current);
      window.removeEventListener("resize", onResize);
      if (bufferRef.current) {
        gl.deleteBuffer(bufferRef.current);
      }
      if (programRef.current) {
        gl.deleteProgram(programRef.current);
      }
      glRef.current = null;
      programRef.current = null;
      bufferRef.current = null;
    };
  }, []);

  const findNearest = (sx: number, sy: number): SongDot | null => {
    const canvas = canvasRef.current;
    const list = dotsRef.current;
    if (!canvas || list.length === 0) {
      return null;
    }
    const rect = canvas.getBoundingClientRect();
    const localX = sx - rect.left;
    const localY = sy - rect.top;
    const world = worldFromScreen(
      localX,
      localY,
      rect.width,
      rect.height,
      viewRef.current
    );
    const halfMin = Math.min(rect.width, rect.height) * 0.5;
    const hitRadius = (6 * viewRef.current.scale) / halfMin;
    const hitR2 = hitRadius * hitRadius;

    let best: SongDot | null = null;
    let bestD = hitR2;
    for (let i = 0; i < list.length; i += 1) {
      const dot = list[i];
      const dx = dot.x - world.x;
      const dy = dot.y - world.y;
      const d = dx * dx + dy * dy;
      if (d < bestD) {
        bestD = d;
        best = dot;
      }
    }
    return best;
  };

  return (
    <canvas
      ref={canvasRef}
      className="music-cue-2__canvas"
      onPointerDown={(event) => {
        if (event.button !== 0) {
          return;
        }
        (event.target as HTMLCanvasElement).setPointerCapture(event.pointerId);
        draggingRef.current = true;
        movedRef.current = false;
        lastPointerRef.current = { x: event.clientX, y: event.clientY };
      }}
      onPointerMove={(event) => {
        const canvas = canvasRef.current;
        if (!canvas) {
          return;
        }
        if (draggingRef.current && lastPointerRef.current) {
          const rect = canvas.getBoundingClientRect();
          const halfMin = Math.min(rect.width, rect.height) * 0.5;
          const dx = event.clientX - lastPointerRef.current.x;
          const dy = event.clientY - lastPointerRef.current.y;
          if (Math.abs(dx) + Math.abs(dy) > 2) {
            movedRef.current = true;
          }
          viewRef.current.cx -= (dx * viewRef.current.scale) / halfMin;
          viewRef.current.cy -= (dy * viewRef.current.scale) / halfMin;
          lastPointerRef.current = { x: event.clientX, y: event.clientY };
          needsDrawRef.current = true;
          return;
        }
        const hit = findNearest(event.clientX, event.clientY);
        const nextId = hit?.song.id ?? null;
        if (nextId !== hoverIdRef.current) {
          onHover(nextId, event.clientX, event.clientY);
        }
      }}
      onPointerUp={(event) => {
        const wasClick = draggingRef.current && !movedRef.current;
        draggingRef.current = false;
        movedRef.current = false;
        lastPointerRef.current = null;
        try {
          (event.target as HTMLCanvasElement).releasePointerCapture(event.pointerId);
        } catch {
          /* ignore */
        }
        if (!wasClick) {
          return;
        }
        const hit = findNearest(event.clientX, event.clientY);
        onSelect(hit?.song.id ?? null);
      }}
      onPointerCancel={() => {
        draggingRef.current = false;
        movedRef.current = false;
        lastPointerRef.current = null;
      }}
      onPointerLeave={() => {
        if (!draggingRef.current) {
          onHover(null, 0, 0);
        }
      }}
      onWheel={(event) => {
        event.preventDefault();
        const canvas = canvasRef.current;
        if (!canvas) {
          return;
        }
        const rect = canvas.getBoundingClientRect();
        const before = worldFromScreen(
          event.clientX - rect.left,
          event.clientY - rect.top,
          rect.width,
          rect.height,
          viewRef.current
        );
        const zoom = Math.exp(-event.deltaY * 0.0015);
        viewRef.current.scale = Math.min(2.5, Math.max(0.08, viewRef.current.scale * zoom));
        const after = worldFromScreen(
          event.clientX - rect.left,
          event.clientY - rect.top,
          rect.width,
          rect.height,
          viewRef.current
        );
        viewRef.current.cx += before.x - after.x;
        viewRef.current.cy += before.y - after.y;
        needsDrawRef.current = true;
      }}
    />
  );
};

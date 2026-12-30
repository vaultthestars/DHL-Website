import React, { useEffect, useRef } from "react";
import {
  clusterCentroid,
  projectWorld3d,
  sech,
  unprojectWorld3d,
} from "./clusterPhysics";
import { hitTestDraggableCluster2d, WORLD_CENTER } from "./layout";
import { MUSIC_CUE_2_PALETTE_RGB } from "./palette";
import type {
  ClusterLinkSegment,
  ClusterNode,
  LineMode,
  QueuePlayback,
  SongDot,
  ViewMode,
} from "./types";

type View2d = { cx: number; cy: number; scale: number };
type View3d = { yaw: number; pitch: number; scale: number };

type SongDotsCanvasProps = {
  viewMode: ViewMode;
  lineMode: LineMode;
  dots: SongDot[];
  clusters: ClusterNode[];
  clusterLinkSegments: ClusterLinkSegment[];
  queueSongIds: string[];
  playback: QueuePlayback | null;
  playbackProgress: number;
  nearbySongsEnabled?: boolean;
  hoveredId: string | null;
  onHover: (songId: string | null, screenX: number, screenY: number) => void;
  onSelect: (songId: string | null) => void;
  onQueueChange: (songIds: string[]) => void;
  onDrawingChange: (drawing: boolean) => void;
  onPlayQueue: (songIds: string[]) => void;
  onBreakAutoFollow: () => void;
  onResumeAutoFollow: () => void;
  /** Insert a song immediately after the current track (keeps playback going). */
  onInsertNext?: (songId: string) => void;
  onClusterMove: (clusterId: string, x: number, y: number) => void;
  onClusterDragStart: (clusterId: string) => void;
  onClusterDragEnd: () => void;
};

type NearbyHit = {
  songId: string;
  x: number;
  y: number;
  radius: number;
};

type QueueForkVisual = {
  x: number;
  y: number;
  z: number;
  oldNextId: string | null;
  newNextId: string;
  bornAt: number;
};

/**
 * Detour while the current song still plays: A ── D ── C (── B).
 * Hinges are parametric (fraction along two anchors) so D rides physics with A/B.
 */
type PathBendHinge = {
  /** Lerp start song id; null = previous resolved hinge. */
  fromId: string | null;
  /** Lerp end song id (original B, or prior destination C). */
  toId: string;
  fraction: number;
  atProgress: number;
  bornAt: number;
};

type PathBend = {
  fromSongId: string;
  toSongId: string;
  hinges: PathBendHinge[];
};

function resolveBendHinges(
  bend: PathBend,
  byId: Map<string, { x: number; y: number; z: number }>
): Array<{ x: number; y: number; z: number }> {
  const out: Array<{ x: number; y: number; z: number }> = [];
  for (const hinge of bend.hinges) {
    const from = hinge.fromId ? byId.get(hinge.fromId) : out[out.length - 1];
    const to = byId.get(hinge.toId);
    if (!from || !to) {
      continue;
    }
    const f = hinge.fraction;
    out.push({
      x: from.x + (to.x - from.x) * f,
      y: from.y + (to.y - from.y) * f,
      z: from.z + (to.z - from.z) * f,
    });
  }
  return out;
}

const NEARBY_COUNT = 5;
const NEARBY_EDGE_PAD = 26;
const FORK_VISUAL_MS = 2800;
const BEND_FADE_IN_MS = 750;

function smoothstep01(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

const BRUSH_RADIUS = 40;
const BRUSH_OVERSHOOT = 45;
const PLAY_BTN_RADIUS = 26;
const PLAYBACK_ZOOM_2D = 160;

/** Desaturate + darken song dots so an active queue line reads clearly. */
function muteSongRgb(
  r: number,
  g: number,
  b: number
): [number, number, number] {
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const chroma = 0.22;
  const dark = 0.45;
  return [
    (luma + (r - luma) * chroma) * dark,
    (luma + (g - luma) * chroma) * dark,
    (luma + (b - luma) * chroma) * dark,
  ];
}

const VERT_SRC = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_pos;
layout(location = 1) in float a_colorIndex;
uniform vec2 u_resolution;
uniform float u_pointSize;
uniform float u_dpr;
uniform int u_mode; // 0 = 2d, 1 = 3d
uniform vec2 u_center2d;
uniform float u_scale2d;
uniform vec3 u_origin3d;
uniform float u_yaw;
uniform float u_pitch;
uniform float u_scale3d;
out float v_colorIndex;
out float v_fade;

vec3 rotateY(vec3 p, float a) {
  float c = cos(a); float s = sin(a);
  return vec3(p.x * c + p.z * s, p.y, -p.x * s + p.z * c);
}
vec3 rotateX(vec3 p, float a) {
  float c = cos(a); float s = sin(a);
  return vec3(p.x, p.y * c - p.z * s, p.y * s + p.z * c);
}

void main() {
  vec2 pixel;
  float depth = 0.0;
  float fade = 1.0;
  if (u_mode == 0) {
    float halfMin = min(u_resolution.x, u_resolution.y) * 0.5;
    pixel = (a_pos.xy - u_center2d) * (halfMin / u_scale2d) + u_resolution * 0.5;
  } else {
    vec3 local = a_pos - u_origin3d;
    vec3 cam = rotateX(rotateY(local, u_yaw), u_pitch);
    pixel = vec2(
      u_resolution.x * 0.5 + cam.x * u_scale3d,
      u_resolution.y * 0.5 - cam.y * u_scale3d
    );
    depth = cam.z;
    // More negative cam.z = nearer; fade distant dots for depth cue.
    fade = clamp(0.22 + 0.78 * (0.5 - depth / 980.0), 0.18, 1.0);
  }
  vec2 clip = (pixel / u_resolution) * 2.0 - 1.0;
  // Tiny depth bias so farther points draw under nearer ones when sorted externally isn't used.
  float zClip = u_mode == 0 ? 0.0 : clamp(-depth / 2000.0, -0.9, 0.9);
  gl_Position = vec4(clip.x, -clip.y, zClip, 1.0);
  gl_PointSize = u_pointSize * u_dpr;
  v_colorIndex = a_colorIndex;
  v_fade = fade;
}
`;

const FRAG_SRC = `#version 300 es
precision mediump float;
uniform vec3 u_palette[8];
in float v_colorIndex;
in float v_fade;
out vec4 outColor;
void main() {
  vec2 c = gl_PointCoord - vec2(0.5);
  if (dot(c, c) > 0.25) {
    discard;
  }
  // Flat shading — hard disc, no soft falloff.
  int idx = int(v_colorIndex + 0.5);
  idx = clamp(idx, 0, 7);
  vec3 rgb = u_palette[idx] / 255.0;
  outColor = vec4(rgb, v_fade);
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

function worldFromScreen2d(
  sx: number,
  sy: number,
  width: number,
  height: number,
  view: View2d
): { x: number; y: number } {
  const halfMin = Math.min(width, height) * 0.5;
  return {
    x: view.cx + ((sx - width * 0.5) * view.scale) / halfMin,
    y: view.cy + ((sy - height * 0.5) * view.scale) / halfMin,
  };
}

function screenFromWorld2d(
  wx: number,
  wy: number,
  width: number,
  height: number,
  view: View2d
): { x: number; y: number } {
  const halfMin = Math.min(width, height) * 0.5;
  return {
    x: (wx - view.cx) * (halfMin / view.scale) + width * 0.5,
    y: (wy - view.cy) * (halfMin / view.scale) + height * 0.5,
  };
}

type EdgeBounds = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};

/**
 * Clip box for nearby arrows. When the tracklist is expanded, its left edge
 * becomes the right bound so arrows aren't buried under the queue rail.
 */
function nearbyEdgeBounds(
  canvas: HTMLCanvasElement,
  cssW: number,
  cssH: number,
  pad: number
): EdgeBounds {
  const bounds: EdgeBounds = {
    left: pad,
    top: pad,
    right: cssW - pad,
    bottom: cssH - pad,
  };
  const queue = document.querySelector(
    ".music-cue-2__queue"
  ) as HTMLElement | null;
  if (
    !queue ||
    queue.classList.contains("is-exiting") ||
    queue.classList.contains("is-collapsed")
  ) {
    return bounds;
  }
  const canvasRect = canvas.getBoundingClientRect();
  const queueRect = queue.getBoundingClientRect();
  if (queueRect.width < 8 || queueRect.height < 8) {
    return bounds;
  }
  const queueLeftLocal = queueRect.left - canvasRect.left;
  // Keep a little gap between arrow tips and the tracklist.
  const clippedRight = queueLeftLocal - 10;
  if (clippedRight > bounds.left + 40) {
    bounds.right = Math.min(bounds.right, clippedRight);
  }
  return bounds;
}

function rayToViewportEdge(
  ox: number,
  oy: number,
  tx: number,
  ty: number,
  bounds: EdgeBounds
): { x: number; y: number; angle: number } | null {
  let dx = tx - ox;
  let dy = ty - oy;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) {
    return null;
  }
  dx /= len;
  dy /= len;
  let tMax = Infinity;
  if (dx > 1e-8) {
    tMax = Math.min(tMax, (bounds.right - ox) / dx);
  } else if (dx < -1e-8) {
    tMax = Math.min(tMax, (bounds.left - ox) / dx);
  }
  if (dy > 1e-8) {
    tMax = Math.min(tMax, (bounds.bottom - oy) / dy);
  } else if (dy < -1e-8) {
    tMax = Math.min(tMax, (bounds.top - oy) / dy);
  }
  if (!Number.isFinite(tMax) || tMax < 0) {
    return null;
  }
  return {
    x: ox + dx * tMax,
    y: oy + dy * tMax,
    angle: Math.atan2(dy, dx),
  };
}

export const SongDotsCanvas: React.FC<SongDotsCanvasProps> = ({
  viewMode,
  lineMode,
  dots,
  clusters,
  clusterLinkSegments,
  queueSongIds,
  playback,
  playbackProgress,
  nearbySongsEnabled = false,
  hoveredId,
  onHover,
  onSelect,
  onQueueChange,
  onDrawingChange,
  onPlayQueue,
  onBreakAutoFollow,
  onResumeAutoFollow,
  onInsertNext,
  onClusterMove,
  onClusterDragStart,
  onClusterDragEnd,
}) => {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const underlayRef = useRef<HTMLCanvasElement | null>(null);
  const glCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const glRef = useRef<WebGL2RenderingContext | null>(null);
  const programRef = useRef<WebGLProgram | null>(null);
  const bufferRef = useRef<WebGLBuffer | null>(null);
  const uniformsRef = useRef<Record<string, WebGLUniformLocation | null> | null>(
    null
  );

  const viewModeRef = useRef(viewMode);
  const lineModeRef = useRef(lineMode);
  const view2dRef = useRef<View2d>({
    cx: WORLD_CENTER,
    cy: WORLD_CENTER,
    scale: 420,
  });
  const view3dRef = useRef<View3d>({ yaw: 0.45, pitch: -0.22, scale: 0.55 });
  const dotsRef = useRef(dots);
  const clustersRef = useRef(clusters);
  const clusterLinkSegmentsRef = useRef(clusterLinkSegments);
  const positionsRef = useRef<Float32Array | null>(null);
  const countRef = useRef(0);
  const rafRef = useRef(0);
  const needsDrawRef = useRef(true);
  const origin3dCacheRef = useRef({
    x: WORLD_CENTER,
    y: WORLD_CENTER,
    z: 0,
  });
  const panningRef = useRef(false);
  const orbitingRef = useRef(false);
  const movedRef = useRef(false);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const orbitStartRef = useRef<{
    x: number;
    y: number;
    yaw: number;
    pitch: number;
  } | null>(null);
  const hoverIdRef = useRef<string | null>(null);
  const dragClusterRef = useRef<{
    id: string;
    grabDx: number;
    grabDy: number;
  } | null>(null);
  const queueIdsRef = useRef<string[]>(queueSongIds);
  const playbackRef = useRef(playback);
  const playbackProgressRef = useRef(playbackProgress);
  const drawingRef = useRef(false);
  const shiftHeldRef = useRef(false);
  const pointersRef = useRef(
    new Map<number, { x: number; y: number; isTouch: boolean }>()
  );
  const pinchRef = useRef<{
    dist: number;
    midX: number;
    midY: number;
    scale2d: number;
    scale3d: number;
    /** 3D two-finger orbit baseline. */
    startMidX: number;
    startMidY: number;
    yaw: number;
    pitch: number;
  } | null>(null);
  const cursorScreenRef = useRef<{ x: number; y: number } | null>(null);
  const brushRef = useRef({
    radius: 0,
    target: 0,
    phase: "idle" as "idle" | "expand" | "overshoot" | "shrink",
  });
  const playBtnRef = useRef({
    visible: false,
    radius: 0,
    target: 0,
    baseRadius: PLAY_BTN_RADIUS,
    phase: "idle" as "idle" | "expand" | "overshoot" | "shrink",
    x: 0,
    y: 0,
    anchorX: 0,
    anchorY: 0,
    pulseT: 0,
  });
  const followBtnRef = useRef({
    visible: false,
    radius: 0,
    target: 0,
    phase: "idle" as "idle" | "expand" | "overshoot" | "shrink",
    x: 0,
    y: 0,
    anchorX: 0,
    anchorY: 0,
  });
  /** One-shot zoom ease when entering auto-follow; then zoom is free. */
  const followZoomRef = useRef<{
    settling: boolean;
    target2d: number;
    target3d: number;
  } | null>(null);
  const wasAutoFollowRef = useRef(false);
  const nearbyEnabledRef = useRef(nearbySongsEnabled);
  const nearbyHitsRef = useRef<NearbyHit[]>([]);
  const forksRef = useRef<QueueForkVisual[]>([]);
  const pathBendRef = useRef<PathBend | null>(null);
  /** Camera-space depth of the 3D draw plane (locked by the first queued song). */
  const drawPlaneDepthRef = useRef<number | null>(null);
  /** Track immediate-next changes so deleting B while A→B mid-flight can bend to C. */
  const prevPlayingIdRef = useRef<string | null>(null);
  const prevNextIdRef = useRef<string | null>(null);

  const onClusterMoveRef = useRef(onClusterMove);
  const onClusterDragStartRef = useRef(onClusterDragStart);
  const onClusterDragEndRef = useRef(onClusterDragEnd);
  const onHoverRef = useRef(onHover);
  const onSelectRef = useRef(onSelect);
  const onQueueChangeRef = useRef(onQueueChange);
  const onDrawingChangeRef = useRef(onDrawingChange);
  const onPlayQueueRef = useRef(onPlayQueue);
  const onBreakAutoFollowRef = useRef(onBreakAutoFollow);
  const onResumeAutoFollowRef = useRef(onResumeAutoFollow);
  const onInsertNextRef = useRef(onInsertNext);

  viewModeRef.current = viewMode;
  lineModeRef.current = lineMode;
  dotsRef.current = dots;
  clustersRef.current = clusters;
  clusterLinkSegmentsRef.current = clusterLinkSegments;
  queueIdsRef.current = queueSongIds;
  playbackRef.current = playback;
  playbackProgressRef.current = playbackProgress;
  nearbyEnabledRef.current = nearbySongsEnabled;
  onClusterMoveRef.current = onClusterMove;
  onClusterDragStartRef.current = onClusterDragStart;
  onClusterDragEndRef.current = onClusterDragEnd;
  onHoverRef.current = onHover;
  onSelectRef.current = onSelect;
  onQueueChangeRef.current = onQueueChange;
  onDrawingChangeRef.current = onDrawingChange;
  onInsertNextRef.current = onInsertNext;
  onPlayQueueRef.current = onPlayQueue;
  onBreakAutoFollowRef.current = onBreakAutoFollow;
  onResumeAutoFollowRef.current = onResumeAutoFollow;

  useEffect(() => {
    needsDrawRef.current = true;
  }, [
    viewMode,
    lineMode,
    queueSongIds,
    playback,
    playbackProgress,
    nearbySongsEnabled,
  ]);

  // If the immediate next song is removed/replaced mid-segment, plant a hinge at
  // the playhead (A→oldNext) and retarget toward the new next — same idea as nearby.
  // Deleting a later song (not immediate next) needs no bend; the polyline just rejoins.
  useEffect(() => {
    const state = playback;
    if (!state || drawingRef.current) {
      if (!state) {
        prevPlayingIdRef.current = null;
        prevNextIdRef.current = null;
      }
      return;
    }

    const playingId = state.songIds[state.index] ?? null;
    const nextId = state.songIds[state.index + 1] ?? null;
    const prevPlaying = prevPlayingIdRef.current;
    const prevNext = prevNextIdRef.current;
    const t = Math.min(1, Math.max(0, playbackProgressRef.current));

    if (
      playingId &&
      prevPlaying === playingId &&
      prevNext &&
      prevNext !== nextId &&
      t > 0.02 &&
      t < 0.98
    ) {
      const byId = new Map(
        dotsRef.current.map((dot) => [dot.song.id, dot] as const)
      );
      const from = byId.get(playingId);
      const oldAlong = byId.get(prevNext);
      if (from && oldAlong) {
        const now = performance.now();
        const existing = pathBendRef.current;
        let forkPos = {
          x: from.x + (oldAlong.x - from.x) * t,
          y: from.y + (oldAlong.y - from.y) * t,
          z: from.z + (oldAlong.z - from.z) * t,
        };

        if (
          existing &&
          existing.fromSongId === playingId &&
          existing.hinges.length > 0
        ) {
          const last = existing.hinges[existing.hinges.length - 1];
          const resolved = resolveBendHinges(existing, byId);
          const lastPt = resolved[resolved.length - 1];
          const dest = byId.get(existing.toSongId) ?? oldAlong;
          const denom = Math.max(1e-4, 1 - last.atProgress);
          const localT = Math.min(
            1,
            Math.max(0, (t - last.atProgress) / denom)
          );
          if (lastPt) {
            forkPos = {
              x: lastPt.x + (dest.x - lastPt.x) * localT,
              y: lastPt.y + (dest.y - lastPt.y) * localT,
              z: lastPt.z + (dest.z - lastPt.z) * localT,
            };
          }
          pathBendRef.current = {
            fromSongId: playingId,
            toSongId: nextId ?? playingId,
            hinges: [
              ...existing.hinges,
              {
                fromId: null,
                toId: existing.toSongId,
                fraction: localT,
                atProgress: t,
                bornAt: now,
              },
            ],
          };
        } else {
          pathBendRef.current = {
            fromSongId: playingId,
            toSongId: nextId ?? playingId,
            hinges: [
              {
                fromId: playingId,
                toId: prevNext,
                fraction: t,
                atProgress: t,
                bornAt: now,
              },
            ],
          };
        }

        forksRef.current.push({
          x: forkPos.x,
          y: forkPos.y,
          z: forkPos.z,
          oldNextId: prevNext,
          newNextId: nextId,
          bornAt: now,
        });
        needsDrawRef.current = true;
      }
    }

    prevPlayingIdRef.current = playingId;
    prevNextIdRef.current = nextId;
  }, [playback, queueSongIds]);

  const hidePlayButton = () => {
    const play = playBtnRef.current;
    play.visible = false;
    play.phase = "idle";
    play.radius = 0;
    play.target = 0;
  };

  const showPlayButtonAt = (anchorX: number, anchorY: number) => {
    const play = playBtnRef.current;
    play.visible = true;
    play.anchorX = anchorX;
    play.anchorY = anchorY;
    play.x = anchorX;
    play.y = anchorY - PLAY_BTN_RADIUS - 36;
    play.radius = 0;
    play.baseRadius = PLAY_BTN_RADIUS;
    play.target = PLAY_BTN_RADIUS;
    play.phase = "expand";
    play.pulseT = 0;
  };

  const hitPlayButton = (localX: number, localY: number) => {
    const play = playBtnRef.current;
    if (!play.visible || play.radius < 4 || playbackRef.current) {
      return false;
    }
    return Math.hypot(localX - play.x, localY - play.y) <= play.radius + 4;
  };

  const hitNearbyArrow = (localX: number, localY: number): string | null => {
    const hits = nearbyHitsRef.current;
    for (let i = hits.length - 1; i >= 0; i -= 1) {
      const hit = hits[i];
      if (Math.hypot(localX - hit.x, localY - hit.y) <= hit.radius) {
        return hit.songId;
      }
    }
    return null;
  };

  const hitFollowButton = (localX: number, localY: number) => {
    const btn = followBtnRef.current;
    if (!btn.visible || btn.radius < 4) {
      return false;
    }
    return Math.hypot(localX - btn.x, localY - btn.y) <= btn.radius + 10;
  };

  const hitClusterAt = (localX: number, localY: number) => {
    if (viewModeRef.current !== "2d") {
      return false;
    }
    const canvas = glCanvasRef.current;
    if (!canvas) {
      return false;
    }
    const rect = canvas.getBoundingClientRect();
    const world = worldFromScreen2d(
      localX,
      localY,
      rect.width,
      rect.height,
      view2dRef.current
    );
    return Boolean(
      hitTestDraggableCluster2d(world.x, world.y, clustersRef.current)
    );
  };

  const updateOverlayCursor = (localX: number, localY: number) => {
    const el = overlayRef.current;
    if (!el) {
      return;
    }
    if (shiftHeldRef.current || drawingRef.current) {
      el.style.cursor = "crosshair";
      return;
    }
    if (
      hitFollowButton(localX, localY) ||
      hitPlayButton(localX, localY) ||
      hitNearbyArrow(localX, localY) ||
      hitClusterAt(localX, localY)
    ) {
      el.style.cursor = "pointer";
      return;
    }
    el.style.cursor = "default";
  };

  useEffect(() => {
    const syncCursorFromKeys = () => {
      const cursor = cursorScreenRef.current;
      if (cursor) {
        updateOverlayCursor(cursor.x, cursor.y);
      } else if (overlayRef.current) {
        overlayRef.current.style.cursor = shiftHeldRef.current
          ? "crosshair"
          : "default";
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Shift") {
        shiftHeldRef.current = true;
        syncCursorFromKeys();
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Shift") {
        shiftHeldRef.current = false;
        if (drawingRef.current) {
          drawingRef.current = false;
          onDrawingChangeRef.current(false);
          brushRef.current.phase = "overshoot";
          brushRef.current.target = BRUSH_OVERSHOOT;
          needsDrawRef.current = true;
        }
        syncCursorFromKeys();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, []);

  const setDrawing = (next: boolean) => {
    drawingRef.current = next;
    if (!next) {
      drawPlaneDepthRef.current = null;
    }
    onDrawingChangeRef.current(next);
  };

  useEffect(() => {
    if (queueSongIds.length === 0) {
      hidePlayButton();
      needsDrawRef.current = true;
    }
  }, [queueSongIds.length]);

  useEffect(() => {
    const count = dots.length;
    countRef.current = count;
    if (count === 0) {
      positionsRef.current = null;
      needsDrawRef.current = true;
      return;
    }
    // Interleaved x,y,z,colorIndex
    const data = new Float32Array(count * 4);
    for (let i = 0; i < count; i += 1) {
      const dot = dots[i];
      const base = i * 4;
      data[base] = dot.x;
      data[base + 1] = dot.y;
      data[base + 2] = dot.z;
      data[base + 3] = dot.colorIndex;
    }
    positionsRef.current = data;
    const gl = glRef.current;
    const buffer = bufferRef.current;
    if (gl && buffer) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    }
    needsDrawRef.current = true;
  }, [dots]);

  useEffect(() => {
    needsDrawRef.current = true;
  }, [clusters, clusterLinkSegments]);

  useEffect(() => {
    hoverIdRef.current = hoveredId;
    needsDrawRef.current = true;
  }, [hoveredId]);

  useEffect(() => {
    const underlay = underlayRef.current;
    const glCanvas = glCanvasRef.current;
    const overlay = overlayRef.current;
    const wrap = wrapRef.current;
    if (!underlay || !glCanvas || !overlay || !wrap) {
      return;
    }

    const gl = glCanvas.getContext("webgl2", {
      alpha: true,
      antialias: false,
      depth: true,
      stencil: false,
      premultipliedAlpha: false,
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

    const u = (name: string) => gl.getUniformLocation(program, name);
    uniformsRef.current = {
      resolution: u("u_resolution"),
      pointSize: u("u_pointSize"),
      dpr: u("u_dpr"),
      mode: u("u_mode"),
      center2d: u("u_center2d"),
      scale2d: u("u_scale2d"),
      origin3d: u("u_origin3d"),
      yaw: u("u_yaw"),
      pitch: u("u_pitch"),
      scale3d: u("u_scale3d"),
      palette: u("u_palette"),
    };

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    // Transparent clear so underlay cluster fills show through under the dots.
    gl.clearColor(0, 0, 0, 0);

    const data = positionsRef.current;
    if (buffer && data) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    }

    const underlayCtx = underlay.getContext("2d");
    const overlayCtx = overlay.getContext("2d");

    const resize = () => {
      const cssW = wrap.clientWidth || window.innerWidth;
      const cssH = wrap.clientHeight || window.innerHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      for (const canvas of [underlay, glCanvas, overlay]) {
        canvas.width = Math.max(1, Math.floor(cssW * dpr));
        canvas.height = Math.max(1, Math.floor(cssH * dpr));
        canvas.style.width = `${cssW}px`;
        canvas.style.height = `${cssH}px`;
      }
      gl.viewport(0, 0, glCanvas.width, glCanvas.height);
      needsDrawRef.current = true;
    };

    const ensureOrigin3d = () => {
      // Always track the live cluster centroid so the 3D camera stays centered.
      const origin = clusterCentroid(clustersRef.current);
      const cache = origin3dCacheRef.current;
      cache.x = origin.x;
      cache.y = origin.y;
      cache.z = origin.z;
      return cache;
    };

    /** Match the WebGL point fade: more negative depth = nearer. */
    const depthFade = (depth: number) => {
      if (viewModeRef.current !== "3d") {
        return 1;
      }
      return Math.min(1, Math.max(0.18, 0.22 + 0.78 * (0.5 - depth / 980)));
    };

    const stepElasticCircle = (circle: {
      radius: number;
      target: number;
      phase: "idle" | "expand" | "overshoot" | "shrink";
    }) => {
      if (circle.phase === "idle") {
        return false;
      }
      circle.radius += (circle.target - circle.radius) * 0.22;
      if (circle.phase === "expand" && Math.abs(circle.target - circle.radius) < 0.35) {
        circle.radius = circle.target;
        // Stay visible at target size without perpetual redraws.
        return false;
      }
      if (circle.phase === "overshoot" && circle.radius >= circle.target - 1.2) {
        circle.phase = "shrink";
        circle.target = 0;
      } else if (circle.phase === "shrink" && circle.radius < 0.4) {
        circle.radius = 0;
        circle.phase = "idle";
        circle.target = 0;
        return false;
      }
      return true;
    };

    const stepBrush = () => {
      const brushActive = stepElasticCircle(brushRef.current);
      const play = playBtnRef.current;
      let playActive = false;
      if (play.visible) {
        playActive = stepElasticCircle(play);
        // Slow radius pulse once expanded.
        if (play.phase === "expand" && play.radius >= play.baseRadius - 0.5) {
          play.pulseT += 0.045;
          play.target =
            play.baseRadius * (1 + 0.08 * Math.sin(play.pulseT));
          play.radius += (play.target - play.radius) * 0.2;
          playActive = true;
        }
      }
      const follow = followBtnRef.current;
      const followActive = follow.visible ? stepElasticCircle(follow) : false;
      return brushActive || playActive || followActive;
    };

    const worldPlayhead = (): {
      x: number;
      y: number;
      z: number;
      from: SongDot | null;
      to: SongDot | null;
      song: SongDot | null;
    } | null => {
      const state = playbackRef.current;
      if (!state) {
        pathBendRef.current = null;
        return null;
      }
      const byId = new Map(
        dotsRef.current.map((dot) => [dot.song.id, dot] as const)
      );
      const from = byId.get(state.songIds[state.index]) ?? null;
      if (!from) {
        return null;
      }

      const t = playbackProgressRef.current;
      const bend = pathBendRef.current;
      // Bend only lasts for the song it was created on.
      if (bend && bend.fromSongId !== from.song.id) {
        pathBendRef.current = null;
      }
      const activeBend =
        pathBendRef.current &&
        pathBendRef.current.fromSongId === from.song.id &&
        pathBendRef.current.hinges.length > 0
          ? pathBendRef.current
          : null;

      if (activeBend) {
        const hingeWorlds = resolveBendHinges(activeBend, byId);
        const hingePt = hingeWorlds[hingeWorlds.length - 1];
        const hinge = activeBend.hinges[activeBend.hinges.length - 1];
        if (hingePt && hinge) {
          // No remaining next after a delete — hold at D for the rest of the song.
          if (activeBend.toSongId === activeBend.fromSongId) {
            return {
              x: hingePt.x,
              y: hingePt.y,
              z: hingePt.z,
              from,
              to: from,
              song: from,
            };
          }
          const to =
            byId.get(activeBend.toSongId) ??
            byId.get(state.songIds[state.index + 1]) ??
            from;
          const denom = Math.max(1e-4, 1 - hinge.atProgress);
          const localT = Math.min(
            1,
            Math.max(0, (t - hinge.atProgress) / denom)
          );
          return {
            x: hingePt.x + (to.x - hingePt.x) * localT,
            y: hingePt.y + (to.y - hingePt.y) * localT,
            z: hingePt.z + (to.z - hingePt.z) * localT,
            from,
            to,
            song: from,
          };
        }
      }

      const to = byId.get(state.songIds[state.index + 1]) ?? from;
      if (!to || to === from) {
        return { x: from.x, y: from.y, z: from.z, from, to: from, song: from };
      }
      return {
        x: from.x + (to.x - from.x) * t,
        y: from.y + (to.y - from.y) * t,
        z: from.z + (to.z - from.z) * t,
        from,
        to,
        song: from,
      };
    };

    const applyAutoFollow = () => {
      const state = playbackRef.current;
      const head = worldPlayhead();
      const following = Boolean(state?.autoFollow && head);

      // Entering auto-follow (play / resume) → ease zoom in once, then leave zoom alone.
      if (following && !wasAutoFollowRef.current) {
        followZoomRef.current = {
          settling: true,
          target2d: PLAYBACK_ZOOM_2D,
          target3d: 1.35,
        };
      }
      if (!following) {
        followZoomRef.current = null;
      }
      wasAutoFollowRef.current = following;

      if (!following || !head) {
        return;
      }

      // Soft follow on position only — damps cluster jitter without fighting user zoom.
      const ease = 0.055;
      if (viewModeRef.current === "2d") {
        const v = view2dRef.current;
        v.cx += (head.x - v.cx) * ease;
        v.cy += (head.y - v.cy) * ease;
        const zoom = followZoomRef.current;
        if (zoom?.settling) {
          v.scale += (zoom.target2d - v.scale) * 0.06;
          if (Math.abs(v.scale - zoom.target2d) < 1.5) {
            zoom.settling = false;
          }
        }
      } else {
        const cache = origin3dCacheRef.current;
        cache.x += (head.x - cache.x) * ease;
        cache.y += (head.y - cache.y) * ease;
        cache.z += (head.z - cache.z) * ease;
        const zoom = followZoomRef.current;
        if (zoom?.settling) {
          const v = view3dRef.current;
          v.scale += (zoom.target3d - v.scale) * 0.06;
          if (Math.abs(v.scale - zoom.target3d) < 0.02) {
            zoom.settling = false;
          }
        }
      }
    };

    const attractOffset = (
      px: number,
      py: number,
      cursorX: number,
      cursorY: number
    ) => {
      const dx = cursorX - px;
      const dy = cursorY - py;
      const dist = Math.hypot(dx, dy);
      if (dist < 1e-4) {
        return { x: 0, y: 0, dist: 0 };
      }
      const pull = sech(dist / 16) * 18;
      return { x: (dx / dist) * pull, y: (dy / dist) * pull, dist };
    };

    const collectNearCursor = (
      project: (p: { x: number; y: number; z: number }) => {
        px: number;
        py: number;
        depth: number;
      },
      cursorX: number,
      cursorY: number,
      radius: number,
      cssW: number,
      cssH: number
    ) => {
      if (radius < 2) {
        return;
      }
      let changed = false;
      const next = queueIdsRef.current.slice();
      const seen = new Set(next);
      const mode = viewModeRef.current;

      if (mode === "3d") {
        // Lock a camera-parallel plane through the first song, then pick with a
        // world-space sphere around the brush on that plane — cuts depth scatter.
        const v3 = view3dRef.current;
        const origin = origin3dCacheRef.current;
        const opts = {
          yaw: v3.yaw,
          pitch: v3.pitch,
          scale: v3.scale,
          originX: origin.x,
          originY: origin.y,
          originZ: origin.z,
          width: cssW,
          height: cssH,
        };

        if (next.length === 0) {
          const r2 = radius * radius;
          let best: (typeof dotsRef.current)[number] | null = null;
          let bestD = r2;
          for (const dot of dotsRef.current) {
            const sp = project(dot);
            const d2 =
              (sp.px - cursorX) * (sp.px - cursorX) +
              (sp.py - cursorY) * (sp.py - cursorY);
            if (d2 <= bestD) {
              bestD = d2;
              best = dot;
            }
          }
          if (best) {
            next.push(best.song.id);
            drawPlaneDepthRef.current = project(best).depth;
            changed = true;
          }
        } else {
          if (drawPlaneDepthRef.current == null) {
            const first = dotsRef.current.find(
              (dot) => dot.song.id === next[0]
            );
            if (first) {
              drawPlaneDepthRef.current = project(first).depth;
            }
          }
          const planeDepth = drawPlaneDepthRef.current;
          if (planeDepth != null && v3.scale > 1e-6) {
            const center = unprojectWorld3d(
              cursorX,
              cursorY,
              planeDepth,
              opts
            );
            const worldR = radius / v3.scale;
            const worldR2 = worldR * worldR;
            for (const dot of dotsRef.current) {
              if (seen.has(dot.song.id)) {
                continue;
              }
              const d2 =
                (dot.x - center.x) * (dot.x - center.x) +
                (dot.y - center.y) * (dot.y - center.y) +
                (dot.z - center.z) * (dot.z - center.z);
              if (d2 <= worldR2) {
                next.push(dot.song.id);
                seen.add(dot.song.id);
                changed = true;
              }
            }
          }
        }
      } else {
        const r2 = radius * radius;
        for (const dot of dotsRef.current) {
          if (seen.has(dot.song.id)) {
            continue;
          }
          const sp = project(dot);
          const d2 =
            (sp.px - cursorX) * (sp.px - cursorX) +
            (sp.py - cursorY) * (sp.py - cursorY);
          if (d2 <= r2) {
            next.push(dot.song.id);
            seen.add(dot.song.id);
            changed = true;
          }
        }
      }

      if (changed) {
        queueIdsRef.current = next;
        onQueueChangeRef.current(next);
      }
    };

    const drawClusterLayers = (cssW: number, cssH: number, dpr: number) => {
      if (!underlayCtx || !overlayCtx) {
        return;
      }
      underlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      underlayCtx.clearRect(0, 0, cssW, cssH);
      overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      overlayCtx.clearRect(0, 0, cssW, cssH);

      const mode = viewModeRef.current;
      const lines = lineModeRef.current;
      const clusters = clustersRef.current;
      const halfMin = Math.min(cssW, cssH) * 0.5;
      const v2 = view2dRef.current;
      const v3 = view3dRef.current;
      // While auto-following in 3D, keep the nudged origin — don't snap back to centroid.
      if (mode === "3d" && !playbackRef.current?.autoFollow) {
        ensureOrigin3d();
      }
      applyAutoFollow();
      const origin = mode === "3d" ? origin3dCacheRef.current : null;
      const cursor = cursorScreenRef.current;
      const drawing = drawingRef.current;
      const attracting =
        Boolean(cursor) &&
        (drawing || brushRef.current.phase !== "idle");
      const lineDim = drawing || brushRef.current.phase !== "idle" ? 0.5 : 1;
      const playbackState = playbackRef.current;
      const playbackT = playbackProgressRef.current;
      const queueActive = queueIdsRef.current.length > 0;
      // World-space dot size so zoom scales dots with clusters (not fixed screen px).
      const worldDotR = 2.8;
      const dotR = Math.max(
        1.15,
        Math.min(
          7,
          mode === "2d"
            ? (worldDotR * halfMin) / v2.scale
            : worldDotR * v3.scale
        )
      );

      const project = (p: { x: number; y: number; z: number }) => {
        if (mode === "2d") {
          const s = screenFromWorld2d(p.x, p.y, cssW, cssH, v2);
          return { px: s.x, py: s.y, depth: 0 };
        }
        return projectWorld3d(p, {
          yaw: v3.yaw,
          pitch: v3.pitch,
          scale: v3.scale,
          originX: origin!.x,
          originY: origin!.y,
          originZ: origin!.z,
          width: cssW,
          height: cssH,
        });
      };

      const projectAttracted = (p: { x: number; y: number; z: number }) => {
        const raw = project(p);
        if (!attracting || !cursor) {
          return raw;
        }
        const off = attractOffset(raw.px, raw.py, cursor.x, cursor.y);
        return { px: raw.px + off.x, py: raw.py + off.y, depth: raw.depth };
      };

      const radiusPx = (radius: number) =>
        mode === "2d"
          ? (radius * halfMin) / v2.scale
          : Math.max(4, radius * v3.scale);

      if (drawing && cursor) {
        collectNearCursor(
          project,
          cursor.x,
          cursor.y,
          brushRef.current.radius,
          cssW,
          cssH
        );
      }

      // Single-membership songs paint with their cluster; multi-membership
      // songs sit at the average of their clusters and paint in a later pass.
      const dotsByCluster = new Map<string, typeof dotsRef.current>();
      const multiMembershipDots: typeof dotsRef.current = [];
      for (const dot of dotsRef.current) {
        if (dot.clusterIds.length > 1) {
          multiMembershipDots.push(dot);
          continue;
        }
        const primary = dot.clusterIds[0];
        if (!primary) {
          continue;
        }
        const list = dotsByCluster.get(primary);
        if (list) {
          list.push(dot);
        } else {
          dotsByCluster.set(primary, [dot]);
        }
      }

      type ProjCluster = {
        cluster: (typeof clusters)[number];
        px: number;
        py: number;
        depth: number;
        /** Painter depth — metas use the back of the sphere (concave shell). */
        sortDepth: number;
        rPx: number;
        fade: number;
      };
      const projected: ProjCluster[] = [];
      for (let i = 0; i < clusters.length; i += 1) {
        const cluster = clusters[i];
        const p = projectAttracted(cluster);
        const rPx = radiusPx(cluster.radius);
        if (
          p.px < -rPx - 4 ||
          p.px > cssW + rPx + 4 ||
          p.py < -rPx - 4 ||
          p.py > cssH + rPx + 4
        ) {
          continue;
        }
        const isMeta = cluster.kind === "meta";
        // Flat disc at the center would fight nested genres. Treat metas as the
        // far hemisphere wall (+cam.z is farther) so they stay behind contents.
        const sortDepth =
          isMeta && mode === "3d" ? p.depth + cluster.radius : p.depth;
        projected.push({
          cluster,
          px: p.px,
          py: p.py,
          depth: p.depth,
          sortDepth,
          rPx,
          fade: depthFade(p.depth),
        });
      }
      if (projected.length > 1) {
        projected.sort((a, b) => {
          if (mode === "3d") {
            return b.sortDepth - a.sortDepth;
          }
          // 2D: paint meta shells before nested leaves.
          const aMeta = a.cluster.kind === "meta" ? 0 : 1;
          const bMeta = b.cluster.kind === "meta" ? 0 : 1;
          return aMeta - bMeta;
        });
      }

      // Lines sit under every cluster stack.
      if (lines === "on") {
        for (const seg of clusterLinkSegmentsRef.current) {
          const a = projectAttracted({ x: seg.x1, y: seg.y1, z: seg.z1 });
          const b = projectAttracted({ x: seg.x2, y: seg.y2, z: seg.z2 });
          if (
            (a.px < -2 && b.px < -2) ||
            (a.px > cssW + 2 && b.px > cssW + 2) ||
            (a.py < -2 && b.py < -2) ||
            (a.py > cssH + 2 && b.py > cssH + 2)
          ) {
            continue;
          }
          // 50% dim globally; half again in draw mode; further fade by depth in 3D.
          const base = (0.22 + seg.weight * 0.78) * 0.5 * lineDim;
          const alpha = base * depthFade((a.depth + b.depth) * 0.5);
          underlayCtx.beginPath();
          underlayCtx.strokeStyle = `rgba(255,255,255,${alpha.toFixed(3)})`;
          underlayCtx.lineWidth = 1 + seg.weight * 1.25;
          underlayCtx.moveTo(a.px, a.py);
          underlayCtx.lineTo(b.px, b.py);
          underlayCtx.stroke();
        }
      }

      // Per cluster, back → front: background, stroke, nodes, label.
      // Drawn on the overlay so nearer stacks fully occlude farther strokes.
      const labelBudget = projected.length > 160 ? 48 : projected.length;
      let labelsDrawn = 0;
      const labelZoomOk =
        mode === "2d" ? v2.scale < 700 : v3.scale > 0.35;
      const drawnDotIds = new Set<string>();

      overlayCtx.textAlign = "center";
      overlayCtx.textBaseline = "bottom";
      overlayCtx.font =
        "500 10px Helvetica Neue, Helvetica, Arial, sans-serif";

      for (let i = 0; i < projected.length; i += 1) {
        const item = projected[i];
        const isMeta = item.cluster.kind === "meta";
        const strokeA = (isMeta ? 0.45 : 0.9) * item.fade;

        // 1. Opaque black fill — occludes underlay lines (incl. meta rings).
        overlayCtx.beginPath();
        overlayCtx.arc(item.px, item.py, item.rPx, 0, Math.PI * 2);
        overlayCtx.fillStyle = "#000000";
        overlayCtx.fill();

        // 2. Stroke (fades with camera distance)
        overlayCtx.beginPath();
        overlayCtx.arc(item.px, item.py, item.rPx, 0, Math.PI * 2);
        overlayCtx.strokeStyle = `rgba(255,255,255,${strokeA.toFixed(3)})`;
        overlayCtx.lineWidth = isMeta ? 2.1 : 1.15;
        overlayCtx.stroke();

        if (mode === "2d" && !isMeta) {
          overlayCtx.beginPath();
          overlayCtx.arc(item.px, item.py, 4.5, 0, Math.PI * 2);
          overlayCtx.strokeStyle = `rgba(255,255,255,${(0.7 * item.fade).toFixed(3)})`;
          overlayCtx.lineWidth = 1;
          overlayCtx.stroke();
        }

        // 3. Nodes belonging to this cluster
        const members = dotsByCluster.get(item.cluster.id);
        if (members) {
          for (let d = 0; d < members.length; d += 1) {
            const dot = members[d];
            drawnDotIds.add(dot.song.id);
            const sp = projectAttracted(dot);
            const fade = depthFade(sp.depth);
            let [r, g, b] = MUSIC_CUE_2_PALETTE_RGB[dot.colorIndex] ?? [
              255, 255, 255,
            ];
            if (queueActive) {
              [r, g, b] = muteSongRgb(r, g, b);
            }
            overlayCtx.beginPath();
            overlayCtx.arc(sp.px, sp.py, dotR, 0, Math.PI * 2);
            overlayCtx.fillStyle = `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${fade.toFixed(3)})`;
            overlayCtx.fill();
          }
        }

        // 4. Label (always try to name meta rings)
        if (
          (isMeta || labelZoomOk) &&
          item.rPx > 16 &&
          (isMeta || labelsDrawn < labelBudget)
        ) {
          if (!isMeta) {
            labelsDrawn += 1;
          }
          const label =
            item.cluster.label.length > 28
              ? `${item.cluster.label.slice(0, 27)}…`
              : item.cluster.label;
          overlayCtx.fillStyle = `rgba(255,255,255,${(
            (isMeta ? 0.55 : 0.72) * item.fade
          ).toFixed(3)})`;
          overlayCtx.font = isMeta
            ? "600 11px Helvetica Neue, Helvetica, Arial, sans-serif"
            : "500 10px Helvetica Neue, Helvetica, Arial, sans-serif";
          overlayCtx.fillText(label, item.px, item.py - item.rPx - 4);
          overlayCtx.font =
            "500 10px Helvetica Neue, Helvetica, Arial, sans-serif";
        }
      }

      // Multi-membership songs: average of their leaf clusters (not owned by one).
      if (multiMembershipDots.length > 0) {
        const multiProjected = multiMembershipDots.map((dot) => {
          const sp = projectAttracted(dot);
          return { dot, ...sp };
        });
        if (mode === "3d" && multiProjected.length > 1) {
          multiProjected.sort((a, b) => b.depth - a.depth);
        }
        for (let d = 0; d < multiProjected.length; d += 1) {
          const item = multiProjected[d];
          if (
            item.px < -4 ||
            item.px > cssW + 4 ||
            item.py < -4 ||
            item.py > cssH + 4
          ) {
            continue;
          }
          drawnDotIds.add(item.dot.song.id);
          const fade = depthFade(item.depth);
          let [r, g, b] = MUSIC_CUE_2_PALETTE_RGB[item.dot.colorIndex] ?? [
            255, 255, 255,
          ];
          if (queueActive) {
            [r, g, b] = muteSongRgb(r, g, b);
          }
          overlayCtx.beginPath();
          overlayCtx.arc(item.px, item.py, dotR, 0, Math.PI * 2);
          overlayCtx.fillStyle = `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${fade.toFixed(3)})`;
          overlayCtx.fill();
        }
      }

      // Songs with no cluster (or whose only cluster is off-screen) still need a mark.
      for (const dot of dotsRef.current) {
        if (drawnDotIds.has(dot.song.id)) {
          continue;
        }
        const sp = projectAttracted(dot);
        if (
          sp.px < -4 ||
          sp.px > cssW + 4 ||
          sp.py < -4 ||
          sp.py > cssH + 4
        ) {
          continue;
        }
        const fade = depthFade(sp.depth);
        let [r, g, b] = MUSIC_CUE_2_PALETTE_RGB[dot.colorIndex] ?? [
          255, 255, 255,
        ];
        if (queueActive) {
          [r, g, b] = muteSongRgb(r, g, b);
        }
        overlayCtx.beginPath();
        overlayCtx.arc(sp.px, sp.py, dotR, 0, Math.PI * 2);
        overlayCtx.fillStyle = `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${fade.toFixed(3)})`;
        overlayCtx.fill();
      }

      // Live queue polyline — segmented path through collected songs.
      const queueIds = queueIdsRef.current;
      const bySong =
        queueIds.length > 0
          ? new Map(dotsRef.current.map((dot) => [dot.song.id, dot] as const))
          : null;
      const queuePts: Array<{ px: number; py: number } | null> = [];
      if (bySong) {
        for (const id of queueIds) {
          const dot = bySong.get(id);
          queuePts.push(dot ? projectAttracted(dot) : null);
        }
      }

      const strokeQueueGrad = (
        x0: number,
        y0: number,
        x1: number,
        y1: number,
        width: number,
        alpha: number
      ) => {
        const grad = overlayCtx.createLinearGradient(x0, y0, x1, y1);
        grad.addColorStop(0, `rgba(255, 60, 120, ${alpha.toFixed(3)})`);
        grad.addColorStop(0.55, `rgba(120, 180, 255, ${alpha.toFixed(3)})`);
        grad.addColorStop(1, `rgba(255, 230, 120, ${alpha.toFixed(3)})`);
        overlayCtx.beginPath();
        overlayCtx.strokeStyle = grad;
        overlayCtx.lineWidth = width;
        overlayCtx.lineCap = "round";
        overlayCtx.lineJoin = "round";
        overlayCtx.moveTo(x0, y0);
        overlayCtx.lineTo(x1, y1);
        overlayCtx.stroke();
      };

      if (queuePts.length > 0) {
        if (playbackState) {
          const idx = playbackState.index;
          const t = Math.min(1, Math.max(0, playbackT));
          const headA = queuePts[idx] ?? null;
          const headB = queuePts[Math.min(idx + 1, queuePts.length - 1)] ?? headA;
          const playingId = playbackState.songIds[idx] ?? null;
          const bend =
            pathBendRef.current &&
            playingId &&
            pathBendRef.current.fromSongId === playingId &&
            pathBendRef.current.hinges.length > 0
              ? pathBendRef.current
              : null;

          let hx = headA?.px ?? 0;
          let hy = headA?.py ?? 0;
          let activeFromX = headA?.px ?? 0;
          let activeFromY = headA?.py ?? 0;

          if (bend && headA) {
            const byWorld = new Map(
              dotsRef.current.map((dot) => [dot.song.id, dot] as const)
            );
            const hingeWorlds = resolveBendHinges(bend, byWorld);
            const hingePts = hingeWorlds.map((h) => projectAttracted(h));
            const last = hingePts[hingePts.length - 1];
            const holdAtHinge = bend.toSongId === bend.fromSongId;
            const cIndex = holdAtHinge
              ? -1
              : playbackState.songIds.indexOf(bend.toSongId);
            const dest = holdAtHinge
              ? last
              : (cIndex >= 0 ? queuePts[cIndex] : null) || headB;
            const afterC =
              !holdAtHinge && cIndex >= 0
                ? queuePts[cIndex + 1] ?? null
                : null;
            const hinge = bend.hinges[bend.hinges.length - 1];
            const denom = Math.max(1e-4, 1 - hinge.atProgress);
            const localT = holdAtHinge
              ? 1
              : Math.min(1, Math.max(0, (t - hinge.atProgress) / denom));
            const fadeIn = smoothstep01(
              (performance.now() - hinge.bornAt) / BEND_FADE_IN_MS
            );
            if (dest && last) {
              hx = last.px + (dest.px - last.px) * localT;
              hy = last.py + (dest.py - last.py) * localT;
              activeFromX = last.px;
              activeFromY = last.py;
            }

            // Completed: prior songs, then A → each hinge.
            for (let i = 0; i < idx; i += 1) {
              const a = queuePts[i];
              const b = queuePts[i + 1];
              if (!a || !b) {
                continue;
              }
              strokeQueueGrad(a.px, a.py, b.px, b.py, 2.9, 0.88);
            }
            let prev = headA;
            for (const hp of hingePts) {
              strokeQueueGrad(prev.px, prev.py, hp.px, hp.py, 2.9, 0.88);
              prev = hp;
            }

            // New detour fades in: full D→C, then C→B (original next).
            if (last && dest) {
              strokeQueueGrad(
                last.px,
                last.py,
                dest.px,
                dest.py,
                2.2,
                0.4 * fadeIn
              );
            }
            if (dest && afterC) {
              strokeQueueGrad(
                dest.px,
                dest.py,
                afterC.px,
                afterC.py,
                2.2,
                0.38 * fadeIn
              );
            }

            // Unplayed remainder after the C→B bridge (or after C if no B).
            overlayCtx.beginPath();
            overlayCtx.strokeStyle = "rgba(255,255,255,0.45)";
            overlayCtx.lineWidth = 1.5;
            overlayCtx.lineJoin = "round";
            overlayCtx.lineCap = "round";
            let remStarted = false;
            // Playhead → C (unplayed part of D→C).
            if (dest && (hx !== dest.px || hy !== dest.py)) {
              overlayCtx.moveTo(hx, hy);
              overlayCtx.lineTo(dest.px, dest.py);
              remStarted = true;
            }
            const remStartIdx = afterC
              ? cIndex + 2
              : cIndex >= 0
                ? cIndex + 1
                : idx + 1;
            for (let i = remStartIdx; i < queuePts.length; i += 1) {
              const p = queuePts[i];
              if (!p) {
                continue;
              }
              if (!remStarted) {
                overlayCtx.moveTo(
                  afterC?.px ?? dest?.px ?? hx,
                  afterC?.py ?? dest?.py ?? hy
                );
                remStarted = true;
              }
              overlayCtx.lineTo(p.px, p.py);
            }
            if (remStarted) {
              overlayCtx.stroke();
            }

            // Active playhead along D→C — pulsed, faded in with the detour.
            if (last && dest) {
              const pulse =
                0.78 + 0.22 * Math.sin(performance.now() / 380);
              strokeQueueGrad(
                activeFromX,
                activeFromY,
                hx,
                hy,
                2.6 + 1.4 * pulse,
                (0.75 + 0.25 * pulse) * fadeIn
              );
            }
          } else {
            hx =
              headA && headB
                ? headA.px + (headB.px - headA.px) * t
                : headA?.px ?? 0;
            hy =
              headA && headB
                ? headA.py + (headB.py - headA.py) * t
                : headA?.py ?? 0;
            activeFromX = headA?.px ?? 0;
            activeFromY = headA?.py ?? 0;

            for (let i = 0; i < idx; i += 1) {
              const a = queuePts[i];
              const b = queuePts[i + 1];
              if (!a || !b) {
                continue;
              }
              strokeQueueGrad(a.px, a.py, b.px, b.py, 2.9, 0.88);
            }

            // Unplayed remainder stays white (from playhead → end).
            overlayCtx.beginPath();
            overlayCtx.strokeStyle = "rgba(255,255,255,0.45)";
            overlayCtx.lineWidth = 1.5;
            overlayCtx.lineJoin = "round";
            overlayCtx.lineCap = "round";
            let remStarted = false;
            if (headA && idx < queuePts.length - 1) {
              overlayCtx.moveTo(hx, hy);
              remStarted = true;
              for (let i = idx + 1; i < queuePts.length; i += 1) {
                const p = queuePts[i];
                if (!p) {
                  continue;
                }
                overlayCtx.lineTo(p.px, p.py);
              }
            }
            if (remStarted) {
              overlayCtx.stroke();
            }

            // Active playhead segment — gently pulsed.
            if (headA && idx < queuePts.length - 1) {
              const pulse =
                0.78 + 0.22 * Math.sin(performance.now() / 380);
              strokeQueueGrad(
                activeFromX,
                activeFromY,
                hx,
                hy,
                2.6 + 1.4 * pulse,
                0.75 + 0.25 * pulse
              );
            }
          }
        } else {
          overlayCtx.beginPath();
          overlayCtx.strokeStyle = "rgba(255,255,255,0.85)";
          overlayCtx.lineWidth = 1.5;
          overlayCtx.lineJoin = "round";
          overlayCtx.lineCap = "round";
          let started = false;
          for (const sp of queuePts) {
            if (!sp) {
              continue;
            }
            if (!started) {
              overlayCtx.moveTo(sp.px, sp.py);
              started = true;
            } else {
              overlayCtx.lineTo(sp.px, sp.py);
            }
          }
          if (started) {
            overlayCtx.stroke();
          }
        }

        for (let qi = 0; qi < queuePts.length; qi += 1) {
          const sp = queuePts[qi];
          if (!sp) {
            continue;
          }
          const played =
            Boolean(playbackState) && qi <= (playbackState?.index ?? -1);
          overlayCtx.beginPath();
          overlayCtx.arc(sp.px, sp.py, Math.max(dotR + 1.2, 3.2), 0, Math.PI * 2);
          overlayCtx.strokeStyle = played
            ? "rgba(255, 180, 200, 0.95)"
            : "rgba(255,255,255,0.95)";
          overlayCtx.lineWidth = 1.25;
          overlayCtx.stroke();
        }
      }

      // Draw-mode brush circle around the cursor.
      if (cursor && brushRef.current.radius > 0.5) {
        overlayCtx.beginPath();
        overlayCtx.arc(
          cursor.x,
          cursor.y,
          brushRef.current.radius,
          0,
          Math.PI * 2
        );
        overlayCtx.strokeStyle = "rgba(255,255,255,0.55)";
        overlayCtx.lineWidth = 1.25;
        overlayCtx.stroke();
        overlayCtx.beginPath();
        overlayCtx.arc(cursor.x, cursor.y, 2.5, 0, Math.PI * 2);
        overlayCtx.fillStyle = "rgba(255,255,255,0.7)";
        overlayCtx.fill();
      }

      // Playhead marker + now-playing label.
      const head = worldPlayhead();
      if (playbackState && head?.from && head.to) {
        const headScreen = projectAttracted(head);
        const hx = headScreen.px;
        const hy = headScreen.py;
        const pulse =
          0.78 + 0.22 * Math.sin(performance.now() / 380);

        overlayCtx.beginPath();
        overlayCtx.arc(hx, hy, 3.6 + 1.6 * pulse, 0, Math.PI * 2);
        overlayCtx.fillStyle = `rgba(255,255,255,${(0.82 + 0.18 * pulse).toFixed(3)})`;
        overlayCtx.fill();

        const labelSong = head.song?.song;
        if (labelSong) {
          overlayCtx.font =
            "600 12px Helvetica Neue, Helvetica, Arial, sans-serif";
          overlayCtx.textAlign = "center";
          overlayCtx.textBaseline = "bottom";
          overlayCtx.fillStyle = "rgba(255,255,255,0.92)";
          overlayCtx.fillText(labelSong.title || "Untitled", hx, hy - 18);
          overlayCtx.font =
            "500 10px Helvetica Neue, Helvetica, Arial, sans-serif";
          overlayCtx.fillStyle = "rgba(255,255,255,0.62)";
          overlayCtx.fillText(
            labelSong.artist || "Unknown artist",
            hx,
            hy - 5
          );
        }

        // Auto-follow chip when the user has panned away.
        if (!playbackState.autoFollow) {
          const follow = followBtnRef.current;
          if (!follow.visible) {
            follow.visible = true;
            follow.radius = 0;
            follow.target = 22;
            follow.phase = "expand";
          }
          follow.anchorX = hx;
          follow.anchorY = hy;
          follow.x = hx;
          follow.y = hy - 48;
          if (follow.radius > 0.5) {
            const r = follow.radius;
            const cx = follow.x;
            const cy = follow.y;
            const tailW = Math.max(6, r * 0.35);
            overlayCtx.beginPath();
            overlayCtx.moveTo(cx - tailW, cy + r * 0.7);
            overlayCtx.lineTo(hx, hy - 4);
            overlayCtx.lineTo(cx + tailW, cy + r * 0.7);
            overlayCtx.closePath();
            overlayCtx.fillStyle = "rgba(0,0,0,0.88)";
            overlayCtx.fill();
            overlayCtx.strokeStyle = "rgba(255,255,255,0.9)";
            overlayCtx.lineWidth = 1.1;
            overlayCtx.stroke();

            overlayCtx.beginPath();
            overlayCtx.arc(cx, cy, r, 0, Math.PI * 2);
            overlayCtx.fillStyle = "rgba(0,0,0,0.92)";
            overlayCtx.fill();
            overlayCtx.strokeStyle = "rgba(255,255,255,0.95)";
            overlayCtx.lineWidth = 1.25;
            overlayCtx.stroke();

            overlayCtx.font =
              "600 7px Helvetica Neue, Helvetica, Arial, sans-serif";
            overlayCtx.textAlign = "center";
            overlayCtx.textBaseline = "middle";
            overlayCtx.fillStyle = "rgba(255,255,255,0.92)";
            overlayCtx.fillText("AUTO", cx, cy - 3.5);
            overlayCtx.fillText("FOLLOW", cx, cy + 4.5);
          }
        } else {
          followBtnRef.current.visible = false;
          followBtnRef.current.radius = 0;
          followBtnRef.current.phase = "idle";
        }
      }

      // Queue fork ripples (insert-next detours).
      {
        const now = performance.now();
        const byId = new Map(
          dotsRef.current.map((dot) => [dot.song.id, dot] as const)
        );
        forksRef.current = forksRef.current.filter(
          (fork) => now - fork.bornAt < FORK_VISUAL_MS
        );
        for (const fork of forksRef.current) {
          const age = (now - fork.bornAt) / FORK_VISUAL_MS;
          const fade = 1 - age;
          const fp = projectAttracted(fork);
          const rippleR = 6 + age * 42;
          overlayCtx.beginPath();
          overlayCtx.arc(fp.px, fp.py, rippleR, 0, Math.PI * 2);
          overlayCtx.strokeStyle = `rgba(120, 200, 255,${(0.55 * fade).toFixed(3)})`;
          overlayCtx.lineWidth = 1.6;
          overlayCtx.stroke();
          overlayCtx.beginPath();
          overlayCtx.arc(fp.px, fp.py, rippleR * 0.55, 0, Math.PI * 2);
          overlayCtx.strokeStyle = `rgba(255, 255, 255,${(0.35 * fade).toFixed(3)})`;
          overlayCtx.lineWidth = 1.1;
          overlayCtx.stroke();

          const newDot = byId.get(fork.newNextId);
          if (newDot) {
            const np = projectAttracted(newDot);
            strokeQueueGrad(
              fp.px,
              fp.py,
              np.px,
              np.py,
              2.4,
              0.7 * fade
            );
          }
          const oldDot = fork.oldNextId
            ? byId.get(fork.oldNextId)
            : null;
          if (oldDot) {
            const op = projectAttracted(oldDot);
            overlayCtx.beginPath();
            overlayCtx.setLineDash([5, 6]);
            overlayCtx.strokeStyle = `rgba(255,255,255,${(0.28 * fade).toFixed(3)})`;
            overlayCtx.lineWidth = 1.2;
            overlayCtx.moveTo(fp.px, fp.py);
            overlayCtx.lineTo(op.px, op.py);
            overlayCtx.stroke();
            overlayCtx.setLineDash([]);
          }
        }
      }

      // Nearby-song edge arrows during playback.
      nearbyHitsRef.current = [];
      if (
        nearbyEnabledRef.current &&
        playbackState &&
        !drawing
      ) {
        const head = worldPlayhead();
        const queuedIds = new Set(queueIdsRef.current);
        const origin = head ?? {
          x: WORLD_CENTER,
          y: WORLD_CENTER,
          z: 0,
        };
        const ranked = dotsRef.current
          .filter((dot) => !queuedIds.has(dot.song.id))
          .map((dot) => ({
            dot,
            dist: Math.hypot(
              dot.x - origin.x,
              dot.y - origin.y,
              dot.z - origin.z
            ),
          }))
          .sort((a, b) => a.dist - b.dist)
          .slice(0, NEARBY_COUNT);

        const ox = head
          ? projectAttracted(head).px
          : cssW * 0.5;
        const oy = head
          ? projectAttracted(head).py
          : cssH * 0.5;
        const edgeBounds = nearbyEdgeBounds(
          glCanvasRef.current ?? overlayCtx.canvas,
          cssW,
          cssH,
          NEARBY_EDGE_PAD
        );

        for (const { dot } of ranked) {
          const sp = projectAttracted(dot);
          const inView =
            sp.px >= edgeBounds.left &&
            sp.px <= edgeBounds.right &&
            sp.py >= edgeBounds.top &&
            sp.py <= edgeBounds.bottom;

          let tipX: number;
          let tipY: number;
          let ang: number;
          let lx: number;
          let ly: number;

          if (inView) {
            // Pin to the song node once it's on-screen.
            tipX = sp.px;
            tipY = sp.py;
            ang = Math.atan2(sp.py - oy, sp.px - ox);
            if (!Number.isFinite(ang)) {
              ang = -Math.PI / 2;
            }
            lx = tipX;
            ly = tipY - 18;
          } else {
            const edge = rayToViewportEdge(
              ox,
              oy,
              sp.px,
              sp.py,
              edgeBounds
            );
            if (!edge) {
              continue;
            }
            tipX = edge.x;
            tipY = edge.y;
            ang = edge.angle;
            // Label sits just inside the edge, back along the ray.
            lx = tipX - Math.cos(ang) * 22;
            ly = tipY - Math.sin(ang) * 22;
          }

          const label =
            (dot.song.title || "Untitled").length > 22
              ? `${(dot.song.title || "Untitled").slice(0, 21)}…`
              : dot.song.title || "Untitled";
          const backX = tipX - Math.cos(ang) * 14;
          const backY = tipY - Math.sin(ang) * 14;
          const leftX = backX + Math.cos(ang + Math.PI / 2) * 7;
          const leftY = backY + Math.sin(ang + Math.PI / 2) * 7;
          const rightX = backX + Math.cos(ang - Math.PI / 2) * 7;
          const rightY = backY + Math.sin(ang - Math.PI / 2) * 7;

          overlayCtx.beginPath();
          overlayCtx.moveTo(tipX, tipY);
          overlayCtx.lineTo(leftX, leftY);
          overlayCtx.lineTo(rightX, rightY);
          overlayCtx.closePath();
          overlayCtx.fillStyle = "rgba(0,0,0,0.88)";
          overlayCtx.fill();
          overlayCtx.strokeStyle = "rgba(255,255,255,0.92)";
          overlayCtx.lineWidth = 1.1;
          overlayCtx.stroke();

          overlayCtx.font =
            "600 10px Helvetica Neue, Helvetica, Arial, sans-serif";
          overlayCtx.textAlign = "center";
          overlayCtx.textBaseline = "middle";
          overlayCtx.fillStyle = "rgba(0,0,0,0.72)";
          const metrics = overlayCtx.measureText(label);
          const tw = metrics.width + 10;
          const th = 16;
          overlayCtx.fillRect(lx - tw / 2, ly - th / 2, tw, th);
          overlayCtx.fillStyle = "rgba(255,255,255,0.92)";
          overlayCtx.fillText(label, lx, ly);

          nearbyHitsRef.current.push({
            songId: dot.song.id,
            x: lx,
            y: ly,
            radius: Math.max(16, tw * 0.5 + 4),
          });
        }
      }

      // Play control above the first queued node (speech-bubble tail).
      // Auto-show whenever a queue exists (e.g. drawn before Spotify/library finished loading).
      const play = playBtnRef.current;
      if (queueIds.length > 0 && !drawing && !playbackState) {
        const first =
          dotsRef.current.find((dot) => dot.song.id === queueIds[0]) ??
          dotsRef.current.find((dot) => queueIds.includes(dot.song.id));
        if (first) {
          const anchor = projectAttracted(first);
          if (!play.visible) {
            showPlayButtonAt(anchor.px, anchor.py);
          } else {
            play.anchorX = anchor.px;
            play.anchorY = anchor.py;
            play.x = anchor.px;
            play.y = anchor.py - PLAY_BTN_RADIUS - 36;
          }
        }
      } else if (play.visible && (queueIds.length === 0 || playbackState)) {
        hidePlayButton();
      }
      if (play.visible && queueIds.length > 0 && !drawing && !playbackState) {
        if (play.radius > 0.5) {
          const r = play.radius;
          const cx = play.x;
          const cy = play.y;
          const tailW = Math.max(7, r * 0.28);
          const tipX = play.anchorX;
          const tipY = play.anchorY - 3;
          overlayCtx.beginPath();
          overlayCtx.moveTo(cx - tailW, cy + r * 0.72);
          overlayCtx.lineTo(tipX, tipY);
          overlayCtx.lineTo(cx + tailW, cy + r * 0.72);
          overlayCtx.closePath();
          overlayCtx.fillStyle = "rgba(0,0,0,0.88)";
          overlayCtx.fill();
          overlayCtx.strokeStyle = "rgba(255,255,255,0.9)";
          overlayCtx.lineWidth = 1.2;
          overlayCtx.stroke();

          overlayCtx.beginPath();
          overlayCtx.arc(cx, cy, r, 0, Math.PI * 2);
          overlayCtx.fillStyle = "rgba(0,0,0,0.92)";
          overlayCtx.fill();
          overlayCtx.strokeStyle = "rgba(255,255,255,0.95)";
          overlayCtx.lineWidth = 1.4;
          overlayCtx.stroke();

          const tri = r * 0.38;
          overlayCtx.beginPath();
          overlayCtx.moveTo(cx - tri * 0.35, cy - tri * 0.55);
          overlayCtx.lineTo(cx - tri * 0.35, cy + tri * 0.55);
          overlayCtx.lineTo(cx + tri * 0.7, cy);
          overlayCtx.closePath();
          overlayCtx.fillStyle = "rgba(255,255,255,0.95)";
          overlayCtx.fill();

          overlayCtx.font =
            "700 12px Helvetica Neue, Helvetica, Arial, sans-serif";
          overlayCtx.textAlign = "center";
          overlayCtx.textBaseline = "bottom";
          overlayCtx.fillStyle = "rgba(255,255,255,0.88)";
          overlayCtx.fillText("PLAY QUEUE", cx, cy - r - 8);
        }
      }
    };

    const interacting = () =>
      Boolean(
        panningRef.current ||
          orbitingRef.current ||
          dragClusterRef.current ||
          drawingRef.current ||
          brushRef.current.phase !== "idle" ||
          playBtnRef.current.visible ||
          followBtnRef.current.visible ||
          Boolean(playbackRef.current)
      );

    const draw = () => {
      rafRef.current = requestAnimationFrame(draw);
      const brushActive = stepBrush();
      // Skip idle redraws — critical for 3D artist (hundreds/thousands of rings).
      if (!needsDrawRef.current && !interacting() && !brushActive) {
        return;
      }
      needsDrawRef.current = false;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cssW = glCanvas.clientWidth;
      const cssH = glCanvas.clientHeight;
      gl.viewport(0, 0, glCanvas.width, glCanvas.height);
      // Keep the GL layer clear — song dots paint in the per-cluster canvas stack
      // (background → stroke → nodes → label) so nearer clusters occlude strokes.
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      drawClusterLayers(cssW, cssH, dpr);
    };

    resize();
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

  const findNearestSong = (sx: number, sy: number): SongDot | null => {
    const canvas = glCanvasRef.current;
    const list = dotsRef.current;
    if (!canvas || list.length === 0) {
      return null;
    }
    const rect = canvas.getBoundingClientRect();
    const localX = sx - rect.left;
    const localY = sy - rect.top;
    const cssW = rect.width;
    const cssH = rect.height;
    const mode = viewModeRef.current;

    let best: SongDot | null = null;
    let bestD = 10 * 10;

    if (mode === "2d") {
      const world = worldFromScreen2d(
        localX,
        localY,
        cssW,
        cssH,
        view2dRef.current
      );
      const halfMin = Math.min(cssW, cssH) * 0.5;
      const hitRadius = (7 * view2dRef.current.scale) / halfMin;
      const hitR2 = hitRadius * hitRadius;
      bestD = hitR2;
      for (const dot of list) {
        const d =
          (dot.x - world.x) * (dot.x - world.x) +
          (dot.y - world.y) * (dot.y - world.y);
        if (d < bestD) {
          bestD = d;
          best = dot;
        }
      }
      return best;
    }

    // Use the live camera origin — never snap cache back to centroid here
    // (that fought auto-follow on every hover/mousemove).
    const cache = origin3dCacheRef.current;
    if (!playbackRef.current?.autoFollow) {
      const origin = clusterCentroid(clustersRef.current);
      cache.x = origin.x;
      cache.y = origin.y;
      cache.z = origin.z;
    }
    const v = view3dRef.current;
    const hitR = Math.max(10, Math.min(28, 14 * v.scale));
    bestD = hitR * hitR;
    for (const dot of list) {
      const proj = projectWorld3d(dot, {
        yaw: v.yaw,
        pitch: v.pitch,
        scale: v.scale,
        originX: cache.x,
        originY: cache.y,
        originZ: cache.z,
        width: cssW,
        height: cssH,
      });
      const d =
        (proj.px - localX) * (proj.px - localX) +
        (proj.py - localY) * (proj.py - localY);
      if (d < bestD) {
        bestD = d;
        best = dot;
      }
    }
    return best;
  };

  return (
    <div className="music-cue-2__canvas-wrap" ref={wrapRef}>
      <canvas ref={underlayRef} className="music-cue-2__underlay" />
      <canvas ref={glCanvasRef} className="music-cue-2__canvas" />
      <canvas
        ref={overlayRef}
        className="music-cue-2__overlay"
        onPointerDown={(event) => {
          if (event.button !== 0 && event.pointerType === "mouse") {
            return;
          }
          (event.target as HTMLCanvasElement).setPointerCapture(event.pointerId);
          const isTouch = event.pointerType === "touch";
          const canvas = glCanvasRef.current!;
          const rect = canvas.getBoundingClientRect();
          const localX = event.clientX - rect.left;
          const localY = event.clientY - rect.top;
          pointersRef.current.set(event.pointerId, {
            x: event.clientX,
            y: event.clientY,
            isTouch,
          });
          cursorScreenRef.current = { x: localX, y: localY };
          movedRef.current = false;
          lastPointerRef.current = { x: event.clientX, y: event.clientY };

          if (hitFollowButton(localX, localY)) {
            onResumeAutoFollowRef.current();
            needsDrawRef.current = true;
            return;
          }

          if (hitPlayButton(localX, localY)) {
            const ids = queueIdsRef.current.slice();
            if (ids.length) {
              hidePlayButton();
              onPlayQueueRef.current(ids);
            }
            return;
          }

          const nearbyId = hitNearbyArrow(localX, localY);
          if (nearbyId) {
            const state = playbackRef.current;
            const byId = new Map(
              dotsRef.current.map((dot) => [dot.song.id, dot] as const)
            );
            const from = state
              ? byId.get(state.songIds[state.index]) ?? null
              : null;
            const oldNext = state
              ? byId.get(state.songIds[state.index + 1]) ?? null
              : null;
            const t = Math.min(1, Math.max(0, playbackProgressRef.current));
            if (from && state) {
              // Parametric hinge: D = lerp(A, B, fraction) so it tracks physics.
              const now = performance.now();
              const existing = pathBendRef.current;
              let forkPos = { x: from.x, y: from.y, z: from.z };
              if (
                existing &&
                existing.fromSongId === from.song.id &&
                existing.hinges.length > 0
              ) {
                const last = existing.hinges[existing.hinges.length - 1];
                const resolved = resolveBendHinges(existing, byId);
                const lastPt = resolved[resolved.length - 1];
                const dest =
                  byId.get(existing.toSongId) ?? oldNext ?? from;
                const denom = Math.max(1e-4, 1 - last.atProgress);
                const localT = Math.min(
                  1,
                  Math.max(0, (t - last.atProgress) / denom)
                );
                if (lastPt) {
                  forkPos = {
                    x: lastPt.x + (dest.x - lastPt.x) * localT,
                    y: lastPt.y + (dest.y - lastPt.y) * localT,
                    z: lastPt.z + (dest.z - lastPt.z) * localT,
                  };
                }
                pathBendRef.current = {
                  fromSongId: from.song.id,
                  toSongId: nearbyId,
                  hinges: [
                    ...existing.hinges,
                    {
                      fromId: null,
                      toId: existing.toSongId,
                      fraction: localT,
                      atProgress: t,
                      bornAt: now,
                    },
                  ],
                };
              } else {
                const alongTo = oldNext ?? from;
                forkPos = {
                  x: from.x + (alongTo.x - from.x) * t,
                  y: from.y + (alongTo.y - from.y) * t,
                  z: from.z + (alongTo.z - from.z) * t,
                };
                pathBendRef.current = {
                  fromSongId: from.song.id,
                  toSongId: nearbyId,
                  hinges: [
                    {
                      fromId: from.song.id,
                      toId: alongTo.song.id,
                      fraction: t,
                      atProgress: t,
                      bornAt: now,
                    },
                  ],
                };
              }

              forksRef.current.push({
                x: forkPos.x,
                y: forkPos.y,
                z: forkPos.z,
                oldNextId: oldNext?.song.id ?? null,
                newNextId: nearbyId,
                bornAt: now,
              });
            }
            onInsertNextRef.current?.(nearbyId);
            needsDrawRef.current = true;
            return;
          }

          // Two touches → pinch / pan (cancel any draw).
          if (isTouch && pointersRef.current.size >= 2) {
            if (drawingRef.current) {
              setDrawing(false);
              brushRef.current.phase = "overshoot";
              brushRef.current.target = BRUSH_OVERSHOOT;
            }
            dragClusterRef.current = null;
            panningRef.current = false;
            orbitingRef.current = false;
            const pts = Array.from(pointersRef.current.values());
            const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
            const midX = (pts[0].x + pts[1].x) * 0.5;
            const midY = (pts[0].y + pts[1].y) * 0.5;
            pinchRef.current = {
              dist: Math.max(1, dist),
              midX,
              midY,
              scale2d: view2dRef.current.scale,
              scale3d: view3dRef.current.scale,
              startMidX: midX,
              startMidY: midY,
              yaw: view3dRef.current.yaw,
              pitch: view3dRef.current.pitch,
            };
            needsDrawRef.current = true;
            return;
          }

          // Desktop: hold Shift to draw. Mobile: one finger draws.
          const wantDraw = isTouch || shiftHeldRef.current;
          if (wantDraw) {
            dragClusterRef.current = null;
            panningRef.current = false;
            orbitingRef.current = false;
            setDrawing(true);
            hidePlayButton();
            queueIdsRef.current = [];
            pathBendRef.current = null;
            forksRef.current = [];
            drawPlaneDepthRef.current = null;
            onQueueChangeRef.current([]);
            brushRef.current = {
              radius: 0,
              target: BRUSH_RADIUS,
              phase: "expand",
            };
            needsDrawRef.current = true;
            return;
          }

          if (viewModeRef.current === "3d") {
            dragClusterRef.current = null;
            panningRef.current = false;
            orbitingRef.current = true;
            orbitStartRef.current = {
              x: event.clientX,
              y: event.clientY,
              yaw: view3dRef.current.yaw,
              pitch: view3dRef.current.pitch,
            };
            return;
          }

          const world = worldFromScreen2d(
            localX,
            localY,
            rect.width,
            rect.height,
            view2dRef.current
          );
          // Metas use a full-disk hitbox; nested leaves are ignored for drag.
          const cluster = hitTestDraggableCluster2d(
            world.x,
            world.y,
            clustersRef.current
          );
          if (cluster) {
            dragClusterRef.current = {
              id: cluster.id,
              grabDx: cluster.x - world.x,
              grabDy: cluster.y - world.y,
            };
            panningRef.current = false;
            orbitingRef.current = false;
            onClusterDragStartRef.current(cluster.id);
            return;
          }
          dragClusterRef.current = null;
          panningRef.current = true;
          orbitingRef.current = false;
        }}
        onPointerMove={(event) => {
          const canvas = glCanvasRef.current;
          if (!canvas) {
            return;
          }
          const rect = canvas.getBoundingClientRect();
          const localX = event.clientX - rect.left;
          const localY = event.clientY - rect.top;
          cursorScreenRef.current = { x: localX, y: localY };
          if (pointersRef.current.has(event.pointerId)) {
            pointersRef.current.set(event.pointerId, {
              x: event.clientX,
              y: event.clientY,
              isTouch: event.pointerType === "touch",
            });
          }
          updateOverlayCursor(localX, localY);

          // Pinch zoom + two-finger pan (2D) / pinch zoom + orbit (3D).
          if (pinchRef.current && pointersRef.current.size >= 2) {
            const pts = Array.from(pointersRef.current.values());
            const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
            const midX = (pts[0].x + pts[1].x) * 0.5;
            const midY = (pts[0].y + pts[1].y) * 0.5;
            const pinch = pinchRef.current;
            const ratio = dist / pinch.dist;
            if (viewModeRef.current === "2d") {
              const halfMin = Math.min(rect.width, rect.height) * 0.5;
              view2dRef.current.scale = Math.max(8, pinch.scale2d / ratio);
              view2dRef.current.cx -=
                ((midX - pinch.midX) * view2dRef.current.scale) / halfMin;
              view2dRef.current.cy -=
                ((midY - pinch.midY) * view2dRef.current.scale) / halfMin;
            } else {
              const dx = midX - pinch.startMidX;
              const dy = midY - pinch.startMidY;
              if (Math.hypot(dx, dy) > 4 || Math.abs(ratio - 1) > 0.02) {
                movedRef.current = true;
                if (playbackRef.current?.autoFollow) {
                  onBreakAutoFollowRef.current();
                }
              }
              view3dRef.current.yaw = pinch.yaw - dx * 0.008;
              view3dRef.current.pitch = Math.max(
                -1.05,
                Math.min(1.05, pinch.pitch - dy * 0.008)
              );
              // Keep pinch zoom relative to gesture start (same baseline as orbit).
              view3dRef.current.scale = Math.max(
                0.02,
                pinch.scale3d * (dist / Math.max(1, pinch.dist))
              );
            }
            pinch.midX = midX;
            pinch.midY = midY;
            if (viewModeRef.current === "2d") {
              pinch.dist = Math.max(1, dist);
              pinch.scale2d = view2dRef.current.scale;
            }
            movedRef.current = true;
            needsDrawRef.current = true;
            return;
          }

          if (drawingRef.current) {
            if (
              lastPointerRef.current &&
              Math.hypot(
                event.clientX - lastPointerRef.current.x,
                event.clientY - lastPointerRef.current.y
              ) > 3
            ) {
              movedRef.current = true;
            }
            needsDrawRef.current = true;
            return;
          }

          if (orbitingRef.current && orbitStartRef.current) {
            const dx = event.clientX - orbitStartRef.current.x;
            const dy = event.clientY - orbitStartRef.current.y;
            if (Math.hypot(dx, dy) > 4) {
              movedRef.current = true;
              if (playbackRef.current?.autoFollow) {
                onBreakAutoFollowRef.current();
              }
            }
            view3dRef.current.yaw = orbitStartRef.current.yaw - dx * 0.008;
            view3dRef.current.pitch = Math.max(
              -1.05,
              Math.min(1.05, orbitStartRef.current.pitch - dy * 0.008)
            );
            needsDrawRef.current = true;
            return;
          }

          if (dragClusterRef.current) {
            const world = worldFromScreen2d(
              localX,
              localY,
              rect.width,
              rect.height,
              view2dRef.current
            );
            const { id, grabDx, grabDy } = dragClusterRef.current;
            movedRef.current = true;
            onClusterMoveRef.current(id, world.x + grabDx, world.y + grabDy);
            needsDrawRef.current = true;
            return;
          }

          if (panningRef.current && lastPointerRef.current) {
            const halfMin = Math.min(rect.width, rect.height) * 0.5;
            const dx = event.clientX - lastPointerRef.current.x;
            const dy = event.clientY - lastPointerRef.current.y;
            if (Math.abs(dx) + Math.abs(dy) > 2) {
              movedRef.current = true;
              if (playbackRef.current?.autoFollow) {
                onBreakAutoFollowRef.current();
              }
            }
            view2dRef.current.cx -= (dx * view2dRef.current.scale) / halfMin;
            view2dRef.current.cy -= (dy * view2dRef.current.scale) / halfMin;
            lastPointerRef.current = { x: event.clientX, y: event.clientY };
            needsDrawRef.current = true;
            return;
          }

          const hit = findNearestSong(event.clientX, event.clientY);
          const nextId = hit?.song.id ?? null;
          if (nextId !== hoverIdRef.current) {
            onHoverRef.current(nextId, event.clientX, event.clientY);
          }
        }}
        onPointerUp={(event) => {
          pointersRef.current.delete(event.pointerId);
          if (pointersRef.current.size < 2) {
            pinchRef.current = null;
          }
          const wasDraggingCluster = Boolean(dragClusterRef.current);
          const wasDrawing = drawingRef.current;
          const wasClick = !movedRef.current;
          if (wasDraggingCluster) {
            onClusterDragEndRef.current();
          }
          if (wasDrawing && pointersRef.current.size === 0) {
            setDrawing(false);
            brushRef.current.phase = "overshoot";
            brushRef.current.target = BRUSH_OVERSHOOT;
            const ids = queueIdsRef.current;
            if (ids.length > 0) {
              const first = dotsRef.current.find((dot) => dot.song.id === ids[0]);
              const canvasEl = glCanvasRef.current;
              if (first && canvasEl) {
                const rect = canvasEl.getBoundingClientRect();
                if (viewModeRef.current === "2d") {
                  const s = screenFromWorld2d(
                    first.x,
                    first.y,
                    rect.width,
                    rect.height,
                    view2dRef.current
                  );
                  showPlayButtonAt(s.x, s.y);
                } else {
                  const origin = clusterCentroid(clustersRef.current);
                  const s = projectWorld3d(first, {
                    yaw: view3dRef.current.yaw,
                    pitch: view3dRef.current.pitch,
                    scale: view3dRef.current.scale,
                    originX: origin.x,
                    originY: origin.y,
                    originZ: origin.z,
                    width: rect.width,
                    height: rect.height,
                  });
                  showPlayButtonAt(s.px, s.py);
                }
              }
            }
            needsDrawRef.current = true;
          }
          if (pointersRef.current.size === 0) {
            dragClusterRef.current = null;
            panningRef.current = false;
            orbitingRef.current = false;
            orbitStartRef.current = null;
            movedRef.current = false;
            lastPointerRef.current = null;
          }
          try {
            (event.target as HTMLCanvasElement).releasePointerCapture(
              event.pointerId
            );
          } catch {
            /* ignore */
          }
          if (wasDrawing || !wasClick || wasDraggingCluster) {
            return;
          }
          const hit = findNearestSong(event.clientX, event.clientY);
          onSelectRef.current(hit?.song.id ?? null);
        }}
        onPointerCancel={(event) => {
          pointersRef.current.delete(event.pointerId);
          pinchRef.current = null;
          if (dragClusterRef.current) {
            onClusterDragEndRef.current();
          }
          if (drawingRef.current) {
            setDrawing(false);
            brushRef.current.phase = "overshoot";
            brushRef.current.target = BRUSH_OVERSHOOT;
          }
          dragClusterRef.current = null;
          panningRef.current = false;
          orbitingRef.current = false;
          orbitStartRef.current = null;
          movedRef.current = false;
          lastPointerRef.current = null;
          needsDrawRef.current = true;
        }}
        onPointerLeave={() => {
          if (
            !panningRef.current &&
            !dragClusterRef.current &&
            !orbitingRef.current &&
            !drawingRef.current
          ) {
            onHoverRef.current(null, 0, 0);
            cursorScreenRef.current = null;
            if (overlayRef.current) {
              overlayRef.current.style.cursor = shiftHeldRef.current
                ? "crosshair"
                : "default";
            }
          }
        }}
        onWheel={(event) => {
          event.preventDefault();
          // Zoom never breaks auto-follow — only recenters around the cursor.
          if (viewModeRef.current === "3d") {
            const next =
              view3dRef.current.scale * (event.deltaY > 0 ? 0.92 : 1.08);
            view3dRef.current.scale = Math.max(0.02, next);
            needsDrawRef.current = true;
            return;
          }

          const canvas = glCanvasRef.current;
          if (!canvas) {
            return;
          }
          const rect = canvas.getBoundingClientRect();
          const before = worldFromScreen2d(
            event.clientX - rect.left,
            event.clientY - rect.top,
            rect.width,
            rect.height,
            view2dRef.current
          );
          const zoom = Math.exp(event.deltaY * 0.0015);
          view2dRef.current.scale = Math.max(
            8,
            view2dRef.current.scale * zoom
          );
          if (!playbackRef.current?.autoFollow) {
            const after = worldFromScreen2d(
              event.clientX - rect.left,
              event.clientY - rect.top,
              rect.width,
              rect.height,
              view2dRef.current
            );
            view2dRef.current.cx += before.x - after.x;
            view2dRef.current.cy += before.y - after.y;
          }
          needsDrawRef.current = true;
        }}
      />
    </div>
  );
};

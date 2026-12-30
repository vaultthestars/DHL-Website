import type { ClusterNode } from "./types";

/** Soft sech force model — same easing family as Spelling Bee / Family Tree. */
export function sech(x: number): number {
  const ax = Math.abs(x);
  if (ax > 20) {
    return 0;
  }
  const e = Math.exp(-ax);
  return (2 * e) / (1 + e * e);
}

function easeOutCubic(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return 1 - Math.pow(1 - x, 3);
}

function birthStrength(node: ClusterNode, now: number, durationMs = 520): number {
  return easeOutCubic((now - node.birth) / durationMs);
}

const MOTION_SCALE = 0.1;
/** Soft pull toward world origin (3D playlist sim only — off in 2D to avoid a tight clump). */
const CENTER_PULL_3D = 0.012;

export type ClusterSimDim = 2 | 3;

/**
 * Step cluster force sim. Repulsion scales with radii so larger rings claim more space.
 * Dragged ids keep their current position (caller updates them from the pointer).
 */
export function stepClusterSimulation(
  nodes: ClusterNode[],
  opts: {
    now: number;
    dim: ClusterSimDim;
    draggingIds?: Set<string>;
    centerX?: number;
    centerY?: number;
    centerZ?: number;
    /** When false, skip the global center spring (default: true only for 3D). */
    centerPull?: boolean;
  }
): ClusterNode[] {
  if (nodes.length === 0) {
    return nodes;
  }

  const { now, dim } = opts;
  const draggingIds = opts.draggingIds ?? new Set<string>();
  const centerX = opts.centerX ?? 500;
  const centerY = opts.centerY ?? 500;
  const centerZ = opts.centerZ ?? 0;
  const centerPull = opts.centerPull ?? dim === 3;

  const forces = new Map<string, { x: number; y: number; z: number }>();
  for (const node of nodes) {
    forces.set(node.id, { x: 0, y: 0, z: 0 });
  }

  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const a = nodes[i];
      const b = nodes[j];
      let dx = a.x - b.x;
      let dy = a.y - b.y;
      let dz = dim === 3 ? a.z - b.z : 0;
      let distSq = dx * dx + dy * dy + dz * dz;
      if (distSq < 0.01) {
        dx = 0.4;
        dy = 0.1;
        dz = dim === 3 ? 0.2 : 0;
        distSq = dx * dx + dy * dy + dz * dz;
      }
      const dist = Math.sqrt(distSq);
      const minSep = (a.radius + b.radius) * 1.35;
      // Cutoff scales with size so big clusters keep influencing farther out.
      const cut = Math.max(minSep * 4.5, 220);
      if (dist > cut) {
        continue;
      }

      const radiusSum = a.radius + b.radius;
      const repulseScale = Math.max(radiusSum * 0.65, 18);
      const repulseGain = 42 * (radiusSum / 40);
      const birth = birthStrength(a, now) * birthStrength(b, now);
      let strength = sech(dist / repulseScale) * repulseGain * birth;
      // Extra soft push once surfaces overlap / get too close.
      if (dist < minSep) {
        const overlap = minSep - dist;
        strength +=
          ((1 - sech(overlap / Math.max(repulseScale * 0.35, 6))) * repulseGain +
            overlap * 0.22) *
          birth;
      }

      const ux = dx / dist;
      const uy = dy / dist;
      const uz = dz / dist;
      const fa = forces.get(a.id)!;
      const fb = forces.get(b.id)!;
      fa.x += ux * strength;
      fa.y += uy * strength;
      fa.z += uz * strength;
      fb.x -= ux * strength;
      fb.y -= uy * strength;
      fb.z -= uz * strength;
    }
  }

  if (centerPull) {
    for (const node of nodes) {
      const f = forces.get(node.id)!;
      const birth = birthStrength(node, now);
      f.x -= (node.x - centerX) * CENTER_PULL_3D * birth;
      f.y -= (node.y - centerY) * CENTER_PULL_3D * birth;
      if (dim === 3) {
        f.z -= (node.z - centerZ) * CENTER_PULL_3D * birth;
      }
    }
  }

  return nodes.map((node) => {
    if (draggingIds.has(node.id)) {
      return node;
    }
    const f = forces.get(node.id) ?? { x: 0, y: 0, z: 0 };
    return {
      ...node,
      x: node.x + f.x * MOTION_SCALE,
      y: node.y + f.y * MOTION_SCALE,
      z: dim === 3 ? node.z + f.z * MOTION_SCALE : node.z,
    };
  });
}

export function rotateY(
  point: { x: number; y: number; z: number },
  angle: number
) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return {
    x: point.x * cos + point.z * sin,
    y: point.y,
    z: -point.x * sin + point.z * cos,
  };
}

export function rotateX(
  point: { x: number; y: number; z: number },
  angle: number
) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return {
    x: point.x,
    y: point.y * cos - point.z * sin,
    z: point.y * sin + point.z * cos,
  };
}

export function projectWorld3d(
  point: { x: number; y: number; z: number },
  opts: {
    yaw: number;
    pitch: number;
    scale: number;
    originX: number;
    originY: number;
    originZ: number;
    width: number;
    height: number;
  }
): { px: number; py: number; depth: number } {
  const local = {
    x: point.x - opts.originX,
    y: point.y - opts.originY,
    z: point.z - opts.originZ,
  };
  const cam = rotateX(rotateY(local, opts.yaw), opts.pitch);
  return {
    px: opts.width * 0.5 + cam.x * opts.scale,
    py: opts.height * 0.5 - cam.y * opts.scale,
    depth: cam.z,
  };
}

/** Inverse of projectWorld3d for a fixed camera-space depth (parallel draw plane). */
export function unprojectWorld3d(
  px: number,
  py: number,
  depth: number,
  opts: {
    yaw: number;
    pitch: number;
    scale: number;
    originX: number;
    originY: number;
    originZ: number;
    width: number;
    height: number;
  }
): { x: number; y: number; z: number } {
  const cam = {
    x: (px - opts.width * 0.5) / opts.scale,
    y: (opts.height * 0.5 - py) / opts.scale,
    z: depth,
  };
  const local = rotateY(rotateX(cam, -opts.pitch), -opts.yaw);
  return {
    x: local.x + opts.originX,
    y: local.y + opts.originY,
    z: local.z + opts.originZ,
  };
}

export function clusterCentroid(
  nodes: ClusterNode[]
): { x: number; y: number; z: number } {
  const n = nodes.length;
  if (!n) {
    return { x: 500, y: 500, z: 0 };
  }
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (let i = 0; i < n; i += 1) {
    const node = nodes[i];
    sx += node.x;
    sy += node.y;
    sz += node.z;
  }
  return { x: sx / n, y: sy / n, z: sz / n };
}

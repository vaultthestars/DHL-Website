/** 3D force layout — sech repulsion + edge springs in XYZ; gen sort on Y only. */

import type { FamilyTreeData, TreeGraph } from "./familyTreeStore";
import {
  PINNED_KIDS_HUB_OFFSET_Y,
  TREE_CARD_H,
  TREE_NODE_W,
  buildTreeGraph,
} from "./familyTreeStore";
import {
  birthStrength,
  graphToSimEdges,
  type TreeSimEdge,
  type TreeSimKind,
  type TreeSimNode,
} from "./familyTreePhysics";

export type TreeSimNode3D = TreeSimNode & {
  z: number;
  vz: number;
};

export type GenerationSort3DOpts = {
  /** World Y band center. */
  centerY: number;
  rowGap: number;
  generations: Map<string, number>;
};

function sech(x: number): number {
  const ax = Math.abs(x);
  if (ax > 20) {
    return 0;
  }
  const e = Math.exp(-ax);
  return (2 * e) / (1 + e * e);
}

const MOTION_SCALE = 0.1;

function stableZ(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 2000) / 2000 * 480 - 240;
}

function randRange(span: number): number {
  return (Math.random() - 0.5) * 2 * span;
}

/** Scatter free nodes in a 3D cloud around the current centroid. */
export function randomizeTreeSimulation3d(
  nodes: TreeSimNode3D[],
  span = 420
): TreeSimNode3D[] {
  const free = nodes.filter((n) => !n.pinned);
  if (!free.length) {
    return nodes;
  }
  const cx = free.reduce((s, n) => s + n.x, 0) / free.length;
  const cy = free.reduce((s, n) => s + n.y, 0) / free.length;
  const cz = free.reduce((s, n) => s + n.z, 0) / free.length;
  const next = nodes.map((node) => {
    if (node.pinned) {
      return node;
    }
    return {
      ...node,
      x: cx + randRange(span),
      y: cy + randRange(span),
      z: cz + randRange(span),
      vx: 0,
      vy: 0,
      vz: 0,
    };
  });
  // Re-snap pinned hubs to their anchors after the scatter.
  const byId = new Map(next.map((n) => [n.id, n]));
  return next.map((node) => {
    if (!node.pinned || !node.pinToId) {
      return node;
    }
    const anchor = byId.get(node.pinToId);
    if (!anchor) {
      return node;
    }
    const offset = node.pinOffsetY ?? -PINNED_KIDS_HUB_OFFSET_Y;
    return {
      ...node,
      x: anchor.x,
      y: anchor.y + offset,
      z: anchor.z,
      vx: 0,
      vy: 0,
      vz: 0,
    };
  });
}

export function syncTreeSimulation3d(
  prev: TreeSimNode3D[],
  data: FamilyTreeData,
  now: number,
  seed2d?: TreeSimNode[],
  graph?: TreeGraph
): TreeSimNode3D[] {
  const prevById = new Map(prev.map((n) => [n.id, n]));
  const seedById = new Map((seed2d || []).map((n) => [n.id, n]));
  const g = graph ?? buildTreeGraph(data);
  const next: TreeSimNode3D[] = [];

  for (const person of data.nodes) {
    const existing = prevById.get(person.id);
    if (existing) {
      next.push({ ...existing, kind: "person" });
      continue;
    }
    const seed = seedById.get(person.id);
    const hasPos =
      typeof person.x === "number" &&
      typeof person.y === "number" &&
      Number.isFinite(person.x) &&
      Number.isFinite(person.y);
    next.push({
      id: person.id,
      kind: "person",
      x: seed?.x ?? (hasPos ? (person.x as number) : 0),
      y: seed?.y ?? (hasPos ? (person.y as number) : 0),
      z: stableZ(person.id),
      vx: 0,
      vy: 0,
      vz: 0,
      birth: now,
    });
  }

  const byId = new Map(next.map((n) => [n.id, n]));
  const pinOffset = (hub: { pinOffsetY: number }) =>
    hub.pinOffsetY ?? -PINNED_KIDS_HUB_OFFSET_Y;

  for (const hub of g.hubs) {
    const existing = prevById.get(hub.id);
    if (existing) {
      const updated: TreeSimNode3D = {
        ...existing,
        kind: hub.kind,
        pinned: hub.pinned,
        pinToId: hub.pinToId,
        pinOffsetY: hub.pinOffsetY,
      };
      if (hub.pinned && hub.pinToId) {
        const anchor = byId.get(hub.pinToId);
        if (anchor) {
          updated.x = anchor.x;
          updated.y = anchor.y + pinOffset(hub);
          updated.z = anchor.z;
          updated.vx = 0;
          updated.vy = 0;
          updated.vz = 0;
        }
      }
      next.push(updated);
      byId.set(hub.id, updated);
      continue;
    }

    const members = hub.memberIds
      .map((id) => byId.get(id))
      .filter((n): n is TreeSimNode3D => Boolean(n));
    let x = 0;
    let y = 0;
    let z = 0;
    if (members.length) {
      x = members.reduce((s, m) => s + m.x, 0) / members.length;
      y =
        hub.kind === "children"
          ? Math.min(...members.map((m) => m.y)) - 40
          : members.reduce((s, m) => s + m.y + TREE_CARD_H / 2, 0) /
            members.length;
      z = members.reduce((s, m) => s + m.z, 0) / members.length;
    } else {
      z = stableZ(hub.id);
    }
    if (hub.pinned && hub.pinToId) {
      const anchor = byId.get(hub.pinToId);
      if (anchor) {
        x = anchor.x;
        y = anchor.y + pinOffset(hub);
        z = anchor.z;
      }
    }
    const node: TreeSimNode3D = {
      id: hub.id,
      kind: hub.kind as TreeSimKind,
      x,
      y,
      z,
      vx: 0,
      vy: 0,
      vz: 0,
      birth: now,
      pinned: hub.pinned,
      pinToId: hub.pinToId,
      pinOffsetY: hub.pinOffsetY,
    };
    next.push(node);
    byId.set(hub.id, node);
  }

  return next;
}

export { graphToSimEdges };

export function stepTreeSimulation3d(
  nodes: TreeSimNode3D[],
  edges: TreeSimEdge[],
  opts: {
    now: number;
    generationSort?: GenerationSort3DOpts | null;
  }
): TreeSimNode3D[] {
  const { now } = opts;
  const generationSort = opts.generationSort ?? null;

  const snapped = nodes.map((node) => {
    if (!node.pinned || !node.pinToId) {
      return node;
    }
    const anchor = nodes.find((n) => n.id === node.pinToId);
    if (!anchor) {
      return node;
    }
    const offset = node.pinOffsetY ?? -PINNED_KIDS_HUB_OFFSET_Y;
    return {
      ...node,
      x: anchor.x,
      y: anchor.y + offset,
      z: anchor.z,
      vx: 0,
      vy: 0,
      vz: 0,
    };
  });
  const byId = new Map(snapped.map((n) => [n.id, n]));

  const forces = new Map<string, { x: number; y: number; z: number }>();
  snapped.forEach((n) => forces.set(n.id, { x: 0, y: 0, z: 0 }));
  const addForce = (id: string, fx: number, fy: number, fz: number) => {
    let target = byId.get(id);
    if (target?.pinned && target.pinToId) {
      target = byId.get(target.pinToId);
    }
    if (!target || target.pinned) {
      return;
    }
    const f = forces.get(target.id);
    if (!f) {
      return;
    }
    f.x += fx;
    f.y += fy;
    f.z += fz;
  };

  const linked = new Set<string>();
  const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  edges.forEach((edge) => {
    linked.add(pairKey(edge.fromId, edge.toId));
  });

  const repulseScale = 70;
  const repulseGain = 48;
  const repulseCut = 320;
  for (let i = 0; i < snapped.length; i += 1) {
    for (let j = i + 1; j < snapped.length; j += 1) {
      const a = snapped[i];
      const b = snapped[j];
      if (a.pinned || b.pinned) {
        continue;
      }
      if (linked.has(pairKey(a.id, b.id))) {
        continue;
      }
      let dx = a.x - b.x;
      let dy = a.y - b.y;
      let dz = a.z - b.z;
      let distSq = dx * dx + dy * dy + dz * dz;
      if (distSq < 0.01) {
        dx = 0.4;
        dy = 0.1;
        dz = 0.2;
        distSq = dx * dx + dy * dy + dz * dz;
      }
      const dist = Math.sqrt(distSq);
      if (dist > repulseCut) {
        continue;
      }
      const birth = birthStrength(a, now) * birthStrength(b, now);
      const strength = sech(dist / repulseScale) * repulseGain * birth;
      addForce(
        a.id,
        (dx / dist) * strength,
        (dy / dist) * strength,
        (dz / dist) * strength
      );
      addForce(
        b.id,
        (-dx / dist) * strength,
        (-dy / dist) * strength,
        (-dz / dist) * strength
      );
    }
  }

  const attach = (n: TreeSimNode3D) =>
    n.kind === "person"
      ? { x: n.x, y: n.y + TREE_CARD_H / 2, z: n.z }
      : { x: n.x, y: n.y, z: n.z };

  const edgeScale = 42;
  const edgeGain = 36;
  const edgeStretchGain = 0.12;
  edges.forEach((edge) => {
    const a = byId.get(edge.fromId);
    const b = byId.get(edge.toId);
    if (!a || !b) {
      return;
    }
    const ap = attach(a);
    const bp = attach(b);
    const dx = bp.x - ap.x;
    const dy = bp.y - ap.y;
    const dz = bp.z - ap.z;
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) || 0.001;
    const delta = dist - edge.rest;
    const birth = birthStrength(a, now) * birthStrength(b, now);
    const soft = (1 - sech(Math.abs(delta) / edgeScale)) * edgeGain;
    const stretch = delta > 0 ? delta * edgeStretchGain : 0;
    const strength = (soft + stretch) * birth;
    const signed = Math.sign(delta) * strength || 0;
    addForce(
      a.id,
      (dx / dist) * signed,
      (dy / dist) * signed,
      (dz / dist) * signed
    );
    addForce(
      b.id,
      (-dx / dist) * signed,
      (-dy / dist) * signed,
      (-dz / dist) * signed
    );
  });

  if (generationSort && generationSort.generations.size) {
    let minG = Infinity;
    let maxG = -Infinity;
    generationSort.generations.forEach((g) => {
      minG = Math.min(minG, g);
      maxG = Math.max(maxG, g);
    });
    if (Number.isFinite(minG) && Number.isFinite(maxG)) {
      const span = (maxG - minG) * generationSort.rowGap;
      const topRowY = generationSort.centerY - span / 2;
      const rowScale = 40;
      const rowGain = 90;
      const rowStretchGain = 0.22;
      snapped.forEach((node) => {
        if (node.kind !== "person" || node.pinned) {
          return;
        }
        const g = generationSort.generations.get(node.id);
        if (g === undefined) {
          return;
        }
        const targetCenterY = topRowY + (g - minG) * generationSort.rowGap;
        const centerY = node.y + TREE_CARD_H / 2;
        const err = targetCenterY - centerY;
        const soft = (1 - sech(Math.abs(err) / rowScale)) * rowGain;
        const stretch = Math.abs(err) * rowStretchGain;
        const strength = (soft + stretch) * birthStrength(node, now);
        addForce(node.id, 0, Math.sign(err) * strength || 0, 0);
      });
    }
  }

  return snapped.map((node) => {
    if (node.pinned && node.pinToId) {
      const anchor = byId.get(node.pinToId);
      if (anchor) {
        const offset = node.pinOffsetY ?? -PINNED_KIDS_HUB_OFFSET_Y;
        return {
          ...node,
          vx: 0,
          vy: 0,
          vz: 0,
          x: anchor.x,
          y: anchor.y + offset,
          z: anchor.z,
        };
      }
      return { ...node, vx: 0, vy: 0, vz: 0 };
    }
    const f = forces.get(node.id) || { x: 0, y: 0, z: 0 };
    return {
      ...node,
      vx: 0,
      vy: 0,
      vz: 0,
      x: node.x + f.x * MOTION_SCALE,
      y: node.y + f.y * MOTION_SCALE,
      z: node.z + f.z * MOTION_SCALE,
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

export function projectNode3d(
  node: { x: number; y: number; z: number },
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
): { px: number; py: number; pz: number; depth: number } {
  const local = {
    x: node.x - opts.originX,
    y: node.y - opts.originY,
    z: node.z - opts.originZ,
  };
  const cam = rotateX(rotateY(local, opts.yaw), opts.pitch);
  return {
    px: opts.width / 2 + cam.x * opts.scale,
    // Match flipped GL Y (world +Y → down the screen).
    py: opts.height / 2 + cam.y * opts.scale,
    pz: cam.z,
    depth: cam.z,
  };
}

export function worldCentroid(
  nodes: TreeSimNode3D[]
): { x: number; y: number; z: number } {
  const people = nodes.filter((n) => n.kind === "person");
  const list = people.length ? people : nodes;
  if (!list.length) {
    return { x: 0, y: 0, z: 0 };
  }
  return {
    x: list.reduce((s, n) => s + n.x, 0) / list.length,
    y: list.reduce((s, n) => s + n.y + TREE_CARD_H / 2, 0) / list.length,
    z: list.reduce((s, n) => s + n.z, 0) / list.length,
  };
}

export const TREE3D_NODE_SIZE = TREE_NODE_W * 0.85;

/** HSV → RGB with S=V=1. Hue in degrees [0, 360]. */
export function hueToRgb(hueDeg: number): { r: number; g: number; b: number } {
  const h = (((hueDeg % 360) + 360) % 360) / 60;
  const i = Math.floor(h);
  const f = h - i;
  const q = 1 - f;
  const t = f;
  switch (i) {
    case 0:
      return { r: 1, g: t, b: 0 };
    case 1:
      return { r: q, g: 1, b: 0 };
    case 2:
      return { r: 0, g: 1, b: t };
    case 3:
      return { r: 0, g: q, b: 1 };
    case 4:
      return { r: t, g: 0, b: 1 };
    default:
      return { r: 1, g: 0, b: q };
  }
}

/** Map generation into [0, 360] hue degrees across the tree's gen span. */
export function generationHue(
  generation: number,
  minG: number,
  maxG: number
): number {
  if (!Number.isFinite(minG) || !Number.isFinite(maxG) || maxG <= minG) {
    return 0;
  }
  const t = (generation - minG) / (maxG - minG);
  return Math.min(360, Math.max(0, t * 360));
}

export type TreeColorMode = "monochrome" | "generational" | "bloodline";

/** Soft warm brown used by the default 2D cards / 3D monochrome mode. */
export const MONOCHROME_RGB = { r: 0.82, g: 0.65, b: 0.45 };

/** CSS hsl for 2D cards from a hue (dark warm surface). */
export function hueToCardCss(hueDeg: number): {
  background: string;
  border: string;
  accent: string;
} {
  const h = ((hueDeg % 360) + 360) % 360;
  return {
    background: `hsl(${h.toFixed(1)} 38% 18%)`,
    border: `hsl(${h.toFixed(1)} 48% 48%)`,
    accent: `hsl(${h.toFixed(1)} 55% 62%)`,
  };
}

/** 2D force layout — repulsion + edge attraction only; summed offsets × 0.1. */

import type { FamilyTreeData, TreeGraph } from "./familyTreeStore";
import {
  PINNED_KIDS_HUB_OFFSET_Y,
  REST_EDGE_DEFAULT,
  TREE_CARD_H,
  TREE_NODE_STACK_H,
  TREE_NODE_W,
  buildTreeGraph,
} from "./familyTreeStore";

export type TreeSimKind = "person" | "relationship" | "children";

export type TreeSimNode = {
  id: string;
  kind: TreeSimKind;
  x: number;
  y: number;
  /** Unused — kept so drag code can zero them. */
  vx: number;
  vy: number;
  birth: number;
  /** Proto hub: glued to pinToId + pinOffsetY, ignored by free motion. */
  pinned?: boolean;
  pinToId?: string | null;
  pinOffsetY?: number;
};

export type TreeSimEdge = {
  id: string;
  fromId: string;
  toId: string;
  rest: number;
};

export type GenerationSortMode = "vertical" | "radial";

export type GenerationSortOpts = {
  mode: GenerationSortMode;
  /** World center of the sort layout (row band mid / radial origin). */
  centerX: number;
  centerY: number;
  /**
   * Vertical: distance between consecutive generation rows.
   * Radial: radius step; gen 0 sits on radius = gap, gen 1 on 2×gap, etc.
   */
  rowGap: number;
  /** Person id → generation (0+). */
  generations: Map<string, number>;
};

function easeOutCubic(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return 1 - Math.pow(1 - x, 3);
}

export function birthStrength(
  node: TreeSimNode,
  now: number,
  durationMs = 520
): number {
  return easeOutCubic((now - node.birth) / durationMs);
}

/** Preferred spawn offset from an origin node for each + handle. */
export const SPAWN_OFFSET: Record<
  "parent" | "child" | "sibling" | "spouse" | "float",
  { x: number; y: number }
> = {
  parent: { x: 0, y: -REST_EDGE_DEFAULT },
  child: { x: 0, y: REST_EDGE_DEFAULT },
  sibling: { x: REST_EDGE_DEFAULT, y: 0 },
  spouse: { x: -REST_EDGE_DEFAULT, y: 0 },
  float: { x: 120, y: 80 },
};

/** sech(x) = 1/cosh(x), numerically stable. */
function sech(x: number): number {
  const ax = Math.abs(x);
  if (ax > 20) {
    return 0;
  }
  const e = Math.exp(-ax);
  return (2 * e) / (1 + e * e);
}

const MOTION_SCALE = 0.1;

function hubSpawnNearMembers(
  memberIds: string[],
  byId: Map<string, TreeSimNode>,
  kind: "relationship" | "children"
): { x: number; y: number } {
  const members = memberIds
    .map((id) => byId.get(id))
    .filter((n): n is TreeSimNode => Boolean(n));
  if (!members.length) {
    return { x: 120, y: 100 };
  }
  const centers = members.map((n) =>
    n.kind === "person"
      ? { x: n.x, y: n.y + TREE_CARD_H / 2 }
      : { x: n.x, y: n.y }
  );
  const cx = centers.reduce((s, n) => s + n.x, 0) / centers.length;
  if (kind === "relationship") {
    const y = centers.reduce((s, n) => s + n.y, 0) / centers.length;
    return { x: cx, y };
  }
  const y = Math.min(...centers.map((n) => n.y)) - (TREE_CARD_H / 2 + 40);
  return { x: cx, y };
}

export function syncTreeSimulation(
  prev: TreeSimNode[],
  data: FamilyTreeData,
  now: number,
  graph?: TreeGraph
): TreeSimNode[] {
  const prevById = new Map(prev.map((n) => [n.id, n]));
  const g = graph ?? buildTreeGraph(data);
  const next: TreeSimNode[] = [];
  let seedIndex = 0;

  for (const person of data.nodes) {
    const existing = prevById.get(person.id);
    if (existing) {
      next.push({ ...existing, kind: "person" });
      continue;
    }
    const hasPos =
      typeof person.x === "number" &&
      typeof person.y === "number" &&
      Number.isFinite(person.x) &&
      Number.isFinite(person.y);
    const x = hasPos
      ? (person.x as number)
      : 120 + (seedIndex % 5) * (TREE_NODE_W + 80);
    const y = hasPos
      ? (person.y as number)
      : 100 + Math.floor(seedIndex / 5) * (TREE_NODE_STACK_H + 60);
    seedIndex += 1;
    next.push({
      id: person.id,
      kind: "person",
      x,
      y,
      vx: 0,
      vy: 0,
      birth: now,
    });
  }

  const byId = new Map(next.map((n) => [n.id, n]));

  const pinOffset = (hub: { pinOffsetY: number }) =>
    hub.pinOffsetY ?? -PINNED_KIDS_HUB_OFFSET_Y;

  const freeHubs = g.hubs.filter((h) => !h.pinned);
  const pinnedHubs = g.hubs.filter((h) => h.pinned);

  const upsertHub = (
    hub: (typeof g.hubs)[number],
    spawnDefault: { x: number; y: number }
  ) => {
    const existing = prevById.get(hub.id);
    if (existing) {
      const updated: TreeSimNode = {
        ...existing,
        kind: hub.kind,
        pinned: hub.pinned,
        pinToId: hub.pinToId,
        pinOffsetY: hub.pinOffsetY,
      };
      if (hub.pinned && hub.pinToId) {
        const anchor = byId.get(hub.pinToId) || prevById.get(hub.pinToId);
        if (anchor) {
          updated.x = anchor.x;
          updated.y = anchor.y + pinOffset(hub);
          updated.vx = 0;
          updated.vy = 0;
        }
      }
      next.push(updated);
      byId.set(hub.id, updated);
      return;
    }
    let spawn = spawnDefault;
    if (hub.kind === "children" && hub.memberIds.length) {
      const memberSet = new Set(hub.memberIds);
      let best: TreeSimNode | null = null;
      let bestOverlap = 0;
      for (const p of prev) {
        if (p.kind !== "children") {
          continue;
        }
        const oldMembers = p.id.startsWith("hub:kids:")
          ? p.id.slice("hub:kids:".length).split("|")
          : [];
        const overlap = oldMembers.filter((id) => memberSet.has(id)).length;
        if (overlap > bestOverlap) {
          bestOverlap = overlap;
          best = p;
        }
      }
      if (best && bestOverlap > 0) {
        spawn = { x: best.x, y: best.y };
      }
    }
    if (
      hub.kind === "relationship" &&
      !hub.pinned &&
      hub.memberIds.length >= 2
    ) {
      const protos = hub.memberIds
        .map((id) => prevById.get(`hub:rel:proto:${id}`))
        .filter((n): n is TreeSimNode => Boolean(n));
      if (protos.length) {
        spawn = {
          x: protos.reduce((s, n) => s + n.x, 0) / protos.length,
          y: protos.reduce((s, n) => s + n.y, 0) / protos.length,
        };
      }
    }
    if (hub.pinned && hub.pinToId) {
      const anchor = byId.get(hub.pinToId);
      if (anchor) {
        spawn = {
          x: anchor.x,
          y: anchor.y + pinOffset(hub),
        };
      }
    }
    const node: TreeSimNode = {
      id: hub.id,
      kind: hub.kind,
      x: spawn.x,
      y: spawn.y,
      vx: 0,
      vy: 0,
      birth: now,
      pinned: hub.pinned,
      pinToId: hub.pinToId,
      pinOffsetY: hub.pinOffsetY,
    };
    next.push(node);
    byId.set(hub.id, node);
  };

  for (const hub of freeHubs) {
    upsertHub(hub, hubSpawnNearMembers(hub.memberIds, byId, hub.kind));
  }
  for (const hub of pinnedHubs) {
    upsertHub(hub, hubSpawnNearMembers(hub.memberIds, byId, hub.kind));
  }

  return next;
}

export function graphToSimEdges(graph: TreeGraph): TreeSimEdge[] {
  return graph.edges.map((e) => ({
    id: e.id,
    fromId: e.fromId,
    toId: e.toId,
    rest: e.rest,
  }));
}

export function stepTreeSimulation(
  nodes: TreeSimNode[],
  edges: TreeSimEdge[],
  opts: {
    now: number;
    dt: number;
    draggingIds?: Set<string>;
    generationSort?: GenerationSortOpts | null;
  }
): TreeSimNode[] {
  const { now } = opts;
  const draggingIds = opts.draggingIds ?? new Set<string>();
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
      vx: 0,
      vy: 0,
    };
  });
  const byId = new Map(snapped.map((n) => [n.id, n]));

  const forces = new Map<string, { x: number; y: number }>();
  snapped.forEach((n) => forces.set(n.id, { x: 0, y: 0 }));
  const addForce = (id: string, fx: number, fy: number) => {
    let target = byId.get(id);
    // Pinned hubs don't move — pass the force through to their pin target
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
  };

  const linked = new Set<string>();
  const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  edges.forEach((edge) => {
    linked.add(pairKey(edge.fromId, edge.toId));
  });

  const repulseScale = 70;
  const repulseGain = 48;
  const repulseCut = 300;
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
      let distSq = dx * dx + dy * dy;
      if (distSq < 0.01) {
        dx = 0.4;
        dy = 0.1;
        distSq = dx * dx + dy * dy;
      }
      const dist = Math.sqrt(distSq);
      if (dist > repulseCut) {
        continue;
      }
      const birth = birthStrength(a, now) * birthStrength(b, now);
      const strength = sech(dist / repulseScale) * repulseGain * birth;
      addForce(a.id, (dx / dist) * strength, (dy / dist) * strength);
      addForce(b.id, (-dx / dist) * strength, (-dy / dist) * strength);
    }
  }

  const attach = (n: TreeSimNode) =>
    n.kind === "person"
      ? { x: n.x, y: n.y + TREE_CARD_H / 2 }
      : { x: n.x, y: n.y };

  const edgeScale = 42;
  const edgeGain = 36;
  // Extra linear pull once past rest so spokes can't creep forever under repulsion.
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
    const dist = Math.sqrt(dx * dx + dy * dy) || 0.001;
    const delta = dist - edge.rest;
    const birth =
      birthStrength(a, now) * birthStrength(b, now);
    const soft =
      (1 - sech(Math.abs(delta) / edgeScale)) * edgeGain;
    const stretch =
      delta > 0 ? delta * edgeStretchGain : 0;
    const strength = (soft + stretch) * birth;
    const signed = Math.sign(delta) * strength || 0;
    addForce(a.id, (dx / dist) * signed, (dy / dist) * signed);
    addForce(b.id, (-dx / dist) * signed, (-dy / dist) * signed);
  });

  if (generationSort && generationSort.generations.size) {
    let minG = Infinity;
    let maxG = -Infinity;
    generationSort.generations.forEach((g) => {
      minG = Math.min(minG, g);
      maxG = Math.max(maxG, g);
    });
    if (Number.isFinite(minG) && Number.isFinite(maxG)) {
      const rowScale = 40;
      const rowGain = 90;
      const rowStretchGain = 0.22;
      const mode = generationSort.mode || "vertical";
      if (mode === "radial") {
        snapped.forEach((node) => {
          if (node.kind !== "person" || node.pinned) {
            return;
          }
          const g = generationSort.generations.get(node.id);
          if (g === undefined) {
            return;
          }
          // Unit-1 circle for the oldest gen, then +1 radius step per generation.
          const targetR =
            (g - minG + 1) * generationSort.rowGap;
          const px = node.x;
          const py = node.y + TREE_CARD_H / 2;
          let dx = px - generationSort.centerX;
          let dy = py - generationSort.centerY;
          let dist = Math.sqrt(dx * dx + dy * dy);
          if (dist < 0.001) {
            // Dead center: nudge outward on +X so the ring can form.
            dx = 1;
            dy = 0;
            dist = 1;
          }
          const err = targetR - dist;
          const soft =
            (1 - sech(Math.abs(err) / rowScale)) * rowGain;
          const stretch = Math.abs(err) * rowStretchGain;
          const strength =
            (soft + stretch) * birthStrength(node, now);
          const signed = Math.sign(err) * strength || 0;
          addForce(
            node.id,
            (dx / dist) * signed,
            (dy / dist) * signed
          );
        });
      } else {
        const span = (maxG - minG) * generationSort.rowGap;
        const topRowY = generationSort.centerY - span / 2;
        snapped.forEach((node) => {
          if (node.kind !== "person" || node.pinned) {
            return;
          }
          const g = generationSort.generations.get(node.id);
          if (g === undefined) {
            return;
          }
          const targetCenterY =
            topRowY + (g - minG) * generationSort.rowGap;
          const centerY = node.y + TREE_CARD_H / 2;
          const err = targetCenterY - centerY;
          const soft =
            (1 - sech(Math.abs(err) / rowScale)) * rowGain;
          const stretch = Math.abs(err) * rowStretchGain;
          const strength =
            (soft + stretch) * birthStrength(node, now);
          addForce(node.id, 0, Math.sign(err) * strength || 0);
        });
      }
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
          x: anchor.x,
          y: anchor.y + offset,
        };
      }
      return { ...node, vx: 0, vy: 0 };
    }
    if (draggingIds.has(node.id)) {
      return { ...node, vx: 0, vy: 0 };
    }
    const f = forces.get(node.id) || { x: 0, y: 0 };
    return {
      ...node,
      vx: 0,
      vy: 0,
      x: node.x + f.x * MOTION_SCALE,
      y: node.y + f.y * MOTION_SCALE,
    };
  });
}

export function applySpawnPosition(
  nodes: TreeSimNode[],
  id: string,
  x: number,
  y: number,
  now: number,
  kind: TreeSimKind = "person"
): TreeSimNode[] {
  const found = nodes.some((n) => n.id === id);
  if (found) {
    return nodes.map((n) =>
      n.id === id ? { ...n, kind, x, y, vx: 0, vy: 0, birth: now } : n
    );
  }
  return [...nodes, { id, kind, x, y, vx: 0, vy: 0, birth: now }];
}

export function simBounds(
  nodes: TreeSimNode[],
  pad = 160
): { minX: number; minY: number; width: number; height: number } {
  if (!nodes.length) {
    return { minX: 0, minY: 0, width: 800, height: 600 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  nodes.forEach((n) => {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x);
    maxY = Math.max(maxY, n.y);
  });
  return {
    minX: minX - pad,
    minY: minY - pad,
    width: Math.max(400, maxX - minX + pad * 2 + TREE_NODE_W),
    height: Math.max(300, maxY - minY + pad * 2 + TREE_NODE_STACK_H),
  };
}

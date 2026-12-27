import { stepClusterSimulation, type ClusterSimDim } from "./clusterPhysics";
import { isMetaClusterId } from "./genreMeta";
import type { ClusterNode } from "./types";

/**
 * Two-tier genre physics:
 * - Meta rings (+ orphan leaves) interact with each other via standard cluster
 *   forces — same model as playlist / artist mode.
 * - Nested subgenres only interact with siblings under the same meta; they
 *   never push across metas. When a meta moves, its children ride along.
 */
export function stepGenreMetaSimulation(
  nodes: ClusterNode[],
  opts: {
    now: number;
    dim: ClusterSimDim;
    draggingIds?: Set<string>;
    centerX?: number;
    centerY?: number;
    centerZ?: number;
  }
): ClusterNode[] {
  if (nodes.length === 0) {
    return nodes;
  }

  const draggingIds = opts.draggingIds ?? new Set<string>();
  const metas = nodes.filter((n) => n.kind === "meta" || isMetaClusterId(n.id));
  const leaves = nodes.filter(
    (n) => !(n.kind === "meta" || isMetaClusterId(n.id))
  );
  const orphans = leaves.filter((n) => !n.parentMetaId);
  const byMeta = new Map<string, ClusterNode[]>();

  for (const leaf of leaves) {
    if (!leaf.parentMetaId) {
      continue;
    }
    const list = byMeta.get(leaf.parentMetaId);
    if (list) {
      list.push(leaf);
    } else {
      byMeta.set(leaf.parentMetaId, [leaf]);
    }
  }

  const prevMetaPos = new Map(
    metas.map((m) => [m.id, { x: m.x, y: m.y, z: m.z }] as const)
  );

  // 1) Top-level: metas (+ orphans) use the same physics as regular clusters.
  const topLevel = [...metas, ...orphans];
  const steppedTop = stepClusterSimulation(topLevel, {
    now: opts.now,
    dim: opts.dim,
    draggingIds,
    centerX: opts.centerX,
    centerY: opts.centerY,
    centerZ: opts.centerZ,
    // Match playlist/artist: center spring only in 3D.
    centerPull: opts.dim === 3,
  });
  const topById = new Map(steppedTop.map((n) => [n.id, n]));

  const nextMetas = metas.map((m) => {
    const stepped = topById.get(m.id) ?? m;
    return { ...stepped, kind: "meta" as const, parentMetaId: null };
  });
  const nextOrphans = orphans.map((o) => {
    const stepped = topById.get(o.id) ?? o;
    return { ...stepped, kind: "leaf" as const, parentMetaId: null };
  });
  const nextNested: ClusterNode[] = [];

  // 2) Per-meta: carry children with the meta, then sibling-only forces.
  for (const meta of nextMetas) {
    const prev = prevMetaPos.get(meta.id) ?? meta;
    const carryX = meta.x - prev.x;
    const carryY = meta.y - prev.y;
    const carryZ = meta.z - prev.z;

    const children = (byMeta.get(meta.id) ?? []).map((child) => {
      if (draggingIds.has(child.id)) {
        return { ...child, parentMetaId: meta.id, kind: "leaf" as const };
      }
      return {
        ...child,
        x: child.x + carryX,
        y: child.y + carryY,
        z: child.z + carryZ,
        parentMetaId: meta.id,
        kind: "leaf" as const,
      };
    });

    if (children.length === 0) {
      continue;
    }

    // Sibling repulsion only — local center is the meta, not the world.
    const steppedChildren = stepClusterSimulation(children, {
      now: opts.now,
      dim: opts.dim,
      draggingIds,
      centerX: meta.x,
      centerY: meta.y,
      centerZ: meta.z,
      centerPull: true,
    });

    let maxReach = 0;
    for (const child of steppedChildren) {
      let next: ClusterNode = {
        ...child,
        parentMetaId: meta.id,
        kind: "leaf",
      };

      if (!draggingIds.has(child.id)) {
        // Soft spring keeps the group attached to the meta interior.
        const dx = meta.x - next.x;
        const dy = meta.y - next.y;
        const dz = meta.z - next.z;
        next = {
          ...next,
          x: next.x + dx * 0.04,
          y: next.y + dy * 0.04,
          z: opts.dim === 3 ? next.z + dz * 0.04 : next.z,
        };
      }

      const dist = Math.hypot(next.x - meta.x, next.y - meta.y, next.z - meta.z);
      maxReach = Math.max(maxReach, dist + next.radius);

      // Soft clamp if a leaf drifts outside the meta ring.
      const limit = Math.max(meta.radius - next.radius - 8, next.radius + 4);
      if (!draggingIds.has(child.id) && dist > limit && dist > 1e-6) {
        const s = limit / dist;
        next = {
          ...next,
          x: meta.x + (next.x - meta.x) * s,
          y: meta.y + (next.y - meta.y) * s,
          z: meta.z + (next.z - meta.z) * s,
        };
      }
      nextNested.push(next);
    }

    // Grow / shrink meta ring to fit children.
    const fitted = Math.max(48, maxReach + 24);
    const metaIdx = nextMetas.findIndex((m) => m.id === meta.id);
    if (metaIdx >= 0 && !draggingIds.has(meta.id)) {
      nextMetas[metaIdx] = {
        ...nextMetas[metaIdx],
        radius: nextMetas[metaIdx].radius * 0.85 + fitted * 0.15,
      };
    }
  }

  return [...nextMetas, ...nextNested, ...nextOrphans];
}

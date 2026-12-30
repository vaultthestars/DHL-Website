import { hash01, paletteIndexForId } from "./palette";
import type {
  ClusterLinkSegment,
  ClusterMode,
  ClusterNode,
  MembershipSegment,
  MusicCue2LibraryStats,
  MusicCue2Song,
  SongDot,
} from "./types";

export type ClusterLayoutKind = "ring" | "disc" | "fibonacci-sphere";

/** Physics / layout world size (Family Tree–scale units for sech forces). */
export const WORLD_SIZE = 1000;
export const WORLD_CENTER = WORLD_SIZE * 0.5;

export function songClusterIds(
  song: MusicCue2Song,
  mode: ClusterMode
): string[] {
  if (mode === "artist") {
    const artist = song.artist.trim() || "Unknown Artist";
    return [artist];
  }
  if (mode === "genre") {
    const fromList = (song.genres ?? [])
      .map((g) => g.trim())
      .filter((g) => g && g.toLowerCase() !== "unknown");
    if (fromList.length > 0) {
      return fromList;
    }
    const genre = song.genre.trim();
    if (!genre || genre.toLowerCase() === "unknown") {
      return ["Unknown Genre"];
    }
    return [genre];
  }
  return song.playlists.length ? [...song.playlists] : ["__unlisted__"];
}

function clusterLabel(
  clusterId: string,
  mode: ClusterMode,
  stats: MusicCue2LibraryStats | null
): string {
  if (mode === "playlist") {
    if (clusterId === "__unlisted__") {
      return "Unlisted";
    }
    return stats?.playlistNames?.[clusterId] ?? clusterId;
  }
  if (mode === "genre" && clusterId === "Unknown Genre") {
    return "Unknown Genre";
  }
  return clusterId;
}

/** Visual / physics radius — stronger size cue so 1-song vs many-song artists read clearly. */
function radiusForMemberCount(count: number): number {
  const n = Math.max(1, count);
  // ~11 at 1 song, ~49 at 16, ~94 at 64, capped so huge libraries don't dominate.
  return Math.min(120, Math.max(11, 5 + Math.pow(n, 0.62) * 6.4));
}

function stableZ(id: string, span = 420): number {
  return (hash01(`${id}:z`) - 0.5) * 2 * span;
}

function collectClusterMeta(
  songs: MusicCue2Song[],
  mode: ClusterMode
): { ids: string[]; members: Map<string, number> } {
  const members = new Map<string, number>();
  for (const song of songs) {
    for (const id of songClusterIds(song, mode)) {
      members.set(id, (members.get(id) ?? 0) + 1);
    }
  }
  const ids = Array.from(members.keys()).sort((a, b) => {
    const diff = (members.get(b) ?? 0) - (members.get(a) ?? 0);
    if (diff !== 0) {
      return diff;
    }
    return a.localeCompare(b);
  });
  return { ids, members };
}

/** Even distribution on a sphere (golden-angle / Fibonacci lattice). */
function fibonacciSpherePoint(
  index: number,
  count: number,
  radius: number
): { x: number; y: number; z: number } {
  if (count <= 1) {
    return { x: 0, y: 0, z: 0 };
  }
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const y = 1 - (index / (count - 1)) * 2;
  const r = Math.sqrt(Math.max(0, 1 - y * y));
  const theta = goldenAngle * index;
  return {
    x: Math.cos(theta) * r * radius,
    y: y * radius,
    z: Math.sin(theta) * r * radius,
  };
}

/** Even fill of a disc (sunflower / Fermat spiral) — no empty center hole. */
function fibonacciDiscPoint(
  index: number,
  count: number,
  radius: number
): { x: number; y: number } {
  if (count <= 1) {
    return { x: 0, y: 0 };
  }
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const r = radius * Math.sqrt((index + 0.5) / count);
  const theta = index * goldenAngle;
  return {
    x: Math.cos(theta) * r,
    y: Math.sin(theta) * r,
  };
}

/** Initial cluster centers — disc / ring (2D) or Fibonacci sphere (3D). */
export function buildInitialClusters(
  songs: MusicCue2Song[],
  mode: ClusterMode,
  stats: MusicCue2LibraryStats | null,
  now = performance.now(),
  layout: ClusterLayoutKind = "ring"
): ClusterNode[] {
  if (songs.length === 0) {
    return [];
  }

  const { ids, members } = collectClusterMeta(songs, mode);
  const n = ids.length;
  const radii = ids.map((id) => radiusForMemberCount(members.get(id) ?? 1));
  const maxRadius = radii.reduce((m, r) => Math.max(m, r), 18);

  if (layout === "fibonacci-sphere") {
    // Sphere large enough that neighboring artist rings rarely collide.
    const sphereRadius = Math.max(
      280,
      maxRadius * 1.35 * Math.sqrt(Math.max(n, 1) / Math.PI) * 1.15
    );
    return ids.map((id, index) => {
      const count = members.get(id) ?? 1;
      const p = fibonacciSpherePoint(index, n, sphereRadius);
      return {
        id,
        label: clusterLabel(id, mode, stats),
        x: WORLD_CENTER + p.x,
        y: WORLD_CENTER + p.y,
        z: p.z,
        radius: radiusForMemberCount(count),
        memberCount: count,
        birth: now,
      };
    });
  }

  if (layout === "disc") {
    const discRadius = Math.max(
      160,
      maxRadius * 1.2 * Math.sqrt(Math.max(n, 1) / Math.PI) * 1.05
    );
    return ids.map((id, index) => {
      const count = members.get(id) ?? 1;
      const p = fibonacciDiscPoint(index, n, discRadius);
      return {
        id,
        label: clusterLabel(id, mode, stats),
        x: WORLD_CENTER + p.x,
        y: WORLD_CENTER + p.y,
        z: stableZ(id),
        radius: radiusForMemberCount(count),
        memberCount: count,
        birth: now,
      };
    });
  }

  // Playlist 2D: spread rings so the view doesn't open as a dense clump.
  const baseRing = Math.max(220, maxRadius * 1.2 * Math.sqrt(Math.max(n, 1) / Math.PI));
  return ids.map((id, index) => {
    const count = members.get(id) ?? 1;
    const t = n <= 1 ? 0 : index / n;
    const angle = t * Math.PI * 2 - Math.PI / 2;
    const ring =
      baseRing * (0.55 + (index % 7) * 0.12) + hash01(`${id}:ring`) * maxRadius;
    return {
      id,
      label: clusterLabel(id, mode, stats),
      x: WORLD_CENTER + Math.cos(angle) * ring,
      y: WORLD_CENTER + Math.sin(angle) * ring,
      z: stableZ(id),
      radius: radiusForMemberCount(count),
      memberCount: count,
      birth: now,
    };
  });
}

/**
 * Place songs from current cluster positions.
 * Single membership → offset inside the sphere; multi → average of those
 * cluster centers (meta rings never own songs — only leaf genres do).
 */
export function buildClusteredSongDots(
  songs: MusicCue2Song[],
  clusters: ClusterNode[],
  mode: ClusterMode
): SongDot[] {
  // Placement / membership use leaf clusters only (ignore meta parent rings).
  const leafById = new Map(
    clusters.filter((c) => c.kind !== "meta").map((c) => [c.id, c] as const)
  );

  return songs.map((song) => {
    const ids = songClusterIds(song, mode).filter((id) => leafById.has(id));
    let x = WORLD_CENTER;
    let y = WORLD_CENTER;
    let z = 0;

    if (ids.length === 1) {
      const cluster = leafById.get(ids[0])!;
      const theta = hash01(`${song.id}:th`) * Math.PI * 2;
      const phi = Math.acos(2 * hash01(`${song.id}:ph`) - 1);
      const radial = 0.2 + hash01(`${song.id}:rad`) * 0.7;
      const r = cluster.radius * radial;
      x = cluster.x + r * Math.sin(phi) * Math.cos(theta);
      y = cluster.y + r * Math.sin(phi) * Math.sin(theta);
      z = cluster.z + r * Math.cos(phi);
    } else if (ids.length > 1) {
      let sx = 0;
      let sy = 0;
      let sz = 0;
      for (const id of ids) {
        const cluster = leafById.get(id)!;
        sx += cluster.x;
        sy += cluster.y;
        sz += cluster.z;
      }
      x = sx / ids.length;
      y = sy / ids.length;
      z = sz / ids.length;
    } else {
      x = WORLD_CENTER + (hash01(`${song.id}:x`) - 0.5) * WORLD_SIZE * 0.8;
      y = WORLD_CENTER + (hash01(`${song.id}:y`) - 0.5) * WORLD_SIZE * 0.8;
      z = stableZ(song.id, 200);
    }

    return {
      song,
      x,
      y,
      z,
      colorIndex: paletteIndexForId(song.id),
      clusterIds: ids,
    };
  });
}

/** Segments from multi-cluster songs to each cluster, stopping at the sphere surface. */
export function buildMembershipSegments(
  dots: SongDot[],
  clusters: ClusterNode[]
): MembershipSegment[] {
  const byId = new Map(clusters.map((c) => [c.id, c]));
  const segments: MembershipSegment[] = [];

  for (const dot of dots) {
    if (dot.clusterIds.length < 2) {
      continue;
    }
    for (const clusterId of dot.clusterIds) {
      const cluster = byId.get(clusterId);
      if (!cluster) {
        continue;
      }
      const dx = cluster.x - dot.x;
      const dy = cluster.y - dot.y;
      const dz = cluster.z - dot.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist < 1e-6) {
        continue;
      }
      // Stop slightly outside the stroke so lines don't bleed into the fill.
      const edgeT = Math.max(0, (dist - cluster.radius - 2) / dist);
      segments.push({
        x1: dot.x,
        y1: dot.y,
        z1: dot.z,
        x2: dot.x + dx * edgeT,
        y2: dot.y + dy * edgeT,
        z2: dot.z + dz * edgeT,
      });
    }
  }

  return segments;
}

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

function segmentsFromSharedCounts(
  shared: Map<string, number>,
  byId: Map<string, ClusterNode>
): ClusterLinkSegment[] {
  let maxShared = 1;
  shared.forEach((count) => {
    maxShared = Math.max(maxShared, count);
  });

  const segments: ClusterLinkSegment[] = [];
  shared.forEach((count, key) => {
    const [aId, bId] = key.split("|");
    const a = byId.get(aId);
    const b = byId.get(bId);
    if (!a || !b) {
      return;
    }
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 1e-6) {
      return;
    }
    const ux = dx / dist;
    const uy = dy / dist;
    const uz = dz / dist;
    const pad = 2;
    segments.push({
      aId,
      bId,
      sharedCount: count,
      weight: count / maxShared,
      x1: a.x + ux * (a.radius + pad),
      y1: a.y + uy * (a.radius + pad),
      z1: a.z + uz * (a.radius + pad),
      x2: b.x - ux * (b.radius + pad),
      y2: b.y - uy * (b.radius + pad),
      z2: b.z - uz * (b.radius + pad),
    });
  });

  return segments;
}

/**
 * One segment per pair of clusters that share ≥1 song.
 * Ends sit on each sphere surface (along the center–center line).
 */
export function buildClusterLinkSegments(
  songs: MusicCue2Song[],
  clusters: ClusterNode[],
  mode: ClusterMode
): ClusterLinkSegment[] {
  if (clusters.length < 2 || songs.length === 0) {
    return [];
  }

  const byId = new Map(clusters.map((c) => [c.id, c]));
  const shared = new Map<string, number>();

  for (const song of songs) {
    const ids = songClusterIds(song, mode).filter((id) => byId.has(id));
    if (ids.length < 2) {
      continue;
    }
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        const key = pairKey(ids[i], ids[j]);
        shared.set(key, (shared.get(key) ?? 0) + 1);
      }
    }
  }

  return segmentsFromSharedCounts(shared, byId);
}

/**
 * Genre-mode links:
 * - Same meta → edge between the two leaf subgenres (inside that meta ring).
 * - Different metas → edge between the meta rings (not the leaves).
 * - Orphan leaves (no meta) act as their own top-level endpoint.
 * Brightness scales with how many songs reinforce the edge (once per song).
 */
export function buildGenreLinkSegments(
  songs: MusicCue2Song[],
  clusters: ClusterNode[]
): ClusterLinkSegment[] {
  if (clusters.length < 2 || songs.length === 0) {
    return [];
  }

  const byId = new Map(clusters.map((c) => [c.id, c]));
  const leafById = new Map(
    clusters.filter((c) => c.kind !== "meta").map((c) => [c.id, c] as const)
  );
  const shared = new Map<string, number>();

  for (const song of songs) {
    const leafIds = songClusterIds(song, "genre").filter((id) =>
      leafById.has(id)
    );
    if (leafIds.length < 2) {
      continue;
    }

    // One contribution per song per logical edge (avoid double-counting
    // multiple leaf pairs that collapse to the same meta↔meta link).
    const songEdges = new Set<string>();
    for (let i = 0; i < leafIds.length; i += 1) {
      for (let j = i + 1; j < leafIds.length; j += 1) {
        const a = leafById.get(leafIds[i])!;
        const b = leafById.get(leafIds[j])!;
        const metaA = a.parentMetaId ?? null;
        const metaB = b.parentMetaId ?? null;

        let endA: string;
        let endB: string;
        if (metaA && metaB && metaA === metaB) {
          // Intra-meta: connect the two subgenres.
          endA = a.id;
          endB = b.id;
        } else {
          // Cross-meta (or orphan): connect top-level endpoints.
          endA = metaA ?? a.id;
          endB = metaB ?? b.id;
        }
        if (endA === endB) {
          continue;
        }
        if (!byId.has(endA) || !byId.has(endB)) {
          continue;
        }
        songEdges.add(pairKey(endA, endB));
      }
    }

    songEdges.forEach((key) => {
      shared.set(key, (shared.get(key) ?? 0) + 1);
    });
  }

  return segmentsFromSharedCounts(shared, byId);
}

export function hitTestCluster2d(
  worldX: number,
  worldY: number,
  clusters: ClusterNode[],
  pad = 10
): ClusterNode | null {
  let best: ClusterNode | null = null;
  let bestScore = Infinity;
  for (const cluster of clusters) {
    const d = Math.hypot(cluster.x - worldX, cluster.y - worldY);
    const outer = cluster.radius + pad;
    const inner = Math.max(0, cluster.radius - pad * 1.6);
    if (d <= outer) {
      const ringDist = Math.abs(d - cluster.radius);
      const score = d <= inner ? ringDist + 14 : ringDist;
      if (score < bestScore) {
        bestScore = score;
        best = cluster;
      }
    }
  }
  return best;
}

/**
 * Hit-test for dragging. Nested genre leaves are ignored (not draggable).
 * Meta clusters use their full disk so subgenres inside can't steal the grab.
 */
export function hitTestDraggableCluster2d(
  worldX: number,
  worldY: number,
  clusters: ClusterNode[],
  pad = 10
): ClusterNode | null {
  // Prefer the smallest meta whose filled disk contains the point.
  let bestMeta: ClusterNode | null = null;
  let bestMetaRadius = Infinity;
  for (const cluster of clusters) {
    if (cluster.kind !== "meta") {
      continue;
    }
    const d = Math.hypot(cluster.x - worldX, cluster.y - worldY);
    if (d <= cluster.radius + pad && cluster.radius < bestMetaRadius) {
      bestMeta = cluster;
      bestMetaRadius = cluster.radius;
    }
  }
  if (bestMeta) {
    return bestMeta;
  }

  // Orphans / playlist-artist rings — skip nested leaves under a meta.
  const topLevel = clusters.filter(
    (cluster) => cluster.kind !== "meta" && !cluster.parentMetaId
  );
  return hitTestCluster2d(worldX, worldY, topLevel, pad);
}

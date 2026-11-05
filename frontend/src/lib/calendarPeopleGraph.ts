import type { IcalPerson } from "./icalParse";

export type GraphNodeKind = "person" | "meeting";

export type GraphNode = {
  id: string;
  kind: GraphNodeKind;
  label: string;
  /** Meeting UID when kind=meeting; email when person. */
  key: string;
  weight: number;
};

export type GraphEdge = {
  id: string;
  fromId: string;
  toId: string;
};

export type PeopleMeetingGraph = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** personId → meeting node ids */
  meetingsByPerson: Record<string, string[]>;
  /** meetingUid → person ids (raw, pre-cap) */
  peopleByMeeting: Record<string, string[]>;
};

export type SimNode2D = {
  id: string;
  kind: GraphNodeKind;
  label: string;
  key: string;
  weight: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  anchorX: number;
  anchorY: number;
  r: number;
};

const MEETING_PREFIX = "m:";
const PERSON_PREFIX = "p:";

export function meetingNodeId(uid: string): string {
  return `${MEETING_PREFIX}${uid}`;
}

export function personNodeId(email: string): string {
  return `${PERSON_PREFIX}${email}`;
}

export function uidFromMeetingNodeId(id: string): string | null {
  return id.startsWith(MEETING_PREFIX) ? id.slice(MEETING_PREFIX.length) : null;
}

export function emailFromPersonNodeId(id: string): string | null {
  return id.startsWith(PERSON_PREFIX) ? id.slice(PERSON_PREFIX.length) : null;
}

export function buildPeopleMeetingGraph(
  peopleByUid: Record<string, IcalPerson[]>,
  summaryByUid: Record<string, string>,
  options?: {
    ownerEmail?: string | null;
    /** Drop meetings with more people than this (mega all-hands). */
    maxMeetingSize?: number;
    /** Keep the N densest remaining meetings. */
    maxMeetings?: number;
    /** Require at least this many non-owner people. */
    minPeople?: number;
  }
): PeopleMeetingGraph {
  const owner = (options?.ownerEmail || "").toLowerCase() || null;
  const maxMeetingSize = options?.maxMeetingSize ?? 36;
  const maxMeetings = options?.maxMeetings ?? 260;
  const minPeople = options?.minPeople ?? 1;

  type Cand = { uid: string; people: IcalPerson[]; summary: string };
  const candidates: Cand[] = [];

  Object.keys(peopleByUid).forEach((uid) => {
    const people = (peopleByUid[uid] || []).filter((p) => p.id !== owner);
    if (people.length < minPeople) {
      return;
    }
    if (people.length > maxMeetingSize) {
      return;
    }
    candidates.push({
      uid,
      people,
      summary: summaryByUid[uid] || "(untitled)",
    });
  });

  candidates.sort((a, b) => b.people.length - a.people.length);
  const kept = candidates.slice(0, maxMeetings);

  const personWeight = new Map<string, number>();
  const personLabel = new Map<string, string>();
  const edges: GraphEdge[] = [];
  const nodes: GraphNode[] = [];
  const meetingsByPerson: Record<string, string[]> = {};
  const peopleByMeeting: Record<string, string[]> = {};

  for (const meeting of kept) {
    const mid = meetingNodeId(meeting.uid);
    nodes.push({
      id: mid,
      kind: "meeting",
      label: meeting.summary,
      key: meeting.uid,
      weight: meeting.people.length,
    });
    peopleByMeeting[meeting.uid] = meeting.people.map((p) => p.id);

    for (const person of meeting.people) {
      personWeight.set(person.id, (personWeight.get(person.id) || 0) + 1);
      if (!personLabel.has(person.id)) {
        personLabel.set(person.id, person.label);
      }
      const pid = personNodeId(person.id);
      edges.push({
        id: `${mid}|${pid}`,
        fromId: mid,
        toId: pid,
      });
      if (!meetingsByPerson[person.id]) {
        meetingsByPerson[person.id] = [];
      }
      meetingsByPerson[person.id].push(mid);
    }
  }

  Array.from(personWeight.entries()).forEach(([email, weight]) => {
    nodes.push({
      id: personNodeId(email),
      kind: "person",
      label: personLabel.get(email) || email,
      key: email,
      weight,
    });
  });

  return { nodes, edges, meetingsByPerson, peopleByMeeting };
}

/** Static bipartite-ish anchors: meetings in an inner ellipse, people on an outer ring. */
export function layoutGraphAnchors(
  nodes: GraphNode[],
  width: number,
  height: number
): Map<string, { x: number; y: number; r: number }> {
  const cx = width / 2;
  const cy = height / 2;
  const meetings = nodes.filter((n) => n.kind === "meeting");
  const people = nodes.filter((n) => n.kind === "person");
  const out = new Map<string, { x: number; y: number; r: number }>();

  const innerRx = Math.min(width, height) * 0.22;
  const innerRy = Math.min(width, height) * 0.18;
  meetings.forEach((node, i) => {
    const t = (i / Math.max(1, meetings.length)) * Math.PI * 2;
    const jitter = ((i * 17) % 7) * 0.01;
    out.set(node.id, {
      x: cx + Math.cos(t + jitter) * innerRx,
      y: cy + Math.sin(t + jitter) * innerRy,
      r: Math.max(3.5, Math.min(9, 2.8 + Math.sqrt(node.weight))),
    });
  });

  const outerR = Math.min(width, height) * 0.42;
  people.forEach((node, i) => {
    const t = (i / Math.max(1, people.length)) * Math.PI * 2 - Math.PI / 2;
    out.set(node.id, {
      x: cx + Math.cos(t) * outerR,
      y: cy + Math.sin(t) * outerR * 0.92,
      r: Math.max(4, Math.min(11, 3.2 + Math.sqrt(node.weight) * 1.1)),
    });
  });

  return out;
}

export function syncSimNodes(
  prev: SimNode2D[],
  nodes: GraphNode[],
  anchors: Map<string, { x: number; y: number; r: number }>
): SimNode2D[] {
  const prevById = new Map(prev.map((n) => [n.id, n]));
  return nodes.map((node) => {
    const anchor = anchors.get(node.id) || { x: 0, y: 0, r: 5 };
    const existing = prevById.get(node.id);
    if (existing) {
      return {
        ...existing,
        kind: node.kind,
        label: node.label,
        key: node.key,
        weight: node.weight,
        anchorX: anchor.x,
        anchorY: anchor.y,
        r: anchor.r,
      };
    }
    return {
      id: node.id,
      kind: node.kind,
      label: node.label,
      key: node.key,
      weight: node.weight,
      x: anchor.x,
      y: anchor.y,
      vx: 0,
      vy: 0,
      anchorX: anchor.x,
      anchorY: anchor.y,
      r: anchor.r,
    };
  });
}

export type PhysicsStepResult = {
  nodes: SimNode2D[];
  /** True when kinetic energy is low enough to pause the sim. */
  settled: boolean;
  /** Mean |F| from each term — used to diagnose residual jitter. */
  debug?: { repulse: number; edge: number };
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

const EDGE_REST = 100;

/**
 * Simple force layout:
 * - Linked nodes ease toward ~100px via (1-sech) so force → 0 at rest
 * - Unlinked nodes loosely repel via sech(dist)
 */
export function stepGraphPhysics(
  nodes: SimNode2D[],
  edges: GraphEdge[],
  opts: {
    dt: number;
    physicsEnabled: boolean;
    width: number;
    height: number;
    clampToView?: boolean;
    highlightIds?: Set<string>;
    cooling?: number;
  }
): PhysicsStepResult {
  const dt = Math.min(0.032, Math.max(0.008, opts.dt));
  const { physicsEnabled, width, height } = opts;
  const clampToView = opts.clampToView !== false;

  if (!physicsEnabled) {
    let moving = false;
    const next = nodes.map((node) => {
      const x = node.x + (node.anchorX - node.x) * 0.18;
      const y = node.y + (node.anchorY - node.y) * 0.18;
      if (Math.abs(x - node.x) + Math.abs(y - node.y) > 0.05) {
        moving = true;
      }
      return { ...node, x, y, vx: 0, vy: 0 };
    });
    return { nodes: next, settled: !moving };
  }

  // Accumulate every contribution, then move by their average (not the sum).
  const forces = new Map<string, { x: number; y: number; n: number }>();
  nodes.forEach((n) => forces.set(n.id, { x: 0, y: 0, n: 0 }));
  const add = (id: string, fx: number, fy: number) => {
    const f = forces.get(id);
    if (!f) {
      return;
    }
    f.x += fx;
    f.y += fy;
    f.n += 1;
  };

  // Linked pairs are handled only by the edge term (avoids spring↔repulse fight)
  const linked = new Set<string>();
  edges.forEach((edge) => {
    const a = edge.fromId;
    const b = edge.toId;
    linked.add(a < b ? `${a}|${b}` : `${b}|${a}`);
  });
  const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

  // Loose sech repulsion (grid-bucketed), skip edge-linked pairs
  const cell = 48;
  const buckets = new Map<string, SimNode2D[]>();
  const keyFor = (x: number, y: number) =>
    `${Math.floor(x / cell)}:${Math.floor(y / cell)}`;
  nodes.forEach((node) => {
    const k = keyFor(node.x, node.y);
    const list = buckets.get(k);
    if (list) {
      list.push(node);
    } else {
      buckets.set(k, [node]);
    }
  });

  const repulseScale = 40;
  const repulseGain = 42;
  let repulseMag = 0;
  let repulseN = 0;
  nodes.forEach((a) => {
    const gx = Math.floor(a.x / cell);
    const gy = Math.floor(a.y / cell);
    for (let ox = -2; ox <= 2; ox += 1) {
      for (let oy = -2; oy <= 2; oy += 1) {
        const list = buckets.get(`${gx + ox}:${gy + oy}`);
        if (!list) {
          continue;
        }
        for (const b of list) {
          if (b.id <= a.id) {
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
          if (dist > 160) {
            continue;
          }
          const strength = sech(dist / repulseScale) * repulseGain;
          repulseMag += strength;
          repulseN += 1;
          add(a.id, (dx / dist) * strength, (dy / dist) * strength);
          add(b.id, (-dx / dist) * strength, (-dy / dist) * strength);
        }
      }
    }
  });

  // Edges: closer than 100 → ease apart; farther → ease together.
  // Strength = (1 - sech(|δ|/s)) so force is ~0 near rest and grows smoothly.
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edgeScale = 28; // |δ|/28 ≈ how fast 1-sech rises
  const edgeGain = 18;
  let edgeMag = 0;
  let edgeN = 0;
  edges.forEach((edge) => {
    const a = byId.get(edge.fromId);
    const b = byId.get(edge.toId);
    if (!a || !b) {
      return;
    }
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.sqrt(dx * dx + dy * dy) || 0.001;
    const delta = dist - EDGE_REST;
    const strength = (1 - sech(Math.abs(delta) / edgeScale)) * edgeGain;
    // delta > 0 (too far): pull together; delta < 0 (too close): push apart
    const signed = Math.sign(delta) * strength;
    edgeMag += strength;
    edgeN += 1;
    add(a.id, (dx / dist) * signed, (dy / dist) * signed);
    add(b.id, (-dx / dist) * signed, (-dy / dist) * signed);
  });

  const pad = 14;
  let energy = 0;
  const next = nodes.map((node) => {
    const f = forces.get(node.id) || { x: 0, y: 0, n: 0 };
    const inv = f.n > 0 ? 1 / f.n : 0;
    const ax = f.x * inv;
    const ay = f.y * inv;
    // Average force → velocity; damping keeps residual buzz down
    let vx = (node.vx + ax * dt * 36) * 0.9;
    let vy = (node.vy + ay * dt * 36) * 0.9;
    const speed = Math.sqrt(vx * vx + vy * vy);
    if (speed > 10) {
      vx = (vx / speed) * 10;
      vy = (vy / speed) * 10;
    }
    if (speed < 0.05) {
      vx = 0;
      vy = 0;
    }
    energy += vx * vx + vy * vy;
    let x = node.x + vx * dt * 36;
    let y = node.y + vy * dt * 36;
    if (clampToView) {
      x = Math.max(pad, Math.min(width - pad, x));
      y = Math.max(pad, Math.min(height - pad, y));
    }
    return { ...node, x, y, vx, vy };
  });

  return {
    nodes: next,
    settled: energy < nodes.length * 0.0012,
    debug: {
      repulse: repulseN ? repulseMag / repulseN : 0,
      edge: edgeN ? edgeMag / edgeN : 0,
    },
  };
}

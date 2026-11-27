/** Family tree persistence — structure in one store, media blobs in another. */

export type FieldType =
  | "text"
  | "longtext"
  | "number"
  | "date"
  | "daterange"
  | "photo"
  | "video"
  | "citylist"
  | "stringlist";

export type SchemaField = {
  id: string;
  label: string;
  type: FieldType;
};

export type CityStay = {
  city: string;
  start: string;
  end: string;
};

/** parent: fromId → toId (parent → child). spouse/sibling: undirected pair. */
export type RelationKind = "parent" | "spouse" | "sibling";

export type TreeRelation = {
  id: string;
  kind: RelationKind;
  fromId: string;
  toId: string;
  /** Past relationships render as dashed connectors. */
  past: boolean;
};

export type PersonNode = {
  id: string;
  siblingOrder: number;
  /** Name shown on the tree tile. */
  displayName: string;
  thumbnailId: string | null;
  galleryIds: string[];
  /** Values keyed by schema field id. */
  fields: Record<string, unknown>;
  /** Free-layout position (physics / drag). */
  x?: number;
  y?: number;
  /**
   * Hierarchical generation within this person's connected component.
   * 0 = oldest generation in that component after normalization.
   */
  generation?: number;
  /** Sheet / form provenance (text sync). */
  source?: string;
  formTimestamp?: string;
  parent1Name?: string;
  parent2Name?: string;
  spouseName?: string;
};

export type FamilyTreeData = {
  schema: SchemaField[];
  nodes: PersonNode[];
  relations: TreeRelation[];
  updatedAt: number;
};

const IDB_NAME = "dhl-family-tree";
const IDB_VERSION = 1;
const STORE_TREE = "tree";
const STORE_MEDIA = "media";
const TREE_KEY = "main";

export const FAMILY_TREE_PASSWORD = "L33F4m1lyTr33!";
export const FAMILY_TREE_SESSION_KEY = "dhl-family-tree-unlocked";

/** Starter schema only — Edit fields / Forms own the real field list. */
export function defaultSchema(): SchemaField[] {
  return [
    { id: "en_first", label: "English first name", type: "text" },
    { id: "en_middle", label: "English middle name", type: "text" },
    { id: "en_last", label: "English last name", type: "text" },
    { id: "zh_name", label: "Chinese name", type: "text" },
    { id: "lifespan", label: "Lifespan", type: "daterange" },
    { id: "cities", label: "Cities lived in", type: "citylist" },
    { id: "occupations", label: "Occupations", type: "stringlist" },
    { id: "other", label: "Other details", type: "longtext" },
  ];
}

export function emptyTree(): FamilyTreeData {
  const rootId = newId();
  return {
    schema: defaultSchema(),
    nodes: [
      {
        id: rootId,
        siblingOrder: 0,
        displayName: "Family root",
        thumbnailId: null,
        galleryIds: [],
        fields: {},
        generation: 0,
      },
    ],
    relations: [],
    updatedAt: Date.now(),
  };
}

export function newId(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `n_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_TREE)) {
        db.createObjectStore(STORE_TREE);
      }
      if (!db.objectStoreNames.contains(STORE_MEDIA)) {
        db.createObjectStore(STORE_MEDIA);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IDB open failed"));
  });
}

/** Migrate legacy parentId-based trees into relations. */
export function normalizeTree(raw: unknown): FamilyTreeData {
  if (!raw || typeof raw !== "object") {
    return emptyTree();
  }
  const data = raw as {
    schema?: SchemaField[];
    nodes?: Array<PersonNode & { parentId?: string | null }>;
    relations?: TreeRelation[];
    updatedAt?: number;
  };
  if (!Array.isArray(data.nodes) || !data.nodes.length) {
    return emptyTree();
  }

  const schema = Array.isArray(data.schema) ? data.schema : defaultSchema();
  let relations: TreeRelation[] = Array.isArray(data.relations)
    ? data.relations.map((r) => ({
        id: r.id || newId(),
        kind: r.kind,
        fromId: r.fromId,
        toId: r.toId,
        past: Boolean(r.past),
      }))
    : [];

  const hasLegacyParent = data.nodes.some(
    (n) => n.parentId != null && n.parentId !== undefined
  );
  if (!relations.length && hasLegacyParent) {
    for (const n of data.nodes) {
      if (n.parentId) {
        relations.push({
          id: newId(),
          kind: "parent",
          fromId: n.parentId,
          toId: n.id,
          past: false,
        });
      }
    }
  }

  const nodeIds = new Set(data.nodes.map((n) => n.id));
  relations = relations.filter(
    (r) => nodeIds.has(r.fromId) && nodeIds.has(r.toId) && r.fromId !== r.toId
  );

  const nodes: PersonNode[] = data.nodes.map((n) => {
    const person = n as PersonNode;
    return {
      id: n.id,
      siblingOrder: typeof n.siblingOrder === "number" ? n.siblingOrder : 0,
      displayName: n.displayName || "Untitled",
      thumbnailId: n.thumbnailId ?? null,
      galleryIds: Array.isArray(n.galleryIds) ? n.galleryIds : [],
      fields: n.fields && typeof n.fields === "object" ? n.fields : {},
      x: typeof n.x === "number" && Number.isFinite(n.x) ? n.x : undefined,
      y: typeof n.y === "number" && Number.isFinite(n.y) ? n.y : undefined,
      generation:
        typeof person.generation === "number" &&
        Number.isFinite(person.generation)
          ? person.generation
          : undefined,
      source: typeof person.source === "string" ? person.source : undefined,
      formTimestamp:
        typeof person.formTimestamp === "string"
          ? person.formTimestamp
          : undefined,
      parent1Name:
        typeof person.parent1Name === "string" ? person.parent1Name : undefined,
      parent2Name:
        typeof person.parent2Name === "string" ? person.parent2Name : undefined,
      spouseName:
        typeof person.spouseName === "string" ? person.spouseName : undefined,
    };
  });

  return assignGenerations({
    schema,
    nodes,
    relations,
    updatedAt: typeof data.updatedAt === "number" ? data.updatedAt : Date.now(),
  });
}

async function loadTreeLocal(): Promise<FamilyTreeData> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_TREE, "readonly");
    const req = tx.objectStore(STORE_TREE).get(TREE_KEY);
    req.onsuccess = () => {
      resolve(normalizeTree(req.result));
    };
    req.onerror = () => reject(req.error || new Error("IDB read failed"));
  });
}

async function saveTreeLocal(data: FamilyTreeData): Promise<FamilyTreeData> {
  const db = await openDb();
  const payload: FamilyTreeData = {
    ...normalizeTree(data),
    updatedAt: Date.now(),
  };
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_TREE, "readwrite");
    tx.objectStore(STORE_TREE).put(payload, TREE_KEY);
    tx.oncomplete = () => resolve(payload);
    tx.onerror = () => reject(tx.error || new Error("IDB write failed"));
  });
}

function mergeMediaFromLocal(
  remote: FamilyTreeData,
  local: FamilyTreeData
): FamilyTreeData {
  const localById = new Map(local.nodes.map((n) => [n.id, n]));
  return {
    ...remote,
    nodes: remote.nodes.map((node) => {
      const prev = localById.get(node.id);
      if (!prev) {
        return node;
      }
      return {
        ...node,
        thumbnailId: node.thumbnailId || prev.thumbnailId,
        galleryIds: node.galleryIds?.length ? node.galleryIds : prev.galleryIds,
      };
    }),
  };
}

/**
 * Prefer Google Sheets text data when the API is configured; always keep a
 * local IndexedDB copy (and local media blobs). Layout + text round-trip
 * through the sheet; photos/videos stay on-device.
 *
 * On load: pull sheet → import any new Form Responses → keep local media ids.
 */
export async function loadTree(): Promise<{
  tree: FamilyTreeData;
  sheets?: { configured: boolean; canWrite?: boolean; importedForms?: number };
}> {
  const local = await loadTreeLocal();
  try {
    const api = await import("./familyTreeSheetsApi");
    const { tree: remoteRaw, status } = await api.fetchFamilyTreeFromSheets();
    const remote = normalizeTree(remoteRaw);
    let importedForms = 0;
    // Union local + sheet people/edges so web-added nodes aren't dropped on
    // reload, while sheet-only people still appear. Form sync only fills fields.
    const peopleById = new Map<string, (typeof local.nodes)[number]>();
    for (const n of remote.nodes) {
      peopleById.set(n.id, n);
    }
    for (const n of local.nodes) {
      const prev = peopleById.get(n.id);
      peopleById.set(
        n.id,
        prev
          ? {
              ...prev,
              ...n,
              fields: { ...prev.fields, ...n.fields },
              thumbnailId: n.thumbnailId || prev.thumbnailId,
              galleryIds: n.galleryIds?.length ? n.galleryIds : prev.galleryIds,
            }
          : n
      );
    }
    const relationsById = new Map<string, (typeof local.relations)[number]>();
    for (const r of remote.relations || []) {
      relationsById.set(r.id, r);
    }
    for (const r of local.relations || []) {
      relationsById.set(r.id, r);
    }
    const treeForSync: FamilyTreeData = {
      ...remote,
      nodes: Array.from(peopleById.values()),
      relations: Array.from(relationsById.values()),
      schema:
        local.schema?.length >= remote.schema.length
          ? local.schema
          : remote.schema,
    };
    let afterForms = treeForSync;
    try {
      const synced = await api.syncFamilyTreeFormResponses(treeForSync);
      afterForms = normalizeTree(synced.tree);
      // Form sync must not invent edges — keep the unioned structure.
      afterForms = {
        ...afterForms,
        relations: treeForSync.relations,
      };
      importedForms = synced.imported;
    } catch {
      // Form tab may be missing — sheet People/Structure still count.
    }
    const merged = mergeMediaFromLocal(afterForms, local);
    await saveTreeLocal(merged);
    // Push web-side people/structure back so Sheets stays the shared source.
    if (status.canWrite) {
      try {
        const { pushFamilyTreeToSheets } = api;
        await pushFamilyTreeToSheets(merged);
      } catch {
        // Read path still works if write fails.
      }
    }
    return {
      tree: merged,
      sheets: {
        configured: true,
        canWrite: status.canWrite,
        importedForms,
      },
    };
  } catch {
    return { tree: local, sheets: { configured: false } };
  }
}

export type SaveTreeResult = {
  local: true;
  sheets: boolean;
  sheetsError?: string;
};

export async function saveTree(data: FamilyTreeData): Promise<SaveTreeResult> {
  const payload = await saveTreeLocal(data);
  try {
    const { pushFamilyTreeToSheets } = await import("./familyTreeSheetsApi");
    const remote = await pushFamilyTreeToSheets(payload);
    await saveTreeLocal(remote);
    return { local: true, sheets: true };
  } catch (err) {
    // Sheets optional until a service account is configured — local save still wins.
    return {
      local: true,
      sheets: false,
      sheetsError: err instanceof Error ? err.message : "Sheets save failed",
    };
  }
}

export async function putMedia(blob: Blob): Promise<string> {
  const id = newId();
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MEDIA, "readwrite");
    tx.objectStore(STORE_MEDIA).put(blob, id);
    tx.oncomplete = () => resolve(id);
    tx.onerror = () => reject(tx.error || new Error("media write failed"));
  });
}

export async function getMedia(id: string): Promise<Blob | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MEDIA, "readonly");
    const req = tx.objectStore(STORE_MEDIA).get(id);
    req.onsuccess = () => resolve((req.result as Blob | undefined) || null);
    req.onerror = () => reject(req.error || new Error("media read failed"));
  });
}

export async function deleteMedia(id: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MEDIA, "readwrite");
    tx.objectStore(STORE_MEDIA).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("media delete failed"));
  });
}

export function blankPerson(partial?: Partial<PersonNode>): PersonNode {
  const id = partial?.id || newId();
  return {
    siblingOrder: 0,
    displayName: "New person",
    thumbnailId: null,
    galleryIds: [],
    fields: {},
    generation: 0,
    ...partial,
    id,
  };
}

/** Undirected neighbors through any family relation. */
function relationNeighbors(data: FamilyTreeData, nodeId: string): string[] {
  const out: string[] = [];
  for (const r of data.relations) {
    if (r.fromId === nodeId) {
      out.push(r.toId);
    } else if (r.toId === nodeId) {
      out.push(r.fromId);
    }
  }
  return out;
}

/** Same-generation peers: spouses, sibling-edge group, and shared-parent kids. */
function sameGenerationPeers(data: FamilyTreeData, nodeId: string): string[] {
  const peers = new Set<string>();
  for (const id of spousesOf(data, nodeId)) {
    peers.add(id);
  }
  for (const id of siblingGroupOf(data, nodeId)) {
    if (id !== nodeId) {
      peers.add(id);
    }
  }
  for (const p of parentsOf(data, nodeId)) {
    for (const kid of childrenOf(data, p)) {
      if (kid.id !== nodeId) {
        peers.add(kid.id);
      }
    }
  }
  return Array.from(peers);
}

/**
 * Assign generation numbers per connected component.
 * Seed a node at 0, propagate to spouses/siblings (G), children (G+1),
 * parents (G-1), then shift so the minimum in each component is 0.
 */
export function assignGenerations(data: FamilyTreeData): FamilyTreeData {
  if (!data.nodes.length) {
    return data;
  }
  const gen = new Map<string, number>();
  const visitedComponent = new Set<string>();

  const componentOf = (seed: string): string[] => {
    const ids: string[] = [];
    const stack = [seed];
    const seen = new Set<string>([seed]);
    while (stack.length) {
      const cur = stack.pop()!;
      ids.push(cur);
      for (const n of relationNeighbors(data, cur)) {
        if (!seen.has(n)) {
          seen.add(n);
          stack.push(n);
        }
      }
    }
    return ids;
  };

  for (const person of data.nodes) {
    if (visitedComponent.has(person.id)) {
      continue;
    }
    const component = componentOf(person.id);
    component.forEach((id) => visitedComponent.add(id));

    // 1) Seed a random (stable) node at 0
    const start = component.slice().sort()[0];
    gen.set(start, 0);

    const completed = new Set<string>();
    // Nodes that have a generation but are not yet completed
    const pending: string[] = [start];
    const pendingSet = new Set<string>([start]);

    while (pending.length) {
      const focus = pending.shift()!;
      pendingSet.delete(focus);
      if (completed.has(focus)) {
        continue;
      }
      const G = gen.get(focus);
      if (G === undefined) {
        continue;
      }

      const offer = (id: string, value: number) => {
        if (gen.has(id)) {
          return;
        }
        gen.set(id, value);
        if (!completed.has(id) && !pendingSet.has(id)) {
          pending.push(id);
          pendingSet.add(id);
        }
      };

      for (const peer of sameGenerationPeers(data, focus)) {
        offer(peer, G);
      }
      for (const child of childrenOf(data, focus)) {
        offer(child.id, G + 1);
      }
      for (const parentId of parentsOf(data, focus)) {
        offer(parentId, G - 1);
      }

      completed.add(focus);
    }

    // Any isolated leftovers in the component (shouldn't happen) → 0
    for (const id of component) {
      if (!gen.has(id)) {
        gen.set(id, 0);
      }
    }

    // Normalize so generations are ≥ 0 within this component
    let minG = Infinity;
    for (const id of component) {
      minG = Math.min(minG, gen.get(id)!);
    }
    if (Number.isFinite(minG) && minG !== 0) {
      for (const id of component) {
        gen.set(id, gen.get(id)! - minG);
      }
    }
  }

  return {
    ...data,
    nodes: data.nodes.map((n) => ({
      ...n,
      generation: gen.get(n.id) ?? 0,
    })),
  };
}

export function parentsOf(data: FamilyTreeData, nodeId: string): string[] {
  return data.relations
    .filter((r) => r.kind === "parent" && r.toId === nodeId)
    .map((r) => r.fromId);
}

export function childrenOf(data: FamilyTreeData, parentId: string): PersonNode[] {
  const childIds = data.relations
    .filter((r) => r.kind === "parent" && r.fromId === parentId)
    .map((r) => r.toId);
  const byId = new Map(data.nodes.map((n) => [n.id, n]));
  return childIds
    .map((id) => byId.get(id))
    .filter((n): n is PersonNode => Boolean(n))
    .sort(
      (a, b) =>
        a.siblingOrder - b.siblingOrder || a.displayName.localeCompare(b.displayName)
    );
}

export function spousesOf(data: FamilyTreeData, nodeId: string): string[] {
  const out: string[] = [];
  for (const r of data.relations) {
    if (r.kind !== "spouse") {
      continue;
    }
    if (r.fromId === nodeId) {
      out.push(r.toId);
    } else if (r.toId === nodeId) {
      out.push(r.fromId);
    }
  }
  return out;
}

/** Connected component through spouse edges. */
export function coupleOf(data: FamilyTreeData, nodeId: string): string[] {
  const seen = new Set<string>([nodeId]);
  const queue = [nodeId];
  while (queue.length) {
    const cur = queue.pop()!;
    for (const other of spousesOf(data, cur)) {
      if (!seen.has(other)) {
        seen.add(other);
        queue.push(other);
      }
    }
  }
  return Array.from(seen).sort();
}

export function hasRelation(
  data: FamilyTreeData,
  kind: RelationKind,
  a: string,
  b: string
): TreeRelation | undefined {
  return data.relations.find((r) => {
    if (r.kind !== kind) {
      return false;
    }
    if (kind === "parent") {
      return r.fromId === a && r.toId === b;
    }
    return (
      (r.fromId === a && r.toId === b) || (r.fromId === b && r.toId === a)
    );
  });
}

function packSiblingOrders(data: FamilyTreeData, parentId: string): FamilyTreeData {
  const kids = childrenOf(data, parentId);
  if (!kids.length) {
    return data;
  }
  const order = new Map(kids.map((k, i) => [k.id, i]));
  return {
    ...data,
    nodes: data.nodes.map((n) =>
      order.has(n.id) ? { ...n, siblingOrder: order.get(n.id)! } : n
    ),
  };
}

export function displayNameFromFields(
  node: PersonNode,
  schema: SchemaField[]
): string {
  if (node.displayName.trim()) {
    return node.displayName.trim();
  }
  const get = (id: string) => String(node.fields[id] || "").trim();
  const parts = [get("en_first"), get("en_middle"), get("en_last")].filter(Boolean);
  if (parts.length) {
    return parts.join(" ");
  }
  const zh = get("zh_name");
  if (zh) {
    return zh;
  }
  void schema;
  return "Untitled";
}

export type TreeLayoutNode = PersonNode & {
  x: number;
  y: number;
  subtreeWidth: number;
};

export type DrawnEdge = {
  key: string;
  relationId: string;
  kind: RelationKind;
  past: boolean;
  d: string;
};

/** Visual junction dots for spouse/children routing. */
export type DrawnHub = {
  key: string;
  kind: "relationship" | "children" | "siblings";
  x: number;
  y: number;
  past: boolean;
};

/** Structural hub — children hubs with one member stay pinned above that person. */
export type StructHub = {
  id: string;
  kind: "relationship" | "children";
  /** People this hub joins (spouses or sibling/children group). */
  memberIds: string[];
  past: boolean;
  /**
   * Proto hub: fixed relative to pinToId, not a free physics body.
   * Upward singleton kids hubs and downward couple proto hubs use this.
   */
  pinned: boolean;
  /** Person or hub id to follow when pinned. */
  pinToId: string | null;
  /** Pixel offset from pin target (negative = above). */
  pinOffsetY: number;
};

export type StructEdge = {
  id: string;
  fromId: string;
  toId: string;
  /** Backing family relation when the segment represents one. */
  relationId: string | null;
  kind: RelationKind;
  past: boolean;
  rest: number;
};

export type TreeGraph = {
  hubs: StructHub[];
  edges: StructEdge[];
  /** Add-parent on children hubs with fewer than two parents. */
  parentButtons: { hubId: string; anchorPersonId: string }[];
  /** Add-child on every relationship hub (proto or real). */
  childButtons: { hubId: string; anchorPersonId: string }[];
};

export const TREE_NODE_W = 112;
export const TREE_CARD_H = 112;
/** Space under the card for the child + handle. */
export const TREE_ADD_STACK = 26;
export const TREE_NODE_STACK_H = TREE_CARD_H + TREE_ADD_STACK;

/** Default spring rest length (most edges). */
export const REST_EDGE_DEFAULT = TREE_NODE_W * 1.5;
/** Fixed offset from person card-top to a pinned proto-children hub (above). */
export const PINNED_KIDS_HUB_OFFSET_Y = 40;
/**
 * Kids-hub ↔ child spoke rest length.
 * Free multi-child hubs move with springs; grow gently with sibling count.
 */
export function restKidsSpoke(childCount: number): number {
  const n = Math.max(1, childCount);
  const spread = Math.min(n - 1, 4);
  return REST_EDGE_DEFAULT + TREE_NODE_W * 0.35 * spread;
}
/** Fixed offset from person card-top to a pinned proto-relationship hub (below card). */
export const PINNED_REL_HUB_OFFSET_Y = TREE_CARD_H + 48;
/** Vertical distance between generation tops. */
export const TREE_GEN_GAP = TREE_ADD_STACK + TREE_CARD_H + 80;
/** Gap between sibling/subtree blocks — leaves room for facing + handles. */
const NODE_GAP_X = 88;
/** Gap between spouses in a couple — clears left/right + buttons. */
const SPOUSE_GAP_X = 80;
const NODE_GAP_Y = TREE_GEN_GAP;
const NODE_W = TREE_NODE_W;
const SIBLING_BRACKET_GAP = 36;

const BLANK_NAMES = new Set([
  "New person",
  "New parent",
  "New spouse",
  "Untitled",
  "",
]);

/** True when a person still has no meaningful user-entered content. */
export function isPersonBlank(node: PersonNode): boolean {
  if (!BLANK_NAMES.has(node.displayName.trim())) {
    return false;
  }
  if (node.thumbnailId || node.galleryIds.length) {
    return false;
  }
  return Object.values(node.fields).every((value) => {
    if (value == null) {
      return true;
    }
    if (typeof value === "string") {
      return !value.trim();
    }
    if (Array.isArray(value)) {
      return value.length === 0;
    }
    if (typeof value === "object") {
      return Object.values(value as Record<string, unknown>).every(
        (v) => v == null || String(v).trim() === ""
      );
    }
    return false;
  });
}

/**
 * Bloodline = connected component through parent and sibling edges only.
 * Spouse links never merge lines (in-laws stay separate until a shared
 * parent/sibling path exists).
 */
export function computeBloodlineHues(
  data: FamilyTreeData
): Map<string, number> {
  const parent = new Map<string, string>();
  const ensure = (id: string) => {
    if (!parent.has(id)) {
      parent.set(id, id);
    }
  };
  const find = (id: string): string => {
    ensure(id);
    let root = id;
    while (parent.get(root) !== root) {
      root = parent.get(root)!;
    }
    let cur = id;
    while (cur !== root) {
      const next = parent.get(cur)!;
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) {
      parent.set(ra, rb);
    }
  };

  for (const n of data.nodes) {
    ensure(n.id);
  }
  for (const r of data.relations) {
    if (r.kind !== "parent" && r.kind !== "sibling") {
      continue;
    }
    if (!parent.has(r.fromId) || !parent.has(r.toId)) {
      continue;
    }
    union(r.fromId, r.toId);
  }

  const groups = new Map<string, string[]>();
  for (const n of data.nodes) {
    const root = find(n.id);
    const list = groups.get(root);
    if (list) {
      list.push(n.id);
    } else {
      groups.set(root, [n.id]);
    }
  }

  const ordered = Array.from(groups.values()).sort((a, b) => {
    const aKey = a.slice().sort()[0] || "";
    const bKey = b.slice().sort()[0] || "";
    return aKey.localeCompare(bKey);
  });
  const hues = new Map<string, number>();
  const count = Math.max(1, ordered.length);
  ordered.forEach((members, index) => {
    // Spread groups around the wheel; golden-angle jitter when many isolates.
    const hue =
      count <= 12
        ? (index * 360) / count
        : (index * 137.508) % 360;
    for (const id of members) {
      hues.set(id, hue);
    }
  });
  return hues;
}

/** Connected component through sibling edges. */
export function siblingGroupOf(data: FamilyTreeData, nodeId: string): string[] {
  const seen = new Set<string>([nodeId]);
  const queue = [nodeId];
  while (queue.length) {
    const cur = queue.pop()!;
    for (const r of data.relations) {
      if (r.kind !== "sibling") {
        continue;
      }
      const other =
        r.fromId === cur ? r.toId : r.toId === cur ? r.fromId : null;
      if (other && !seen.has(other)) {
        seen.add(other);
        queue.push(other);
      }
    }
  }
  return Array.from(seen);
}

/** Peers that can be horizontally reordered with this person. */
export function peersOf(data: FamilyTreeData, nodeId: string): string[] {
  const parents = parentsOf(data, nodeId);
  if (parents.length) {
    const ids = new Set<string>();
    for (const p of parents) {
      for (const kid of childrenOf(data, p)) {
        ids.add(kid.id);
      }
    }
    return Array.from(ids);
  }
  const sibs = siblingGroupOf(data, nodeId);
  if (sibs.length > 1) {
    return sibs;
  }
  const couple = coupleOf(data, nodeId);
  return couple.length > 1 ? couple : [nodeId];
}

/** Reorder peers by desired left-to-right node ids. */
export function applyPeerOrder(
  data: FamilyTreeData,
  orderedPeerIds: string[]
): FamilyTreeData {
  const order = new Map(orderedPeerIds.map((id, i) => [id, i]));
  return {
    ...data,
    nodes: data.nodes.map((n) =>
      order.has(n.id) ? { ...n, siblingOrder: order.get(n.id)! } : n
    ),
  };
}

function childrenOfCouple(data: FamilyTreeData, memberIds: string[]): PersonNode[] {
  const members = new Set(memberIds);
  const childIds = new Set<string>();
  for (const r of data.relations) {
    if (r.kind === "parent" && members.has(r.fromId) && !members.has(r.toId)) {
      childIds.add(r.toId);
    }
  }
  const byId = new Map(data.nodes.map((n) => [n.id, n]));
  return Array.from(childIds)
    .map((id) => byId.get(id))
    .filter((n): n is PersonNode => Boolean(n))
    .sort(
      (a, b) =>
        a.siblingOrder - b.siblingOrder || a.displayName.localeCompare(b.displayName)
    );
}

function isChild(data: FamilyTreeData, nodeId: string): boolean {
  return data.relations.some((r) => r.kind === "parent" && r.toId === nodeId);
}

/**
 * Root clusters: sibling-linked floating people/couples stay together so a
 * sibling of the left spouse doesn't get parked as a separate far-right root.
 */
function rootClusters(data: FamilyTreeData): string[][] {
  const floating = data.nodes.filter((n) => !isChild(data, n.id));
  const visited = new Set<string>();
  const clusters: string[][] = [];

  for (const n of floating) {
    if (visited.has(n.id)) {
      continue;
    }
    // Expand through sibling edges, then include each member's full couple.
    const seed = siblingGroupOf(data, n.id).filter((id) => !isChild(data, id));
    const people = new Set<string>();
    for (const id of seed) {
      for (const member of coupleOf(data, id)) {
        if (!isChild(data, member)) {
          people.add(member);
        }
      }
    }
    // Also pull in anyone sibling-linked to couple members
    let grew = true;
    while (grew) {
      grew = false;
      for (const id of Array.from(people)) {
        for (const sib of siblingGroupOf(data, id)) {
          if (isChild(data, sib) || people.has(sib)) {
            continue;
          }
          people.add(sib);
          for (const member of coupleOf(data, sib)) {
            if (!isChild(data, member)) {
              people.add(member);
            }
          }
          grew = true;
        }
      }
    }
    const ids = Array.from(people);
    ids.forEach((id) => visited.add(id));
    if (ids.length) {
      clusters.push(ids);
    }
  }

  const byId = new Map(data.nodes.map((n) => [n.id, n]));
  clusters.sort((a, b) => {
    const minOrder = (ids: string[]) =>
      Math.min(...ids.map((id) => byId.get(id)?.siblingOrder ?? 0));
    return minOrder(a) - minOrder(b) || a[0].localeCompare(b[0]);
  });
  return clusters;
}

/** Order couple-units inside a root cluster left-to-right. */
function coupleUnitsInCluster(data: FamilyTreeData, clusterIds: string[]): string[][] {
  const visited = new Set<string>();
  const units: string[][] = [];
  const byId = new Map(data.nodes.map((n) => [n.id, n]));
  const sorted = [...clusterIds].sort((a, b) => {
    const na = byId.get(a)!;
    const nb = byId.get(b)!;
    return (
      (na?.siblingOrder ?? 0) - (nb?.siblingOrder ?? 0) || a.localeCompare(b)
    );
  });
  for (const id of sorted) {
    if (visited.has(id)) {
      continue;
    }
    const couple = coupleOf(data, id).filter((cid) => clusterIds.includes(cid));
    couple.forEach((cid) => visited.add(cid));
    units.push(
      [...couple].sort((a, b) => {
        const na = byId.get(a)!;
        const nb = byId.get(b)!;
        return (
          (na?.siblingOrder ?? 0) - (nb?.siblingOrder ?? 0) || a.localeCompare(b)
        );
      })
    );
  }
  return units;
}

/** Layered layout with spouses side-by-side under a shared child bus. */
export function layoutTree(data: FamilyTreeData): {
  laid: TreeLayoutNode[];
  width: number;
  height: number;
} {
  const laidMap = new Map<string, TreeLayoutNode>();
  let cursorX = 0;

  const measureCouple = (memberIds: string[]): number => {
    const kids = childrenOfCouple(data, memberIds);
    const coupleWidth =
      memberIds.length * NODE_W + Math.max(0, memberIds.length - 1) * SPOUSE_GAP_X;
    if (!kids.length) {
      return coupleWidth;
    }
    let kidsW = 0;
    kids.forEach((k, i) => {
      kidsW += measureCouple(coupleOf(data, k.id));
      if (i < kids.length - 1) {
        kidsW += NODE_GAP_X;
      }
    });
    return Math.max(coupleWidth, kidsW);
  };

  const placeCouple = (memberIds: string[], left: number, depth: number): number => {
    const sortedMembers = [...memberIds]
      .map((id) => data.nodes.find((n) => n.id === id)!)
      .filter(Boolean)
      .sort(
        (a, b) =>
          a.siblingOrder - b.siblingOrder || a.id.localeCompare(b.id)
      );
    const ids = sortedMembers.map((m) => m.id);
    const kids = childrenOfCouple(data, ids);
    const subtreeWidth = measureCouple(ids);

    let childLeft = left;
    const childCenters: number[] = [];
    kids.forEach((k) => {
      const kCouple = coupleOf(data, k.id);
      const kw = measureCouple(kCouple);
      const cx = placeCouple(kCouple, childLeft, depth + 1);
      childCenters.push(cx);
      childLeft += kw + NODE_GAP_X;
    });

    const coupleWidth =
      ids.length * NODE_W + Math.max(0, ids.length - 1) * SPOUSE_GAP_X;
    let coupleLeft: number;
    if (childCenters.length) {
      const kidsMid =
        (childCenters[0] + childCenters[childCenters.length - 1]) / 2;
      coupleLeft = kidsMid - coupleWidth / 2;
    } else {
      coupleLeft = left + (subtreeWidth - coupleWidth) / 2;
    }

    sortedMembers.forEach((member, i) => {
      if (laidMap.has(member.id)) {
        return;
      }
      const x = coupleLeft + NODE_W / 2 + i * (NODE_W + SPOUSE_GAP_X);
      laidMap.set(member.id, {
        ...member,
        x,
        y: depth * NODE_GAP_Y,
        subtreeWidth,
      });
    });

    const xs = sortedMembers
      .map((m) => laidMap.get(m.id)?.x)
      .filter((x): x is number => typeof x === "number");
    return xs.length ? (Math.min(...xs) + Math.max(...xs)) / 2 : left + subtreeWidth / 2;
  };

  const clusters = rootClusters(data);
  if (!clusters.length && data.nodes.length) {
    data.nodes.forEach((n, i) => {
      laidMap.set(n.id, {
        ...n,
        x: i * (NODE_W + NODE_GAP_X) + NODE_W / 2,
        y: 0,
        subtreeWidth: NODE_W,
      });
    });
  } else {
    clusters.forEach((cluster, ci) => {
      const units = coupleUnitsInCluster(data, cluster);
      let clusterWidth = 0;
      units.forEach((unit, ui) => {
        clusterWidth += measureCouple(unit);
        if (ui < units.length - 1) {
          clusterWidth += NODE_GAP_X;
        }
      });
      let unitLeft = cursorX;
      units.forEach((unit, ui) => {
        const uw = measureCouple(unit);
        placeCouple(unit, unitLeft, 0);
        unitLeft += uw + (ui < units.length - 1 ? NODE_GAP_X : 0);
      });
      cursorX += clusterWidth + (ci < clusters.length - 1 ? NODE_GAP_X * 2 : 0);
    });
  }

  // Any node still unplaced (edge-case cycles / orphans) → floating row below
  const missing = data.nodes.filter((n) => !laidMap.has(n.id));
  if (missing.length) {
    const placed = Array.from(laidMap.values());
    const maxY = Math.max(0, ...placed.map((n) => n.y));
    let fx = cursorX;
    missing.forEach((n) => {
      laidMap.set(n.id, {
        ...n,
        x: fx + NODE_W / 2,
        y: maxY + NODE_GAP_Y,
        subtreeWidth: NODE_W,
      });
      fx += NODE_W + NODE_GAP_X;
    });
  }

  const laid = Array.from(laidMap.values());
  const xs = laid.map((n) => n.x);
  const ys = laid.map((n) => n.y);
  const minX = xs.length ? Math.min(...xs) : 0;
  const maxX = xs.length ? Math.max(...xs) : NODE_W;
  const maxY = ys.length ? Math.max(...ys) : 0;
  const padX = NODE_W / 2 + 48;
  const padTop = SIBLING_BRACKET_GAP + 64;
  const shifted = laid.map((n) => ({
    ...n,
    x: n.x - minX + padX,
    y: n.y + padTop,
  }));

  return {
    laid: shifted,
    width: maxX - minX + padX * 2 + NODE_W,
    height: maxY + padTop + TREE_NODE_STACK_H + 80,
  };
}

type PosNode = { id: string; x: number; y: number };

const line = (x1: number, y1: number, x2: number, y2: number) =>
  `M ${x1} ${y1} L ${x2} ${y2}`;

function kidsHubId(memberIds: string[]): string {
  return `hub:kids:${[...memberIds].sort().join("|")}`;
}

function relHubId(a: string, b: string): string {
  const [x, y] = a < b ? [a, b] : [b, a];
  return `hub:rel:${x}|${y}`;
}

/**
 * Child / sibling group that shares one children hub above them.
 * Shared parents (incl. co-parent spouses) win; else sibling edges; else singleton.
 */
export function childGroupOf(data: FamilyTreeData, nodeId: string): string[] {
  const parents = parentsOf(data, nodeId);
  if (parents.length) {
    const coParents = new Set<string>(parents);
    for (const p of parents) {
      for (const s of spousesOf(data, p)) {
        coParents.add(s);
      }
    }
    const kids = new Set<string>();
    for (const p of Array.from(coParents)) {
      for (const kid of childrenOf(data, p)) {
        kids.add(kid.id);
      }
    }
    if (kids.size) {
      return Array.from(kids).sort();
    }
  }
  return siblingGroupOf(data, nodeId).sort();
}

function protoRelHubId(personId: string): string {
  return `hub:rel:proto:${personId}`;
}

/** Relationship hub id for a person (shared couple hub or personal proto). */
export function relationshipHubIdFor(
  data: FamilyTreeData,
  personId: string
): string {
  // Past is visual-only — past spouses still share a relationship hub.
  const spouses = spousesOf(data, personId);
  if (spouses.length) {
    return relHubId(personId, spouses[0]);
  }
  return protoRelHubId(personId);
}

/**
 * Structural graph: people + relationship/children hubs with straight edges.
 * - Proto-children hub above each singleton (pinned); free when siblings exist.
 * - Proto-relationship hub below each unpartnered person (pinned); free couple
 *   hub when they gain a spouse. Add-child lives on the relationship hub.
 */
export function buildTreeGraph(data: FamilyTreeData): TreeGraph {
  const hubs: StructHub[] = [];
  const edges: StructEdge[] = [];
  const hubIds = new Set<string>();
  const parentButtons: { hubId: string; anchorPersonId: string }[] = [];
  const childButtons: { hubId: string; anchorPersonId: string }[] = [];

  const pushHub = (hub: StructHub) => {
    if (hubIds.has(hub.id)) {
      return;
    }
    hubIds.add(hub.id);
    hubs.push(hub);
  };

  const pushEdge = (edge: StructEdge) => {
    if (edges.some((e) => e.id === edge.id)) {
      return;
    }
    edges.push(edge);
  };

  // 1) Relationship hubs — proto under singles, shared free hub for couples
  const coveredForRel = new Set<string>();
  for (const person of data.nodes) {
    if (coveredForRel.has(person.id)) {
      continue;
    }
    // Past is visual-only — include past spouses in the couple hub.
    const partnerIds = spousesOf(data, person.id);
    if (partnerIds.length) {
      const partner = partnerIds[0];
      const couple = [person.id, partner];
      couple.forEach((id) => coveredForRel.add(id));
      const spouseRel = hasRelation(data, "spouse", person.id, partner)!;
      const rId = relHubId(person.id, partner);
      pushHub({
        id: rId,
        kind: "relationship",
        memberIds: couple,
        past: spouseRel.past,
        pinned: false,
        pinToId: null,
        pinOffsetY: 0,
      });
      for (const member of couple) {
        pushEdge({
          id: `e:${rId}:${member}`,
          fromId: member,
          toId: rId,
          relationId: spouseRel.id,
          kind: "spouse",
          past: spouseRel.past,
          rest: REST_EDGE_DEFAULT,
        });
      }
      childButtons.push({ hubId: rId, anchorPersonId: person.id });
    } else {
      coveredForRel.add(person.id);
      const rId = protoRelHubId(person.id);
      pushHub({
        id: rId,
        kind: "relationship",
        memberIds: [person.id],
        past: false,
        pinned: true,
        pinToId: person.id,
        pinOffsetY: PINNED_REL_HUB_OFFSET_Y,
      });
      childButtons.push({ hubId: rId, anchorPersonId: person.id });
    }
  }

  // 2) Children hubs — one per sibling/child group
  const visitedKids = new Set<string>();
  for (const person of data.nodes) {
    if (visitedKids.has(person.id)) {
      continue;
    }
    const group = childGroupOf(data, person.id);
    group.forEach((id) => visitedKids.add(id));
    const hubId = kidsHubId(group);
    const parentRels = data.relations.filter(
      (r) => r.kind === "parent" && group.includes(r.toId)
    );
    const parentIds = Array.from(
      new Set(group.flatMap((id) => parentsOf(data, id)))
    );
    const past =
      parentRels.length > 0 && parentRels.every((r) => r.past);
    const pinned = group.length < 2;
    const nKids = group.length;
    pushHub({
      id: hubId,
      kind: "children",
      memberIds: group,
      past,
      pinned,
      pinToId: pinned ? group[0] : null,
      pinOffsetY: pinned ? -PINNED_KIDS_HUB_OFFSET_Y : 0,
    });
    if (parentIds.length < 2) {
      parentButtons.push({
        hubId,
        anchorPersonId: group[0],
      });
    }

    for (const memberId of group) {
      if (pinned) {
        continue;
      }
      const rel =
        parentRels.find((r) => r.toId === memberId) ||
        data.relations.find(
          (r) =>
            r.kind === "sibling" &&
            (r.fromId === memberId || r.toId === memberId) &&
            group.includes(r.fromId) &&
            group.includes(r.toId)
        ) ||
        null;
      pushEdge({
        id: `e:${hubId}:${memberId}`,
        fromId: hubId,
        toId: memberId,
        relationId: rel?.id ?? null,
        kind: rel?.kind === "sibling" ? "sibling" : "parent",
        past: Boolean(rel?.past) || past,
        rest: restKidsSpoke(nKids),
      });
    }

    if (!parentIds.length) {
      continue;
    }

    // Always: parent → relationship hub → children hub → child
    // (proto-rel included — springs on pinned hubs transfer to their pin target)
    const linkedStems = new Set<string>();
    for (const parentId of parentIds) {
      const rId = relationshipHubIdFor(data, parentId);
      const stemKey = `${rId}|${hubId}`;
      if (linkedStems.has(stemKey)) {
        continue;
      }
      linkedStems.add(stemKey);
      const stemRel =
        parentRels.find((r) => r.fromId === parentId) || parentRels[0] || null;
      pushEdge({
        id: `e:${rId}:${hubId}`,
        fromId: rId,
        toId: hubId,
        relationId: stemRel?.id ?? null,
        kind: "parent",
        past: Boolean(stemRel?.past),
        rest: REST_EDGE_DEFAULT,
      });
    }
  }

  return { hubs, edges, parentButtons, childButtons };
}

/**
 * Straight-line edge paths from the structural graph + live sim positions.
 */
export function treeEdgeGeometry(
  data: FamilyTreeData,
  laid: PosNode[],
  graph?: TreeGraph
): { edges: DrawnEdge[]; hubs: DrawnHub[] } {
  const g = graph ?? buildTreeGraph(data);
  const byId = new Map(laid.map((n) => [n.id, n]));

  /** Person cards: sim (x,y) is top-center; edges attach at card center. Hubs are centers. */
  const centerOf = (id: string): { x: number; y: number } | null => {
    const n = byId.get(id);
    if (!n) {
      return null;
    }
    if (id.startsWith("hub:")) {
      return { x: n.x, y: n.y };
    }
    return { x: n.x, y: n.y + TREE_CARD_H / 2 };
  };

  const edges: DrawnEdge[] = [];
  for (const e of g.edges) {
    const a = centerOf(e.fromId);
    const b = centerOf(e.toId);
    if (!a || !b) {
      continue;
    }
    edges.push({
      key: e.id,
      relationId: e.relationId || e.id,
      kind: e.kind,
      past: e.past,
      d: line(a.x, a.y, b.x, b.y),
    });
  }

  // Pinned proto hubs: draw a spoke to their pin target (not a physics spring)
  for (const h of g.hubs) {
    if (!h.pinned || !h.pinToId) {
      continue;
    }
    const a = centerOf(h.id);
    const b = centerOf(h.pinToId);
    if (!a || !b) {
      continue;
    }
    edges.push({
      key: `proto:${h.id}`,
      relationId: `proto:${h.id}`,
      kind: "parent",
      past: h.past,
      d: line(a.x, a.y, b.x, b.y),
    });
  }

  const hubs: DrawnHub[] = [];
  for (const h of g.hubs) {
    const p = byId.get(h.id);
    if (!p) {
      continue;
    }
    hubs.push({
      key: h.id,
      kind: h.kind,
      x: p.x,
      y: p.y,
      past: h.past,
    });
  }

  void data;
  return { edges, hubs };
}

/** @deprecated use treeEdgeGeometry */
export function treeEdgePaths(
  data: FamilyTreeData,
  laid: PosNode[]
): DrawnEdge[] {
  return treeEdgeGeometry(data, laid).edges;
}

function withRelation(data: FamilyTreeData, rel: TreeRelation): FamilyTreeData {
  if (hasRelation(data, rel.kind, rel.fromId, rel.toId)) {
    return data;
  }
  return { ...data, relations: [...data.relations, rel] };
}

export function addFloatingPerson(data: FamilyTreeData): {
  data: FamilyTreeData;
  id: string;
} {
  const node = blankPerson({ displayName: "New person" });
  return {
    data: assignGenerations({ ...data, nodes: [...data.nodes, node] }),
    id: node.id,
  };
}

export function addChild(data: FamilyTreeData, parentId: string): {
  data: FamilyTreeData;
  id: string;
} {
  const siblings = childrenOf(data, parentId);
  const node = blankPerson({
    siblingOrder: siblings.length
      ? siblings[siblings.length - 1].siblingOrder + 1
      : 0,
  });
  let next: FamilyTreeData = {
    ...data,
    nodes: [...data.nodes, node],
    relations: [
      ...data.relations,
      {
        id: newId(),
        kind: "parent",
        fromId: parentId,
        toId: node.id,
        past: false,
      },
    ],
  };
  // Also attach to spouses of the parent (including past — shared children)
  for (const spouseId of spousesOf(data, parentId)) {
    next = withRelation(next, {
      id: newId(),
      kind: "parent",
      fromId: spouseId,
      toId: node.id,
      past: false,
    });
  }
  return {
    data: assignGenerations(packSiblingOrders(next, parentId)),
    id: node.id,
  };
}

export function addSibling(
  data: FamilyTreeData,
  nodeId: string
): { data: FamilyTreeData; id: string } {
  const existing = data.nodes.find((n) => n.id === nodeId);
  if (!existing) {
    return { data, id: nodeId };
  }
  const parentIds = parentsOf(data, nodeId);
  const created = blankPerson({
    siblingOrder: existing.siblingOrder + 0.5,
  });
  let next: FamilyTreeData = {
    ...data,
    nodes: [...data.nodes, created],
  };
  if (parentIds.length) {
    for (const p of parentIds) {
      const src = data.relations.find(
        (r) => r.kind === "parent" && r.fromId === p && r.toId === nodeId
      );
      next = withRelation(next, {
        id: newId(),
        kind: "parent",
        fromId: p,
        toId: created.id,
        past: Boolean(src?.past),
      });
    }
    next = packSiblingOrders(next, parentIds[0]);
  } else {
    next = withRelation(next, {
      id: newId(),
      kind: "sibling",
      fromId: nodeId,
      toId: created.id,
      past: false,
    });
  }
  return { data: assignGenerations(next), id: created.id };
}

/**
 * Add a parent one generation above.
 * - If this person (or their sibling group) already has a parent, the new person
 *   is placed as that parent's spouse — same generation — not inserted into the lineage.
 * - If the sibling group has no parents yet, one new parent is created above the
 *   whole group so siblings stay siblings instead of one being bumped down.
 */
export function addParent(data: FamilyTreeData, nodeId: string): {
  data: FamilyTreeData;
  id: string;
} {
  const created = blankPerson({ displayName: "New parent" });
  const sibGroup = siblingGroupOf(data, nodeId);
  const existingParents = parentsOf(data, nodeId);
  const groupParents = Array.from(
    new Set(sibGroup.flatMap((id) => parentsOf(data, id)))
  );
  const anchorParent = existingParents[0] || groupParents[0] || null;

  // Kids this new parent should claim: the sibling group + any children of the anchor
  const childIds = new Set<string>(sibGroup);
  if (anchorParent) {
    for (const kid of childrenOf(data, anchorParent)) {
      childIds.add(kid.id);
    }
  }

  let next: FamilyTreeData = {
    ...data,
    nodes: [...data.nodes, created],
  };

  if (anchorParent) {
    next = withRelation(next, {
      id: newId(),
      kind: "spouse",
      fromId: anchorParent,
      toId: created.id,
      past: false,
    });
  }

  for (const childId of Array.from(childIds)) {
    next = withRelation(next, {
      id: newId(),
      kind: "parent",
      fromId: created.id,
      toId: childId,
      past: false,
    });
  }

  // Shared parent makes explicit sibling edges redundant (and avoids split generations)
  next = {
    ...next,
    relations: next.relations.filter((r) => {
      if (r.kind !== "sibling") {
        return true;
      }
      return !(childIds.has(r.fromId) && childIds.has(r.toId));
    }),
  };

  const packFrom = anchorParent || created.id;
  next = packSiblingOrders(next, packFrom);
  return { data: assignGenerations(next), id: created.id };
}

export function addSpouse(data: FamilyTreeData, nodeId: string): {
  data: FamilyTreeData;
  id: string;
} {
  if (!data.nodes.some((n) => n.id === nodeId)) {
    return { data, id: nodeId };
  }
  const created = blankPerson({ displayName: "New spouse" });
  const next: FamilyTreeData = {
    ...data,
    nodes: [...data.nodes, created],
    relations: [
      ...data.relations,
      {
        id: newId(),
        kind: "spouse",
        fromId: nodeId,
        toId: created.id,
        past: false,
      },
    ],
  };
  return { data: assignGenerations(next), id: created.id };
}

function diffRelations(
  before: FamilyTreeData,
  after: FamilyTreeData
): string[] {
  const prev = new Set(before.relations.map((r) => r.id));
  return after.relations.filter((r) => !prev.has(r.id)).map((r) => r.id);
}

/** Link two existing people according to a + handle kind. */
export function linkNodes(
  data: FamilyTreeData,
  kind: RelationKind,
  fromId: string,
  toId: string
): { data: FamilyTreeData; relationIds: string[] } {
  if (fromId === toId) {
    return { data, relationIds: [] };
  }
  if (
    !data.nodes.some((n) => n.id === fromId) ||
    !data.nodes.some((n) => n.id === toId)
  ) {
    return { data, relationIds: [] };
  }

  let next = data;
  if (kind === "spouse") {
    next = withRelation(data, {
      id: newId(),
      kind: "spouse",
      fromId,
      toId,
      past: false,
    });
  } else if (kind === "sibling") {
    const parents = parentsOf(data, fromId);
    if (parents.length) {
      next = data;
      for (const p of parents) {
        const src = data.relations.find(
          (r) => r.kind === "parent" && r.fromId === p && r.toId === fromId
        );
        next = withRelation(next, {
          id: newId(),
          kind: "parent",
          fromId: p,
          toId,
          past: Boolean(src?.past),
        });
      }
      next = packSiblingOrders(next, parents[0]);
    } else {
      next = withRelation(data, {
        id: newId(),
        kind: "sibling",
        fromId,
        toId,
        past: false,
      });
    }
  } else {
    next = withRelation(data, {
      id: newId(),
      kind: "parent",
      fromId,
      toId,
      past: false,
    });
  }
  const withGens = assignGenerations(next);
  return { data: withGens, relationIds: diffRelations(data, withGens) };
}

/**
 * Apply a drag from a directional + handle onto a target node.
 * - up (parent handle): target becomes parent of origin
 * - down (child handle): target becomes child of origin
 * - right (sibling): link as siblings
 * - left (spouse): link as spouses
 */
export function linkFromHandle(
  data: FamilyTreeData,
  handle: "parent" | "child" | "sibling" | "spouse",
  originId: string,
  targetId: string
): { data: FamilyTreeData; relationIds: string[] } {
  if (handle === "parent") {
    return linkNodes(data, "parent", targetId, originId);
  }
  if (handle === "child") {
    return linkNodes(data, "parent", originId, targetId);
  }
  if (handle === "sibling") {
    return linkNodes(data, "sibling", originId, targetId);
  }
  return linkNodes(data, "spouse", originId, targetId);
}

/** After a free drag, snap peer order from drop X among peers. */
export function reorderFromDrag(
  data: FamilyTreeData,
  nodeId: string,
  dropX: number,
  laid: TreeLayoutNode[]
): FamilyTreeData {
  const peers = peersOf(data, nodeId);
  if (peers.length < 2) {
    return data;
  }
  const byLaid = new Map(laid.map((n) => [n.id, n]));
  const ranked = peers
    .map((id) => ({
      id,
      x: id === nodeId ? dropX : byLaid.get(id)?.x ?? 0,
    }))
    .sort((a, b) => a.x - b.x || a.id.localeCompare(b.id));
  return applyPeerOrder(
    data,
    ranked.map((r) => r.id)
  );
}

export function deleteRelation(
  data: FamilyTreeData,
  relationId: string
): FamilyTreeData {
  return assignGenerations({
    ...data,
    relations: data.relations.filter((r) => r.id !== relationId),
  });
}

export function setRelationPast(
  data: FamilyTreeData,
  relationId: string,
  past: boolean
): FamilyTreeData {
  return {
    ...data,
    relations: data.relations.map((r) =>
      r.id === relationId ? { ...r, past } : r
    ),
  };
}

/** Delete only this person and relations touching them. Other people stay. */
export function deletePerson(data: FamilyTreeData, nodeId: string): FamilyTreeData {
  const nodes = data.nodes.filter((n) => n.id !== nodeId);
  const relations = data.relations.filter(
    (r) => r.fromId !== nodeId && r.toId !== nodeId
  );
  if (!nodes.length) {
    return emptyTree();
  }
  return assignGenerations({ ...data, nodes, relations });
}

export type PathHop =
  | { kind: "parent"; toward: "parent" | "child"; relationId: string }
  | { kind: "spouse"; toward: "spouse"; relationId: string }
  | { kind: "sibling"; toward: "sibling"; relationId: string };

export type TreePath = {
  nodeIds: string[];
  hops: PathHop[];
  relationIds: string[];
  /** Rough English from start's perspective, e.g. "parent's spouse's child". */
  label: string;
};

type PathNeighbor = {
  id: string;
  hop: PathHop;
};

function pathNeighbors(data: FamilyTreeData, nodeId: string): PathNeighbor[] {
  const out: PathNeighbor[] = [];
  for (const r of data.relations) {
    if (r.kind === "parent") {
      if (r.fromId === nodeId) {
        out.push({
          id: r.toId,
          hop: { kind: "parent", toward: "child", relationId: r.id },
        });
      } else if (r.toId === nodeId) {
        out.push({
          id: r.fromId,
          hop: { kind: "parent", toward: "parent", relationId: r.id },
        });
      }
    } else if (r.kind === "spouse") {
      if (r.fromId === nodeId) {
        out.push({
          id: r.toId,
          hop: { kind: "spouse", toward: "spouse", relationId: r.id },
        });
      } else if (r.toId === nodeId) {
        out.push({
          id: r.fromId,
          hop: { kind: "spouse", toward: "spouse", relationId: r.id },
        });
      }
    } else if (r.kind === "sibling") {
      if (r.fromId === nodeId) {
        out.push({
          id: r.toId,
          hop: { kind: "sibling", toward: "sibling", relationId: r.id },
        });
      } else if (r.toId === nodeId) {
        out.push({
          id: r.fromId,
          hop: { kind: "sibling", toward: "sibling", relationId: r.id },
        });
      }
    }
  }
  // Implied siblings via shared parents (no explicit sibling edge)
  const parents = parentsOf(data, nodeId);
  if (parents.length) {
    const seen = new Set(out.map((n) => n.id));
    for (const p of parents) {
      for (const kid of childrenOf(data, p)) {
        if (kid.id === nodeId || seen.has(kid.id)) {
          continue;
        }
        seen.add(kid.id);
        const rel =
          data.relations.find(
            (r) =>
              r.kind === "parent" &&
              r.fromId === p &&
              (r.toId === nodeId || r.toId === kid.id)
          ) || null;
        out.push({
          id: kid.id,
          hop: {
            kind: "sibling",
            toward: "sibling",
            relationId: rel?.id || `implied-sib-${nodeId}-${kid.id}`,
          },
        });
      }
    }
  }
  return out;
}

function hopWord(hop: PathHop): string {
  if (hop.kind === "spouse") {
    return "spouse";
  }
  if (hop.kind === "sibling") {
    return "sibling";
  }
  return hop.toward === "parent" ? "parent" : "child";
}

/** Compress runs of parent/child into grand-/great- forms when possible. */
function formatPathLabel(hops: PathHop[]): string {
  if (!hops.length) {
    return "self";
  }
  const parts: string[] = [];
  let i = 0;
  while (i < hops.length) {
    const hop = hops[i];
    if (hop.kind === "parent" && hop.toward === "parent") {
      let up = 0;
      while (
        i < hops.length &&
        hops[i].kind === "parent" &&
        hops[i].toward === "parent"
      ) {
        up += 1;
        i += 1;
      }
      if (up === 1) {
        parts.push("parent");
      } else if (up === 2) {
        parts.push("grandparent");
      } else {
        parts.push(`${"great-".repeat(up - 2)}grandparent`);
      }
      continue;
    }
    if (hop.kind === "parent" && hop.toward === "child") {
      let down = 0;
      while (
        i < hops.length &&
        hops[i].kind === "parent" &&
        hops[i].toward === "child"
      ) {
        down += 1;
        i += 1;
      }
      if (down === 1) {
        parts.push("child");
      } else if (down === 2) {
        parts.push("grandchild");
      } else {
        parts.push(`${"great-".repeat(down - 2)}grandchild`);
      }
      continue;
    }
    parts.push(hopWord(hop));
    i += 1;
  }
  return parts.join("'s ");
}

/** Shortest undirected path between two people (BFS). */
export function findShortestPath(
  data: FamilyTreeData,
  fromId: string,
  toId: string
): TreePath | null {
  if (fromId === toId) {
    return {
      nodeIds: [fromId],
      hops: [],
      relationIds: [],
      label: "self",
    };
  }
  if (
    !data.nodes.some((n) => n.id === fromId) ||
    !data.nodes.some((n) => n.id === toId)
  ) {
    return null;
  }

  const prev = new Map<string, { from: string; hop: PathHop }>();
  const seen = new Set<string>([fromId]);
  const queue = [fromId];
  let found = false;
  while (queue.length && !found) {
    const cur = queue.shift()!;
    for (const nb of pathNeighbors(data, cur)) {
      if (seen.has(nb.id)) {
        continue;
      }
      seen.add(nb.id);
      prev.set(nb.id, { from: cur, hop: nb.hop });
      if (nb.id === toId) {
        found = true;
        break;
      }
      queue.push(nb.id);
    }
  }
  if (!found) {
    return null;
  }

  const nodeIds: string[] = [toId];
  const hopsRev: PathHop[] = [];
  let walk = toId;
  while (walk !== fromId) {
    const step = prev.get(walk);
    if (!step) {
      return null;
    }
    hopsRev.push(step.hop);
    nodeIds.push(step.from);
    walk = step.from;
  }
  nodeIds.reverse();
  const hops = hopsRev.reverse();
  return {
    nodeIds,
    hops,
    relationIds: hops.map((h) => h.relationId),
    label: formatPathLabel(hops),
  };
}

/** Schema fields safe to show in the spreadsheet (no media). */
export function spreadsheetSchemaFields(schema: SchemaField[]): SchemaField[] {
  return schema.filter((f) => f.type !== "photo" && f.type !== "video");
}

/** Portable snapshot (schema, people, relations, positions). Media blobs are not included. */
export type FamilyTreeExport = {
  format: "dhl-family-tree";
  version: 1;
  exportedAt: number;
  tree: FamilyTreeData;
};

export function toFamilyTreeExport(data: FamilyTreeData): FamilyTreeExport {
  const tree = normalizeTree(data);
  return {
    format: "dhl-family-tree",
    version: 1,
    exportedAt: Date.now(),
    tree: {
      ...tree,
      updatedAt: Date.now(),
    },
  };
}

export function familyTreeExportToJson(data: FamilyTreeData): string {
  return `${JSON.stringify(toFamilyTreeExport(data), null, 2)}\n`;
}

/** Accepts a wrapped export or a raw FamilyTreeData object. */
export function parseFamilyTreeJson(text: string): FamilyTreeData {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("Invalid JSON");
  }
  if (!raw || typeof raw !== "object") {
    throw new Error("JSON must be an object");
  }
  const obj = raw as Record<string, unknown>;
  if (obj.format === "dhl-family-tree" && obj.tree) {
    return normalizeTree(obj.tree);
  }
  if (Array.isArray(obj.nodes)) {
    return normalizeTree(obj);
  }
  throw new Error("Unrecognized family tree JSON");
}

export function downloadFamilyTreeJson(
  data: FamilyTreeData,
  filename = `family-tree-${new Date().toISOString().slice(0, 10)}.json`
): void {
  const blob = new Blob([familyTreeExportToJson(data)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function pickFamilyTreeJsonFile(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/json,.json";
    input.onchange = () => resolve(input.files?.[0] || null);
    input.click();
  });
}

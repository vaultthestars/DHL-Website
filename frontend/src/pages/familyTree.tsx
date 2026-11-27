import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { pagesetter, reactvar } from "../App";
import { PageHeader } from "../components/PageHeader";
import { Viewport } from "../hooks/useWindowSize";
import { FamilyTree3DView } from "./familyTree3d";
import { FamilyTreeMapView } from "./familyTreeMap";
import {
  applySpawnPosition,
  graphToSimEdges,
  simBounds,
  SPAWN_OFFSET,
  stepTreeSimulation,
  syncTreeSimulation,
  type TreeSimNode,
} from "../lib/familyTreePhysics";
import {
  generationHue,
  hueToCardCss,
  type TreeColorMode,
} from "../lib/familyTreePhysics3d";
import {
  FAMILY_TREE_PASSWORD,
  FAMILY_TREE_SESSION_KEY,
  addChild,
  addFloatingPerson,
  addParent,
  addSibling,
  addSpouse,
  buildTreeGraph,
  computeBloodlineHues,
  deleteMedia,
  deletePerson,
  deleteRelation,
  displayNameFromFields,
  downloadFamilyTreeJson,
  emptyTree,
  findShortestPath,
  getMedia,
  isPersonBlank,
  linkFromHandle,
  loadTree,
  parseFamilyTreeJson,
  pickFamilyTreeJsonFile,
  putMedia,
  relationshipHubIdFor,
  REST_EDGE_DEFAULT,
  saveTree,
  setRelationPast,
  spreadsheetSchemaFields,
  TREE_CARD_H,
  TREE_NODE_STACK_H,
  TREE_NODE_W,
  treeEdgeGeometry,
  type CityStay,
  type FamilyTreeData,
  type FieldType,
  type PersonNode,
  type SchemaField,
  type TreePath,
} from "../lib/familyTreeStore";
import {
  buildPersonSearchRows,
  normalizeSearchText,
  searchPeople,
  type PersonSearchHit,
} from "../lib/familyTreeSearch";
import {
  fetchFamilyTreeFromSheets,
  fetchFamilyTreeSheetsStatus,
  syncFamilyTreeFormResponses,
  type FamilyTreeSheetsStatus,
} from "../lib/familyTreeSheetsApi";
import "./subpages.css";

type Point = { x: number; y: number };
type LinkHandle = "parent" | "child" | "sibling" | "spouse";

type DragLinkState = {
  handle: LinkHandle;
  originId: string;
  startX: number;
  startY: number;
  x: number;
  y: number;
  active: boolean;
};

type NodeDragState = {
  id: string;
  originX: number;
  originY: number;
  x: number;
  y: number;
  startClientX: number;
  startClientY: number;
  active: boolean;
};

type UndoEntry =
  | { type: "node"; nodeId: string; relationIds: string[] }
  | { type: "edge"; relationIds: string[] };

type PanState = { x: number; y: number };

const NODE_BIRTH_MS = 520;
const LINK_DRAG_THRESHOLD = 7;
const NODE_DRAG_THRESHOLD = 6;
/** Keep a tiny floor so scale never hits 0; otherwise zoom-out is uncapped. */
const MIN_ZOOM = 0.02;
const MAX_ZOOM = 1.8;

const FIELD_TYPES: { value: FieldType; label: string }[] = [
  { value: "text", label: "Text" },
  { value: "longtext", label: "Long text" },
  { value: "number", label: "Number" },
  { value: "date", label: "Date" },
  { value: "daterange", label: "Date range" },
  { value: "photo", label: "Photo" },
  { value: "video", label: "Video" },
  { value: "citylist", label: "Cities + dates" },
  { value: "stringlist", label: "List" },
];

function useObjectUrl(blob: Blob | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) {
      setUrl(null);
      return;
    }
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  return url;
}

function MediaThumb({
  mediaId,
  className,
  alt,
}: {
  mediaId: string | null;
  className?: string;
  alt?: string;
}) {
  const [blob, setBlob] = useState<Blob | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!mediaId) {
      setBlob(null);
      return;
    }
    void getMedia(mediaId).then((b) => {
      if (!cancelled) {
        setBlob(b);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [mediaId]);
  const url = useObjectUrl(blob);
  if (!url) {
    return <div className={`${className || ""} family-tree__thumb-empty`} aria-hidden />;
  }
  const isVideo = blob?.type.startsWith("video/");
  if (isVideo) {
    return (
      <video
        className={className}
        src={url}
        muted
        playsInline
        draggable={false}
        onDragStart={(e) => e.preventDefault()}
      />
    );
  }
  return (
    <img
      className={className}
      src={url}
      alt={alt || ""}
      draggable={false}
      onDragStart={(e) => e.preventDefault()}
    />
  );
}

function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] || null);
    input.click();
  });
}

const FamilyTreePage = ({ setPage }: { setPage: pagesetter }) => {
  const [unlocked, setUnlocked] = useState(
    () => sessionStorage.getItem(FAMILY_TREE_SESSION_KEY) === "1"
  );
  const [passwordDraft, setPasswordDraft] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [data, setData] = useState<FamilyTreeData | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [schemaOpen, setSchemaOpen] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [sheetsStatus, setSheetsStatus] =
    useState<FamilyTreeSheetsStatus | null>(null);
  const [appearingIds, setAppearingIds] = useState<Set<string>>(() => new Set());
  const [dragLink, setDragLink] = useState<DragLinkState | null>(null);
  const [nodeDrag, setNodeDrag] = useState<NodeDragState | null>(null);
  const [pan, setPan] = useState<PanState>({ x: 48, y: 48 });
  const [zoom, setZoom] = useState(1);
  const [isPanning, setIsPanning] = useState(false);
  const [frameNodes, setFrameNodes] = useState<TreeSimNode[]>([]);
  const [sortByGeneration, setSortByGeneration] = useState(false);
  const [generationSortMode, setGenerationSortMode] = useState<
    "vertical" | "radial"
  >("vertical");
  /** Vertical row gap / radial ring step while sort is on. */
  const [generationRowGap, setGenerationRowGap] = useState(TREE_NODE_W * 2);
  const [viewMode, setViewMode] = useState<"tree" | "sheet" | "map">("tree");
  const [dimension, setDimension] = useState<"2d" | "3d">("2d");
  const [randomize3dNonce, setRandomize3dNonce] = useState(0);
  const [show3dLabels, setShow3dLabels] = useState(true);
  const [colorMode, setColorMode] = useState<TreeColorMode>("monochrome");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchHoverId, setSearchHoverId] = useState<string | null>(null);
  const [searchInputActive, setSearchInputActive] = useState(false);
  const viewModeRef = useRef(viewMode);
  const didCenterViewRef = useRef(false);
  const [pathResult, setPathResult] = useState<TreePath | null>(null);
  const [pathError, setPathError] = useState<string | null>(null);
  const saveTimer = useRef(0);
  const appearTimers = useRef<Map<string, number>>(new Map());
  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragLinkRef = useRef<DragLinkState | null>(null);
  const nodeDragRef = useRef<NodeDragState | null>(null);
  const panDragRef = useRef<{
    startClientX: number;
    startClientY: number;
    originPan: PanState;
  } | null>(null);
  const panRef = useRef(pan);
  const zoomRef = useRef(zoom);
  const suppressClickRef = useRef(false);
  const undoStackRef = useRef<UndoEntry[]>([]);
  const dataRef = useRef(data);
  const simRef = useRef<TreeSimNode[]>([]);
  const draggingIdsRef = useRef<Set<string>>(new Set());
  const posSaveTimer = useRef(0);
  /** Locked when sort-by-generation is turned on; null when off. */
  const generationSortCenterRef = useRef<{ x: number; y: number } | null>(
    null
  );
  const generationRowGapRef = useRef(generationRowGap);
  const generationSortModeRef = useRef(generationSortMode);

  useEffect(() => {
    panRef.current = pan;
  }, [pan]);
  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);
  useEffect(() => {
    generationRowGapRef.current = generationRowGap;
  }, [generationRowGap]);
  useEffect(() => {
    generationSortModeRef.current = generationSortMode;
  }, [generationSortMode]);
  useEffect(() => {
    dataRef.current = data;
  }, [data]);

  useEffect(() => {
    if (!unlocked) {
      return;
    }
    let cancelled = false;
    void loadTree().then((result) => {
      if (cancelled) {
        return;
      }
      setData(result.tree);
      setSelectedId(result.tree.nodes[0]?.id || null);
      if (result.sheets?.configured) {
        const bits = [
          "Sheets connected",
          result.sheets.canWrite ? "read+write" : "read-only API key",
        ];
        if (result.sheets.importedForms) {
          bits.push(`+${result.sheets.importedForms} form rows`);
        }
        setStatus(bits.join(" · "));
      }
    });
    void fetchFamilyTreeSheetsStatus()
      .then((s) => {
        if (!cancelled) {
          setSheetsStatus(s);
          if (!s.configured && s.reason) {
            setStatus(s.reason);
          }
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSheetsStatus(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [unlocked]);

  const onReloadFromSheets = async () => {
    try {
      setStatus("Loading from Google Sheets…");
      const { tree, status: remoteStatus } = await fetchFamilyTreeFromSheets();
      let next = tree;
      try {
        const synced = await syncFamilyTreeFormResponses(
          dataRef.current || tree
        );
        next = synced.tree;
        setStatus(
          `Loaded ${next.nodes.length} from Sheets · form +${synced.imported}`
        );
      } catch {
        setStatus(
          `Loaded ${next.nodes.length} people from Sheets${
            remoteStatus.title ? ` (${remoteStatus.title})` : ""
          }`
        );
      }
      setSheetsStatus(remoteStatus);
      didCenterViewRef.current = false;
      setData(next);
      dataRef.current = next;
      setSelectedId(next.nodes[0]?.id || null);
    } catch (err) {
      setStatus(
        err instanceof Error ? err.message : "Sheets reload failed"
      );
    }
  };

  const onSyncFormResponses = async () => {
    try {
      setStatus("Syncing Google Form responses…");
      const result = await syncFamilyTreeFormResponses(
        dataRef.current || undefined
      );
      didCenterViewRef.current = false;
      setData(result.tree);
      dataRef.current = result.tree;
      const saveResult = await saveTree(result.tree);
      setStatus(
        result.imported === 0 && result.skipped > 0
          ? `Form sync: no matching people (skipped ${result.skipped}) — add/rename the person in the tree first`
          : `Form sync: updated ${result.imported}, skipped ${result.skipped}${
              saveResult.sheets ? " · wrote People + Structure" : " · kept locally"
            }`
      );
    } catch (err) {
      setStatus(
        err instanceof Error ? err.message : "Form sync failed"
      );
    }
  };

  const mergeSimPositions = useCallback((tree: FamilyTreeData): FamilyTreeData => {
    const byId = new Map(simRef.current.map((n) => [n.id, n]));
    return {
      ...tree,
      nodes: tree.nodes.map((n) => {
        const sim = byId.get(n.id);
        return sim ? { ...n, x: sim.x, y: sim.y } : n;
      }),
    };
  }, []);

  const persist = useCallback(
    (next: FamilyTreeData, opts?: { skipPosMerge?: boolean }) => {
      const payload = opts?.skipPosMerge ? next : mergeSimPositions(next);
      setData(payload);
      dataRef.current = payload;
      window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(() => {
        void saveTree(payload).then((result) => {
          if (result.sheets) {
            setStatus("Saved to Sheets (People + Structure)");
          } else if (
            result.sheetsError &&
            /service account|can only read/i.test(result.sheetsError)
          ) {
            setStatus("Saved locally (Sheets write needs a service account)");
          } else if (result.sheetsError) {
            setStatus(`Saved locally — Sheets error: ${result.sheetsError}`);
          } else {
            setStatus("Saved locally");
          }
        });
      }, 280);
    },
    [mergeSimPositions]
  );

  const schedulePosSave = useCallback(() => {
    window.clearTimeout(posSaveTimer.current);
    posSaveTimer.current = window.setTimeout(() => {
      const current = dataRef.current;
      if (!current) {
        return;
      }
      const merged = mergeSimPositions(current);
      setData(merged);
      dataRef.current = merged;
      void saveTree(merged);
    }, 900);
  }, [mergeSimPositions]);

  const pushUndo = useCallback((entry: UndoEntry) => {
    undoStackRef.current = [...undoStackRef.current, entry].slice(-40);
  }, []);

  const pushNodeUndo = useCallback(
    (before: FamilyTreeData, after: FamilyTreeData, nodeId: string) => {
      const prev = new Set(before.relations.map((r) => r.id));
      const relationIds = after.relations
        .filter((r) => !prev.has(r.id))
        .map((r) => r.id);
      pushUndo({ type: "node", nodeId, relationIds });
    },
    [pushUndo]
  );

  const markAppearing = useCallback((id: string) => {
    setAppearingIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    const existing = appearTimers.current.get(id);
    if (existing) {
      window.clearTimeout(existing);
    }
    const timer = window.setTimeout(() => {
      appearTimers.current.delete(id);
      setAppearingIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }, NODE_BIRTH_MS + 40);
    appearTimers.current.set(id, timer);
  }, []);

  useEffect(
    () => () => {
      appearTimers.current.forEach((t) => window.clearTimeout(t));
      appearTimers.current.clear();
    },
    []
  );

  const selected = useMemo(
    () => data?.nodes.find((n) => n.id === selectedId) || null,
    [data, selectedId]
  );

  const treeGraph = useMemo(
    () => (data ? buildTreeGraph(data) : null),
    [data]
  );

  // Keep physics nodes in sync with data graph (+ structural hubs)
  useEffect(() => {
    if (!data || !treeGraph) {
      simRef.current = [];
      setFrameNodes([]);
      return;
    }
    const now = performance.now();
    simRef.current = syncTreeSimulation(
      simRef.current,
      data,
      now,
      treeGraph
    );
    setFrameNodes(simRef.current.slice());
  }, [data, treeGraph]);

  const dimensionRef = useRef(dimension);
  useEffect(() => {
    dimensionRef.current = dimension;
    if (dimension === "3d") {
      setSelectedEdgeId(null);
      setGenerationSortMode("vertical");
    }
  }, [dimension]);
  useEffect(() => {
    viewModeRef.current = viewMode;
  }, [viewMode]);

  // Physics loop (2D tree only — 3D / map / sheet pause this sim)
  useEffect(() => {
    if (!data || !treeGraph) {
      return;
    }
    let frame = 0;
    let last = performance.now();
    const edges = graphToSimEdges(treeGraph);
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      if (
        dimensionRef.current === "2d" &&
        viewModeRef.current === "tree" &&
        simRef.current.length
      ) {
        const center = generationSortCenterRef.current;
        const generationSort =
          center != null && dataRef.current
            ? {
                mode: generationSortModeRef.current,
                centerX: center.x,
                centerY: center.y,
                rowGap: generationRowGapRef.current,
                generations: new Map(
                  dataRef.current.nodes.map((n) => [
                    n.id,
                    n.generation ?? 0,
                  ])
                ),
              }
            : null;
        simRef.current = stepTreeSimulation(simRef.current, edges, {
          now,
          dt,
          draggingIds: draggingIdsRef.current,
          generationSort,
        });
        setFrameNodes(simRef.current.slice());
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [data, treeGraph]);

  const onToggleSortByGeneration = () => {
    setSortByGeneration((prev) => {
      const next = !prev;
      if (next) {
        const people = simRef.current.filter((n) => n.kind === "person");
        if (people.length) {
          const avgX =
            people.reduce((s, n) => s + n.x, 0) / people.length;
          const avgY =
            people.reduce((s, n) => s + n.y + TREE_CARD_H / 2, 0) /
            people.length;
          generationSortCenterRef.current = { x: avgX, y: avgY };
        } else {
          generationSortCenterRef.current = { x: 0, y: 0 };
        }
      } else {
        generationSortCenterRef.current = null;
      }
      return next;
    });
  };

  const bounds = useMemo(() => simBounds(frameNodes), [frameNodes]);

  const displayNodes = useMemo(
    () =>
      frameNodes.map((n) => ({
        id: n.id,
        x: n.x - bounds.minX,
        y: n.y - bounds.minY,
      })),
    [frameNodes, bounds.minX, bounds.minY]
  );

  /**
   * Hub screen positions: pinned hubs are derived from their pin target so
   * add-child stays glued to the proto/real relationship node.
   */
  const displayById = useMemo(() => {
    const map = new Map<string, { id: string; x: number; y: number }>();
    displayNodes.forEach((n) => map.set(n.id, { ...n }));
    if (!treeGraph) {
      return map;
    }
    // People first already in map; resolve pinned hubs from anchors
    for (const hub of treeGraph.hubs) {
      if (hub.pinned && hub.pinToId) {
        const anchor = map.get(hub.pinToId);
        if (anchor) {
          map.set(hub.id, {
            id: hub.id,
            x: anchor.x,
            y: anchor.y + hub.pinOffsetY,
          });
          continue;
        }
      }
      // free hubs keep sim position (already in map if present)
    }
    return map;
  }, [displayNodes, treeGraph]);

  const laidForEdges = useMemo(
    () => Array.from(displayById.values()),
    [displayById]
  );

  const edgeGeometry = useMemo(
    () =>
      data
        ? treeEdgeGeometry(data, laidForEdges, treeGraph ?? undefined)
        : { edges: [], hubs: [] },
    [data, laidForEdges, treeGraph]
  );
  const edges = edgeGeometry.edges;
  const hubs = edgeGeometry.hubs;

  const selectedEdge = useMemo(
    () => data?.relations.find((r) => r.id === selectedEdgeId) || null,
    [data, selectedEdgeId]
  );

  const selectNode = useCallback((id: string | null) => {
    setSelectedId(id);
    setSelectedEdgeId(null);
  }, []);

  const selectEdge = useCallback((id: string | null) => {
    setSelectedEdgeId(id);
    setSelectedId(null);
  }, []);

  const clearPath = useCallback(() => {
    setPathResult(null);
    setPathError(null);
  }, []);

  const onPersonActivate = useCallback(
    (id: string, shiftKey: boolean) => {
      if (!data) {
        return;
      }
      if (shiftKey && selectedId && selectedId !== id) {
        const path = findShortestPath(data, selectedId, id);
        if (!path) {
          setPathResult(null);
          setPathError("No path between those people.");
        } else {
          setPathResult(path);
          setPathError(null);
        }
        setSelectedEdgeId(null);
        return;
      }
      clearPath();
      selectNode(id);
    },
    [clearPath, data, selectNode, selectedId]
  );

  const pathNodeSet = useMemo(
    () => new Set(pathResult?.nodeIds || []),
    [pathResult]
  );
  const pathRelationSet = useMemo(
    () => new Set(pathResult?.relationIds || []),
    [pathResult]
  );

  const bloodlineHues = useMemo(
    () => (data ? computeBloodlineHues(data) : new Map<string, number>()),
    [data]
  );

  const generationRange = useMemo(() => {
    if (!data?.nodes.length) {
      return { minG: 0, maxG: 0 };
    }
    let minG = Infinity;
    let maxG = -Infinity;
    data.nodes.forEach((n) => {
      const g = n.generation ?? 0;
      minG = Math.min(minG, g);
      maxG = Math.max(maxG, g);
    });
    if (!Number.isFinite(minG) || !Number.isFinite(maxG)) {
      return { minG: 0, maxG: 0 };
    }
    return { minG, maxG };
  }, [data]);

  const personColorCss = useCallback(
    (nodeId: string, generation: number) => {
      if (colorMode === "monochrome") {
        return null;
      }
      const hue =
        colorMode === "bloodline"
          ? bloodlineHues.get(nodeId) ?? 0
          : generationHue(generation, generationRange.minG, generationRange.maxG);
      return hueToCardCss(hue);
    },
    [colorMode, bloodlineHues, generationRange]
  );

  const searchRows = useMemo(
    () => (data ? buildPersonSearchRows(data) : []),
    [data]
  );
  const searchResults = useMemo(
    () => searchPeople(searchRows, searchQuery),
    [searchRows, searchQuery]
  );

  useEffect(() => {
    if (
      searchHoverId &&
      !searchResults.some((row) => row.id === searchHoverId)
    ) {
      setSearchHoverId(null);
    }
  }, [searchResults, searchHoverId]);

  /** Isolate hits on the graph: hover wins, else all results while searching. */
  const searchHighlight = useMemo(() => {
    const tones = new Map<string, "perfect" | "fuzzy">();
    if (!searchQuery.trim()) {
      return { active: false, ids: new Set<string>(), tones };
    }
    if (searchHoverId) {
      const row = searchResults.find((r) => r.id === searchHoverId);
      if (row) {
        tones.set(row.id, row.perfect ? "perfect" : "fuzzy");
        return { active: true, ids: new Set([row.id]), tones };
      }
    }
    if (searchInputActive || searchQuery.trim()) {
      for (const row of searchResults) {
        tones.set(row.id, row.perfect ? "perfect" : "fuzzy");
      }
      return {
        active: searchResults.length > 0,
        ids: new Set(searchResults.map((r) => r.id)),
        tones,
      };
    }
    return { active: false, ids: new Set<string>(), tones };
  }, [searchQuery, searchResults, searchHoverId, searchInputActive]);

  const canvasPoint = useCallback((clientX: number, clientY: number): Point => {
    const stage = stageRef.current;
    if (!stage) {
      return { x: clientX, y: clientY };
    }
    const rect = stage.getBoundingClientRect();
    const z = zoomRef.current;
    const p = panRef.current;
    return {
      x: (clientX - rect.left - p.x) / z,
      y: (clientY - rect.top - p.y) / z,
    };
  }, []);

  const nodeIdUnderPoint = useCallback((clientX: number, clientY: number) => {
    const stack = document.elementsFromPoint(clientX, clientY);
    for (const el of stack) {
      if (!(el instanceof HTMLElement)) {
        continue;
      }
      const hit = el.closest("[data-node-id]") as HTMLElement | null;
      if (hit?.dataset.nodeId) {
        return hit.dataset.nodeId;
      }
    }
    return null;
  }, []);

  const ensureNodeInView = useCallback(
    (nodeId: string, pos?: { x: number; y: number }) => {
      const stage = stageRef.current;
      const node =
        pos ||
        simRef.current.find((n) => n.id === nodeId) ||
        frameNodes.find((n) => n.id === nodeId);
      if (!stage || !node) {
        return;
      }
      const rect = stage.getBoundingClientRect();
      const z = zoomRef.current;
      const p = panRef.current;
      // Account for world bounds offset used when rendering
      const b = simBounds(simRef.current);
      const sx = (node.x - b.minX) * z + p.x;
      const sy = (node.y - b.minY) * z + p.y;
      const margin = 72;
      let nx = p.x;
      let ny = p.y;
      if (sx < margin) {
        nx += margin - sx;
      } else if (sx > rect.width - margin) {
        nx -= sx - (rect.width - margin);
      }
      if (sy < margin) {
        ny += margin - sy;
      } else if (sy > rect.height - margin - 40) {
        ny -= sy - (rect.height - margin - 40);
      }
      if (nx !== p.x || ny !== p.y) {
        setPan({ x: nx, y: ny });
      }
    },
    [frameNodes]
  );

  /** Center the 2D camera on the graph once content + stage are ready. */
  const centerTreeInView = useCallback(() => {
    const stage = stageRef.current;
    if (!stage || !simRef.current.length) {
      return false;
    }
    const rect = stage.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) {
      return false;
    }
    const b = simBounds(simRef.current);
    const z = zoomRef.current;
    setPan({
      x: rect.width / 2 - (b.width / 2) * z,
      y: rect.height / 2 - (b.height / 2) * z,
    });
    return true;
  }, []);

  useEffect(() => {
    if (!data?.nodes.length) {
      didCenterViewRef.current = false;
    }
  }, [data?.nodes.length]);

  useEffect(() => {
    if (
      didCenterViewRef.current ||
      viewMode !== "tree" ||
      dimension !== "2d" ||
      !data?.nodes.length ||
      !frameNodes.length
    ) {
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      if (centerTreeInView()) {
        didCenterViewRef.current = true;
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [data, frameNodes, viewMode, dimension, centerTreeInView]);

  const spawnPointFor = useCallback(
    (
      handle: LinkHandle,
      originId: string,
      newId: string,
      after: FamilyTreeData
    ): Point => {
      const origin = simRef.current.find((n) => n.id === originId);
      const ox = origin?.x ?? 0;
      const oy = origin?.y ?? 0;
      if (handle === "parent") {
        const spouseRel = after.relations.find(
          (r) =>
            r.kind === "spouse" &&
            (r.fromId === newId || r.toId === newId)
        );
        if (spouseRel) {
          const otherId =
            spouseRel.fromId === newId ? spouseRel.toId : spouseRel.fromId;
          const other = simRef.current.find((n) => n.id === otherId);
          if (other) {
            return { x: other.x + SPAWN_OFFSET.spouse.x * -1, y: other.y };
          }
        }
        const kidsHub = simRef.current.find(
          (n) =>
            n.kind === "children" &&
            n.id.includes(originId)
        );
        if (kidsHub) {
          return {
            x: kidsHub.x + SPAWN_OFFSET.parent.x,
            y: kidsHub.y + SPAWN_OFFSET.parent.y,
          };
        }
        return {
          x: ox + SPAWN_OFFSET.parent.x,
          y: oy + SPAWN_OFFSET.parent.y,
        };
      }
      // Spawn under the relationship hub at rest length (avoids spring yank)
      if (handle === "child") {
        const relId = relationshipHubIdFor(after, originId);
        const rel = simRef.current.find((n) => n.id === relId);
        if (rel) {
          return {
            x: rel.x,
            y: rel.y + REST_EDGE_DEFAULT - TREE_CARD_H / 2,
          };
        }
        const spouseRel = after.relations.find(
          (r) =>
            r.kind === "spouse" &&
            (r.fromId === originId || r.toId === originId)
        );
        if (spouseRel) {
          const otherId =
            spouseRel.fromId === originId ? spouseRel.toId : spouseRel.fromId;
          const other = simRef.current.find((n) => n.id === otherId);
          if (other) {
            return {
              x: (ox + other.x) / 2,
              y: (oy + other.y) / 2 + REST_EDGE_DEFAULT,
            };
          }
        }
      }
      const off = SPAWN_OFFSET[handle];
      return { x: ox + off.x, y: oy + off.y };
    },
    []
  );

  const addFromHandle = useCallback(
    (handle: LinkHandle, originId: string) => {
      if (!data) {
        return;
      }
      let result: { data: FamilyTreeData; id: string };
      if (handle === "parent") {
        result = addParent(data, originId);
      } else if (handle === "child") {
        result = addChild(data, originId);
      } else if (handle === "sibling") {
        result = addSibling(data, originId);
      } else {
        result = addSpouse(data, originId);
      }
      const spawn = spawnPointFor(handle, originId, result.id, result.data);
      const now = performance.now();
      const withPos: FamilyTreeData = {
        ...result.data,
        nodes: result.data.nodes.map((n) =>
          n.id === result.id ? { ...n, x: spawn.x, y: spawn.y } : n
        ),
      };
      simRef.current = applySpawnPosition(
        simRef.current,
        result.id,
        spawn.x,
        spawn.y,
        now
      );
      setFrameNodes(simRef.current.slice());
      pushNodeUndo(data, withPos, result.id);
      persist(withPos, { skipPosMerge: true });
      markAppearing(result.id);
      selectNode(result.id);
      window.requestAnimationFrame(() => ensureNodeInView(result.id, spawn));
    },
    [
      data,
      ensureNodeInView,
      markAppearing,
      persist,
      pushNodeUndo,
      selectNode,
      spawnPointFor,
    ]
  );

  const finishLinkDrag = useCallback(
    (clientX: number, clientY: number) => {
      const current = dragLinkRef.current;
      dragLinkRef.current = null;
      setDragLink(null);
      if (!current || !data) {
        return;
      }
      suppressClickRef.current = true;
      if (!current.active) {
        addFromHandle(current.handle, current.originId);
        return;
      }
      const targetId = nodeIdUnderPoint(clientX, clientY);
      if (!targetId || targetId === current.originId) {
        return;
      }
      const linked = linkFromHandle(
        data,
        current.handle,
        current.originId,
        targetId
      );
      if (linked.relationIds.length) {
        pushUndo({ type: "edge", relationIds: linked.relationIds });
      }
      persist(linked.data);
      selectNode(targetId);
      setStatus("Linked");
    },
    [addFromHandle, data, nodeIdUnderPoint, persist, pushUndo, selectNode]
  );

  const undoLast = useCallback(() => {
    const current = dataRef.current;
    if (!current) {
      return;
    }
    while (undoStackRef.current.length) {
      const entry = undoStackRef.current.pop()!;
      if (entry.type === "node") {
        const node = current.nodes.find((n) => n.id === entry.nodeId);
        if (!node || !isPersonBlank(node)) {
          continue;
        }
        const next = deletePerson(current, entry.nodeId);
        persist(next);
        selectNode(next.nodes[0]?.id || null);
        setStatus("Undid new person");
        return;
      }
      const stillThere = entry.relationIds.filter((id) =>
        current.relations.some((r) => r.id === id)
      );
      if (!stillThere.length) {
        continue;
      }
      let next = current;
      for (const id of stillThere) {
        next = deleteRelation(next, id);
      }
      persist(next);
      selectEdge(null);
      setStatus("Undid link");
      return;
    }
  }, [persist, selectEdge, selectNode]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      if (!mod || event.key.toLowerCase() !== "z" || event.shiftKey) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      undoLast();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undoLast]);

  useEffect(() => {
    if (!dragLink) {
      return;
    }
    const onMove = (event: PointerEvent) => {
      const prev = dragLinkRef.current;
      if (!prev) {
        return;
      }
      const dx = event.clientX - prev.startX;
      const dy = event.clientY - prev.startY;
      const active =
        prev.active || Math.hypot(dx, dy) >= LINK_DRAG_THRESHOLD;
      const point = canvasPoint(event.clientX, event.clientY);
      const next = { ...prev, x: point.x, y: point.y, active };
      dragLinkRef.current = next;
      setDragLink(next);
    };
    const onUp = (event: PointerEvent) => {
      finishLinkDrag(event.clientX, event.clientY);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [dragLink, canvasPoint, finishLinkDrag]);

  const beginLinkDrag = (
    event: React.PointerEvent,
    handle: LinkHandle,
    originId: string
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const point = canvasPoint(event.clientX, event.clientY);
    const next: DragLinkState = {
      handle,
      originId,
      startX: event.clientX,
      startY: event.clientY,
      x: point.x,
      y: point.y,
      active: false,
    };
    dragLinkRef.current = next;
    setDragLink(next);
  };

  const onHandleClick = (handle: LinkHandle, originId: string) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    addFromHandle(handle, originId);
  };

  const onSaveJson = () => {
    if (!data) {
      return;
    }
    const withPos = mergeSimPositions(data);
    downloadFamilyTreeJson(withPos);
    setStatus("JSON downloaded");
  };

  const onUploadJson = async () => {
    const file = await pickFamilyTreeJsonFile();
    if (!file) {
      return;
    }
    try {
      const text = await file.text();
      const tree = parseFamilyTreeJson(text);
      if (
        data &&
        !window.confirm(
          "Replace the current family tree with this JSON? Unsaved media on this device will not transfer."
        )
      ) {
        return;
      }
      undoStackRef.current = [];
      simRef.current = [];
      setFrameNodes([]);
      generationSortCenterRef.current = null;
      didCenterViewRef.current = false;
      setSortByGeneration(false);
      setSelectedEdgeId(null);
      setSelectedId(tree.nodes[0]?.id || null);
      persist(tree, { skipPosMerge: true });
      setStatus("Loaded from JSON");
    } catch (err) {
      setStatus(
        err instanceof Error ? err.message : "Failed to load JSON"
      );
    }
  };

  const onClearAll = () => {
    if (
      !window.confirm(
        "Clear the entire family tree? This cannot be undone."
      )
    ) {
      return;
    }
    const next = emptyTree();
    const root = next.nodes[0];
    const now = performance.now();
    undoStackRef.current = [];
    // Seed root so proto hubs pin immediately (no orphan buttons at 0,0)
    simRef.current = root
      ? [
          {
            id: root.id,
            kind: "person",
            x: 120,
            y: 100,
            vx: 0,
            vy: 0,
            birth: now,
          },
        ]
      : [];
    setFrameNodes(simRef.current.slice());
    didCenterViewRef.current = false;
    setSelectedId(root?.id || null);
    setSelectedEdgeId(null);
    persist(
      {
        ...next,
        nodes: next.nodes.map((n) =>
          n.id === root?.id ? { ...n, x: 120, y: 100 } : n
        ),
      },
      { skipPosMerge: true }
    );
    setStatus("Cleared");
  };

  const onAddFloating = () => {
    if (!data) {
      return;
    }
    const result = addFloatingPerson(data);
    const b = simBounds(simRef.current);
    const spawn = {
      x: b.minX + b.width / 2 + SPAWN_OFFSET.float.x,
      y: b.minY + b.height / 2 + SPAWN_OFFSET.float.y,
    };
    const now = performance.now();
    const withPos: FamilyTreeData = {
      ...result.data,
      nodes: result.data.nodes.map((n) =>
        n.id === result.id ? { ...n, x: spawn.x, y: spawn.y } : n
      ),
    };
    simRef.current = applySpawnPosition(
      simRef.current,
      result.id,
      spawn.x,
      spawn.y,
      now
    );
    setFrameNodes(simRef.current.slice());
    pushNodeUndo(data, withPos, result.id);
    persist(withPos, { skipPosMerge: true });
    markAppearing(result.id);
    selectNode(result.id);
    window.requestAnimationFrame(() => ensureNodeInView(result.id, spawn));
  };

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !data) {
      return;
    }
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = stage.getBoundingClientRect();
      const mx = event.clientX - rect.left;
      const my = event.clientY - rect.top;
      const oldZoom = zoomRef.current;
      const factor = Math.exp(-event.deltaY * 0.0015);
      const newZoom = Math.min(
        MAX_ZOOM,
        Math.max(MIN_ZOOM, oldZoom * factor)
      );
      const p = panRef.current;
      setZoom(newZoom);
      setPan({
        x: mx - ((mx - p.x) * newZoom) / oldZoom,
        y: my - ((my - p.y) * newZoom) / oldZoom,
      });
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, [data]);

  const onPanPointerDown = (event: React.PointerEvent) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    window.getSelection()?.removeAllRanges();
    // Keep the right-hand panel open; only pan.
    panDragRef.current = {
      startClientX: event.clientX,
      startClientY: event.clientY,
      originPan: { ...panRef.current },
    };
    setIsPanning(true);
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  };

  const onPanPointerMove = (event: React.PointerEvent) => {
    const panDrag = panDragRef.current;
    if (!panDrag) {
      return;
    }
    setPan({
      x: panDrag.originPan.x + (event.clientX - panDrag.startClientX),
      y: panDrag.originPan.y + (event.clientY - panDrag.startClientY),
    });
  };

  const onPanPointerUp = () => {
    panDragRef.current = null;
    setIsPanning(false);
  };

  const beginNodeDrag = (
    event: React.PointerEvent,
    nodeId: string,
    originX: number,
    originY: number
  ) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    window.getSelection()?.removeAllRanges();
    draggingIdsRef.current = new Set([nodeId]);
    const next: NodeDragState = {
      id: nodeId,
      originX,
      originY,
      x: originX,
      y: originY,
      startClientX: event.clientX,
      startClientY: event.clientY,
      active: false,
    };
    nodeDragRef.current = next;
    setNodeDrag(next);
  };

  useEffect(() => {
    if (!nodeDrag) {
      return;
    }
    const onMove = (event: PointerEvent) => {
      const prev = nodeDragRef.current;
      if (!prev) {
        return;
      }
      const z = zoomRef.current;
      const dx = (event.clientX - prev.startClientX) / z;
      const dy = (event.clientY - prev.startClientY) / z;
      const active =
        prev.active || Math.hypot(dx, dy) * z >= NODE_DRAG_THRESHOLD;
      const x = prev.originX + dx;
      const y = prev.originY + dy;
      const next = { ...prev, x, y, active };
      nodeDragRef.current = next;
      setNodeDrag(next);
      if (active) {
        simRef.current = simRef.current.map((n) => {
          if (n.id === prev.id) {
            return { ...n, x, y, vx: 0, vy: 0 };
          }
          // Keep pinned hubs glued to the dragged person this frame
          if (n.pinned && n.pinToId === prev.id) {
            return {
              ...n,
              x,
              y: y + (n.pinOffsetY ?? 0),
              vx: 0,
              vy: 0,
            };
          }
          return n;
        });
        setFrameNodes(simRef.current.slice());
      }
    };
    const onUp = () => {
      const prev = nodeDragRef.current;
      nodeDragRef.current = null;
      setNodeDrag(null);
      draggingIdsRef.current = new Set();
      if (!prev || !prev.active) {
        return;
      }
      suppressClickRef.current = true;
      schedulePosSave();
      setStatus("Moved");
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [nodeDrag, schedulePosSave]);

  const tryUnlock = (event: React.FormEvent) => {
    event.preventDefault();
    if (passwordDraft === FAMILY_TREE_PASSWORD) {
      sessionStorage.setItem(FAMILY_TREE_SESSION_KEY, "1");
      setUnlocked(true);
      setPasswordError(null);
      setPasswordDraft("");
    } else {
      setPasswordError("Incorrect password.");
    }
  };

  const updateNode = (id: string, patch: Partial<PersonNode>) => {
    if (!data) {
      return;
    }
    persist({
      ...data,
      nodes: data.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)),
    });
  };

  const setFieldValue = (id: string, fieldId: string, value: unknown) => {
    if (!data) {
      return;
    }
    persist({
      ...data,
      nodes: data.nodes.map((n) =>
        n.id === id ? { ...n, fields: { ...n.fields, [fieldId]: value } } : n
      ),
    });
  };

  const onReplaceThumb = async (nodeId: string) => {
    const file = await pickFile("image/*,video/*");
    if (!file || !data) {
      return;
    }
    const node = data.nodes.find((n) => n.id === nodeId);
    const mediaId = await putMedia(file);
    if (node?.thumbnailId) {
      void deleteMedia(node.thumbnailId);
    }
    updateNode(nodeId, { thumbnailId: mediaId });
  };

  const onAddGallery = async (nodeId: string) => {
    const file = await pickFile("image/*,video/*");
    if (!file || !data) {
      return;
    }
    const mediaId = await putMedia(file);
    const node = data.nodes.find((n) => n.id === nodeId);
    if (!node) {
      return;
    }
    updateNode(nodeId, { galleryIds: [...node.galleryIds, mediaId] });
  };

  const onReplaceGallery = async (nodeId: string, index: number) => {
    const file = await pickFile("image/*,video/*");
    if (!file || !data) {
      return;
    }
    const node = data.nodes.find((n) => n.id === nodeId);
    if (!node) {
      return;
    }
    const mediaId = await putMedia(file);
    const prev = node.galleryIds[index];
    if (prev) {
      void deleteMedia(prev);
    }
    const galleryIds = [...node.galleryIds];
    galleryIds[index] = mediaId;
    updateNode(nodeId, { galleryIds });
  };

  const onRemoveGallery = (nodeId: string, index: number) => {
    if (!data) {
      return;
    }
    const node = data.nodes.find((n) => n.id === nodeId);
    if (!node) {
      return;
    }
    const prev = node.galleryIds[index];
    if (prev) {
      void deleteMedia(prev);
    }
    updateNode(nodeId, {
      galleryIds: node.galleryIds.filter((_, i) => i !== index),
    });
  };

  if (!unlocked) {
    return (
      <div className="page-shell family-tree family-tree--locked">
        <PageHeader title="FAMILY TREE" setPage={setPage} hue={32} />
        <form className="family-tree__gate" onSubmit={tryUnlock}>
          <h2>Private archive</h2>
          <p>Enter the family password to continue.</p>
          <input
            type="password"
            className="family-tree__password"
            value={passwordDraft}
            onChange={(e) => setPasswordDraft(e.target.value)}
            autoFocus
            autoComplete="current-password"
            placeholder="Password"
          />
          {passwordError ? <p className="family-tree__error">{passwordError}</p> : null}
          <button type="submit">Unlock</button>
        </form>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="page-shell family-tree">
        <PageHeader title="FAMILY TREE" setPage={setPage} hue={32} />
        <p className="family-tree__loading">Loading…</p>
      </div>
    );
  }

  return (
    <div className="page-shell family-tree">
      <PageHeader title="FAMILY TREE" setPage={setPage} hue={32} />
      <div className="family-tree__toolbar">
        <div className="family-tree__toolbar-left">
          <div className="family-tree__toolbar-toggles">
            <div
              className="family-tree__view-toggle"
              role="group"
              aria-label="Dimension"
            >
              <button
                type="button"
                className={dimension === "2d" ? "is-active" : ""}
                onClick={() => setDimension("2d")}
              >
                2D
              </button>
              <button
                type="button"
                className={dimension === "3d" ? "is-active" : ""}
                onClick={() => {
                  setDimension("3d");
                  setViewMode("tree");
                  setGenerationSortMode("vertical");
                }}
              >
                3D
              </button>
            </div>
            <div
              className="family-tree__view-toggle"
              role="group"
              aria-label="Node colors"
            >
              <button
                type="button"
                className={colorMode === "monochrome" ? "is-active" : ""}
                onClick={() => setColorMode("monochrome")}
                title="Default warm monochrome cards"
              >
                Mono
              </button>
              <button
                type="button"
                className={colorMode === "generational" ? "is-active" : ""}
                onClick={() => setColorMode("generational")}
                title="Color by generation"
              >
                Gen
              </button>
              <button
                type="button"
                className={colorMode === "bloodline" ? "is-active" : ""}
                onClick={() => setColorMode("bloodline")}
                title="Color by bloodline (parent + sibling; not spouses)"
              >
                Blood
              </button>
            </div>
            <div
              className="family-tree__view-toggle"
              role="group"
              aria-label="View mode"
            >
              <button
                type="button"
                className={viewMode === "tree" ? "is-active" : ""}
                onClick={() => setViewMode("tree")}
              >
                Tree view
              </button>
              <button
                type="button"
                className={viewMode === "sheet" ? "is-active" : ""}
                disabled={dimension === "3d"}
                onClick={() => {
                  setDimension("2d");
                  setViewMode("sheet");
                }}
              >
                Spreadsheet view
              </button>
              <button
                type="button"
                className={viewMode === "map" ? "is-active" : ""}
                disabled={dimension === "3d"}
                onClick={() => {
                  setDimension("2d");
                  setViewMode("map");
                }}
              >
                Map view
              </button>
            </div>
          </div>
          {viewMode === "sheet" ? (
            <p>
              Edit fields in bulk. People are columns; schema fields are rows.
              Media is edited in tree view.
            </p>
          ) : viewMode === "map" ? (
            <p>
              Pins mark cities people have lived in. Colored arcs follow each
              person’s move timeline (earliest → latest). Basemap is
              OpenStreetMap.
            </p>
          ) : dimension === "3d" ? (
            <p>
              Drag to rotate · scroll to zoom · click a person to edit fields ·
              shift-click two people for a path. No deleting or linking in 3D.
            </p>
          ) : (
            <p>
              Drag empty space to pan · scroll to zoom · drag people freely ·
              drag from + / ♥ to link · shift-click two people for a path ·
              ⌘/Ctrl-Z undoes a fresh blank person or link.
            </p>
          )}
        </div>
        <div className="family-tree__toolbar-actions">
          {status ? <span className="family-tree__status">{status}</span> : null}
          {viewMode === "tree" ? (
            <div className="family-tree__sort-controls">
              <label className="family-tree__sort-toggle">
                <input
                  type="checkbox"
                  checked={sortByGeneration}
                  onChange={onToggleSortByGeneration}
                />
                Sort by generation
              </label>
              {sortByGeneration ? (
                <>
                  {dimension === "2d" ? (
                    <div
                      className="family-tree__view-toggle family-tree__sort-mode"
                      role="group"
                      aria-label="Generation sort layout"
                    >
                      <button
                        type="button"
                        className={
                          generationSortMode === "vertical" ? "is-active" : ""
                        }
                        onClick={() => setGenerationSortMode("vertical")}
                      >
                        Vertical
                      </button>
                      <button
                        type="button"
                        className={
                          generationSortMode === "radial" ? "is-active" : ""
                        }
                        onClick={() => setGenerationSortMode("radial")}
                      >
                        Radial
                      </button>
                    </div>
                  ) : (
                    <span className="family-tree__sort-gap">
                      Vertical (Y height)
                    </span>
                  )}
                  <label className="family-tree__sort-gap">
                    <span>
                      {dimension === "3d"
                        ? "Row spacing"
                        : generationSortMode === "radial"
                          ? "Ring spacing"
                          : "Row spacing"}
                    </span>
                    <input
                      type="range"
                      min={140}
                      max={420}
                      step={10}
                      value={generationRowGap}
                      onChange={(e) =>
                        setGenerationRowGap(Number(e.target.value))
                      }
                    />
                    <span className="family-tree__sort-gap-val">
                      {generationRowGap}px
                    </span>
                  </label>
                </>
              ) : null}
            </div>
          ) : null}
          {dimension === "3d" ? (
            <>
              <label className="family-tree__sort-toggle">
                <input
                  type="checkbox"
                  checked={show3dLabels}
                  onChange={(e) => setShow3dLabels(e.target.checked)}
                />
                Node labels
              </label>
              <button
                type="button"
                onClick={() => setRandomize3dNonce((n) => n + 1)}
                title="Scatter everyone in 3D space"
              >
                Randomize
              </button>
            </>
          ) : null}
          {dimension === "2d" ? (
            <button type="button" onClick={onAddFloating}>
              Add floating person
            </button>
          ) : null}
          {dimension === "2d" ? (
            <button type="button" onClick={() => setSchemaOpen(true)}>
              Edit fields
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => void onReloadFromSheets()}
            title={
              sheetsStatus?.configured
                ? `Reload text data from ${sheetsStatus.title || "Google Sheets"}`
                : sheetsStatus?.reason ||
                  "Google Sheets not configured yet — add a service account"
            }
          >
            Reload Sheets
          </button>
          <button
            type="button"
            onClick={() => void onSyncFormResponses()}
            title="Import new rows from the Form Responses 1 tab into People"
          >
            Sync Forms
          </button>
          <button
            type="button"
            onClick={onSaveJson}
            title="Download tree structure as JSON (media not included yet)"
          >
            Save as JSON
          </button>
          {dimension === "2d" ? (
            <button
              type="button"
              onClick={() => void onUploadJson()}
              title="Replace the current tree from a JSON file"
            >
              Upload JSON
            </button>
          ) : null}
          {dimension === "2d" ? (
            <button
              type="button"
              className="family-tree__clear-all"
              onClick={onClearAll}
              title="Remove everyone and start fresh"
            >
              Clear all
            </button>
          ) : null}
        </div>
      </div>

      {viewMode === "sheet" ? (
        <FamilyTreeSpreadsheet
          data={data}
          onUpdateNode={updateNode}
          onSetField={setFieldValue}
          onSelectPerson={(id) => {
            setViewMode("tree");
            selectNode(id);
          }}
        />
      ) : null}

      {viewMode === "map" ? (
        <FamilyTreeMapView
          data={data}
          onSelectPerson={(id) => {
            setViewMode("tree");
            selectNode(id);
          }}
        />
      ) : null}

      <div
        className="family-tree__workspace"
        hidden={viewMode !== "tree"}
        style={viewMode !== "tree" ? { display: "none" } : undefined}
      >
        <div className="family-tree__stage-slot">
          <PersonSearchDrawer
            open={searchOpen}
            query={searchQuery}
            results={searchResults}
            onToggleOpen={() => setSearchOpen((v) => !v)}
            onQueryChange={setSearchQuery}
            onResultClick={(row) => {
              selectNode(row.id);
              setSearchHoverId(null);
            }}
            onResultHoverChange={setSearchHoverId}
            onInputActiveChange={setSearchInputActive}
          />
          {dimension === "3d" ? (
            <FamilyTree3DView
              data={data}
              seed2d={frameNodes}
              selectedId={selectedId}
              pathResult={pathResult}
              pathError={pathError}
              pathNodeIds={pathNodeSet}
              pathRelationIds={pathRelationSet}
              sortByGeneration={sortByGeneration}
              generationRowGap={generationRowGap}
              randomizeNonce={randomize3dNonce}
              showLabels={show3dLabels}
              colorMode={colorMode}
              bloodlineHues={bloodlineHues}
              searchHitIds={searchHighlight.ids}
              searchTones={searchHighlight.tones}
              searchActive={searchHighlight.active}
              onSelectPerson={onPersonActivate}
              onClearPath={clearPath}
            />
          ) : null}
          <div
            className={`family-tree__stage${isPanning ? " is-panning" : ""}${
              searchHighlight.active ? " is-searching" : ""
            }`}
            ref={stageRef}
            onDragStart={(e) => e.preventDefault()}
            hidden={dimension !== "2d"}
            style={dimension !== "2d" ? { display: "none" } : undefined}
          >
          <div
            className="family-tree__pan-layer"
            onPointerDown={onPanPointerDown}
            onPointerMove={onPanPointerMove}
            onPointerUp={onPanPointerUp}
            onPointerCancel={onPanPointerUp}
            aria-hidden
          />
          {pathResult || pathError ? (
            <div className="family-tree__path-banner">
              {pathError ? (
                <p>{pathError}</p>
              ) : pathResult ? (
                (() => {
                  const start = data.nodes.find(
                    (n) => n.id === pathResult.nodeIds[0]
                  );
                  const end = data.nodes.find(
                    (n) =>
                      n.id ===
                      pathResult.nodeIds[pathResult.nodeIds.length - 1]
                  );
                  if (!start || !end) {
                    return <p>Path found.</p>;
                  }
                  const startName = displayNameFromFields(start, data.schema);
                  const endName = displayNameFromFields(end, data.schema);
                  return (
                    <p>
                      <strong>{endName}</strong> is <strong>{startName}</strong>
                      {pathResult.label === "self"
                        ? ""
                        : `'s ${pathResult.label}`}
                    </p>
                  );
                })()
              ) : null}
              <button type="button" onClick={clearPath}>
                Clear path
              </button>
            </div>
          ) : null}
          <div
            className="family-tree__canvas"
            style={{
              width: bounds.width,
              height: bounds.height,
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            }}
          >
            <svg
              className="family-tree__edges"
              width={bounds.width}
              height={bounds.height}
            >
              {edges.map((e) => {
                const selected = selectedEdgeId === e.relationId;
                const onPath = pathRelationSet.has(e.relationId);
                const isSpouse = e.kind === "spouse";
                const stroke = onPath
                  ? "#6ec8ff"
                  : selected
                    ? isSpouse
                      ? "#f0a0a8"
                      : "#d4a574"
                    : isSpouse
                      ? "#c45c68"
                      : "#9a8068";
                const isProto = e.relationId.startsWith("proto:");
                return (
                  <g key={e.key} className="family-tree__edge-group">
                    {!isProto ? (
                      <path
                        d={e.d}
                        fill="none"
                        stroke="transparent"
                        strokeWidth="14"
                        className="family-tree__edge-hit"
                        onPointerDown={(ev) => {
                          ev.stopPropagation();
                          selectEdge(e.relationId);
                        }}
                      />
                    ) : null}
                    <path
                      d={e.d}
                      fill="none"
                      stroke={stroke}
                      strokeWidth={onPath || selected ? 2.6 : 1.75}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeDasharray={e.past ? "6 5" : undefined}
                      className={`family-tree__edge-stroke${
                        e.past ? " is-past" : ""
                      }${selected ? " is-selected" : ""}${
                        onPath ? " is-path" : ""
                      }${isSpouse ? " is-spouse" : ""}`}
                      pointerEvents="none"
                    />
                  </g>
                );
              })}
              {hubs.map((hub) => (
                <circle
                  key={hub.key}
                  className={`family-tree__hub family-tree__hub--${hub.kind}${
                    hub.past ? " is-past" : ""
                  }`}
                  cx={hub.x}
                  cy={hub.y}
                  r={hub.kind === "relationship" ? 5.5 : 4.5}
                  fill={hub.kind === "relationship" ? "#2a221c" : "#1a1612"}
                  stroke={hub.past ? "#9a8068" : "#d4a574"}
                  strokeWidth="1.5"
                  strokeDasharray={hub.past ? "3 2" : undefined}
                  pointerEvents="none"
                />
              ))}
              {dragLink?.active
                ? (() => {
                    const origin = displayById.get(dragLink.originId);
                    let start = origin;
                    if (dragLink.handle === "parent" && treeGraph) {
                      const btn = treeGraph.parentButtons.find(
                        (b) => b.anchorPersonId === dragLink.originId
                      );
                      const hub = btn
                        ? displayById.get(btn.hubId)
                        : undefined;
                      if (hub) {
                        start = { id: hub.id, x: hub.x, y: hub.y - 18 };
                      } else if (origin) {
                        start = {
                          id: origin.id,
                          x: origin.x,
                          y: origin.y - 18,
                        };
                      }
                    } else if (dragLink.handle === "child" && treeGraph) {
                      const btn = treeGraph.childButtons.find(
                        (b) => b.anchorPersonId === dragLink.originId
                      );
                      const hub = btn
                        ? displayById.get(btn.hubId)
                        : undefined;
                      if (hub) {
                        start = { id: hub.id, x: hub.x, y: hub.y + 18 };
                      } else if (origin) {
                        start = {
                          id: origin.id,
                          x: origin.x,
                          y: origin.y + TREE_NODE_STACK_H,
                        };
                      }
                    }
                    if (!start) {
                      return null;
                    }
                    const ox = start.x;
                    const oy =
                      dragLink.handle === "parent" ||
                      dragLink.handle === "child"
                        ? start.y
                        : start.y + TREE_CARD_H / 2;
                    return (
                      <line
                        key="drag-preview"
                        x1={ox}
                        y1={oy}
                        x2={dragLink.x}
                        y2={dragLink.y}
                        stroke="#d4a574"
                        strokeWidth="1.75"
                        strokeDasharray="5 4"
                        pointerEvents="none"
                      />
                    );
                  })()
                : null}
            </svg>
            {/* Hub actions use the same coords as the drawn hub circles */}
            {hubs.map((hub) => {
              if (hub.kind === "children") {
                const btn = treeGraph?.parentButtons.find(
                  (b) => b.hubId === hub.key
                );
                if (!btn) {
                  return null;
                }
                return (
                  <button
                    key={`add-parent-${hub.key}`}
                    type="button"
                    className="family-tree__add family-tree__add--hub-parent"
                    style={{ left: hub.x, top: hub.y - 28 }}
                    title="Add parent (or drag onto a person)"
                    onPointerDown={(e) =>
                      beginLinkDrag(e, "parent", btn.anchorPersonId)
                    }
                    onClick={(e) => {
                      e.stopPropagation();
                      onHandleClick("parent", btn.anchorPersonId);
                    }}
                  >
                    +
                  </button>
                );
              }
              if (hub.kind === "relationship") {
                const btn = treeGraph?.childButtons.find(
                  (b) => b.hubId === hub.key
                );
                if (!btn) {
                  return null;
                }
                return (
                  <button
                    key={`add-child-${hub.key}`}
                    type="button"
                    className="family-tree__add family-tree__add--hub-child"
                    style={{ left: hub.x, top: hub.y + 26 }}
                    title="Add child (or drag onto a person)"
                    onPointerDown={(e) =>
                      beginLinkDrag(e, "child", btn.anchorPersonId)
                    }
                    onClick={(e) => {
                      e.stopPropagation();
                      onHandleClick("child", btn.anchorPersonId);
                    }}
                  >
                    +
                  </button>
                );
              }
              return null;
            })}
            {data.nodes.map((node) => {
              const sim = frameNodes.find((n) => n.id === node.id);
              if (!sim) {
                return null;
              }
              const label = displayNameFromFields(node, data.schema);
              const isAppearing = appearingIds.has(node.id);
              const isDropTarget =
                dragLink?.active && dragLink.originId !== node.id;
              const dragging =
                nodeDrag?.id === node.id && nodeDrag.active ? nodeDrag : null;
              const left = dragging
                ? dragging.x - bounds.minX
                : sim.x - bounds.minX;
              const top = dragging
                ? dragging.y - bounds.minY
                : sim.y - bounds.minY;
              const searchTone = searchHighlight.tones.get(node.id);
              const isSearchHit = searchHighlight.ids.has(node.id);
              const colorCss = personColorCss(node.id, node.generation ?? 0);
              return (
                <div
                  key={node.id}
                  data-node-id={node.id}
                  className={`family-tree__node${
                    selectedId === node.id ? " is-selected" : ""
                  }${pathNodeSet.has(node.id) ? " is-path" : ""}${
                    isAppearing ? " is-appearing" : ""
                  }${isDropTarget ? " is-drop-target" : ""}${
                    dragging ? " is-dragging" : ""
                  }${colorCss ? " is-colored" : ""}${
                    searchHighlight.active && !isSearchHit
                      ? " is-search-dim"
                      : ""
                  }${
                    isSearchHit
                      ? searchTone === "perfect"
                        ? " is-search-perfect"
                        : " is-search-fuzzy"
                      : ""
                  }`}
                  style={{
                    left,
                    top,
                    ...(colorCss
                      ? ({
                          "--node-bg": colorCss.background,
                          "--node-border": colorCss.border,
                          "--node-accent": colorCss.accent,
                        } as React.CSSProperties)
                      : null),
                  }}
                >
                  <button
                    type="button"
                    className="family-tree__card"
                    onPointerDown={(e) =>
                      beginNodeDrag(e, node.id, sim.x, sim.y)
                    }
                    onClick={(e) => {
                      e.stopPropagation();
                      if (suppressClickRef.current) {
                        suppressClickRef.current = false;
                        return;
                      }
                      onPersonActivate(node.id, e.shiftKey);
                    }}
                  >
                    <MediaThumb
                      mediaId={node.thumbnailId}
                      className="family-tree__thumb"
                      alt=""
                    />
                    <span className="family-tree__name">{label}</span>
                  </button>
                  <button
                    type="button"
                    className="family-tree__add family-tree__add--left family-tree__add--spouse"
                    title="Add spouse (or drag onto a person)"
                    onPointerDown={(e) => beginLinkDrag(e, "spouse", node.id)}
                    onClick={(e) => {
                      e.stopPropagation();
                      onHandleClick("spouse", node.id);
                    }}
                    aria-label="Add spouse"
                  >
                    ♥
                  </button>
                  <button
                    type="button"
                    className="family-tree__add family-tree__add--right"
                    title="Add sibling (or drag onto a person)"
                    onPointerDown={(e) => beginLinkDrag(e, "sibling", node.id)}
                    onClick={(e) => {
                      e.stopPropagation();
                      onHandleClick("sibling", node.id);
                    }}
                  >
                    +
                  </button>
                </div>
              );
            })}
          </div>
        </div>
        </div>

        {selectedEdge && dimension === "2d" ? (
          <aside className="family-tree__panel family-tree__panel--edge">
            <header className="family-tree__panel-head family-tree__panel-head--edge">
              <button
                type="button"
                className="family-tree__panel-close"
                onClick={() => selectEdge(null)}
                aria-label="Close"
              >
                ×
              </button>
              <p className="family-tree__edge-kicker">Relationship</p>
              <h2 className="family-tree__edge-title">
                {selectedEdge.kind === "parent"
                  ? "Parent link"
                  : selectedEdge.kind === "spouse"
                    ? "Spouse link"
                    : "Sibling link"}
              </h2>
              <p className="family-tree__hint">
                Click a person on the tree to return to their details.
              </p>
            </header>
            <div className="family-tree__edge-body">
              <label className="family-tree__edge-past">
                <span className="family-tree__edge-past-row">
                  <input
                    type="checkbox"
                    checked={selectedEdge.past}
                    onChange={(e) =>
                      persist(
                        setRelationPast(
                          data,
                          selectedEdge.id,
                          e.target.checked
                        )
                      )
                    }
                  />
                  Past relationship
                </span>
                <span className="family-tree__hint">
                  Draws this link dashed without removing it.
                </span>
              </label>
            </div>
            <footer className="family-tree__panel-foot">
              <button
                type="button"
                className="family-tree__danger"
                onClick={() => {
                  persist(deleteRelation(data, selectedEdge.id));
                  selectEdge(null);
                }}
              >
                Delete edge
              </button>
            </footer>
          </aside>
        ) : selected ? (
          <aside className="family-tree__panel">
            <header className="family-tree__panel-head">
              <button
                type="button"
                className="family-tree__panel-close"
                onClick={() => setSelectedId(null)}
                aria-label="Close"
              >
                ×
              </button>
              <button
                type="button"
                className="family-tree__panel-thumb"
                onClick={() => void onReplaceThumb(selected.id)}
                title="Replace thumbnail"
              >
                <MediaThumb
                  mediaId={selected.thumbnailId}
                  className="family-tree__panel-thumb-img"
                />
                <span>Change photo</span>
              </button>
              <input
                className="family-tree__panel-title"
                value={selected.displayName}
                onChange={(e) =>
                  updateNode(selected.id, { displayName: e.target.value })
                }
                placeholder="Display name"
              />
              <p className="family-tree__hint">
                Generation {selected.generation ?? 0}
                {dimension === "3d" ? " · no delete in 3D" : ""}
              </p>
            </header>

            <div className="family-tree__gallery">
              <div className="family-tree__gallery-grid">
                {selected.galleryIds.map((gid, index) => (
                  <div key={gid} className="family-tree__gallery-item">
                    <button
                      type="button"
                      className="family-tree__gallery-media"
                      onClick={() =>
                        void onReplaceGallery(selected.id, index)
                      }
                      title="Replace"
                    >
                      <MediaThumb
                        mediaId={gid}
                        className="family-tree__gallery-img"
                      />
                    </button>
                    <button
                      type="button"
                      className="family-tree__gallery-remove"
                      onClick={() => onRemoveGallery(selected.id, index)}
                    >
                      Remove
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  className="family-tree__gallery-add"
                  onClick={() => void onAddGallery(selected.id)}
                >
                  + Add photo/video
                </button>
              </div>
            </div>

            <div className="family-tree__fields">
              {data.schema.map((field) => (
                <FieldEditor
                  key={field.id}
                  field={field}
                  value={selected.fields[field.id]}
                  onChange={(value) =>
                    setFieldValue(selected.id, field.id, value)
                  }
                />
              ))}
            </div>

            {dimension === "2d" ? (
              <footer className="family-tree__panel-foot">
                <button
                  type="button"
                  className="family-tree__danger"
                  onClick={() => {
                    if (
                      !window.confirm(
                        "Delete this person? Connected edges will be removed; other people stay."
                      )
                    ) {
                      return;
                    }
                    const next = deletePerson(data, selected.id);
                    persist(next);
                    selectNode(next.nodes[0]?.id || null);
                  }}
                >
                  Delete person
                </button>
              </footer>
            ) : null}
          </aside>
        ) : null}
      </div>

      {schemaOpen ? (
        <SchemaEditor
          schema={data.schema}
          onClose={() => setSchemaOpen(false)}
          onChange={(schema) => persist({ ...data, schema })}
        />
      ) : null}
    </div>
  );
};

/** Bold query words in a result name — mirrors File Surgeon HierarchySearchDrawer. */
function boldQueryTokens(
  displayName: string,
  queryNormalized: string
): React.ReactNode {
  const tokens = String(queryNormalized || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) {
    return displayName;
  }
  const pattern = tokens
    .map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
  const parts = String(displayName).split(new RegExp(`(${pattern})`, "gi"));
  return parts.map((part, index) =>
    pattern && new RegExp(`^(?:${pattern})$`, "i").test(part) ? (
      <strong key={`${part}-${index}`}>{part}</strong>
    ) : (
      part
    )
  );
}

/**
 * Corner search drawer. Isolates graph hits while the input is focused/hovered
 * or a query is active; hovering a result narrows the highlight to that person.
 */
function PersonSearchDrawer({
  open,
  query,
  results,
  onToggleOpen,
  onQueryChange,
  onResultClick,
  onResultHoverChange,
  onInputActiveChange,
}: {
  open: boolean;
  query: string;
  results: PersonSearchHit[];
  onToggleOpen: () => void;
  onQueryChange: (value: string) => void;
  onResultClick: (row: PersonSearchHit) => void;
  onResultHoverChange: (id: string | null) => void;
  onInputActiveChange: (active: boolean) => void;
}) {
  const queryNormalized = normalizeSearchText(query);
  const drawerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const element = drawerRef.current;
    if (!element) {
      return undefined;
    }
    const keepScroll = (event: WheelEvent) => event.stopPropagation();
    element.addEventListener("wheel", keepScroll, { passive: false });
    return () => element.removeEventListener("wheel", keepScroll);
  }, [open]);

  if (!open) {
    return (
      <button
        type="button"
        className="family-tree__search-toggle"
        aria-label="Search people"
        title="Search people"
        onClick={onToggleOpen}
      >
        ⌕
      </button>
    );
  }

  return (
    <div className="family-tree__search-drawer" ref={drawerRef}>
      <div className="family-tree__search-drawer-header">
        <p className="family-tree__search-drawer-title">Search people</p>
        <p className="family-tree__search-drawer-count">
          {query.trim()
            ? `${results.length} result${results.length === 1 ? "" : "s"}`
            : ""}
        </p>
        <button
          type="button"
          className="family-tree__search-collapse"
          aria-label="Collapse search"
          title="Collapse search"
          onClick={onToggleOpen}
        >
          «
        </button>
      </div>

      <input
        className="family-tree__search-input"
        type="search"
        value={query}
        placeholder="Name or metadata…"
        onChange={(event) => onQueryChange(event.target.value)}
        onFocus={() => onInputActiveChange(true)}
        onBlur={() => onInputActiveChange(false)}
        onMouseEnter={() => onInputActiveChange(true)}
        onMouseLeave={() => onInputActiveChange(false)}
      />

      {!query.trim() ? (
        <p className="family-tree__search-hint">
          Fuzzy match names and every text field on a person.
        </p>
      ) : null}

      {query.trim() && results.length === 0 ? (
        <p className="family-tree__search-hint">No close matches found.</p>
      ) : null}

      {results.length > 0 ? (
        <ul
          className="family-tree__search-results"
          onMouseLeave={() => onResultHoverChange(null)}
        >
          {results.map((row) => (
            <li key={row.id}>
              <button
                type="button"
                className={`family-tree__search-result${
                  row.perfect ? "" : " is-fuzzy"
                }`}
                title={`${row.name} · matched in ${row.matchedIn}`}
                onClick={() => onResultClick(row)}
                onMouseEnter={() => onResultHoverChange(row.id)}
              >
                <span className="family-tree__search-result-name">
                  {boldQueryTokens(row.name, queryNormalized)}
                </span>
                <span className="family-tree__search-result-tag">
                  {row.matchedIn}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function FamilyTreeSpreadsheet({
  data,
  onUpdateNode,
  onSetField,
  onSelectPerson,
}: {
  data: FamilyTreeData;
  onUpdateNode: (id: string, patch: Partial<PersonNode>) => void;
  onSetField: (id: string, fieldId: string, value: unknown) => void;
  onSelectPerson: (id: string) => void;
}) {
  const fields = spreadsheetSchemaFields(data.schema);
  const people = [...data.nodes].sort(
    (a, b) =>
      (a.generation ?? 0) - (b.generation ?? 0) ||
      a.displayName.localeCompare(b.displayName)
  );

  return (
    <div className="family-tree__sheet-wrap">
      <table className="family-tree__sheet">
        <thead>
          <tr>
            <th className="family-tree__sheet-corner">Field</th>
            {people.map((person) => (
              <th key={person.id}>
                <button
                  type="button"
                  className="family-tree__sheet-person"
                  onClick={() => onSelectPerson(person.id)}
                  title="Open in tree view"
                >
                  {displayNameFromFields(person, data.schema)}
                </button>
                <span className="family-tree__sheet-gen">
                  Gen {person.generation ?? 0}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">Display name</th>
            {people.map((person) => (
              <td key={person.id}>
                <input
                  type="text"
                  value={person.displayName}
                  onChange={(e) =>
                    onUpdateNode(person.id, { displayName: e.target.value })
                  }
                />
              </td>
            ))}
          </tr>
          {fields.map((field) => (
            <tr key={field.id}>
              <th scope="row">{field.label}</th>
              {people.map((person) => (
                <td key={person.id}>
                  <SheetCell
                    field={field}
                    value={person.fields[field.id]}
                    onChange={(value) =>
                      onSetField(person.id, field.id, value)
                    }
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SheetCell({
  field,
  value,
  onChange,
}: {
  field: SchemaField;
  value: unknown;
  onChange: (value: unknown) => void;
}) {
  if (field.type === "longtext") {
    return (
      <textarea
        rows={2}
        value={String(value ?? "")}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }
  if (field.type === "number") {
    return (
      <input
        type="number"
        value={value === undefined || value === null ? "" : String(value)}
        onChange={(e) =>
          onChange(e.target.value === "" ? "" : Number(e.target.value))
        }
      />
    );
  }
  if (field.type === "date") {
    return (
      <input
        type="date"
        value={String(value ?? "")}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }
  if (field.type === "daterange") {
    const range = (value as { start?: string; end?: string }) || {};
    return (
      <div className="family-tree__sheet-range">
        <input
          type="date"
          value={range.start || ""}
          onChange={(e) => onChange({ ...range, start: e.target.value })}
        />
        <input
          type="date"
          value={range.end || ""}
          onChange={(e) => onChange({ ...range, end: e.target.value })}
        />
      </div>
    );
  }
  if (field.type === "stringlist") {
    const list = Array.isArray(value) ? (value as string[]) : [];
    return (
      <div className="family-tree__sheet-chips">
        {list.map((item, i) => (
          <span key={i} className="family-tree__sheet-chip">
            <input
              type="text"
              value={item}
              onChange={(e) => {
                const next = [...list];
                next[i] = e.target.value;
                onChange(next);
              }}
            />
            <button
              type="button"
              onClick={() => onChange(list.filter((_, j) => j !== i))}
              aria-label="Remove"
            >
              ×
            </button>
          </span>
        ))}
        <button
          type="button"
          className="family-tree__sheet-chip-add"
          onClick={() => onChange([...list, ""])}
        >
          +
        </button>
      </div>
    );
  }
  if (field.type === "citylist") {
    const list = Array.isArray(value) ? (value as CityStay[]) : [];
    return (
      <div className="family-tree__sheet-chips">
        {list.map((item, i) => (
          <span key={i} className="family-tree__sheet-chip family-tree__sheet-chip--city">
            <input
              type="text"
              placeholder="City"
              value={item.city}
              onChange={(e) => {
                const next = [...list];
                next[i] = { ...item, city: e.target.value };
                onChange(next);
              }}
            />
            <input
              type="date"
              value={item.start || ""}
              onChange={(e) => {
                const next = [...list];
                next[i] = { ...item, start: e.target.value };
                onChange(next);
              }}
            />
            <input
              type="date"
              value={item.end || ""}
              onChange={(e) => {
                const next = [...list];
                next[i] = { ...item, end: e.target.value };
                onChange(next);
              }}
            />
            <button
              type="button"
              onClick={() => onChange(list.filter((_, j) => j !== i))}
              aria-label="Remove"
            >
              ×
            </button>
          </span>
        ))}
        <button
          type="button"
          className="family-tree__sheet-chip-add"
          onClick={() =>
            onChange([...list, { city: "", start: "", end: "" }])
          }
        >
          +
        </button>
      </div>
    );
  }
  return (
    <input
      type="text"
      value={String(value ?? "")}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

function FieldEditor({
  field,
  value,
  onChange,
}: {
  field: SchemaField;
  value: unknown;
  onChange: (value: unknown) => void;
}) {
  if (field.type === "longtext") {
    return (
      <label className="family-tree__field">
        <span>{field.label}</span>
        <textarea
          rows={4}
          value={String(value ?? "")}
          onChange={(e) => onChange(e.target.value)}
        />
      </label>
    );
  }
  if (field.type === "number") {
    return (
      <label className="family-tree__field">
        <span>{field.label}</span>
        <input
          type="number"
          value={value === undefined || value === null ? "" : String(value)}
          onChange={(e) =>
            onChange(e.target.value === "" ? "" : Number(e.target.value))
          }
        />
      </label>
    );
  }
  if (field.type === "date") {
    return (
      <label className="family-tree__field">
        <span>{field.label}</span>
        <input
          type="date"
          value={String(value ?? "")}
          onChange={(e) => onChange(e.target.value)}
        />
      </label>
    );
  }
  if (field.type === "daterange") {
    const range = (value as { start?: string; end?: string }) || {};
    return (
      <div className="family-tree__field">
        <span>{field.label}</span>
        <div className="family-tree__range">
          <input
            type="date"
            value={range.start || ""}
            onChange={(e) => onChange({ ...range, start: e.target.value })}
            aria-label={`${field.label} start`}
          />
          <em>–</em>
          <input
            type="date"
            value={range.end || ""}
            onChange={(e) => onChange({ ...range, end: e.target.value })}
            aria-label={`${field.label} end`}
          />
        </div>
        <p className="family-tree__hint">Leave end blank if still living.</p>
      </div>
    );
  }
  if (field.type === "stringlist") {
    const list = Array.isArray(value) ? (value as string[]) : [];
    return (
      <div className="family-tree__field">
        <span>{field.label}</span>
        {list.map((item, i) => (
          <div key={i} className="family-tree__list-row">
            <input
              type="text"
              value={item}
              onChange={(e) => {
                const next = [...list];
                next[i] = e.target.value;
                onChange(next);
              }}
            />
            <button
              type="button"
              onClick={() => onChange(list.filter((_, j) => j !== i))}
            >
              ×
            </button>
          </div>
        ))}
        <button type="button" onClick={() => onChange([...list, ""])}>
          + Add
        </button>
      </div>
    );
  }
  if (field.type === "citylist") {
    const list = Array.isArray(value) ? (value as CityStay[]) : [];
    return (
      <div className="family-tree__field">
        <span>{field.label}</span>
        {list.map((item, i) => (
          <div key={i} className="family-tree__city-row">
            <input
              type="text"
              placeholder="City"
              value={item.city}
              onChange={(e) => {
                const next = [...list];
                next[i] = { ...item, city: e.target.value };
                onChange(next);
              }}
            />
            <input
              type="date"
              value={item.start || ""}
              onChange={(e) => {
                const next = [...list];
                next[i] = { ...item, start: e.target.value };
                onChange(next);
              }}
            />
            <input
              type="date"
              value={item.end || ""}
              onChange={(e) => {
                const next = [...list];
                next[i] = { ...item, end: e.target.value };
                onChange(next);
              }}
            />
            <button
              type="button"
              onClick={() => onChange(list.filter((_, j) => j !== i))}
            >
              ×
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={() => onChange([...list, { city: "", start: "", end: "" }])}
        >
          + Add city
        </button>
      </div>
    );
  }
  if (field.type === "photo" || field.type === "video") {
    const mediaId = typeof value === "string" ? value : null;
    return (
      <div className="family-tree__field">
        <span>{field.label}</span>
        <div className="family-tree__field-media">
          <MediaThumb mediaId={mediaId} className="family-tree__field-media-img" />
          <button
            type="button"
            onClick={async () => {
              const file = await pickFile(
                field.type === "video" ? "video/*" : "image/*"
              );
              if (!file) {
                return;
              }
              if (mediaId) {
                void deleteMedia(mediaId);
              }
              const id = await putMedia(file);
              onChange(id);
            }}
          >
            {mediaId ? "Replace" : "Upload"}
          </button>
        </div>
      </div>
    );
  }
  return (
    <label className="family-tree__field">
      <span>{field.label}</span>
      <input
        type="text"
        value={String(value ?? "")}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

function SchemaEditor({
  schema,
  onChange,
  onClose,
}: {
  schema: SchemaField[];
  onChange: (schema: SchemaField[]) => void;
  onClose: () => void;
}) {
  return (
    <div className="family-tree__modal" role="dialog" aria-modal="true">
      <div className="family-tree__modal-card">
        <header>
          <h2>Edit person fields</h2>
          <button type="button" onClick={onClose} aria-label="Close">
            ×
          </button>
        </header>
        <p className="family-tree__hint">
          These fields appear on every person. Use ↑↓ to reorder. Renaming keeps
          existing values; removing a field hides it (data stays on the person
          until overwritten).
        </p>
        <ul className="family-tree__schema-list">
          {schema.map((field, index) => (
            <li key={field.id}>
              <div className="family-tree__schema-reorder">
                <button
                  type="button"
                  aria-label={`Move ${field.label} up`}
                  title="Move up"
                  disabled={index === 0}
                  onClick={() => {
                    if (index === 0) {
                      return;
                    }
                    const next = [...schema];
                    const tmp = next[index - 1];
                    next[index - 1] = next[index];
                    next[index] = tmp;
                    onChange(next);
                  }}
                >
                  ↑
                </button>
                <button
                  type="button"
                  aria-label={`Move ${field.label} down`}
                  title="Move down"
                  disabled={index === schema.length - 1}
                  onClick={() => {
                    if (index >= schema.length - 1) {
                      return;
                    }
                    const next = [...schema];
                    const tmp = next[index + 1];
                    next[index + 1] = next[index];
                    next[index] = tmp;
                    onChange(next);
                  }}
                >
                  ↓
                </button>
              </div>
              <input
                type="text"
                value={field.label}
                onChange={(e) => {
                  const next = [...schema];
                  next[index] = { ...field, label: e.target.value };
                  onChange(next);
                }}
              />
              <select
                value={field.type}
                onChange={(e) => {
                  const next = [...schema];
                  next[index] = {
                    ...field,
                    type: e.target.value as FieldType,
                  };
                  onChange(next);
                }}
              >
                {FIELD_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => onChange(schema.filter((_, i) => i !== index))}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
        <button
          type="button"
          onClick={() =>
            onChange([
              ...schema,
              {
                id: `field_${Date.now().toString(36)}`,
                label: "New field",
                type: "text",
              },
            ])
          }
        >
          + Add field
        </button>
        <footer>
          <button type="button" onClick={onClose}>
            Done
          </button>
        </footer>
      </div>
    </div>
  );
}

export default function FamilyTree(
  _timer: number,
  setPage: pagesetter,
  _mouse: Point,
  _extravars: reactvar[],
  _viewport: Viewport
) {
  return <FamilyTreePage setPage={setPage} />;
}

/** GPU-accelerated 3D family tree — view / path only (no structure edits). */

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  FamilyTreeGlRenderer,
  type TreeGlBox,
  type TreeGlEdge,
} from "../lib/familyTreeGl";
import {
  generationHue,
  graphToSimEdges,
  hueToRgb,
  MONOCHROME_RGB,
  projectNode3d,
  randomizeTreeSimulation3d,
  stepTreeSimulation3d,
  syncTreeSimulation3d,
  TREE3D_NODE_SIZE,
  worldCentroid,
  type TreeColorMode,
  type TreeSimNode3D,
} from "../lib/familyTreePhysics3d";
import type { TreeSimNode } from "../lib/familyTreePhysics";
import {
  TREE_CARD_H,
  buildTreeGraph,
  displayNameFromFields,
  type FamilyTreeData,
  type TreePath,
} from "../lib/familyTreeStore";

type Props = {
  data: FamilyTreeData;
  seed2d: TreeSimNode[];
  selectedId: string | null;
  pathResult: TreePath | null;
  pathError: string | null;
  pathNodeIds: Set<string>;
  pathRelationIds: Set<string>;
  sortByGeneration: boolean;
  generationRowGap: number;
  /** Increment to scatter all free node positions. */
  randomizeNonce: number;
  showLabels: boolean;
  colorMode?: TreeColorMode;
  bloodlineHues?: Map<string, number>;
  searchHitIds?: Set<string>;
  searchTones?: Map<string, "perfect" | "fuzzy">;
  searchActive?: boolean;
  onSelectPerson: (id: string, shiftKey: boolean) => void;
  onClearPath: () => void;
};

export function FamilyTree3DView({
  data,
  seed2d,
  selectedId,
  pathResult,
  pathError,
  pathNodeIds,
  pathRelationIds,
  sortByGeneration,
  generationRowGap,
  randomizeNonce,
  showLabels,
  colorMode = "monochrome",
  bloodlineHues,
  searchHitIds,
  searchTones,
  searchActive = false,
  onSelectPerson,
  onClearPath,
}: Props) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<FamilyTreeGlRenderer | null>(null);
  const simRef = useRef<TreeSimNode3D[]>([]);
  const [frameNodes, setFrameNodes] = useState<TreeSimNode3D[]>([]);
  const [size, setSize] = useState({ width: 640, height: 480 });
  const [glError, setGlError] = useState<string | null>(null);
  const rotRef = useRef({ yaw: 0.55, pitch: -0.28 });
  const scaleRef = useRef(0.85);
  const didFitCameraRef = useRef(false);
  const [viewTick, setViewTick] = useState(0);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    yaw: number;
    pitch: number;
  } | null>(null);
  const sortCenterYRef = useRef<number | null>(null);
  const dataRef = useRef(data);
  const gapRef = useRef(generationRowGap);
  const sortRef = useRef(sortByGeneration);

  useEffect(() => {
    dataRef.current = data;
  }, [data]);
  useEffect(() => {
    gapRef.current = generationRowGap;
  }, [generationRowGap]);
  useEffect(() => {
    sortRef.current = sortByGeneration;
    if (sortByGeneration) {
      const people = simRef.current.filter((n) => n.kind === "person");
      if (people.length) {
        sortCenterYRef.current =
          people.reduce((s, n) => s + n.y + TREE_CARD_H / 2, 0) /
          people.length;
      } else {
        sortCenterYRef.current = 0;
      }
    } else {
      sortCenterYRef.current = null;
    }
  }, [sortByGeneration]);

  const treeGraph = useMemo(() => buildTreeGraph(data), [data]);

  useEffect(() => {
    const now = performance.now();
    simRef.current = syncTreeSimulation3d(
      simRef.current,
      data,
      now,
      seed2d,
      treeGraph
    );
    setFrameNodes(simRef.current.slice());
  }, [data, seed2d, treeGraph]);

  useEffect(() => {
    if (randomizeNonce <= 0) {
      return;
    }
    simRef.current = randomizeTreeSimulation3d(simRef.current);
    if (sortRef.current) {
      const people = simRef.current.filter((n) => n.kind === "person");
      if (people.length) {
        sortCenterYRef.current =
          people.reduce((s, n) => s + n.y + TREE_CARD_H / 2, 0) /
          people.length;
      }
    }
    setFrameNodes(simRef.current.slice());
  }, [randomizeNonce]);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) {
      return;
    }
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) {
        return;
      }
      const { width, height } = entry.contentRect;
      setSize({
        width: Math.max(1, Math.floor(width)),
        height: Math.max(1, Math.floor(height)),
      });
    });
    ro.observe(wrap);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    try {
      rendererRef.current = new FamilyTreeGlRenderer(canvas);
      setGlError(null);
    } catch (err) {
      setGlError(err instanceof Error ? err.message : "WebGL2 unavailable");
      return;
    }
    return () => {
      rendererRef.current?.destroy();
      rendererRef.current = null;
    };
  }, []);

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer) {
      return;
    }
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    renderer.resize(size.width, size.height, dpr);
  }, [size]);

  // Physics + render loop
  useEffect(() => {
    if (glError) {
      return;
    }
    const edges = graphToSimEdges(treeGraph);
    let frame = 0;
    const tick = (now: number) => {
      const centerY = sortCenterYRef.current;
      const generationSort =
        centerY != null && dataRef.current
          ? {
              centerY,
              rowGap: gapRef.current,
              generations: new Map(
                dataRef.current.nodes.map((n) => [n.id, n.generation ?? 0])
              ),
            }
          : null;
      simRef.current = stepTreeSimulation3d(simRef.current, edges, {
        now,
        generationSort,
      });
      setFrameNodes(simRef.current.slice());
      setViewTick((t) => t + 1);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [treeGraph, glError]);

  const origin = useMemo(() => worldCentroid(frameNodes), [frameNodes]);

  /** Fit scale so the cloud sits centered in the viewport once on first layout. */
  useEffect(() => {
    if (didFitCameraRef.current || !frameNodes.length || size.width < 40) {
      return;
    }
    const people = frameNodes.filter((n) => n.kind === "person");
    const list = people.length ? people : frameNodes;
    if (!list.length) {
      return;
    }
    let maxR = 1;
    for (const n of list) {
      const dx = n.x - origin.x;
      const dy = n.y + TREE_CARD_H / 2 - origin.y;
      const dz = n.z - origin.z;
      maxR = Math.max(maxR, Math.hypot(dx, dy, dz));
    }
    const target = Math.min(size.width, size.height) * 0.38;
    scaleRef.current = Math.max(0.2, Math.min(2.4, target / maxR));
    rotRef.current = { yaw: 0.45, pitch: -0.22 };
    didFitCameraRef.current = true;
    setViewTick((t) => t + 1);
  }, [frameNodes, origin, size]);

  useEffect(() => {
    if (!data.nodes.length) {
      didFitCameraRef.current = false;
    }
  }, [data.nodes.length]);

  const projectedPeople = useMemo(() => {
    const yaw = rotRef.current.yaw;
    const pitch = rotRef.current.pitch;
    const scale = scaleRef.current;
    return frameNodes
      .filter((n) => n.kind === "person")
      .map((n) => {
        const person = data.nodes.find((p) => p.id === n.id);
        const label = person
          ? displayNameFromFields(person, data.schema)
          : n.id;
        const p = projectNode3d(
          { x: n.x, y: n.y + TREE_CARD_H / 2, z: n.z },
          {
            yaw,
            pitch,
            scale,
            originX: origin.x,
            originY: origin.y,
            originZ: origin.z,
            width: size.width,
            height: size.height,
          }
        );
        const screenW = TREE3D_NODE_SIZE * scale;
        const searchTone = searchTones?.get(n.id);
        const isSearchHit = Boolean(searchHitIds?.has(n.id));
        return {
          id: n.id,
          label,
          px: p.px,
          py: p.py,
          depth: p.depth,
          screenW,
          fontSize: Math.max(6, Math.min(14, screenW * 0.145)),
          selected: selectedId === n.id,
          onPath: pathNodeIds.has(n.id),
          searchDim: searchActive && !isSearchHit,
          searchTone: isSearchHit ? searchTone : undefined,
        };
      })
      .sort((a, b) => a.depth - b.depth);
  }, [
    frameNodes,
    data,
    origin,
    size,
    selectedId,
    pathNodeIds,
    viewTick,
    searchActive,
    searchHitIds,
    searchTones,
  ]);

  // Drop labels once nodes are too small (or when toggled off).
  const projectedLabels = useMemo(
    () =>
      showLabels
        ? projectedPeople.filter((p) => p.screenW >= 22)
        : [],
    [projectedPeople, showLabels]
  );

  const genRange = useMemo(() => {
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
  }, [data.nodes]);

  // Draw GL each frame when nodes/camera change
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || glError) {
      return;
    }
    const yaw = rotRef.current.yaw;
    const pitch = rotRef.current.pitch;
    const scale = scaleRef.current;
    const byId = new Map(frameNodes.map((n) => [n.id, n]));
    const boxes: TreeGlBox[] = [];
    const glEdges: TreeGlEdge[] = [];

    for (const n of frameNodes) {
      if (n.kind === "person") {
        const onPath = pathNodeIds.has(n.id);
        const selected = selectedId === n.id;
        const isSearchHit = Boolean(searchHitIds?.has(n.id));
        const searchTone = searchTones?.get(n.id);
        const person = data.nodes.find((p) => p.id === n.id);
        let rgb = MONOCHROME_RGB;
        if (colorMode === "generational") {
          rgb = hueToRgb(
            generationHue(
              person?.generation ?? 0,
              genRange.minG,
              genRange.maxG
            )
          );
        } else if (colorMode === "bloodline") {
          rgb = hueToRgb(bloodlineHues?.get(n.id) ?? 0);
        }
        let alpha = 0.96;
        if (searchActive) {
          if (isSearchHit) {
            // Perfect hits: deep coral; fuzzy: lighter pink — File Surgeon tones.
            rgb =
              searchTone === "perfect"
                ? { r: 0.9, g: 0.24, b: 0.24 }
                : { r: 0.99, g: 0.51, b: 0.51 };
            alpha = 1;
          } else {
            alpha = 0.22;
          }
        }
        boxes.push({
          x: n.x,
          y: n.y + TREE_CARD_H / 2,
          z: n.z,
          w: TREE3D_NODE_SIZE,
          h: TREE3D_NODE_SIZE,
          d: TREE3D_NODE_SIZE,
          r: rgb.r,
          g: rgb.g,
          b: rgb.b,
          a: alpha,
          lit: onPath || selected || isSearchHit ? 1 : 0,
        });
      } else {
        // Small hub beads
        const isRel = n.kind === "relationship";
        boxes.push({
          x: n.x,
          y: n.y,
          z: n.z,
          w: 14,
          h: 14,
          d: 14,
          r: isRel ? 0.77 : 0.85,
          g: isRel ? 0.36 : 0.65,
          b: isRel ? 0.4 : 0.28,
          a: searchActive ? 0.28 : 0.85,
          lit: 0,
        });
      }
    }

    for (const e of treeGraph.edges) {
      const a = byId.get(e.fromId);
      const b = byId.get(e.toId);
      if (!a || !b) {
        continue;
      }
      const ap =
        a.kind === "person"
          ? { x: a.x, y: a.y + TREE_CARD_H / 2, z: a.z }
          : { x: a.x, y: a.y, z: a.z };
      const bp =
        b.kind === "person"
          ? { x: b.x, y: b.y + TREE_CARD_H / 2, z: b.z }
          : { x: b.x, y: b.y, z: b.z };
      const onPath =
        Boolean(e.relationId) && pathRelationIds.has(e.relationId!);
      const isSpouse = e.kind === "spouse";
      glEdges.push({
        ax: ap.x,
        ay: ap.y,
        az: ap.z,
        bx: bp.x,
        by: bp.y,
        bz: bp.z,
        r: onPath ? 1 : isSpouse ? 0.77 : 0.89,
        g: onPath ? 0.86 : isSpouse ? 0.36 : 0.77,
        b: onPath ? 0.38 : isSpouse ? 0.41 : 0.28,
        a: onPath ? 1 : searchActive ? 0.22 : 0.72,
        thickness: onPath ? 3 : 1.5,
      });
    }

    renderer.render(boxes, glEdges, {
      width: size.width,
      height: size.height,
      yaw,
      pitch,
      scale,
      originX: origin.x,
      originY: origin.y,
      originZ: origin.z,
    });
  }, [
    frameNodes,
    treeGraph,
    size,
    origin,
    selectedId,
    pathNodeIds,
    pathRelationIds,
    glError,
    projectedLabels,
    genRange,
    data.nodes,
    searchActive,
    searchHitIds,
    searchTones,
    colorMode,
    bloodlineHues,
  ]);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) {
      return;
    }
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const next = scaleRef.current * (event.deltaY > 0 ? 0.92 : 1.08);
      scaleRef.current = Math.max(0.15, Math.min(3.5, next));
      setViewTick((t) => t + 1);
    };
    wrap.addEventListener("wheel", onWheel, { passive: false });
    return () => wrap.removeEventListener("wheel", onWheel);
  }, []);

  const onPointerDown = (event: React.PointerEvent) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      yaw: rotRef.current.yaw,
      pitch: rotRef.current.pitch,
    };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) {
      return;
    }
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (Math.hypot(dx, dy) > 4) {
      rotRef.current.yaw = drag.yaw - dx * 0.008;
      rotRef.current.pitch = Math.max(
        -1.05,
        Math.min(1.05, drag.pitch + dy * 0.008)
      );
      setViewTick((t) => t + 1);
    }
  };

  const onPointerUp = (event: React.PointerEvent) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) {
      return;
    }
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (Math.hypot(dx, dy) > 6) {
      return;
    }
    // Click pick — nearest projected person within hit radius
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect) {
      return;
    }
    const mx = event.clientX - rect.left;
    const my = event.clientY - rect.top;
    const hitR = Math.max(14, Math.min(40, TREE3D_NODE_SIZE * scaleRef.current * 0.55));
    let best: { id: string; dist: number } | null = null;
    for (const person of projectedPeople) {
      const dist = Math.hypot(person.px - mx, person.py - my);
      if (dist < hitR && (!best || dist < best.dist)) {
        best = { id: person.id, dist };
      }
    }
    if (best) {
      onSelectPerson(best.id, event.shiftKey);
    }
  };

  return (
    <div className="family-tree__stage3d" ref={wrapRef}>
      {glError ? (
        <p className="family-tree__gl-error">{glError}</p>
      ) : (
        <>
          <canvas
            ref={canvasRef}
            className="family-tree__gl-canvas"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={() => {
              dragRef.current = null;
            }}
            onContextMenu={(e) => e.preventDefault()}
          />
          <div className="family-tree__gl-labels" aria-hidden>
            {projectedLabels.map((label) => (
              <span
                key={label.id}
                className={`family-tree__gl-label${
                  label.selected ? " is-selected" : ""
                }${label.onPath ? " is-path" : ""}${
                  label.searchDim ? " is-search-dim" : ""
                }${
                  label.searchTone === "perfect"
                    ? " is-search-perfect"
                    : label.searchTone === "fuzzy"
                      ? " is-search-fuzzy"
                      : ""
                }`}
                style={{
                  left: label.px,
                  top: label.py,
                  width: label.screenW,
                  fontSize: label.fontSize,
                  zIndex: Math.round(1000 - label.depth),
                  opacity: label.searchDim ? 0.28 : undefined,
                }}
              >
                {label.label}
              </span>
            ))}
          </div>
        </>
      )}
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
          <button type="button" onClick={onClearPath}>
            Clear path
          </button>
        </div>
      ) : null}
    </div>
  );
}

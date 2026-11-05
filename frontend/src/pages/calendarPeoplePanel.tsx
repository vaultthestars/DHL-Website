import React, { useEffect, useMemo, useRef, useState } from "react";
import type { IcalOccurrence, IcalParseResult } from "../lib/icalParse";
import {
  buildPeopleMeetingGraph,
  emailFromPersonNodeId,
  layoutGraphAnchors,
  meetingNodeId,
  personNodeId,
  stepGraphPhysics,
  syncSimNodes,
  uidFromMeetingNodeId,
  type SimNode2D,
} from "../lib/calendarPeopleGraph";

export type PeopleHoverSelection = {
  /** Meeting UIDs to highlight in mosaic/volume. */
  meetingUids: string[];
  /** Graph node ids lit in the people panel. */
  nodeIds: string[];
};

type Props = {
  parsed: IcalParseResult | null;
  highlightEvent: IcalOccurrence | null;
  width: number;
  onHoverSelection?: (sel: PeopleHoverSelection | null) => void;
};

export function CalendarPeoplePanel({
  parsed,
  highlightEvent,
  width,
  onHoverSelection,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const simRef = useRef<SimNode2D[]>([]);
  const viewRef = useRef({ zoom: 1, panX: 0, panY: 0 });
  const settledRef = useRef(false);
  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    lastX: number;
    lastY: number;
  }>({ active: false, moved: false, lastX: 0, lastY: 0 });
  const hoverNodeIdRef = useRef<string | null>(null);
  const onHoverSelectionRef = useRef(onHoverSelection);
  onHoverSelectionRef.current = onHoverSelection;
  const [physics, setPhysics] = useState(true);
  const [frame, setFrame] = useState(0);
  const [zoomLabel, setZoomLabel] = useState(1);
  const [localHoverIds, setLocalHoverIds] = useState<Set<string>>(() => new Set());

  const graph = useMemo(() => {
    if (!parsed) {
      return null;
    }
    return buildPeopleMeetingGraph(parsed.peopleByUid, parsed.summaryByUid, {
      ownerEmail: parsed.ownerEmail,
      maxMeetingSize: 28,
      maxMeetings: 220,
      minPeople: 1,
    });
  }, [parsed]);

  const calendarHighlightIds = useMemo(() => {
    const set = new Set<string>();
    if (!highlightEvent || !parsed) {
      return set;
    }
    set.add(meetingNodeId(highlightEvent.uid));
    const people = parsed.peopleByUid[highlightEvent.uid] || [];
    const owner = (parsed.ownerEmail || "").toLowerCase();
    for (const p of people) {
      if (p.id !== owner) {
        set.add(personNodeId(p.id));
      }
    }
    return set;
  }, [highlightEvent, parsed]);

  const highlightIds = useMemo(() => {
    if (localHoverIds.size) {
      return localHoverIds;
    }
    return calendarHighlightIds;
  }, [calendarHighlightIds, localHoverIds]);

  const wakePhysics = () => {
    settledRef.current = false;
  };

  const clearHoverSelection = () => {
    hoverNodeIdRef.current = null;
    setLocalHoverIds(new Set());
    onHoverSelectionRef.current?.(null);
  };

  const selectionForNode = (node: SimNode2D): PeopleHoverSelection | null => {
    if (!graph) {
      return null;
    }
    const nodeIds = new Set<string>([node.id]);
    const meetingUids: string[] = [];
    if (node.kind === "meeting") {
      const uid = uidFromMeetingNodeId(node.id);
      if (uid) {
        meetingUids.push(uid);
      }
      for (const edge of graph.edges) {
        if (edge.fromId === node.id) {
          nodeIds.add(edge.toId);
        } else if (edge.toId === node.id) {
          nodeIds.add(edge.fromId);
        }
      }
    } else {
      const email = emailFromPersonNodeId(node.id);
      const mids = email ? graph.meetingsByPerson[email] || [] : [];
      for (const mid of mids) {
        nodeIds.add(mid);
        const uid = uidFromMeetingNodeId(mid);
        if (uid) {
          meetingUids.push(uid);
        }
      }
    }
    return { meetingUids, nodeIds: Array.from(nodeIds) };
  };

  // Rebuild anchors only when the graph changes — not on every divider drag.
  useEffect(() => {
    if (!graph || !wrapRef.current) {
      simRef.current = [];
      return;
    }
    const w = Math.max(wrapRef.current.clientWidth, 120);
    const h = Math.max(wrapRef.current.clientHeight, 120);
    const anchors = layoutGraphAnchors(graph.nodes, w, h);
    simRef.current = syncSimNodes(simRef.current, graph.nodes, anchors);
    viewRef.current = { zoom: 1, panX: 0, panY: 0 };
    wakePhysics();
    clearHoverSelection();
    setZoomLabel(1);
    setFrame((n) => n + 1);
  }, [graph]);

  // Redraw when panel size changes (divider drag or window resize).
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || typeof ResizeObserver === "undefined") {
      return;
    }
    const ro = new ResizeObserver(() => setFrame((n) => n + 1));
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [graph, width]);

  const highlightIdsRef = useRef(highlightIds);
  highlightIdsRef.current = highlightIds;

  useEffect(() => {
    if (!graph) {
      return;
    }
    wakePhysics();
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.033, (now - last) / 1000);
      last = now;
      const wrap = wrapRef.current;
      if (wrap && simRef.current.length && !settledRef.current) {
        const result = stepGraphPhysics(simRef.current, graph.edges, {
          dt,
          physicsEnabled: physics,
          width: wrap.clientWidth,
          height: wrap.clientHeight,
          clampToView: false,
          highlightIds: highlightIdsRef.current,
        });
        simRef.current = result.nodes;
        if (result.settled) {
          settledRef.current = true;
        }
        setFrame((n) => n + 1);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [graph, physics]);

  // Redraw highlights without waking physics
  useEffect(() => {
    setFrame((n) => n + 1);
  }, [highlightIds]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap || !graph) {
      return;
    }
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(wrap.clientWidth, 1);
    const h = Math.max(wrap.clientHeight, 1);
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#0c0c0c";
    ctx.fillRect(0, 0, w, h);

    const { zoom, panX, panY } = viewRef.current;
    ctx.save();
    ctx.translate(w / 2 + panX, h / 2 + panY);
    ctx.scale(zoom, zoom);
    ctx.translate(-w / 2, -h / 2);

    const nodes = simRef.current;
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const hasHighlight = highlightIds.size > 0;

    for (const edge of graph.edges) {
      const a = byId.get(edge.fromId);
      const b = byId.get(edge.toId);
      if (!a || !b) {
        continue;
      }
      const lit =
        hasHighlight && highlightIds.has(a.id) && highlightIds.has(b.id);
      const dim =
        hasHighlight && !highlightIds.has(a.id) && !highlightIds.has(b.id);
      ctx.strokeStyle = lit
        ? "rgba(154,208,255,0.85)"
        : dim
          ? "rgba(80,80,80,0.15)"
          : "rgba(120,120,120,0.28)";
      ctx.lineWidth = (lit ? 1.4 : 0.7) / zoom;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    for (const node of nodes) {
      const lit = !hasHighlight || highlightIds.has(node.id);
      const dim = hasHighlight && !highlightIds.has(node.id);
      ctx.globalAlpha = dim ? 0.18 : 1;
      if (node.kind === "meeting") {
        ctx.fillStyle = lit ? "#3a5a78" : "#2a2a2a";
        ctx.strokeStyle = lit ? "#9ad0ff" : "#444";
        ctx.lineWidth = 1 / zoom;
        ctx.beginPath();
        ctx.rect(node.x - node.r, node.y - node.r, node.r * 2, node.r * 2);
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.fillStyle = lit ? "#c8a45a" : "#444";
        ctx.beginPath();
        ctx.arc(node.x, node.y, node.r, 0, Math.PI * 2);
        ctx.fill();
      }
      if (lit && (node.r * zoom >= 5 || highlightIds.has(node.id))) {
        ctx.fillStyle = "#ddd";
        ctx.font = `${500} ${Math.max(8, 9 / zoom)}px Helvetica, Arial, sans-serif`;
        const label =
          node.label.length > 18 ? `${node.label.slice(0, 16)}…` : node.label;
        ctx.fillText(label, node.x + node.r + 3, node.y + 3);
      }
      ctx.globalAlpha = 1;
    }
    ctx.restore();
  }, [frame, graph, highlightIds]);

  const applyZoom = (deltaY: number, clientX?: number, clientY?: number) => {
    const wrap = wrapRef.current;
    const prev = viewRef.current.zoom;
    const next = Math.max(0.25, Math.min(5, prev * (deltaY < 0 ? 1.1 : 0.9)));
    if (wrap && clientX != null && clientY != null) {
      const rect = wrap.getBoundingClientRect();
      const cx = clientX - rect.left - wrap.clientWidth / 2;
      const cy = clientY - rect.top - wrap.clientHeight / 2;
      const ratio = next / prev;
      viewRef.current.panX = cx - (cx - viewRef.current.panX) * ratio;
      viewRef.current.panY = cy - (cy - viewRef.current.panY) * ratio;
    }
    viewRef.current.zoom = next;
    setZoomLabel(next);
    setFrame((n) => n + 1);
  };

  const clientToWorld = (clientX: number, clientY: number) => {
    const wrap = wrapRef.current;
    if (!wrap) {
      return null;
    }
    const rect = wrap.getBoundingClientRect();
    const w = wrap.clientWidth;
    const h = wrap.clientHeight;
    const { zoom, panX, panY } = viewRef.current;
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    // Inverse of: translate(w/2+pan), scale(zoom), translate(-w/2)
    const x = (sx - (w / 2 + panX)) / zoom + w / 2;
    const y = (sy - (h / 2 + panY)) / zoom + h / 2;
    return { x, y };
  };

  const hitTestNode = (clientX: number, clientY: number): SimNode2D | null => {
    const world = clientToWorld(clientX, clientY);
    if (!world) {
      return null;
    }
    const zoom = viewRef.current.zoom;
    let best: SimNode2D | null = null;
    let bestDist = Infinity;
    for (const node of simRef.current) {
      const dx = world.x - node.x;
      const dy = world.y - node.y;
      const hitR = node.r + 4 / zoom;
      const d = dx * dx + dy * dy;
      if (d <= hitR * hitR && d < bestDist) {
        bestDist = d;
        best = node;
      }
    }
    return best;
  };

  // Native wheel listener (passive:false) — React onWheel can't reliably preventDefault.
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) {
      return;
    }
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      applyZoom(e.deltaY, e.clientX, e.clientY);
    };
    wrap.addEventListener("wheel", onWheel, { passive: false });
    return () => wrap.removeEventListener("wheel", onWheel);
  }, [graph]);

  const onPointerDown = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      moved: false,
      lastX: e.clientX,
      lastY: e.clientY,
    };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (dragRef.current.active) {
      const dx = e.clientX - dragRef.current.lastX;
      const dy = e.clientY - dragRef.current.lastY;
      if (Math.abs(dx) + Math.abs(dy) > 2) {
        dragRef.current.moved = true;
      }
      dragRef.current.lastX = e.clientX;
      dragRef.current.lastY = e.clientY;
      viewRef.current.panX += dx;
      viewRef.current.panY += dy;
      setFrame((n) => n + 1);
      return;
    }
    const hit = hitTestNode(e.clientX, e.clientY);
    const nextId = hit?.id || null;
    if (nextId === hoverNodeIdRef.current) {
      return;
    }
    hoverNodeIdRef.current = nextId;
    if (!hit) {
      setLocalHoverIds(new Set());
      onHoverSelectionRef.current?.(null);
      return;
    }
    const sel = selectionForNode(hit);
    setLocalHoverIds(new Set(sel?.nodeIds || []));
    onHoverSelectionRef.current?.(sel);
  };
  const onPointerUp = (e: React.PointerEvent) => {
    dragRef.current.active = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };
  const onPointerLeave = () => {
    if (dragRef.current.active) {
      return;
    }
    clearHoverSelection();
  };

  if (!parsed) {
    return (
      <aside className="calendar-brick__people">
        <div className="calendar-brick__people-empty">Load a calendar to see people.</div>
      </aside>
    );
  }

  return (
    <aside className="calendar-brick__people">
      <div className="calendar-brick__people-head">
        <h2>People · meetings</h2>
        <label className="calendar-brick__physics-toggle">
          <input
            type="checkbox"
            checked={physics}
            onChange={(e) => {
              wakePhysics();
              setPhysics(e.target.checked);
            }}
          />
          <span>Physics</span>
        </label>
      </div>
      <p className="calendar-brick__people-caption">
        Scroll to zoom · drag to pan · hover a person/meeting to light calendar
        events.
      </p>
      <div
        className="calendar-brick__people-stage"
        ref={wrapRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={onPointerLeave}
        onWheel={(e) => {
          e.preventDefault();
          applyZoom(e.deltaY, e.clientX, e.clientY);
        }}
      >
        {graph && graph.nodes.length ? (
          <canvas ref={canvasRef} className="calendar-brick__people-canvas" />
        ) : (
          <div className="calendar-brick__people-empty">No shared meetings found.</div>
        )}
      </div>
      {graph ? (
        <p className="calendar-brick__people-meta">
          {graph.nodes.filter((n) => n.kind === "person").length} people ·{" "}
          {graph.nodes.filter((n) => n.kind === "meeting").length} meetings ·{" "}
          {zoomLabel.toFixed(2)}×
        </p>
      ) : null}
    </aside>
  );
}

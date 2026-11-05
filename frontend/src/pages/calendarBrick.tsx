import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import JSZip from "jszip";
import { pagesetter, reactvar } from "../App";
import { PageHeader } from "../components/PageHeader";
import { Viewport } from "../hooks/useWindowSize";
import {
  colorForSummary,
  dayKeyInZone,
  parseIcsToOccurrences,
  type IcalOccurrence,
  type IcalParseResult,
} from "../lib/icalParse";
import {
  addDayKey,
  ALL_DAY_FRAC,
  DAY_VIEW_GUIDE_OFFSETS,
  DAY_VIEW_SPAN_MIN,
  packTimedSpans,
  pad2,
  timedViewSpanForColumn,
  yInDayColumn,
} from "../lib/calendarDayView";
import {
  buildLodTree,
  findDayNode,
  layoutLodTree,
  type CalendarLodTree,
  type DayNode,
} from "../lib/calendarLodTree";
import {
  CalendarVolumeGl,
  colorForSummaryRgb,
  pushEventBox,
  pushWireRect,
  type VolumeQuad,
} from "../lib/calendarVolumeGl";
import {
  CalendarMosaicGl,
  densityRgb,
  type MosaicQuad,
} from "../lib/calendarMosaicGl";
import {
  CalendarPeoplePanel,
  type PeopleHoverSelection,
} from "./calendarPeoplePanel";
import "./subpages.css";

/** Fixed day cell size in volume mode (day-size slider is mosaic-only). */
const VOL_DAY_W = 14;
const VOL_DAY_H = 48;
/** Event extrusion toward next slice (slice-index units). */
const EVENT_EXTRUDE = 0.88;

type Point = { x: number; y: number };
type ViewMode = "flat" | "volume";
type SliceBy = "year" | "month" | "day";

const IDB_NAME = "dhl-calendar-brick";
const IDB_STORE = "ics";
const IDB_KEY = "latest";
/** Day column height as a multiple of day width (7:00–02:30 strip). */
const DAY_ASPECT = 2.8;
/** Max bitmap edge for any canvas allocation. */
const MAX_CANVAS_EDGE = 8192;

type StoredIcs = {
  fileName: string;
  text: string;
  savedAt: number;
};

type DayBucket = {
  dayKey: string;
  year: number;
  month: number;
  day: number;
  events: IcalOccurrence[];
};

type DayRect = { x: number; y: number; w: number; h: number; dayKey: string };

type HitRegion = {
  x: number;
  y: number;
  w: number;
  h: number;
  event: IcalOccurrence;
};

type ScrollAnchor = {
  dayKey: string;
  offsetX: number;
  offsetY: number;
};

type VolumeSlice = {
  key: string;
  label: string;
  /** Days belonging to this slice, keyed for lookup. */
  dayKeys: string[];
};

function openIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB open failed"));
  });
}

async function idbGet(): Promise<StoredIcs | null> {
  try {
    const db = await openIdb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => resolve((req.result as StoredIcs) || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function idbSet(value: StoredIcs): Promise<void> {
  try {
    const db = await openIdb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(value, IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    /* ignore persistence errors */
  }
}

async function readIcsFromFile(file: File): Promise<{ text: string; fileName: string }> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".zip")) {
    const zip = await JSZip.loadAsync(await file.arrayBuffer());
    const entries = Object.values(zip.files).filter(
      (f) => !f.dir && /\.(ics|ical)$/i.test(f.name)
    );
    if (!entries.length) {
      throw new Error("No .ics file found inside the zip.");
    }
    // Google Calendar zips include every subscribed calendar — merge all of them.
    // (Previously we only took the first entry, which was often a tiny side calendar.)
    const parts = await Promise.all(
      entries.map(async (entry) => ({
        name: entry.name.split("/").pop() || entry.name,
        text: await entry.async("string"),
        size: 0,
      }))
    );
    for (const part of parts) {
      part.size = part.text.length;
    }
    parts.sort((a, b) => b.size - a.size);
    const primary = parts[0];
    if (parts.length === 1) {
      return { text: primary.text, fileName: primary.name };
    }
    const merged = mergeIcsDocuments(parts.map((p) => p.text));
    return {
      text: merged,
      fileName: `${primary.name} +${parts.length - 1} more`,
    };
  }
  const text = await file.text();
  return { text, fileName: file.name };
}

/** Concatenate VEVENT blocks from multiple ICS docs into one calendar. */
function mergeIcsDocuments(docs: string[]): string {
  const vevents: string[] = [];
  let header = "";
  let timezoneBlocks = "";
  let footer = "END:VCALENDAR\r\n";
  const seenTz = new Set<string>();
  for (const doc of docs) {
    const norm = doc.replace(/\r\n/g, "\n").replace(/\n/g, "\r\n");
    if (!header) {
      const start = norm.indexOf("BEGIN:VCALENDAR");
      const firstEvent = norm.search(/BEGIN:VEVENT/);
      const firstTz = norm.search(/BEGIN:VTIMEZONE/);
      let headerEnd = norm.length;
      if (firstTz >= 0) {
        headerEnd = Math.min(headerEnd, firstTz);
      }
      if (firstEvent >= 0) {
        headerEnd = Math.min(headerEnd, firstEvent);
      }
      header =
        start >= 0
          ? norm.slice(start, headerEnd)
          : "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n";
      if (!/CALSCALE:/i.test(header)) {
        header += "CALSCALE:GREGORIAN\r\n";
      }
    }
    const tzRe = /BEGIN:VTIMEZONE[\s\S]*?END:VTIMEZONE\r?\n?/gi;
    let tzMatch: RegExpExecArray | null;
    while ((tzMatch = tzRe.exec(norm)) !== null) {
      const block = tzMatch[0].endsWith("\n") ? tzMatch[0] : `${tzMatch[0]}\r\n`;
      const key = block.replace(/\s+/g, " ").slice(0, 120);
      if (!seenTz.has(key)) {
        seenTz.add(key);
        timezoneBlocks += block.endsWith("\r\n") ? block : `${block}\r\n`;
      }
    }
    const evRe = /BEGIN:VEVENT[\s\S]*?END:VEVENT\r?\n?/gi;
    let evMatch: RegExpExecArray | null;
    while ((evMatch = evRe.exec(norm)) !== null) {
      const block = evMatch[0];
      vevents.push(block.endsWith("\n") ? block : `${block}\r\n`);
    }
  }
  return `${header}${timezoneBlocks}${vevents.join("")}${footer}`;
}

function formatWhen(event: IcalOccurrence, timeZone: string): string {
  if (event.allDay) {
    return `${event.dayKey} · all day`;
  }
  const opts: Intl.DateTimeFormatOptions = {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  };
  const start = new Intl.DateTimeFormat(undefined, opts).format(new Date(event.startMs));
  const end = new Intl.DateTimeFormat(undefined, {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(event.endMs));
  return `${start} – ${end}`;
}

function buildDayBuckets(occurrences: IcalOccurrence[]): DayBucket[] {
  const map = new Map<string, IcalOccurrence[]>();
  for (const occ of occurrences) {
    const list = map.get(occ.dayKey);
    if (list) {
      list.push(occ);
    } else {
      map.set(occ.dayKey, [occ]);
    }
  }
  const buckets: DayBucket[] = [];
  Array.from(map.entries()).forEach(([dayKey, events]) => {
    const [y, m, d] = dayKey.split("-").map(Number);
    events.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
    buckets.push({ dayKey, year: y, month: m, day: d, events });
  });
  buckets.sort((a, b) => (a.dayKey < b.dayKey ? -1 : 1));
  return buckets;
}

function todayKey(timeZone: string): string {
  return dayKeyInZone(Date.now(), timeZone);
}

function monthNamesShort(): string[] {
  return ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
}

function eventsForDayColumn(
  dayKey: string,
  bucketMap: Map<string, DayBucket>
): IcalOccurrence[] {
  const todayBucket = bucketMap.get(dayKey);
  const nextBucket = bucketMap.get(addDayKey(dayKey, 1));
  const out: IcalOccurrence[] = [];
  if (todayBucket) {
    out.push(...todayBucket.events);
  }
  if (nextBucket) {
    // Early-morning events on the next calendar day belong in this strip's overnight tail.
    for (const ev of nextBucket.events) {
      if (!ev.allDay) {
        out.push(ev);
      }
    }
  }
  return out;
}

type HitSpace = { ox: number; oy: number; scale: number };

function pushHit(
  hits: HitRegion[],
  x: number,
  y: number,
  w: number,
  h: number,
  event: IcalOccurrence,
  space?: HitSpace
) {
  if (space) {
    hits.push({
      x: space.ox + x * space.scale,
      y: space.oy + y * space.scale,
      w: w * space.scale,
      h: h * space.scale,
      event,
    });
  } else {
    hits.push({ x, y, w, h, event });
  }
}

function drawDayColumn(
  ctx: CanvasRenderingContext2D,
  columnEvents: IcalOccurrence[],
  x: number,
  y: number,
  dayW: number,
  dayH: number,
  timeZone: string,
  dayKey: string,
  isToday: boolean,
  hits: HitRegion[],
  collectHits: boolean,
  hitSpace?: HitSpace,
  /** Volume mode: wireframe day plates; only events are filled. */
  ghostStructure = false
) {
  const allDayH = Math.max(2, dayH * ALL_DAY_FRAC);
  const timedH = dayH - allDayH;
  const prevAlpha = ctx.globalAlpha;
  const hasEvents = columnEvents.length > 0;

  if (ghostStructure) {
    ctx.globalAlpha = prevAlpha;
    ctx.strokeStyle = isToday ? "rgba(154,208,255,0.85)" : "rgba(255,255,255,0.14)";
    ctx.lineWidth = isToday ? 1.1 : 0.7;
    ctx.strokeRect(x + 0.5, y + 0.5, dayW - 1, dayH - 1);
    if (dayW >= 12) {
      ctx.strokeStyle = "rgba(255,255,255,0.06)";
      ctx.lineWidth = 0.6;
      for (const off of DAY_VIEW_GUIDE_OFFSETS) {
        const gy = y + allDayH + (off / DAY_VIEW_SPAN_MIN) * timedH;
        ctx.beginPath();
        ctx.moveTo(x + 1, gy);
        ctx.lineTo(x + dayW - 1, gy);
        ctx.stroke();
      }
    }
  } else {
    ctx.fillStyle = hasEvents ? "#141414" : "#0f0f0f";
    ctx.fillRect(x + 0.5, y + 0.5, dayW - 1, dayH - 1);
    if (isToday) {
      ctx.strokeStyle = "#9ad0ff";
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.75, y + 0.75, dayW - 1.5, dayH - 1.5);
    }
    if (dayW >= 14) {
      ctx.strokeStyle = "rgba(255,255,255,0.04)";
      ctx.lineWidth = 1;
      for (const off of DAY_VIEW_GUIDE_OFFSETS) {
        const gy = y + allDayH + (off / DAY_VIEW_SPAN_MIN) * timedH;
        ctx.beginPath();
        ctx.moveTo(x + 1, gy);
        ctx.lineTo(x + dayW - 1, gy);
        ctx.stroke();
      }
    }
  }

  if (!hasEvents) {
    ctx.globalAlpha = prevAlpha;
    return;
  }

  const allDay = columnEvents.filter((e) => e.allDay && e.dayKey === dayKey);
  const timed = columnEvents.filter((e) => !e.allDay);

  allDay.forEach((event, i) => {
    const n = allDay.length;
    const ew = (dayW - 2) / n;
    const ex = x + 1 + i * ew;
    const ey = y + 1;
    const eh = Math.max(1, allDayH - 2);
    ctx.globalAlpha = ghostStructure ? 0.95 : 0.92;
    ctx.fillStyle = colorForSummary(event.summary);
    ctx.fillRect(ex, ey, Math.max(1, ew - 0.4), eh);
    if (collectHits) {
      pushHit(hits, ex, ey, Math.max(1, ew - 0.4), eh, event, hitSpace);
    }
  });

  const timedItems = [];
  for (const event of timed) {
    const span = timedViewSpanForColumn(
      event.startMs,
      event.endMs,
      dayKey,
      timeZone,
      dayKeyInZone
    );
    if (span) {
      timedItems.push({ data: event, startT: span.startT, endT: span.endT });
    }
  }
  const packed = packTimedSpans(timedItems);
  const innerW = Math.max(1, dayW - 2.5);
  for (const item of packed) {
    const layout = yInDayColumn(item.startT, item.endT, y, dayH);
    const colW = innerW / item.cols;
    const ex = x + 1.25 + item.col * colW;
    const ew = Math.max(1, colW - 0.45);
    ctx.globalAlpha = ghostStructure ? 0.95 : 0.88;
    ctx.fillStyle = colorForSummary(item.data.summary);
    ctx.fillRect(ex, layout.y, ew, layout.h);
    if (collectHits) {
      pushHit(hits, ex, layout.y, ew, layout.h, item.data, hitSpace);
    }
  }

  ctx.globalAlpha = prevAlpha;
}

function buildVolumeSlices(
  years: number[],
  buckets: DayBucket[],
  sliceBy: SliceBy
): VolumeSlice[] {
  if (sliceBy === "year") {
    return years.map((year) => ({
      key: String(year),
      label: String(year),
      dayKeys: buckets.filter((b) => b.year === year).map((b) => b.dayKey),
    }));
  }
  if (sliceBy === "month") {
    const keys: VolumeSlice[] = [];
    for (const year of years) {
      for (let month = 1; month <= 12; month += 1) {
        const prefix = `${year}-${pad2(month)}`;
        const dayKeys = buckets
          .filter((b) => b.year === year && b.month === month)
          .map((b) => b.dayKey);
        if (!dayKeys.length) {
          // Still include empty months between first and last year for a solid volume
          const first = buckets[0];
          const last = buckets[buckets.length - 1];
          if (
            !first ||
            !last ||
            prefix < first.dayKey.slice(0, 7) ||
            prefix > last.dayKey.slice(0, 7)
          ) {
            continue;
          }
        }
        keys.push({
          key: prefix,
          label: `${monthNamesShort()[month - 1]} ${year}`,
          dayKeys:
            dayKeys.length > 0
              ? dayKeys
              : // placeholder empty month still draws a plate
                Array.from(
                  { length: new Date(Date.UTC(year, month, 0)).getUTCDate() },
                  (_, i) => `${prefix}-${pad2(i + 1)}`
                ),
        });
      }
    }
    return keys;
  }
  // day
  if (!years.length) {
    return [];
  }
  const first = buckets[0]?.dayKey;
  const last = buckets[buckets.length - 1]?.dayKey;
  if (!first || !last) {
    return [];
  }
  const [fy, fm, fd] = first.split("-").map(Number);
  const [ly, lm, ld] = last.split("-").map(Number);
  const cursor = new Date(Date.UTC(fy, fm - 1, fd));
  const end = new Date(Date.UTC(ly, lm - 1, ld));
  const out: VolumeSlice[] = [];
  while (cursor.getTime() <= end.getTime()) {
    const key = `${cursor.getUTCFullYear()}-${pad2(cursor.getUTCMonth() + 1)}-${pad2(cursor.getUTCDate())}`;
    out.push({ key, label: key, dayKeys: [key] });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

const CalendarBrickPage = ({ setPage }: { setPage: pagesetter }) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const glCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const mosaicCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const mosaicLabelCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const labelCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const volumeGlRef = useRef<CalendarVolumeGl | null>(null);
  const mosaicGlRef = useRef<CalendarMosaicGl | null>(null);
  const mosaicEventsRef = useRef<IcalOccurrence[]>([]);
  const mosaicScrollRef = useRef({ x: 0, y: 0, cssW: 1, cssH: 1 });
  const volumeEventsRef = useRef<IcalOccurrence[]>([]);
  const peopleHoverUidsRef = useRef<Set<string> | null>(null);
  const volumeLabelsRef = useRef<Array<{ slice: number; label: string; x: number; y: number }>>(
    []
  );
  const volumeGeomFocusRef = useRef(0);
  const volumeRebuildTimerRef = useRef(0);
  const volumeCamRef = useRef({
    focusIndex: 0,
    depthStep: 22,
    scale: 1,
    baseScale: 1,
    zoom: 1,
    cssW: 1,
    cssH: 1,
  });
  const depthLabelRef = useRef<HTMLElement | null>(null);
  const focusLabelRef = useRef<HTMLElement | null>(null);
  const labelCanvasSizeRef = useRef({ w: 0, h: 0, dpr: 1 });
  const lodTreeRef = useRef<CalendarLodTree | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const layoutRef = useRef<HTMLDivElement | null>(null);
  const dividerDragRef = useRef<{ active: boolean; startX: number; startW: number }>({
    active: false,
    startX: 0,
    startW: 280,
  });
  const hitsRef = useRef<HitRegion[]>([]);
  const dayRectsRef = useRef<DayRect[]>([]);
  const scrollAnchorRef = useRef<ScrollAnchor | null>(null);
  const pendingJumpTodayRef = useRef(false);
  const preserveScrollRef = useRef(false);
  const [dragging, setDragging] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [parsed, setParsed] = useState<IcalParseResult | null>(null);
  const [hover, setHover] = useState<{
    event: IcalOccurrence;
    x: number;
    y: number;
  } | null>(null);
  const [dayPx, setDayPx] = useState(20);
  const [viewMode, setViewMode] = useState<ViewMode>("flat");
  const [sliceBy, setSliceBy] = useState<SliceBy>("year");
  const [sliceIndex, setSliceIndex] = useState(0);
  const [volumeYaw, setVolumeYaw] = useState(-38);
  const [volumePitch, setVolumePitch] = useState(28);
  const [volumeDepth, setVolumeDepth] = useState(22);
  const [volumeZoom, setVolumeZoom] = useState(1);
  const [peopleWidth, setPeopleWidth] = useState(280);
  /** Remount uncontrolled volume sliders after external focus jumps. */
  const [focusSliderKey, setFocusSliderKey] = useState(0);
  const zoomLabelRef = useRef<HTMLElement | null>(null);
  const [flatExtent, setFlatExtent] = useState({ w: 0, h: 0 });
  const [scrollVersion, setScrollVersion] = useState(0);
  const [volumeGeomTick, setVolumeGeomTick] = useState(0);
  const orbitRef = useRef<{
    active: boolean;
    moved: boolean;
    lastX: number;
    lastY: number;
    yaw: number;
    pitch: number;
  }>({ active: false, moved: false, lastX: 0, lastY: 0, yaw: -38, pitch: 28 });

  const buckets = useMemo(
    () => (parsed ? buildDayBuckets(parsed.occurrences) : []),
    [parsed]
  );

  const bucketMap = useMemo(() => {
    const map = new Map<string, DayBucket>();
    for (const b of buckets) {
      map.set(b.dayKey, b);
    }
    return map;
  }, [buckets]);

  const years = useMemo(() => {
    const set = new Set<number>();
    for (const b of buckets) {
      set.add(b.year);
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [buckets]);

  const volumeSlices = useMemo(
    () => (parsed ? buildVolumeSlices(years, buckets, sliceBy) : []),
    [buckets, parsed, sliceBy, years]
  );

  const lodYears = useMemo(() => {
    if (!buckets.length) {
      return [];
    }
    return buildLodTree(buckets).years;
  }, [buckets]);

  const applyText = useCallback(async (text: string, name: string, persist: boolean) => {
    setError(null);
    setStatus("Parsing calendar…");
    setHover(null);
    pendingJumpTodayRef.current = true;
    await new Promise((r) => window.setTimeout(r, 20));
    try {
      const result = parseIcsToOccurrences(text);
      setParsed(result);
      setFileName(name);
      setStatus(
        `${result.calendarName}: ${result.occurrences.length.toLocaleString()} occurrences from ${result.sourceEventCount.toLocaleString()} VEVENTs`
      );
      if (persist) {
        void idbSet({ fileName: name, text, savedAt: Date.now() });
      }
    } catch (err) {
      setParsed(null);
      setError(err instanceof Error ? err.message : "Could not parse ICS.");
      setStatus(null);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const stored = await idbGet();
      if (cancelled || !stored?.text) {
        return;
      }
      await applyText(stored.text, stored.fileName, false);
    })();
    return () => {
      cancelled = true;
    };
  }, [applyText]);

  useEffect(() => {
    if (!volumeSlices.length) {
      return;
    }
    // Jump focus to today when slice axis changes / data loads
    const tz = parsed?.timeZone || "America/New_York";
    const today = todayKey(tz);
    let idx = 0;
    if (sliceBy === "year") {
      idx = volumeSlices.findIndex((s) => s.key === String(new Date().getFullYear()));
    } else if (sliceBy === "month") {
      idx = volumeSlices.findIndex((s) => s.key === today.slice(0, 7));
    } else {
      idx = volumeSlices.findIndex((s) => s.key === today);
    }
    const next = idx >= 0 ? idx : Math.floor(volumeSlices.length / 2);
    setSliceIndex(next);
    setFocusSliderKey((k) => k + 1);
  }, [parsed?.timeZone, sliceBy, volumeSlices]);

  const onFile = async (file: File | null) => {
    if (!file) {
      return;
    }
    setError(null);
    setStatus(`Reading ${file.name}…`);
    try {
      const { text, fileName: name } = await readIcsFromFile(file);
      await applyText(text, name, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read file.");
      setStatus(null);
    }
  };

  const captureScrollAnchor = useCallback(() => {
    const wrap = wrapRef.current;
    const tree = lodTreeRef.current;
    if (!wrap || !tree) {
      return;
    }
    const cx = wrap.scrollLeft + wrap.clientWidth * 0.5;
    const cy = wrap.scrollTop + wrap.clientHeight * 0.35;
    let best: DayNode | null = null;
    let bestDist = Infinity;
    // Only search months near the viewport — avoid scanning every day in the tree.
    const margin = Math.max(wrap.clientWidth, wrap.clientHeight);
    for (const year of tree.years) {
      for (const month of year.months) {
        if (
          month.x + month.w < cx - margin ||
          month.x > cx + margin ||
          month.y + month.h < cy - margin ||
          month.y > cy + margin
        ) {
          continue;
        }
        for (const day of month.days) {
          const mx = day.x + day.w * 0.5;
          const my = day.y + day.h * 0.5;
          const d = (mx - cx) ** 2 + (my - cy) ** 2;
          if (d < bestDist) {
            bestDist = d;
            best = day;
          }
        }
      }
    }
    if (!best) {
      return;
    }
    scrollAnchorRef.current = {
      dayKey: best.dayKey,
      offsetX: best.x - wrap.scrollLeft,
      offsetY: best.y - wrap.scrollTop,
    };
    preserveScrollRef.current = true;
  }, []);

  const setDayPxPreserving = (next: number) => {
    captureScrollAnchor();
    setDayPx(next);
  };

  const drawMosaicLabels = useCallback(() => {
    const canvas = mosaicLabelCanvasRef.current;
    const wrap = wrapRef.current;
    const tree = lodTreeRef.current;
    if (!canvas || !wrap || !tree) {
      return;
    }
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cssW = Math.max(wrap.clientWidth, 1);
    const cssH = Math.max(wrap.clientHeight, 1);
    const scrollLeft = wrap.scrollLeft;
    const scrollTop = wrap.scrollTop;
    canvas.width = Math.floor(cssW * dpr);
    canvas.height = Math.floor(cssH * dpr);
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    ctx.save();
    ctx.translate(-scrollLeft, -scrollTop);
    const names = monthNamesShort();
    const pad = 16;
    const viewTop = scrollTop;
    const viewBottom = scrollTop + cssH;
    for (const yearNode of tree.years) {
      if (
        yearNode.labelY + 20 >= viewTop - 40 &&
        yearNode.labelY <= viewBottom + 40
      ) {
        ctx.fillStyle = "#9ad0ff";
        ctx.font = "700 12px Helvetica, Arial, sans-serif";
        ctx.fillText(String(yearNode.year), pad, yearNode.labelY + 11);
      }
      for (const month of yearNode.months) {
        if (
          month.y + 14 < viewTop - 20 ||
          month.y > viewBottom + 20
        ) {
          continue;
        }
        ctx.fillStyle = "#888";
        ctx.font = "600 10px Helvetica, Arial, sans-serif";
        ctx.fillText(names[month.month - 1], month.x, month.y + 10);
      }
    }
    ctx.restore();
  }, []);

  const renderMosaicGl = useCallback(() => {
    const gl = mosaicGlRef.current;
    const wrap = wrapRef.current;
    const canvas = mosaicCanvasRef.current;
    const labelCanvas = mosaicLabelCanvasRef.current;
    if (!gl || !wrap || !canvas) {
      return;
    }
    const cssW = Math.max(wrap.clientWidth, 1);
    const cssH = Math.max(wrap.clientHeight, 1);
    const scrollLeft = wrap.scrollLeft;
    const scrollTop = wrap.scrollTop;
    mosaicScrollRef.current = { x: scrollLeft, y: scrollTop, cssW, cssH };
    canvas.style.left = `${scrollLeft}px`;
    canvas.style.top = `${scrollTop}px`;
    if (labelCanvas) {
      labelCanvas.style.left = `${scrollLeft}px`;
      labelCanvas.style.top = `${scrollTop}px`;
      labelCanvas.style.width = `${cssW}px`;
      labelCanvas.style.height = `${cssH}px`;
    }
    gl.resize(cssW, cssH, Math.min(2, window.devicePixelRatio || 1));
    gl.render({ cssW, cssH, scrollX: scrollLeft, scrollY: scrollTop });
    drawMosaicLabels();
  }, [drawMosaicLabels]);

  // Mosaic: bake world-space quads once; scroll is a GPU uniform.
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || !parsed || !buckets.length || viewMode !== "flat") {
      mosaicGlRef.current?.destroy();
      mosaicGlRef.current = null;
      hitsRef.current = [];
      dayRectsRef.current = [];
      return;
    }
    const mosaicCanvas = mosaicCanvasRef.current;
    if (!mosaicCanvas) {
      return;
    }

    const pad = 16;
    const yearGap = 36;
    const monthGap = 10;
    const labelH = 14;
    const dayW = dayPx;
    const dayH = Math.max(36, Math.round(dayPx * DAY_ASPECT));
    const timeZone = parsed.timeZone;
    const today = todayKey(timeZone);
    const cssWBase = Math.max(wrap.clientWidth, 320);

    if (!lodYears.length) {
      return;
    }
    const tree = layoutLodTree(lodYears, {
      dayW,
      dayH,
      viewWidth: cssWBase,
      pad,
      yearGap,
      monthGap,
      labelH,
    });
    lodTreeRef.current = tree;
    setFlatExtent((prev) =>
      prev.w === tree.contentW && prev.h === tree.contentH
        ? prev
        : { w: tree.contentW, h: tree.contentH }
    );

    let gl = mosaicGlRef.current;
    if (!gl) {
      try {
        gl = new CalendarMosaicGl(mosaicCanvas);
        mosaicGlRef.current = gl;
      } catch (err) {
        setError(err instanceof Error ? err.message : "WebGL2 unavailable");
        return;
      }
    }

    const quads: MosaicQuad[] = [];
    const events: IcalOccurrence[] = [];
    const hits: HitRegion[] = [];

    const pushRect = (
      x: number,
      y: number,
      w: number,
      h: number,
      r: number,
      g: number,
      b: number,
      a: number,
      eventIndex: number
    ) => {
      quads.push({
        x: x + w / 2,
        y: y + h / 2,
        w,
        h,
        r,
        g,
        b,
        a,
        eventIndex,
      });
    };

    const emitDayEvents = (
      dayKey: string,
      columnEvents: IcalOccurrence[],
      x: number,
      y: number,
      dw: number,
      dh: number
    ) => {
      const allDayH = Math.max(2, dh * ALL_DAY_FRAC);
      const allDay = columnEvents.filter((e) => e.allDay && e.dayKey === dayKey);
      allDay.forEach((event, i) => {
        const n = allDay.length;
        const ew = (dw - 2) / n;
        const ex = x + 1 + i * ew;
        const ey = y + 1;
        const eh = Math.max(1, allDayH - 2);
        const rgb = colorForSummaryRgb(event.summary);
        const idx = events.length;
        events.push(event);
        pushRect(ex, ey, Math.max(1, ew - 0.4), eh, rgb.r, rgb.g, rgb.b, 0.92, idx);
        hits.push({
          x: ex,
          y: ey,
          w: Math.max(1, ew - 0.4),
          h: eh,
          event,
        });
      });
      const timedItems = [];
      for (const event of columnEvents) {
        if (event.allDay) {
          continue;
        }
        const span = timedViewSpanForColumn(
          event.startMs,
          event.endMs,
          dayKey,
          timeZone,
          dayKeyInZone
        );
        if (span) {
          timedItems.push({ data: event, startT: span.startT, endT: span.endT });
        }
      }
      const packed = packTimedSpans(timedItems);
      const innerW = Math.max(1, dw - 2.5);
      for (const item of packed) {
        const layout = yInDayColumn(item.startT, item.endT, y, dh);
        const colW = innerW / item.cols;
        const ex = x + 1.25 + item.col * colW;
        const ew = Math.max(1, colW - 0.45);
        const rgb = colorForSummaryRgb(item.data.summary);
        const idx = events.length;
        events.push(item.data);
        pushRect(ex, layout.y, ew, layout.h, rgb.r, rgb.g, rgb.b, 0.9, idx);
        hits.push({ x: ex, y: layout.y, w: ew, h: layout.h, event: item.data });
      }
    };

    // Full world bake — LOD was a CPU optimization; GPU draws everything cheaply.
    for (const yearNode of tree.years) {
      for (const month of yearNode.months) {
        for (const day of month.days) {
          const isToday = day.dayKey === today;
          if (day.eventCount > 0) {
            const rgb = densityRgb(day.hue, day.density);
            pushRect(
              day.x + 0.5,
              day.y + 0.5,
              day.w - 1,
              day.h - 1,
              rgb.r,
              rgb.g,
              rgb.b,
              1,
              -1
            );
          } else {
            pushRect(day.x + 0.5, day.y + 0.5, day.w - 1, day.h - 1, 0.06, 0.06, 0.06, 1, -1);
          }
          if (isToday) {
            // thin today outline as 4 edge quads
            const t = 1.2;
            pushRect(day.x, day.y, day.w, t, 0.6, 0.82, 1, 0.95, -1);
            pushRect(day.x, day.y + day.h - t, day.w, t, 0.6, 0.82, 1, 0.95, -1);
            pushRect(day.x, day.y, t, day.h, 0.6, 0.82, 1, 0.95, -1);
            pushRect(day.x + day.w - t, day.y, t, day.h, 0.6, 0.82, 1, 0.95, -1);
          }
          // Dark plate under events so they read clearly
          if (day.eventCount > 0) {
            pushRect(day.x + 0.5, day.y + 0.5, day.w - 1, day.h - 1, 0.08, 0.08, 0.08, 0.55, -1);
            const columnEvents =
              day.overnight.length > 0
                ? day.events.concat(day.overnight)
                : day.events;
            emitDayEvents(day.dayKey, columnEvents, day.x, day.y, day.w, day.h);
          }
        }
      }
    }

    mosaicEventsRef.current = events;
    hitsRef.current = hits;
    dayRectsRef.current = [];
    gl.setQuads(quads);
    // Restore people-hover lit flags after geom rebuild (no full style rewrite)
    if (peopleHoverUidsRef.current?.size) {
      const lit = new Set<number>();
      for (let i = 0; i < events.length; i += 1) {
        if (peopleHoverUidsRef.current.has(events[i].uid)) {
          lit.add(i);
        }
      }
      gl.setHighlight(lit.size ? lit : null);
    }
    renderMosaicGl();

    requestAnimationFrame(() => {
      const stage = wrapRef.current;
      const laid = lodTreeRef.current;
      if (!stage || !laid) {
        return;
      }
      if (preserveScrollRef.current && scrollAnchorRef.current) {
        const anchor = scrollAnchorRef.current;
        const rect = findDayNode(laid, anchor.dayKey);
        if (rect) {
          stage.scrollLeft = Math.max(0, rect.x - anchor.offsetX);
          stage.scrollTop = Math.max(0, rect.y - anchor.offsetY);
        }
        preserveScrollRef.current = false;
        renderMosaicGl();
      }
    });

    return () => {
      // Keep GL context across dayPx tweaks; destroyed when leaving flat mode
    };
  }, [
    dayPx,
    lodYears,
    parsed,
    buckets.length,
    viewMode,
    renderMosaicGl,
    scrollVersion,
  ]);

  // Jump mosaic to today after spacer has real extent (needs a paint after setFlatExtent).
  useEffect(() => {
    if (viewMode !== "flat" || !parsed || !pendingJumpTodayRef.current) {
      return;
    }
    if (!flatExtent.w || !flatExtent.h) {
      return;
    }
    const stage = wrapRef.current;
    const tree = lodTreeRef.current;
    if (!stage || !tree) {
      return;
    }
    const today = todayKey(parsed.timeZone);
    const target = findDayNode(tree, today);
    pendingJumpTodayRef.current = false;
    if (target) {
      stage.scrollLeft = Math.max(0, target.x - stage.clientWidth * 0.4);
      stage.scrollTop = Math.max(0, target.y - stage.clientHeight * 0.3);
    }
    renderMosaicGl();
  }, [flatExtent, parsed, renderMosaicGl, viewMode]);

  const drawVolumeLabels = useCallback(() => {
    const canvas = labelCanvasRef.current;
    const gl = volumeGlRef.current;
    if (!canvas || !gl) {
      return;
    }
    const cam = volumeCamRef.current;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const needResize =
      labelCanvasSizeRef.current.w !== cam.cssW ||
      labelCanvasSizeRef.current.h !== cam.cssH ||
      labelCanvasSizeRef.current.dpr !== dpr;
    if (needResize) {
      canvas.width = Math.floor(cam.cssW * dpr);
      canvas.height = Math.floor(cam.cssH * dpr);
      canvas.style.width = `${cam.cssW}px`;
      canvas.style.height = `${cam.cssH}px`;
      labelCanvasSizeRef.current = { w: cam.cssW, h: cam.cssH, dpr };
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cam.cssW, cam.cssH);
    if (sliceBy === "day") {
      return;
    }
    const yaw = (orbitRef.current.yaw * Math.PI) / 180;
    const pitch = (orbitRef.current.pitch * Math.PI) / 180;
    const scale = cam.baseScale * cam.zoom;
    ctx.font = "700 12px Helvetica, Arial, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const lab of volumeLabelsRef.current) {
      const p = gl.projectLabel(lab.x, lab.y, lab.slice, {
        cssW: cam.cssW,
        cssH: cam.cssH,
        yaw,
        pitch,
        scale,
        depthStep: cam.depthStep,
        focusIndex: cam.focusIndex,
      });
      if (p.sx < -40 || p.sx > cam.cssW + 40 || p.sy < -20 || p.sy > cam.cssH + 20) {
        continue;
      }
      ctx.fillStyle = "rgba(10,10,10,0.55)";
      const tw = ctx.measureText(lab.label).width;
      ctx.fillRect(p.sx - tw / 2 - 5, p.sy - 8, tw + 10, 16);
      ctx.fillStyle = "#9ad0ff";
      ctx.fillText(lab.label, p.sx, p.sy);
    }
  }, [sliceBy]);

  const renderVolumeGl = useCallback(() => {
    const gl = volumeGlRef.current;
    if (!gl) {
      return;
    }
    const cam = volumeCamRef.current;
    gl.render({
      cssW: cam.cssW,
      cssH: cam.cssH,
      yaw: (orbitRef.current.yaw * Math.PI) / 180,
      pitch: (orbitRef.current.pitch * Math.PI) / 180,
      scale: cam.baseScale * cam.zoom,
      depthStep: cam.depthStep,
      focusIndex: cam.focusIndex,
    });
    drawVolumeLabels();
  }, [drawVolumeLabels]);

  /** Map hovered meeting UIDs → event instance indices; update GPU lit flags only. */
  const applyPeopleHoverHighlight = useCallback(
    (uids: Set<string> | null) => {
      peopleHoverUidsRef.current = uids && uids.size ? uids : null;
      const litFor = (events: IcalOccurrence[]) => {
        if (!peopleHoverUidsRef.current) {
          return null;
        }
        const lit = new Set<number>();
        for (let i = 0; i < events.length; i += 1) {
          if (peopleHoverUidsRef.current.has(events[i].uid)) {
            lit.add(i);
          }
        }
        return lit.size ? lit : null;
      };
      if (viewMode === "volume") {
        const gl = volumeGlRef.current;
        if (gl) {
          gl.setHighlight(litFor(volumeEventsRef.current));
          renderVolumeGl();
        }
      } else {
        const gl = mosaicGlRef.current;
        if (gl) {
          gl.setHighlight(litFor(mosaicEventsRef.current));
          renderMosaicGl();
        }
      }
    },
    [renderMosaicGl, renderVolumeGl, viewMode]
  );

  const onPeopleHoverSelection = useCallback(
    (sel: PeopleHoverSelection | null) => {
      if (!sel || !sel.meetingUids.length) {
        applyPeopleHoverHighlight(null);
        return;
      }
      applyPeopleHoverHighlight(new Set(sel.meetingUids));
    },
    [applyPeopleHoverHighlight]
  );

  // Re-apply people highlight after mosaic↔volume switch (geom was rebuilt).
  useEffect(() => {
    applyPeopleHoverHighlight(peopleHoverUidsRef.current);
  }, [applyPeopleHoverHighlight, viewMode]);

  // WebGL orthographic volume — rebuild quads on data/layout; orbit only re-renders.
  useEffect(() => {
    if (viewMode !== "volume" || !parsed) {
      volumeGlRef.current?.destroy();
      volumeGlRef.current = null;
      return;
    }
    const canvas = glCanvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) {
      return;
    }

    let gl = volumeGlRef.current;
    if (!gl) {
      try {
        gl = new CalendarVolumeGl(canvas);
        volumeGlRef.current = gl;
      } catch (err) {
        setError(err instanceof Error ? err.message : "WebGL2 unavailable");
        return;
      }
    }

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cssW = Math.max(wrap.clientWidth, 1);
    const cssH = Math.max(wrap.clientHeight, 1);
    const dayW = VOL_DAY_W;
    const dayH = VOL_DAY_H;
    const monthGap = 8;
    const labelH = 12;
    const timeZone = parsed.timeZone;
    const today = todayKey(timeZone);
    const slices = volumeSlices;
    if (!slices.length) {
      return;
    }
    const focus = Math.max(0, Math.min(sliceIndex, slices.length - 1));
    volumeGeomFocusRef.current = focus;
    // Bake every slice once — focus is a root uniform offset, never rebuilds geom.

    // Year plate hugs the 4×3 mini-month grid tightly.
    const miniW = Math.max(5, dayW * 0.55);
    const miniH = Math.max(18, dayH * 0.42);
    const yearCellW = 7 * miniW;
    const yearCellH = labelH + 6 * miniH;
    const yearGap = 6;
    const yearGridW = 4 * yearCellW + 3 * yearGap;
    const yearGridH = 3 * yearCellH + 2 * yearGap;

    const plateW =
      sliceBy === "day"
        ? Math.max(dayW * 8, 120)
        : sliceBy === "month"
          ? 7 * dayW + 20
          : yearGridW + 16;
    const plateH =
      sliceBy === "day"
        ? dayH + 36
        : sliceBy === "month"
          ? labelH + 6 * dayH + 20
          : yearGridH + 26;

    const quads: VolumeQuad[] = [];
    const events: IcalOccurrence[] = [];
    const labels: Array<{ slice: number; label: string; x: number; y: number }> = [];
    const pushEventQuad = (
      x: number,
      y: number,
      w: number,
      h: number,
      z: number,
      event: IcalOccurrence
    ) => {
      const rgb = colorForSummaryRgb(event.summary);
      const idx = events.length;
      events.push(event);
      pushEventBox(
        quads,
        x,
        y,
        w,
        h,
        z,
        EVENT_EXTRUDE,
        rgb.r,
        rgb.g,
        rgb.b,
        0.95,
        idx
      );
    };

    const emitDay = (
      dayKey: string,
      dx: number,
      dy: number,
      dw: number,
      dh: number,
      z: number,
      isFocus: boolean
    ) => {
      const isToday = dayKey === today;
      // Focus highlight is applied live in the shader via uFocusIndex
      const wireA = isToday ? 0.9 : 0.2;
      const wire = isToday
        ? { r: 0.6, g: 0.82, b: 1 }
        : { r: 1, g: 1, b: 1 };
      pushWireRect(
        quads,
        dx,
        dy,
        dw,
        dh,
        z,
        isToday ? 1.2 : 0.7,
        wire.r,
        wire.g,
        wire.b,
        wireA
      );
      const allDayH = Math.max(2, dh * ALL_DAY_FRAC);
      const timedH = dh - allDayH;
      for (const off of DAY_VIEW_GUIDE_OFFSETS) {
        const gy = dy + allDayH + (off / DAY_VIEW_SPAN_MIN) * timedH;
        quads.push({
          x: dx + dw / 2,
          y: gy,
          z,
          w: dw - 2,
          h: 0.6,
          d: 0.01,
          r: 1,
          g: 1,
          b: 1,
          a: 0.08,
          eventIndex: -1,
        });
      }
      const columnEvents = eventsForDayColumn(dayKey, bucketMap);
      const allDay = columnEvents.filter((e) => e.allDay && e.dayKey === dayKey);
      allDay.forEach((event, i) => {
        const n = allDay.length;
        const ew = (dw - 2) / n;
        pushEventQuad(
          dx + 1 + i * ew,
          dy + 1,
          Math.max(1, ew - 0.4),
          Math.max(1, allDayH - 2),
          z,
          event
        );
      });
      const timedItems = [];
      for (const event of columnEvents) {
        if (event.allDay) {
          continue;
        }
        const span = timedViewSpanForColumn(
          event.startMs,
          event.endMs,
          dayKey,
          timeZone,
          dayKeyInZone
        );
        if (span) {
          timedItems.push({ data: event, startT: span.startT, endT: span.endT });
        }
      }
      const packed = packTimedSpans(timedItems);
      const innerW = Math.max(1, dw - 2.5);
      for (const item of packed) {
        const layout = yInDayColumn(item.startT, item.endT, dy, dh);
        const colW = innerW / item.cols;
        const ex = dx + 1.25 + item.col * colW;
        const ew = Math.max(0.8, colW - 0.35);
        // Tiny slice bias per column avoids remaining depth fights
        pushEventQuad(ex, layout.y, ew, layout.h, z + item.col * 0.02, item.data);
      }
    };

    for (let i = 0; i < slices.length; i += 1) {
      const z = i; // slice index — depth applied in shader via uFocusIndex
      const slice = slices[i];
      const isFocus = i === focus;
      // Neutral plate wire — shader boosts the focused slice live while dragging
      pushWireRect(
        quads,
        -plateW / 2,
        -plateH / 2,
        plateW,
        plateH,
        z,
        1.0,
        1,
        1,
        1,
        0.22
      );
      if (sliceBy === "year" || sliceBy === "month") {
        labels.push({
          slice: i,
          label: slice.label,
          x: 0,
          y: -plateH / 2 - 10,
        });
      }

      if (sliceBy === "day") {
        emitDay(
          slice.key,
          -dayW * 1.25,
          -plateH / 2 + 20,
          dayW * 2.5,
          dayH,
          z,
          isFocus
        );
      } else if (sliceBy === "month") {
        const [yStr, mStr] = slice.key.split("-");
        const year = Number(yStr);
        const month = Number(mStr);
        const first = new Date(Date.UTC(year, month - 1, 1));
        const startDow = first.getUTCDay();
        const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
        const gridX = -plateW / 2 + 10;
        const gridY = -plateH / 2 + 18;
        for (let day = 1; day <= daysInMonth; day += 1) {
          const idx = startDow + day - 1;
          emitDay(
            `${year}-${pad2(month)}-${pad2(day)}`,
            gridX + (idx % 7) * dayW,
            gridY + Math.floor(idx / 7) * dayH,
            dayW,
            dayH,
            z,
            isFocus
          );
        }
      } else {
        const year = Number(slice.key);
        const gridX = -yearGridW / 2;
        const gridY = -plateH / 2 + 18;
        for (let month = 1; month <= 12; month += 1) {
          const mi = month - 1;
          const col = mi % 4;
          const row = Math.floor(mi / 4);
          const mx = gridX + col * (yearCellW + yearGap);
          const my = gridY + row * (yearCellH + yearGap);
          pushWireRect(quads, mx, my, yearCellW, yearCellH, z, 0.6, 1, 1, 1, 0.22);
          const first = new Date(Date.UTC(year, month - 1, 1));
          const startDow = first.getUTCDay();
          const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
          for (let day = 1; day <= daysInMonth; day += 1) {
            const idx = startDow + day - 1;
            emitDay(
              `${year}-${pad2(month)}-${pad2(day)}`,
              mx + (idx % 7) * miniW,
              my + labelH + Math.floor(idx / 7) * miniH,
              miniW,
              miniH,
              z,
              isFocus
            );
          }
        }
      }
    }

    volumeEventsRef.current = events;
    volumeLabelsRef.current = labels;
    gl.setQuads(quads);
    if (peopleHoverUidsRef.current?.size) {
      const lit = new Set<number>();
      for (let i = 0; i < events.length; i += 1) {
        if (peopleHoverUidsRef.current.has(events[i].uid)) {
          lit.add(i);
        }
      }
      gl.setHighlight(lit.size ? lit : null);
    }
    gl.resize(cssW, cssH, dpr);
    const baseScale = Math.min(cssW / (plateW * 1.15), cssH / (plateH * 1.15));
    const zoom = volumeCamRef.current.zoom || 1;
    const depthStep = volumeCamRef.current.depthStep || 22;
    volumeCamRef.current = {
      focusIndex: focus,
      depthStep,
      scale: baseScale * zoom,
      baseScale,
      zoom,
      cssW,
      cssH,
    };
    gl.setDepthStep(depthStep);
    gl.setFocusIndex(focus);
    renderVolumeGl();

    const onResize = () => {
      const w = Math.max(wrap.clientWidth, 1);
      const h = Math.max(wrap.clientHeight, 1);
      const s = Math.min(w / (plateW * 1.15), h / (plateH * 1.15));
      gl!.resize(w, h, Math.min(2, window.devicePixelRatio || 1));
      const cam = volumeCamRef.current;
      volumeCamRef.current = {
        ...cam,
        scale: s * cam.zoom,
        baseScale: s,
        cssW: w,
        cssH: h,
      };
      renderVolumeGl();
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
    };
  }, [
    bucketMap,
    parsed,
    renderVolumeGl,
    sliceBy,
    viewMode,
    volumeGeomTick,
    volumeSlices,
    // focus/depth intentionally omitted — uniforms update without rebuild
  ]);

  // Sync React state → GPU uniforms only (focus is a root offset; no geom rebuild).
  useEffect(() => {
    if (viewMode !== "volume") {
      return;
    }
    const cam = volumeCamRef.current;
    cam.depthStep = volumeDepth;
    cam.focusIndex = sliceIndex;
    const gl = volumeGlRef.current;
    if (gl) {
      gl.setDepthStep(volumeDepth);
      gl.setFocusIndex(sliceIndex);
      renderVolumeGl();
    }
    if (depthLabelRef.current) {
      depthLabelRef.current.textContent = String(volumeDepth);
    }
    if (focusLabelRef.current) {
      focusLabelRef.current.textContent =
        volumeSlices[sliceIndex]?.label || "—";
    }
  }, [renderVolumeGl, sliceIndex, viewMode, volumeDepth, volumeSlices]);

  // Flat: scroll updates GPU uniform only. Volume: scroll-to-zoom.
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) {
      return;
    }
    if (viewMode === "volume") {
      wrap.scrollTop = 0;
      wrap.scrollLeft = 0;
      const onWheel = (e: WheelEvent) => {
        e.preventDefault();
        const cam = volumeCamRef.current;
        const next = Math.max(
          0.35,
          Math.min(4, cam.zoom * (e.deltaY < 0 ? 1.08 : 0.925))
        );
        cam.zoom = next;
        cam.scale = cam.baseScale * next;
        setVolumeZoom(next);
        renderVolumeGl();
      };
      wrap.addEventListener("wheel", onWheel, { passive: false });
      return () => wrap.removeEventListener("wheel", onWheel);
    }
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        renderMosaicGl();
      });
    };
    wrap.addEventListener("scroll", onScroll, { passive: true });
    const onResize = () => {
      // Day layout depends on view width — rebuild geom
      setScrollVersion((v) => v + 1);
      renderMosaicGl();
    };
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(frame);
      wrap.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
    };
  }, [renderMosaicGl, renderVolumeGl, viewMode]);

  const onOrbitPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (viewMode !== "volume") {
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    orbitRef.current.active = true;
    orbitRef.current.moved = false;
    orbitRef.current.lastX = event.clientX;
    orbitRef.current.lastY = event.clientY;
  };

  const onOrbitPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (viewMode !== "volume" || !orbitRef.current.active) {
      return;
    }
    const dx = event.clientX - orbitRef.current.lastX;
    const dy = event.clientY - orbitRef.current.lastY;
    if (Math.abs(dx) + Math.abs(dy) > 2) {
      orbitRef.current.moved = true;
    }
    orbitRef.current.lastX = event.clientX;
    orbitRef.current.lastY = event.clientY;
    // Grab-to-orbit: drag right rotates left; vertical matches that feel
    orbitRef.current.yaw = (orbitRef.current.yaw - dx * 0.35) % 360;
    orbitRef.current.pitch = Math.max(
      -72,
      Math.min(72, orbitRef.current.pitch + dy * 0.28)
    );
    renderVolumeGl();
  };

  const onOrbitPointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (orbitRef.current.active) {
      orbitRef.current.active = false;
      setVolumeYaw(orbitRef.current.yaw);
      setVolumePitch(orbitRef.current.pitch);
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        /* ignore */
      }
    }
  };

  const onCanvasMove = (event: React.MouseEvent<HTMLCanvasElement>) => {
    if (orbitRef.current.active && orbitRef.current.moved) {
      setHover(null);
      return;
    }
    if (viewMode === "volume") {
      const gl = volumeGlRef.current;
      const canvas = glCanvasRef.current;
      if (!gl || !canvas) {
        return;
      }
      const rect = canvas.getBoundingClientRect();
      const localX = event.clientX - rect.left;
      const localY = event.clientY - rect.top;
      const cam = volumeCamRef.current;
      const idx = gl.pick(localX, localY, {
        cssW: cam.cssW,
        cssH: cam.cssH,
        yaw: (orbitRef.current.yaw * Math.PI) / 180,
        pitch: (orbitRef.current.pitch * Math.PI) / 180,
        scale: cam.baseScale * cam.zoom,
        depthStep: cam.depthStep,
        focusIndex: cam.focusIndex,
      });
      if (idx == null || !volumeEventsRef.current[idx]) {
        setHover(null);
        return;
      }
      setHover({
        event: volumeEventsRef.current[idx],
        x: event.clientX,
        y: event.clientY,
      });
      return;
    }
    const mosaicGl = mosaicGlRef.current;
    const mosaicCanvas = mosaicCanvasRef.current;
    const wrap = wrapRef.current;
    if (mosaicGl && mosaicCanvas && wrap) {
      const rect = mosaicCanvas.getBoundingClientRect();
      const localX = event.clientX - rect.left;
      const localY = event.clientY - rect.top;
      const idx = mosaicGl.pick(
        localX,
        localY,
        wrap.scrollLeft,
        wrap.scrollTop
      );
      if (idx == null || !mosaicEventsRef.current[idx]) {
        setHover(null);
        return;
      }
      setHover({
        event: mosaicEventsRef.current[idx],
        x: event.clientX,
        y: event.clientY,
      });
      return;
    }
    setHover(null);
  };

  const jumpToToday = () => {
    if (viewMode === "volume") {
      const tz = parsed?.timeZone || "America/New_York";
      const today = todayKey(tz);
      let idx = -1;
      if (sliceBy === "year") {
        idx = volumeSlices.findIndex((s) => s.key === String(new Date().getFullYear()));
      } else if (sliceBy === "month") {
        idx = volumeSlices.findIndex((s) => s.key === today.slice(0, 7));
      } else {
        idx = volumeSlices.findIndex((s) => s.key === today);
      }
      if (idx >= 0) {
        setSliceIndex(idx);
        setFocusSliderKey((k) => k + 1);
      }
      return;
    }
    pendingJumpTodayRef.current = true;
    const today = parsed ? todayKey(parsed.timeZone) : "";
    const stage = wrapRef.current;
    const tree = lodTreeRef.current;
    const target = tree ? findDayNode(tree, today) : null;
    if (stage && target) {
      stage.scrollLeft = Math.max(0, target.x - stage.clientWidth * 0.4);
      stage.scrollTop = Math.max(0, target.y - stage.clientHeight * 0.3);
    } else {
      setScrollVersion((v) => v + 1);
    }
  };

  return (
    <div className="page-shell calendar-brick">
      <PageHeader title="CALENDAR BRICK" setPage={setPage} hue={165} />
      <div
        ref={layoutRef}
        className="calendar-brick__layout"
        style={
          {
            ["--people-w" as string]: `${peopleWidth}px`,
          } as React.CSSProperties
        }
      >
        <aside className="calendar-brick__sidebar">
          <p className="calendar-brick__lede">
            Each day is a vertical strip from 7:00 to 02:30 (overnight included).
            Events sized by duration. Volume view uses WebGL orthographic quads.
          </p>
          <div
            className={`calendar-brick__drop${dragging ? " is-dragging" : ""}`}
            onDragEnter={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={(e) => {
              e.preventDefault();
              setDragging(false);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              void onFile(e.dataTransfer.files?.[0] || null);
            }}
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
          >
            <strong>Drop Google Calendar export</strong>
            <span>.ics / .ical / .zip</span>
            <span className="calendar-brick__hint">
              Calendar settings → Export → download .zip
            </span>
            <input
              ref={fileInputRef}
              type="file"
              accept=".ics,.ical,.zip,text/calendar,application/zip"
              className="calendar-brick__file"
              onChange={(e) => {
                void onFile(e.target.files?.[0] || null);
                e.target.value = "";
              }}
            />
          </div>

          <div className="calendar-brick__controls">
            <span className="calendar-brick__controls-label">View</span>
            <div className="calendar-brick__seg">
              <button
                type="button"
                className={viewMode === "flat" ? "is-active" : undefined}
                onClick={() => {
                  pendingJumpTodayRef.current = false;
                  captureScrollAnchor();
                  setViewMode("flat");
                }}
              >
                Mosaic
              </button>
              <button
                type="button"
                className={viewMode === "volume" ? "is-active" : undefined}
                onClick={() => setViewMode("volume")}
              >
                Volume
              </button>
            </div>
          </div>

          {viewMode === "flat" ? (
            <label className="calendar-brick__zoom">
              <span>Day size</span>
              <input
                type="range"
                min={8}
                max={40}
                value={dayPx}
                onChange={(e) => setDayPxPreserving(Number(e.target.value))}
              />
              <em>{dayPx}px</em>
            </label>
          ) : (
            <>
              <div className="calendar-brick__controls">
                <span className="calendar-brick__controls-label">Slice by</span>
                <div className="calendar-brick__seg">
                  {(["year", "month", "day"] as SliceBy[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      className={sliceBy === mode ? "is-active" : undefined}
                      onClick={() => setSliceBy(mode)}
                    >
                      {mode}
                    </button>
                  ))}
                </div>
              </div>
              <label className="calendar-brick__zoom">
                <span>Focus</span>
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, volumeSlices.length - 1)}
                  defaultValue={Math.min(
                    sliceIndex,
                    Math.max(0, volumeSlices.length - 1)
                  )}
                  key={`focus-${focusSliderKey}`}
                  onInput={(e) => {
                    const next = Number(e.currentTarget.value);
                    // Pure root offset — no geometry rebuild
                    volumeCamRef.current.focusIndex = next;
                    volumeGlRef.current?.setFocusIndex(next);
                    if (focusLabelRef.current) {
                      focusLabelRef.current.textContent =
                        volumeSlices[next]?.label || "—";
                    }
                    renderVolumeGl();
                  }}
                  onPointerUp={(e) => {
                    setSliceIndex(Number(e.currentTarget.value));
                  }}
                />
                <em ref={focusLabelRef}>
                  {volumeSlices[sliceIndex]?.label || "—"}
                </em>
              </label>
              <label className="calendar-brick__zoom">
                <span>Depth</span>
                <input
                  type="range"
                  min={6}
                  max={48}
                  defaultValue={volumeDepth}
                  onInput={(e) => {
                    const next = Number(e.currentTarget.value);
                    volumeCamRef.current.depthStep = next;
                    volumeGlRef.current?.setDepthStep(next);
                    if (depthLabelRef.current) {
                      depthLabelRef.current.textContent = String(next);
                    }
                    renderVolumeGl();
                  }}
                  onPointerUp={(e) => {
                    setVolumeDepth(Number(e.currentTarget.value));
                  }}
                />
                <em ref={depthLabelRef}>{volumeDepth}</em>
              </label>
              <label className="calendar-brick__zoom">
                <span>Zoom</span>
                <input
                  type="range"
                  min={35}
                  max={400}
                  defaultValue={Math.round(volumeZoom * 100)}
                  onInput={(e) => {
                    const next = Number(e.currentTarget.value) / 100;
                    volumeCamRef.current.zoom = next;
                    volumeCamRef.current.scale =
                      volumeCamRef.current.baseScale * next;
                    if (zoomLabelRef.current) {
                      zoomLabelRef.current.textContent = `${next.toFixed(2)}×`;
                    }
                    renderVolumeGl();
                  }}
                  onPointerUp={(e) => {
                    setVolumeZoom(Number(e.currentTarget.value) / 100);
                  }}
                />
                <em ref={zoomLabelRef}>{volumeZoom.toFixed(2)}×</em>
              </label>
              <p className="calendar-brick__hint">
                Drag orbit · scroll zoom · concurrent events pack like GCal
              </p>
            </>
          )}

          <button type="button" className="calendar-brick__today" onClick={jumpToToday}>
            Jump to today
          </button>

          {fileName ? (
            <p className="calendar-brick__meta">
              Loaded <code>{fileName}</code>
              {parsed ? (
                <>
                  <br />
                  {parsed.timeZone} · {years[0]}–{years[years.length - 1]}
                </>
              ) : null}
            </p>
          ) : null}
          {status ? <p className="calendar-brick__status">{status}</p> : null}
          {error ? <p className="calendar-brick__error">{error}</p> : null}
        </aside>

        <div
          className={`calendar-brick__stage${
            viewMode === "volume" ? " calendar-brick__stage--volume" : ""
          }`}
          ref={wrapRef}
        >
          {parsed && buckets.length ? (
            viewMode === "flat" ? (
              <>
                <div
                  className="calendar-brick__spacer"
                  style={{ width: flatExtent.w, height: flatExtent.h }}
                />
                <canvas
                  ref={mosaicCanvasRef}
                  className="calendar-brick__canvas calendar-brick__canvas--mosaic"
                  onMouseMove={onCanvasMove}
                  onMouseLeave={() => setHover(null)}
                />
                <canvas
                  ref={mosaicLabelCanvasRef}
                  className="calendar-brick__labels"
                  aria-hidden
                />
              </>
            ) : (
              <>
                <canvas
                  ref={glCanvasRef}
                  className="calendar-brick__canvas calendar-brick__canvas--orbit"
                  onMouseMove={onCanvasMove}
                  onMouseLeave={() => setHover(null)}
                  onPointerDown={onOrbitPointerDown}
                  onPointerMove={onOrbitPointerMove}
                  onPointerUp={onOrbitPointerUp}
                  onPointerCancel={onOrbitPointerUp}
                />
                <canvas
                  ref={labelCanvasRef}
                  className="calendar-brick__labels"
                  aria-hidden
                />
              </>
            )
          ) : (
            <div className="calendar-brick__empty">
              Upload an export to render the brick.
            </div>
          )}
        </div>

        <div
          className="calendar-brick__divider"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize people panel"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            dividerDragRef.current = {
              active: true,
              startX: e.clientX,
              startW: peopleWidth,
            };
          }}
          onPointerMove={(e) => {
            if (!dividerDragRef.current.active) {
              return;
            }
            const dx = dividerDragRef.current.startX - e.clientX;
            const next = Math.max(
              180,
              Math.min(520, dividerDragRef.current.startW + dx)
            );
            // Live resize without React re-render (physics keeps running).
            layoutRef.current?.style.setProperty("--people-w", `${next}px`);
          }}
          onPointerUp={(e) => {
            if (dividerDragRef.current.active) {
              const dx = dividerDragRef.current.startX - e.clientX;
              const next = Math.max(
                180,
                Math.min(520, dividerDragRef.current.startW + dx)
              );
              setPeopleWidth(next);
            }
            dividerDragRef.current.active = false;
            try {
              e.currentTarget.releasePointerCapture(e.pointerId);
            } catch {
              /* ignore */
            }
          }}
        />

        <CalendarPeoplePanel
          parsed={parsed}
          highlightEvent={hover?.event || null}
          width={peopleWidth}
          onHoverSelection={onPeopleHoverSelection}
        />
      </div>

      {hover ? (
        <div
          className="calendar-brick__tip"
          style={{
            left: Math.min(hover.x + 14, window.innerWidth - 280),
            top: Math.min(hover.y + 14, window.innerHeight - 90),
          }}
        >
          <strong>{hover.event.summary}</strong>
          <span>
            {parsed ? formatWhen(hover.event, parsed.timeZone) : hover.event.dayKey}
          </span>
        </div>
      ) : null}
    </div>
  );
};

export default function CalendarBrick(
  _timer: number,
  setPage: pagesetter,
  _mouse: Point,
  _extravars: reactvar[],
  _viewport: Viewport
) {
  return <CalendarBrickPage setPage={setPage} />;
}

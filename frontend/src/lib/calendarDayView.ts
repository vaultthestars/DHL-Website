/** Shared day-strip time window: 7:00 → 02:30 next morning. */

export const DAY_VIEW_START_MIN = 7 * 60; // 07:00
export const DAY_VIEW_END_NEXT_MIN = 2 * 60 + 30; // 02:30 next day
export const DAY_VIEW_SPAN_MIN =
  24 * 60 - DAY_VIEW_START_MIN + DAY_VIEW_END_NEXT_MIN; // 1170
export const ALL_DAY_FRAC = 0.08;

export function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function addDayKey(dayKey: string, deltaDays: number): string {
  const [y, m, d] = dayKey.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(
    dt.getUTCDate()
  )}`;
}

export function minutesInZone(ms: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(ms));
  const hour = Number(parts.find((p) => p.type === "hour")?.value || "0");
  const minute = Number(parts.find((p) => p.type === "minute")?.value || "0");
  return hour * 60 + minute;
}

/**
 * Minutes after column start (7:00 on `columnKey`).
 * Negative = before window; >= SPAN = after window.
 */
export function minutesFromColumnStart(
  ms: number,
  columnKey: string,
  timeZone: string,
  dayKeyInZone: (ms: number, tz: string) => string
): number {
  const key = dayKeyInZone(ms, timeZone);
  const mins = minutesInZone(ms, timeZone);
  const nextKey = addDayKey(columnKey, 1);
  if (key === columnKey) {
    return mins - DAY_VIEW_START_MIN;
  }
  if (key === nextKey) {
    return 24 * 60 - DAY_VIEW_START_MIN + mins;
  }
  if (key < columnKey) {
    return -1e9;
  }
  return 1e9;
}

/** Timed event clipped into the 7:00–02:30 window for a day column. */
export function timedViewSpanForColumn(
  startMs: number,
  endMs: number,
  columnKey: string,
  timeZone: string,
  dayKeyInZone: (ms: number, tz: string) => string
): { startT: number; endT: number } | null {
  let startT = minutesFromColumnStart(
    startMs,
    columnKey,
    timeZone,
    dayKeyInZone
  );
  let endT = minutesFromColumnStart(
    Math.max(startMs + 60_000, endMs),
    columnKey,
    timeZone,
    dayKeyInZone
  );
  if (endT <= 0 || startT >= DAY_VIEW_SPAN_MIN) {
    return null;
  }
  startT = Math.max(0, startT);
  endT = Math.min(DAY_VIEW_SPAN_MIN, endT);
  if (endT <= startT) {
    endT = Math.min(DAY_VIEW_SPAN_MIN, startT + 15);
  }
  return { startT, endT };
}

/** Y layout inside a day cell for the view window. */
export function yInDayColumn(
  startT: number,
  endT: number,
  dayY: number,
  dayH: number
): { y: number; h: number; allDayH: number; timedH: number } {
  const allDayH = Math.max(2, dayH * ALL_DAY_FRAC);
  const timedH = dayH - allDayH;
  const y = dayY + allDayH + (startT / DAY_VIEW_SPAN_MIN) * timedH;
  const h = Math.max(
    1.25,
    ((endT - startT) / DAY_VIEW_SPAN_MIN) * timedH - 0.35
  );
  return { y, h, allDayH, timedH };
}

/** Hour-guide offsets (minutes from 7:00) inside the view window. */
export const DAY_VIEW_GUIDE_OFFSETS = [
  12 * 60 - DAY_VIEW_START_MIN, // noon
  18 * 60 - DAY_VIEW_START_MIN, // 6pm
  24 * 60 - DAY_VIEW_START_MIN, // midnight
];

export type TimedSpanItem<T> = {
  data: T;
  startT: number;
  endT: number;
};

export type PackedTimed<T> = TimedSpanItem<T> & {
  /** Column index within the overlap cluster (0-based). */
  col: number;
  /** Total columns in that cluster. */
  cols: number;
};

/**
 * Google-Calendar-style packing: overlapping timed items share the day width
 * in side-by-side columns instead of stacking on the same rect.
 */
export function packTimedSpans<T>(
  items: Array<TimedSpanItem<T>>
): Array<PackedTimed<T>> {
  if (!items.length) {
    return [];
  }
  const sorted = items.slice().sort((a, b) => {
    if (a.startT !== b.startT) {
      return a.startT - b.startT;
    }
    return b.endT - a.endT;
  });

  // Connected components by time overlap
  const clusters: Array<Array<TimedSpanItem<T>>> = [];
  let cur: Array<TimedSpanItem<T>> = [];
  let clusterEnd = -Infinity;
  for (const item of sorted) {
    if (!cur.length || item.startT < clusterEnd) {
      cur.push(item);
      clusterEnd = Math.max(clusterEnd, item.endT);
    } else {
      clusters.push(cur);
      cur = [item];
      clusterEnd = item.endT;
    }
  }
  if (cur.length) {
    clusters.push(cur);
  }

  const out: Array<PackedTimed<T>> = [];
  for (const cluster of clusters) {
    const colEnds: number[] = [];
    const assigned: Array<{ item: TimedSpanItem<T>; col: number }> = [];
    for (const item of cluster) {
      let col = colEnds.findIndex((end) => end <= item.startT + 0.01);
      if (col < 0) {
        col = colEnds.length;
        colEnds.push(item.endT);
      } else {
        colEnds[col] = item.endT;
      }
      assigned.push({ item, col });
    }
    const cols = Math.max(1, colEnds.length);
    for (const a of assigned) {
      out.push({
        data: a.item.data,
        startT: a.item.startT,
        endT: a.item.endT,
        col: a.col,
        cols,
      });
    }
  }
  return out;
}

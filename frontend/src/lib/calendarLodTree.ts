import type { IcalOccurrence } from "./icalParse";
import { addDayKey, pad2 } from "./calendarDayView";

export type LodBand = "events" | "day" | "month" | "skip";

export type DayNode = {
  dayKey: string;
  year: number;
  month: number;
  day: number;
  /** Events belonging to this calendar date (all-day + timed). */
  events: IcalOccurrence[];
  /** Timed events from next calendar morning (for 7:00–02:30 column). */
  overnight: IcalOccurrence[];
  eventCount: number;
  /** 0–1 heat for aggregate fills. */
  density: number;
  hue: number;
  x: number;
  y: number;
  w: number;
  h: number;
};

export type MonthNode = {
  year: number;
  month: number;
  days: DayNode[];
  /** Index by calendar day 1..31 → DayNode | undefined */
  byDay: Array<DayNode | undefined>;
  eventCount: number;
  density: number;
  hue: number;
  startDow: number;
  daysInMonth: number;
  weeks: number;
  x: number;
  y: number;
  w: number;
  h: number;
};

export type YearNode = {
  year: number;
  months: MonthNode[];
  labelY: number;
  x: number;
  y: number;
  w: number;
  h: number;
};

export type CalendarLodTree = {
  years: YearNode[];
  contentW: number;
  contentH: number;
  dayW: number;
  dayH: number;
  labelH: number;
};

type DayBucketLike = {
  dayKey: string;
  year: number;
  month: number;
  day: number;
  events: IcalOccurrence[];
};

function hashHue(summary: string): number {
  let hash = 0;
  for (let i = 0; i < summary.length; i += 1) {
    hash = (hash * 33 + summary.charCodeAt(i)) >>> 0;
  }
  return hash % 360;
}

function mixHue(hues: number[]): number {
  if (!hues.length) {
    return 200;
  }
  // Circular mean via unit vectors
  let sx = 0;
  let sy = 0;
  for (const h of hues) {
    const rad = (h * Math.PI) / 180;
    sx += Math.cos(rad);
    sy += Math.sin(rad);
  }
  const ang = (Math.atan2(sy, sx) * 180) / Math.PI;
  return (ang + 360) % 360;
}

/** Build sparse year→month→day tree once per parse (no layout yet). */
export function buildLodTree(buckets: DayBucketLike[]): {
  years: YearNode[];
  bucketMap: Map<string, DayBucketLike>;
} {
  const bucketMap = new Map<string, DayBucketLike>();
  for (const b of buckets) {
    bucketMap.set(b.dayKey, b);
  }

  const yearSet = new Set<number>();
  for (const b of buckets) {
    yearSet.add(b.year);
  }
  const yearList = Array.from(yearSet).sort((a, b) => a - b);

  const years: YearNode[] = yearList.map((year) => {
    const months: MonthNode[] = [];
    for (let month = 1; month <= 12; month += 1) {
      const first = new Date(Date.UTC(year, month - 1, 1));
      const startDow = first.getUTCDay();
      const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
      const weeks = Math.ceil((startDow + daysInMonth) / 7);
      const byDay: Array<DayNode | undefined> = new Array(daysInMonth + 1);
      const days: DayNode[] = [];
      let eventCount = 0;
      const hues: number[] = [];

      for (let day = 1; day <= daysInMonth; day += 1) {
        const dayKey = `${year}-${pad2(month)}-${pad2(day)}`;
        const bucket = bucketMap.get(dayKey);
        const events = bucket?.events || [];
        const next = bucketMap.get(addDayKey(dayKey, 1));
        const overnight = next
          ? next.events.filter((e) => !e.allDay)
          : [];
        const count = events.length + overnight.length;
        if (!count && !events.length) {
          // Keep empty day nodes for grid layout / today outline
          const empty: DayNode = {
            dayKey,
            year,
            month,
            day,
            events: [],
            overnight: [],
            eventCount: 0,
            density: 0,
            hue: 200,
            x: 0,
            y: 0,
            w: 0,
            h: 0,
          };
          byDay[day] = empty;
          days.push(empty);
          continue;
        }
        const dayHues = events.map((e) => hashHue(e.summary));
        const hue = mixHue(dayHues.length ? dayHues : [200]);
        const node: DayNode = {
          dayKey,
          year,
          month,
          day,
          events,
          overnight,
          eventCount: count,
          density: Math.min(1, count / 12),
          hue,
          x: 0,
          y: 0,
          w: 0,
          h: 0,
        };
        byDay[day] = node;
        days.push(node);
        eventCount += count;
        if (count) {
          hues.push(hue);
        }
      }

      months.push({
        year,
        month,
        days,
        byDay,
        eventCount,
        density: Math.min(1, eventCount / 80),
        hue: mixHue(hues),
        startDow,
        daysInMonth,
        weeks,
        x: 0,
        y: 0,
        w: 0,
        h: 0,
      });
    }
    return {
      year,
      months,
      labelY: 0,
      x: 0,
      y: 0,
      w: 0,
      h: 0,
    };
  });

  return { years, bucketMap };
}

/** Assign world-space bounds; returns content size. */
export function layoutLodTree(
  years: YearNode[],
  opts: {
    dayW: number;
    dayH: number;
    viewWidth: number;
    pad?: number;
    yearGap?: number;
    monthGap?: number;
    labelH?: number;
  }
): CalendarLodTree {
  const pad = opts.pad ?? 16;
  const yearGap = opts.yearGap ?? 36;
  const monthGap = opts.monthGap ?? 10;
  const labelH = opts.labelH ?? 14;
  const { dayW, dayH } = opts;
  const monthW = 7 * dayW;
  const monthsPerRow = Math.max(
    1,
    Math.floor((opts.viewWidth - pad * 2 + monthGap) / (monthW + monthGap))
  );

  let yCursor = pad;
  let contentW = pad * 2;

  for (const yearNode of years) {
    yearNode.labelY = yCursor;
    yCursor += labelH + 6;
    let col = 0;
    let rowY = yCursor;
    let maxRowH = 0;
    let yearMinX = Infinity;
    let yearMaxX = 0;
    const yearTop = yearNode.labelY;

    for (const month of yearNode.months) {
      const monthH = labelH + month.weeks * dayH;
      if (col >= monthsPerRow) {
        col = 0;
        rowY += maxRowH + monthGap;
        maxRowH = 0;
      }
      const x = pad + col * (monthW + monthGap);
      month.x = x;
      month.y = rowY;
      month.w = monthW;
      month.h = monthH;

      const gridY = rowY + labelH;
      for (const dayNode of month.days) {
        const idx = month.startDow + dayNode.day - 1;
        const dcol = idx % 7;
        const drow = Math.floor(idx / 7);
        dayNode.x = x + dcol * dayW;
        dayNode.y = gridY + drow * dayH;
        dayNode.w = dayW;
        dayNode.h = dayH;
      }

      yearMinX = Math.min(yearMinX, x);
      yearMaxX = Math.max(yearMaxX, x + monthW);
      maxRowH = Math.max(maxRowH, monthH);
      contentW = Math.max(contentW, x + monthW + pad);
      col += 1;
    }

    yCursor = rowY + maxRowH + yearGap;
    yearNode.x = yearMinX === Infinity ? pad : yearMinX;
    yearNode.y = yearTop;
    yearNode.w = Math.max(0, yearMaxX - yearNode.x);
    yearNode.h = yCursor - yearGap - yearTop;
  }

  return {
    years,
    contentW: Math.max(opts.viewWidth, contentW),
    contentH: Math.max(yCursor, 200),
    dayW,
    dayH,
    labelH,
  };
}

function rectDistOutside(
  x: number,
  y: number,
  w: number,
  h: number,
  left: number,
  top: number,
  right: number,
  bottom: number
): number {
  const dx = x + w < left ? left - (x + w) : x > right ? x - right : 0;
  const dy = y + h < top ? top - (y + h) : y > bottom ? y - bottom : 0;
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * LOD by distance from the viewport (in CSS pixels).
 * near → full events; mid → day blocks; far → month blocks; beyond → skip.
 */
export function lodForDistance(
  dist: number,
  viewW: number,
  viewH: number
): LodBand {
  // Preload full event detail well outside the viewport.
  const nearR = Math.max(viewW, viewH) * 1.35;
  const midR = Math.max(viewW, viewH) * 2.4;
  const farR = Math.max(viewW, viewH) * 4.0;
  if (dist <= nearR) {
    return "events";
  }
  if (dist <= midR) {
    return "day";
  }
  if (dist <= farR) {
    return "month";
  }
  return "skip";
}

export function lodForRect(
  x: number,
  y: number,
  w: number,
  h: number,
  viewLeft: number,
  viewTop: number,
  viewRight: number,
  viewBottom: number,
  viewW: number,
  viewH: number
): LodBand {
  const dist = rectDistOutside(
    x,
    y,
    w,
    h,
    viewLeft,
    viewTop,
    viewRight,
    viewBottom
  );
  return lodForDistance(dist, viewW, viewH);
}

export function findDayNode(
  tree: CalendarLodTree,
  dayKey: string
): DayNode | null {
  const [y, m, d] = dayKey.split("-").map(Number);
  const year = tree.years.find((yn) => yn.year === y);
  if (!year) {
    return null;
  }
  const month = year.months[m - 1];
  if (!month) {
    return null;
  }
  return month.byDay[d] || null;
}

export function densityFill(hue: number, density: number, litBase = 18): string {
  const lit = litBase + density * 28;
  const sat = 25 + density * 45;
  return `hsl(${hue} ${sat}% ${lit}%)`;
}

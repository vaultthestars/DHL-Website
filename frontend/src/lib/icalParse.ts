/** Lightweight Google Calendar ICS parser + RRULE expansion for the brick viewer. */

export type IcalPerson = {
  /** Lowercase email / mailto id. */
  id: string;
  label: string;
};

export type IcalOccurrence = {
  uid: string;
  summary: string;
  startMs: number;
  endMs: number;
  allDay: boolean;
  /** YYYY-MM-DD in the calendar's display timezone. */
  dayKey: string;
};

export type IcalParseResult = {
  calendarName: string;
  timeZone: string;
  occurrences: IcalOccurrence[];
  sourceEventCount: number;
  expandedCount: number;
  /** Calendar owner email when detectable (excluded from people graph hub). */
  ownerEmail: string | null;
  /** Unique people per meeting UID (union across instances). */
  peopleByUid: Record<string, IcalPerson[]>;
  /** Representative summary per meeting UID. */
  summaryByUid: Record<string, string>;
};

type RawAttendee = {
  email: string;
  cn: string;
  cutype: string;
};

type RawEvent = {
  uid: string;
  summary: string;
  dtStartRaw: string;
  dtStartTzid: string | null;
  dtStartAllDay: boolean;
  dtEndRaw: string | null;
  dtEndTzid: string | null;
  dtEndAllDay: boolean;
  rrule: string | null;
  exdates: string[];
  recurrenceIdRaw: string | null;
  recurrenceIdTzid: string | null;
  attendees: RawAttendee[];
  organizer: RawAttendee | null;
};

const MAX_OCCURRENCES_PER_SERIES = 4000;
const WEEKDAY_MAP: Record<string, number> = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6,
};

function unfoldIcs(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "");
}

function splitProp(line: string): { name: string; params: Record<string, string>; value: string } {
  const colon = line.indexOf(":");
  const left = colon >= 0 ? line.slice(0, colon) : line;
  const value = colon >= 0 ? line.slice(colon + 1) : "";
  const parts = left.split(";");
  const name = (parts[0] || "").toUpperCase();
  const params: Record<string, string> = {};
  for (let i = 1; i < parts.length; i += 1) {
    const eq = parts[i].indexOf("=");
    if (eq < 0) {
      continue;
    }
    params[parts[i].slice(0, eq).toUpperCase()] = parts[i].slice(eq + 1);
  }
  return { name, params, value };
}

function unescapeText(value: string): string {
  return value
    .replace(/\\n/gi, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\");
}

/** Interpret a wall-clock time in `timeZone` as a UTC Date. */
function zonedLocalToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string
): Date {
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, second);
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const partsOf = (ms: number) => {
    const parts = formatter.formatToParts(new Date(ms));
    const get = (type: string) =>
      Number(parts.find((part) => part.type === type)?.value || "0");
    return {
      year: get("year"),
      month: get("month"),
      day: get("day"),
      hour: get("hour"),
      minute: get("minute"),
      second: get("second"),
    };
  };
  let ms = utcGuess;
  for (let i = 0; i < 3; i += 1) {
    const got = partsOf(ms);
    const asUtc = Date.UTC(
      got.year,
      got.month - 1,
      got.day,
      got.hour,
      got.minute,
      got.second
    );
    const target = Date.UTC(year, month - 1, day, hour, minute, second);
    ms += target - asUtc;
  }
  return new Date(ms);
}

function parseDateValue(
  raw: string,
  tzid: string | null,
  allDay: boolean,
  fallbackTz: string
): Date {
  const cleaned = raw.trim();
  if (allDay || cleaned.length === 8) {
    const y = Number(cleaned.slice(0, 4));
    const m = Number(cleaned.slice(4, 6));
    const d = Number(cleaned.slice(6, 8));
    return new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  }
  const y = Number(cleaned.slice(0, 4));
  const m = Number(cleaned.slice(4, 6));
  const d = Number(cleaned.slice(6, 8));
  const h = Number(cleaned.slice(9, 11) || "0");
  const mi = Number(cleaned.slice(11, 13) || "0");
  const s = Number(cleaned.slice(13, 15) || "0");
  if (cleaned.endsWith("Z")) {
    return new Date(Date.UTC(y, m - 1, d, h, mi, s));
  }
  return zonedLocalToUtc(y, m, d, h, mi, s, tzid || fallbackTz);
}

export function dayKeyInZone(ms: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(ms));
  const get = (type: string) =>
    parts.find((part) => part.type === type)?.value || "00";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function parseRrule(rrule: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of rrule.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) {
      continue;
    }
    out[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1);
  }
  return out;
}

function addDaysUtc(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 86400000);
}

function parseMailto(value: string): string | null {
  const trimmed = value.trim();
  const m = trimmed.match(/mailto:([^\s]+)/i);
  const raw = (m ? m[1] : trimmed).replace(/\\$/g, "").trim();
  if (!raw || !raw.includes("@")) {
    return null;
  }
  return raw.toLowerCase();
}

function parseAttendee(
  params: Record<string, string>,
  value: string
): RawAttendee | null {
  const email = parseMailto(value);
  if (!email) {
    return null;
  }
  const cutype = (params.CUTYPE || "INDIVIDUAL").toUpperCase();
  const cn = unescapeText(params.CN || "").trim() || email.split("@")[0] || email;
  return { email, cn, cutype };
}

function isPersonAttendee(att: RawAttendee): boolean {
  if (att.cutype === "RESOURCE" || att.cutype === "ROOM") {
    return false;
  }
  if (att.email.includes("@group.calendar.google.com")) {
    return false;
  }
  if (att.email.includes("@resource.calendar.google.com")) {
    return false;
  }
  return true;
}

function labelForEmail(email: string, cn: string): string {
  if (cn && !cn.includes("@") && cn.toLowerCase() !== email) {
    return cn;
  }
  const local = email.split("@")[0] || email;
  return local.replace(/\./g, " ");
}

function expandRrule(
  event: RawEvent,
  fallbackTz: string,
  rangeEndMs: number
): IcalOccurrence[] {
  if (!event.rrule) {
    return [];
  }
  const start = parseDateValue(
    event.dtStartRaw,
    event.dtStartTzid,
    event.dtStartAllDay,
    fallbackTz
  );
  const end = event.dtEndRaw
    ? parseDateValue(
        event.dtEndRaw,
        event.dtEndTzid,
        event.dtEndAllDay,
        fallbackTz
      )
    : new Date(start.getTime() + (event.dtStartAllDay ? 86400000 : 3600000));
  const durationMs = Math.max(0, end.getTime() - start.getTime());
  const rule = parseRrule(event.rrule);
  const freq = (rule.FREQ || "").toUpperCase();
  const interval = Math.max(1, Number(rule.INTERVAL || "1") || 1);
  const count = rule.COUNT ? Math.min(MAX_OCCURRENCES_PER_SERIES, Number(rule.COUNT)) : null;
  let untilMs = rangeEndMs;
  if (rule.UNTIL) {
    const untilAllDay = rule.UNTIL.length === 8;
    const until = parseDateValue(rule.UNTIL, null, untilAllDay, fallbackTz);
    untilMs = Math.min(untilMs, until.getTime());
  }
  const byDay = (rule.BYDAY || "")
    .split(",")
    .map((d) => d.trim().toUpperCase())
    .filter(Boolean)
    .map((d) => WEEKDAY_MAP[d.slice(-2)])
    .filter((d) => d !== undefined) as number[];

  const exKeys = new Set(
    event.exdates.map((raw) => {
      const allDay = raw.length === 8;
      const dt = parseDateValue(raw, event.dtStartTzid, allDay, fallbackTz);
      return dayKeyInZone(dt.getTime(), fallbackTz);
    })
  );

  const out: IcalOccurrence[] = [];
  const pushOcc = (occStart: Date) => {
    if (occStart.getTime() > untilMs) {
      return;
    }
    const key = dayKeyInZone(occStart.getTime(), fallbackTz);
    if (exKeys.has(key)) {
      return;
    }
    out.push({
      uid: event.uid,
      summary: event.summary,
      startMs: occStart.getTime(),
      endMs: occStart.getTime() + durationMs,
      allDay: event.dtStartAllDay,
      dayKey: key,
    });
  };

  if (freq === "DAILY") {
    let cursor = new Date(start.getTime());
    let n = 0;
    while (cursor.getTime() <= untilMs && n < (count ?? MAX_OCCURRENCES_PER_SERIES)) {
      pushOcc(cursor);
      cursor = addDaysUtc(cursor, interval);
      n += 1;
    }
    return out;
  }

  if (freq === "YEARLY") {
    const yearly: IcalOccurrence[] = [];
    const baseY = Number(event.dtStartRaw.slice(0, 4));
    const mo = Number(event.dtStartRaw.slice(4, 6));
    const d = Number(event.dtStartRaw.slice(6, 8));
    const h = Number(event.dtStartRaw.slice(9, 11) || "0");
    const mi = Number(event.dtStartRaw.slice(11, 13) || "0");
    const s = Number(event.dtStartRaw.slice(13, 15) || "0");
    for (let n = 0; n < (count ?? 40); n += 1) {
      const y = baseY + n * interval;
      const occ = event.dtStartAllDay
        ? new Date(Date.UTC(y, mo - 1, d, 12, 0, 0))
        : event.dtStartRaw.endsWith("Z")
          ? new Date(Date.UTC(y, mo - 1, d, h, mi, s))
          : zonedLocalToUtc(
              y,
              mo,
              d,
              h,
              mi,
              s,
              event.dtStartTzid || fallbackTz
            );
      if (occ.getTime() > untilMs) {
        break;
      }
      const key = dayKeyInZone(occ.getTime(), fallbackTz);
      if (!exKeys.has(key)) {
        yearly.push({
          uid: event.uid,
          summary: event.summary,
          startMs: occ.getTime(),
          endMs: occ.getTime() + durationMs,
          allDay: event.dtStartAllDay,
          dayKey: key,
        });
      }
    }
    return yearly;
  }

  if (freq === "MONTHLY") {
    const monthly: IcalOccurrence[] = [];
    const baseY = Number(event.dtStartRaw.slice(0, 4));
    const baseMo = Number(event.dtStartRaw.slice(4, 6));
    const d = Number(event.dtStartRaw.slice(6, 8));
    const h = Number(event.dtStartRaw.slice(9, 11) || "0");
    const mi = Number(event.dtStartRaw.slice(11, 13) || "0");
    const s = Number(event.dtStartRaw.slice(13, 15) || "0");
    for (let n = 0; n < (count ?? MAX_OCCURRENCES_PER_SERIES); n += 1) {
      const totalMonths = baseMo - 1 + n * interval;
      const y = baseY + Math.floor(totalMonths / 12);
      const mo = (totalMonths % 12) + 1;
      const occ = event.dtStartAllDay
        ? new Date(Date.UTC(y, mo - 1, d, 12, 0, 0))
        : event.dtStartRaw.endsWith("Z")
          ? new Date(Date.UTC(y, mo - 1, d, h, mi, s))
          : zonedLocalToUtc(y, mo, d, h, mi, s, event.dtStartTzid || fallbackTz);
      if (occ.getTime() > untilMs) {
        break;
      }
      const key = dayKeyInZone(occ.getTime(), fallbackTz);
      if (!exKeys.has(key)) {
        monthly.push({
          uid: event.uid,
          summary: event.summary,
          startMs: occ.getTime(),
          endMs: occ.getTime() + durationMs,
          allDay: event.dtStartAllDay,
          dayKey: key,
        });
      }
    }
    return monthly;
  }

  // WEEKLY (most common in Google exports) — step by weeks, not days.
  const startKey = dayKeyInZone(start.getTime(), fallbackTz);
  const [sy, smo, sd] = startKey.split("-").map(Number);
  const startDayUtc = new Date(Date.UTC(sy, smo - 1, sd));
  const startDow = startDayUtc.getUTCDay();
  const weekdays = byDay.length ? byDay : [startDow];
  const h = Number(event.dtStartRaw.slice(9, 11) || "0");
  const mi = Number(event.dtStartRaw.slice(11, 13) || "0");
  const s = Number(event.dtStartRaw.slice(13, 15) || "0");
  const limit = count ?? MAX_OCCURRENCES_PER_SERIES;
  // Anchor at the Sunday (UTC date math) of the DTSTART week.
  const weekAnchor = addDaysUtc(startDayUtc, -startDow);
  const maxWeeks = Math.ceil((untilMs - weekAnchor.getTime()) / (7 * 86400000)) + 2;

  for (let w = 0; w < maxWeeks && out.length < limit; w += interval) {
    for (const dow of weekdays) {
      if (out.length >= limit) {
        break;
      }
      const dayUtc = addDaysUtc(weekAnchor, w * 7 + dow);
      let occStart: Date;
      if (event.dtStartAllDay) {
        occStart = new Date(
          Date.UTC(
            dayUtc.getUTCFullYear(),
            dayUtc.getUTCMonth(),
            dayUtc.getUTCDate(),
            12,
            0,
            0
          )
        );
      } else if (event.dtStartRaw.endsWith("Z")) {
        occStart = new Date(
          Date.UTC(
            dayUtc.getUTCFullYear(),
            dayUtc.getUTCMonth(),
            dayUtc.getUTCDate(),
            start.getUTCHours(),
            start.getUTCMinutes(),
            start.getUTCSeconds()
          )
        );
      } else {
        occStart = zonedLocalToUtc(
          dayUtc.getUTCFullYear(),
          dayUtc.getUTCMonth() + 1,
          dayUtc.getUTCDate(),
          h,
          mi,
          s,
          event.dtStartTzid || fallbackTz
        );
      }
      if (occStart.getTime() + 1000 < start.getTime()) {
        continue;
      }
      if (occStart.getTime() > untilMs) {
        continue;
      }
      pushOcc(occStart);
    }
  }
  return out;
}

function parseEvents(icsText: string): {
  calendarName: string;
  timeZone: string;
  events: RawEvent[];
} {
  const unfolded = unfoldIcs(icsText);
  const lines = unfolded.split(/\n/);
  let calendarName = "Calendar";
  let timeZone = "America/New_York";
  const events: RawEvent[] = [];
  let current: Partial<RawEvent> | null = null;
  let inEvent = false;

  for (const line of lines) {
    if (!line || line.startsWith(" ")) {
      continue;
    }
    const { name, params, value } = splitProp(line);
    if (name === "X-WR-CALNAME") {
      calendarName = unescapeText(value);
      continue;
    }
    if (name === "X-WR-TIMEZONE") {
      timeZone = value || timeZone;
      continue;
    }
    if (name === "BEGIN" && value === "VEVENT") {
      inEvent = true;
      current = {
        uid: "",
        summary: "(no title)",
        dtStartRaw: "",
        dtStartTzid: null,
        dtStartAllDay: false,
        dtEndRaw: null,
        dtEndTzid: null,
        dtEndAllDay: false,
        rrule: null,
        exdates: [],
        recurrenceIdRaw: null,
        recurrenceIdTzid: null,
        attendees: [],
        organizer: null,
      };
      continue;
    }
    if (!inEvent || !current) {
      continue;
    }
    if (name === "END" && value === "VEVENT") {
      if (current.dtStartRaw) {
        events.push(current as RawEvent);
      }
      current = null;
      inEvent = false;
      continue;
    }
    if (name === "UID") {
      current.uid = value;
    } else if (name === "SUMMARY") {
      current.summary = unescapeText(value) || "(no title)";
    } else if (name === "DTSTART") {
      current.dtStartRaw = value;
      current.dtStartTzid = params.TZID || null;
      current.dtStartAllDay = params.VALUE === "DATE" || value.length === 8;
    } else if (name === "DTEND") {
      current.dtEndRaw = value;
      current.dtEndTzid = params.TZID || null;
      current.dtEndAllDay = params.VALUE === "DATE" || value.length === 8;
    } else if (name === "RRULE") {
      current.rrule = value;
    } else if (name === "EXDATE") {
      current.exdates = current.exdates || [];
      for (const part of value.split(",")) {
        if (part.trim()) {
          current.exdates.push(part.trim());
        }
      }
    } else if (name === "RECURRENCE-ID") {
      current.recurrenceIdRaw = value;
      current.recurrenceIdTzid = params.TZID || null;
    } else if (name === "ATTENDEE") {
      const att = parseAttendee(params, value);
      if (att) {
        current.attendees = current.attendees || [];
        current.attendees.push(att);
      }
    } else if (name === "ORGANIZER") {
      current.organizer = parseAttendee(params, value);
    }
  }

  return { calendarName, timeZone, events };
}

/**
 * Parse an ICS document into concrete day-level occurrences.
 * Recurring masters are expanded; RECURRENCE-ID exceptions replace that day.
 */
export function parseIcsToOccurrences(
  icsText: string,
  options?: { rangeEndMs?: number }
): IcalParseResult {
  const { calendarName, timeZone, events } = parseEvents(icsText);
  const rangeEndMs =
    options?.rangeEndMs ??
    Date.UTC(new Date().getUTCFullYear() + 2, 11, 31, 23, 59, 59);

  const exceptionKeys = new Set<string>();
  for (const event of events) {
    if (!event.recurrenceIdRaw) {
      continue;
    }
    const rid = parseDateValue(
      event.recurrenceIdRaw,
      event.recurrenceIdTzid,
      event.recurrenceIdRaw.length === 8,
      timeZone
    );
    exceptionKeys.add(`${event.uid}|${dayKeyInZone(rid.getTime(), timeZone)}`);
  }

  const occurrences: IcalOccurrence[] = [];
  let expandedCount = 0;

  for (const event of events) {
    if (event.rrule) {
      const series = expandRrule(event, timeZone, rangeEndMs);
      for (const occ of series) {
        if (exceptionKeys.has(`${occ.uid}|${occ.dayKey}`)) {
          continue;
        }
        occurrences.push(occ);
      }
      expandedCount += series.length;
      continue;
    }
    // One-off or RECURRENCE-ID exception instance
    const start = parseDateValue(
      event.dtStartRaw,
      event.dtStartTzid,
      event.dtStartAllDay,
      timeZone
    );
    const end = event.dtEndRaw
      ? parseDateValue(
          event.dtEndRaw,
          event.dtEndTzid,
          event.dtEndAllDay,
          timeZone
        )
      : new Date(start.getTime() + (event.dtStartAllDay ? 86400000 : 3600000));
    occurrences.push({
      uid: event.uid,
      summary: event.summary,
      startMs: start.getTime(),
      endMs: end.getTime(),
      allDay: event.dtStartAllDay,
      dayKey: dayKeyInZone(start.getTime(), timeZone),
    });
  }

  occurrences.sort((a, b) => a.startMs - b.startMs);

  const peopleMaps = new Map<string, Map<string, IcalPerson>>();
  const summaryByUid: Record<string, string> = {};
  const emailCounts = new Map<string, number>();

  for (const event of events) {
    if (!event.uid) {
      continue;
    }
    if (event.summary && !summaryByUid[event.uid]) {
      summaryByUid[event.uid] = event.summary;
    }
    let map = peopleMaps.get(event.uid);
    if (!map) {
      map = new Map();
      peopleMaps.set(event.uid, map);
    }
    const add = (att: RawAttendee | null | undefined) => {
      if (!att || !isPersonAttendee(att)) {
        return;
      }
      emailCounts.set(att.email, (emailCounts.get(att.email) || 0) + 1);
      if (!map!.has(att.email)) {
        map!.set(att.email, {
          id: att.email,
          label: labelForEmail(att.email, att.cn),
        });
      }
    };
    add(event.organizer);
    for (const att of event.attendees) {
      add(att);
    }
  }

  let ownerEmail: string | null = null;
  if (calendarName.includes("@")) {
    ownerEmail = calendarName.trim().toLowerCase();
  } else {
    let best = 0;
    Array.from(emailCounts.entries()).forEach(([email, count]) => {
      if (count > best) {
        best = count;
        ownerEmail = email;
      }
    });
  }

  const peopleByUid: Record<string, IcalPerson[]> = {};
  Array.from(peopleMaps.entries()).forEach(([uid, map]) => {
    peopleByUid[uid] = Array.from(map.values()).sort((a, b) =>
      a.label.localeCompare(b.label)
    );
  });

  return {
    calendarName,
    timeZone,
    occurrences,
    sourceEventCount: events.length,
    expandedCount,
    ownerEmail,
    peopleByUid,
    summaryByUid,
  };
}

export function colorForSummary(summary: string): string {
  let hash = 0;
  for (let i = 0; i < summary.length; i += 1) {
    hash = (hash * 33 + summary.charCodeAt(i)) >>> 0;
  }
  const hue = hash % 360;
  const sat = 55 + (hash % 25);
  const lit = 42 + (hash % 18);
  return `hsl(${hue} ${sat}% ${lit}%)`;
}

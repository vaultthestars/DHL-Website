/** Shared family-tree sheet model (server + client-compatible shapes). */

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

export type RelationKind = "parent" | "spouse" | "sibling";

export type TreeRelation = {
  id: string;
  kind: RelationKind;
  fromId: string;
  toId: string;
  past: boolean;
};

export type PersonNode = {
  id: string;
  siblingOrder: number;
  displayName: string;
  thumbnailId: string | null;
  galleryIds: string[];
  fields: Record<string, unknown>;
  x?: number;
  y?: number;
  generation?: number;
  /** Form / sheet provenance (text only). */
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

export const PEOPLE_TAB = "People";
/** Tree edges (parent / spouse / sibling) — never written by form sync. */
export const STRUCTURE_TAB = "Structure";
/** Legacy name; still read if Structure is empty. */
export const RELATIONS_TAB = "Relations";
export const SCHEMA_TAB = "Schema";
export const FORM_RESPONSES_TAB = "Form Responses 1";

export const PEOPLE_FIXED_HEADERS = [
  "person_id",
  "display_name",
  "sibling_order",
  "generation",
  "x",
  "y",
  "thumbnail_id",
  "gallery_ids",
  "source",
  "form_timestamp",
  "parent_1_name",
  "parent_2_name",
  "spouse_name",
] as const;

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

/** Case/spacing-insensitive cell lookup for dynamic schema labels. */
export function cellValue(
  cells: Record<string, string>,
  ...labels: string[]
): string {
  for (const label of labels) {
    if (!label) {
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(cells, label) && cells[label] != null) {
      return String(cells[label]);
    }
  }
  const wants = new Set(
    labels.map((l) => normalizeHeader(l)).filter(Boolean)
  );
  for (const [key, value] of Object.entries(cells)) {
    if (wants.has(normalizeHeader(key))) {
      return String(value ?? "");
    }
  }
  return "";
}

export function newId(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `n_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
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

export function fieldHeaders(schema: SchemaField[]): string[] {
  const headers: string[] = [];
  for (const field of schema) {
    if (field.type === "photo" || field.type === "video") {
      continue;
    }
    if (field.type === "daterange") {
      headers.push(`${field.label} start`, `${field.label} end`);
      continue;
    }
    headers.push(field.label);
  }
  return headers;
}

export function peopleHeaders(schema: SchemaField[]): string[] {
  return [...PEOPLE_FIXED_HEADERS, ...fieldHeaders(schema)];
}

export function serializeFieldValue(
  field: SchemaField,
  value: unknown
): Record<string, string> {
  if (field.type === "photo" || field.type === "video") {
    return {};
  }
  if (field.type === "daterange") {
    const range = (value as { start?: string; end?: string }) || {};
    return {
      [`${field.label} start`]: range.start || "",
      [`${field.label} end`]: range.end || "",
    };
  }
  if (field.type === "stringlist") {
    return {
      [field.label]: Array.isArray(value)
        ? (value as string[]).filter(Boolean).join("; ")
        : "",
    };
  }
  if (field.type === "citylist") {
    if (!Array.isArray(value)) {
      return { [field.label]: "" };
    }
    return {
      [field.label]: (value as CityStay[])
        .map((s) =>
          [s.city, s.start, s.end].filter(Boolean).join("|")
        )
        .filter(Boolean)
        .join("; "),
    };
  }
  return { [field.label]: value == null ? "" : String(value) };
}

export function parseFieldValue(
  field: SchemaField,
  cells: Record<string, string>
): unknown {
  if (field.type === "photo" || field.type === "video") {
    return undefined;
  }
  if (field.type === "daterange") {
    return {
      start: cellValue(cells, `${field.label} start`),
      end: cellValue(cells, `${field.label} end`),
    };
  }
  if (field.type === "stringlist") {
    const raw = cellValue(cells, field.label);
    return raw
      ? raw
          .split(/;|\n/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
  }
  if (field.type === "citylist") {
    const raw = cellValue(cells, field.label);
    if (!raw.trim()) {
      return [];
    }
    // Support both `City|start|end; City|start|end` and
    // `City|start|end|City|start|end` (common in form answers).
    if (raw.includes(";")) {
      return raw.split(/;/).map((chunk) => {
        const [city = "", start = "", end = ""] = chunk
          .split("|")
          .map((s) => s.trim());
        return { city, start, end } satisfies CityStay;
      });
    }
    const parts = raw.split("|").map((s) => s.trim());
    const stays: CityStay[] = [];
    for (let i = 0; i < parts.length; i += 3) {
      const city = parts[i] || "";
      if (!city) {
        continue;
      }
      stays.push({
        city,
        start: parts[i + 1] || "",
        end: parts[i + 2] || "",
      });
    }
    return stays;
  }
  if (field.type === "number") {
    const raw = cellValue(cells, field.label);
    const n = Number(raw);
    return raw && Number.isFinite(n) ? n : "";
  }
  return cellValue(cells, field.label);
}

/**
 * Build a display name from whatever name-like text fields exist in the
 * live schema (Edit fields), not a fixed id list.
 */
export function displayNameFromRow(
  cells: Record<string, string>,
  schema: SchemaField[]
): string {
  const explicit =
    cellValue(cells, "display_name", "Display name", "Name").trim();
  if (explicit) {
    return explicit;
  }
  const nameFields = schema.filter(
    (f) =>
      (f.type === "text" || f.type === "longtext") &&
      /name/i.test(f.label) &&
      !/file|user|user.?name|parent|spouse|sibling/i.test(f.label)
  );
  const rank = (label: string) => {
    const k = normalizeHeader(label);
    if (/\bfirst\b/.test(k)) {
      return 0;
    }
    if (/\bmiddle\b/.test(k)) {
      return 1;
    }
    if (/\blast\b|\bfamily\b|\bsur/.test(k)) {
      return 2;
    }
    return 3;
  };
  const parts = [...nameFields]
    .sort((a, b) => rank(a.label) - rank(b.label))
    .map((f) => cellValue(cells, f.label).trim())
    .filter(Boolean);
  if (parts.length) {
    return parts.join(" ");
  }
  return "Unnamed";
}

export function normalizeHeader(value: string): string {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, " ");
}

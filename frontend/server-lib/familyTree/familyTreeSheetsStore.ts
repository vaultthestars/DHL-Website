import {
  FORM_RESPONSES_TAB,
  PEOPLE_TAB,
  RELATIONS_TAB,
  SCHEMA_TAB,
  defaultSchema,
  displayNameFromRow,
  emptyTree,
  fieldHeaders,
  newId,
  normalizeHeader,
  parseFieldValue,
  peopleHeaders,
  serializeFieldValue,
  type FamilyTreeData,
  type PersonNode,
  type RelationKind,
  type SchemaField,
  type TreeRelation,
} from "./familyTreeModel";
import {
  clearAndWriteValues,
  ensureTabs,
  getSpreadsheetMeta,
  getValues,
} from "./sheetsClient";
import {
  getFamilyTreeSheetId,
  getSheetsAuthMode,
  getSheetsCredentialsStatus,
} from "./sheetsAuth";

function rowsToObjects(rows: string[][]): Record<string, string>[] {
  if (!rows.length) {
    return [];
  }
  const headers = rows[0].map((h) => String(h || "").trim());
  return rows.slice(1).map((row) => {
    const obj: Record<string, string> = {};
    headers.forEach((header, i) => {
      if (!header) {
        return;
      }
      obj[header] = row[i] ?? "";
    });
    return obj;
  });
}

function findHeader(
  cells: Record<string, string>,
  candidates: string[]
): string {
  const entries = Object.entries(cells);
  for (const candidate of candidates) {
    const want = normalizeHeader(candidate);
    for (const [key, value] of entries) {
      if (normalizeHeader(key) === want) {
        return value;
      }
    }
  }
  return "";
}

function parseSchema(rows: string[][]): SchemaField[] {
  const objects = rowsToObjects(rows);
  if (!objects.length) {
    return defaultSchema();
  }
  const fields: SchemaField[] = [];
  for (const row of objects) {
    const id = (row.field_id || row.id || "").trim();
    const label = (row.label || "").trim();
    const type = (row.type || "text").trim() as SchemaField["type"];
    if (!id || !label) {
      continue;
    }
    fields.push({ id, label, type });
  }
  return fields.length ? fields : defaultSchema();
}

function personFromCells(
  cells: Record<string, string>,
  schema: SchemaField[]
): PersonNode {
  const id =
    (cells.person_id || findHeader(cells, ["person_id", "id"])).trim() ||
    newId();
  const fields: Record<string, unknown> = {};
  for (const field of schema) {
    if (field.type === "photo" || field.type === "video") {
      continue;
    }
    fields[field.id] = parseFieldValue(field, cells);
  }
  const galleryRaw =
    cells.gallery_ids || findHeader(cells, ["gallery_ids", "gallery"]);
  const siblingOrder = Number(
    cells.sibling_order || findHeader(cells, ["sibling_order"]) || 0
  );
  const generation = Number(
    cells.generation || findHeader(cells, ["generation"]) || 0
  );
  const xRaw = cells.x || findHeader(cells, ["x"]);
  const yRaw = cells.y || findHeader(cells, ["y"]);
  return {
    id,
    siblingOrder: Number.isFinite(siblingOrder) ? siblingOrder : 0,
    displayName: displayNameFromRow(cells, schema),
    thumbnailId:
      (cells.thumbnail_id || findHeader(cells, ["thumbnail_id"])).trim() ||
      null,
    galleryIds: galleryRaw
      ? galleryRaw
          .split(/[,;]/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [],
    fields,
    x: xRaw !== "" && Number.isFinite(Number(xRaw)) ? Number(xRaw) : undefined,
    y: yRaw !== "" && Number.isFinite(Number(yRaw)) ? Number(yRaw) : undefined,
    generation: Number.isFinite(generation) ? generation : 0,
    source: (cells.source || "").trim() || undefined,
    formTimestamp:
      (
        cells.form_timestamp ||
        findHeader(cells, ["form_timestamp", "Timestamp", "timestamp"])
      ).trim() || undefined,
    parent1Name:
      (
        cells.parent_1_name ||
        findHeader(cells, [
          "parent_1_name",
          "Parent 1 name",
          "Mother's name",
          "Mother name",
          "Your mother's name",
        ])
      ).trim() || undefined,
    parent2Name:
      (
        cells.parent_2_name ||
        findHeader(cells, [
          "parent_2_name",
          "Parent 2 name",
          "Father's name",
          "Father name",
          "Your father's name",
        ])
      ).trim() || undefined,
    spouseName:
      (
        cells.spouse_name ||
        findHeader(cells, ["spouse_name", "Spouse name", "Spouse"])
      ).trim() || undefined,
  };
}

function parseRelations(rows: string[][]): TreeRelation[] {
  const objects = rowsToObjects(rows);
  const out: TreeRelation[] = [];
  for (const row of objects) {
    const id = (row.relation_id || row.id || newId()).trim();
    const kind = (row.kind || "").trim() as RelationKind;
    const fromId = (row.from_id || row.fromId || "").trim();
    const toId = (row.to_id || row.toId || "").trim();
    if (!fromId || !toId) {
      continue;
    }
    if (kind !== "parent" && kind !== "spouse" && kind !== "sibling") {
      continue;
    }
    const pastRaw = (row.past || "").trim().toLowerCase();
    out.push({
      id,
      kind,
      fromId,
      toId,
      past: pastRaw === "true" || pastRaw === "1" || pastRaw === "yes",
    });
  }
  return out;
}

function personNameKey(name: string): string {
  return normalizeHeader(name);
}

function resolveNameLinks(data: FamilyTreeData): FamilyTreeData {
  const byName = new Map<string, string>();
  for (const node of data.nodes) {
    byName.set(personNameKey(node.displayName), node.id);
    const first = String(node.fields.en_first || "").trim();
    const last = String(node.fields.en_last || "").trim();
    if (first || last) {
      byName.set(personNameKey(`${first} ${last}`), node.id);
    }
  }

  const relations = [...data.relations];
  const hasParent = (childId: string, parentId: string) =>
    relations.some(
      (r) =>
        r.kind === "parent" && r.fromId === parentId && r.toId === childId
    );
  const hasSpouse = (a: string, b: string) =>
    relations.some(
      (r) =>
        r.kind === "spouse" &&
        ((r.fromId === a && r.toId === b) || (r.fromId === b && r.toId === a))
    );

  for (const node of data.nodes) {
    for (const parentName of [node.parent1Name, node.parent2Name]) {
      if (!parentName) {
        continue;
      }
      const parentId = byName.get(personNameKey(parentName));
      if (parentId && parentId !== node.id && !hasParent(node.id, parentId)) {
        relations.push({
          id: newId(),
          kind: "parent",
          fromId: parentId,
          toId: node.id,
          past: false,
        });
      }
    }
    if (node.spouseName) {
      const spouseId = byName.get(personNameKey(node.spouseName));
      if (
        spouseId &&
        spouseId !== node.id &&
        !hasSpouse(node.id, spouseId)
      ) {
        relations.push({
          id: newId(),
          kind: "spouse",
          fromId: node.id,
          toId: spouseId,
          past: false,
        });
      }
    }
  }

  return { ...data, relations };
}

const FORM_SKIP_HEADERS = new Set(
  [
    "timestamp",
    "form_timestamp",
    "email address",
    "email",
    "score",
  ].map(normalizeHeader)
);

function slugFieldId(label: string): string {
  const slug = normalizeHeader(label).replace(/\s+/g, "_").replace(/[^a-z0-9_]/g, "");
  return slug || `field_${newId().slice(0, 8)}`;
}

/** Light type guess only used when a form column isn't already in Edit fields. */
function inferFieldType(label: string): SchemaField["type"] {
  const key = normalizeHeader(label);
  if (/\bcit(y|ies)\b/.test(key)) {
    return "citylist";
  }
  if (/\b(occupation|interest|hobby|hobbies)s?\b/.test(key)) {
    return "stringlist";
  }
  if (key.length > 24 || /\b(bio|biography|note|detail|favorite|about)\b/.test(key)) {
    return "longtext";
  }
  return "text";
}

function mergeSchemas(
  ...lists: Array<SchemaField[] | undefined | null>
): SchemaField[] {
  const next: SchemaField[] = [];
  const byLabel = new Map<string, SchemaField>();
  const usedIds = new Set<string>();
  for (const list of lists) {
    if (!list?.length) {
      continue;
    }
    for (const field of list) {
      const key = normalizeHeader(field.label);
      if (!key) {
        continue;
      }
      const existing = byLabel.get(key);
      if (existing) {
        // Prefer an already-configured Edit-fields type over a form guess.
        if (existing.type === "text" && field.type !== "text") {
          existing.type = field.type;
        }
        continue;
      }
      let id = field.id || slugFieldId(field.label);
      if (usedIds.has(id)) {
        id = `${id}_${newId().slice(0, 4)}`;
      }
      const copy = { ...field, id };
      next.push(copy);
      byLabel.set(key, copy);
      usedIds.add(id);
    }
  }
  return next.length ? next : defaultSchema();
}

/**
 * Attach form question titles onto the live Edit-fields schema.
 * `Label start` + `Label end` pairs become a daterange for any label.
 */
function extendSchemaFromFormHeaders(
  schema: SchemaField[],
  formHeaders: string[]
): SchemaField[] {
  const next = mergeSchemas(schema);
  const byLabel = new Map(
    next.map((f) => [normalizeHeader(f.label), f] as const)
  );
  const usedIds = new Set(next.map((f) => f.id));
  const startEnd = new Map<string, { start?: boolean; end?: boolean }>();

  for (const header of formHeaders) {
    const label = String(header || "").trim();
    if (!label || FORM_SKIP_HEADERS.has(normalizeHeader(label))) {
      continue;
    }
    const rangeMatch = label.match(/^(.+?)\s+(start|end)$/i);
    if (rangeMatch) {
      const base = rangeMatch[1].trim();
      const side = rangeMatch[2].toLowerCase() as "start" | "end";
      const entry = startEnd.get(normalizeHeader(base)) || {};
      entry[side] = true;
      startEnd.set(normalizeHeader(base), entry);
      if (!byLabel.has(normalizeHeader(base))) {
        // Wait until we know it's a start/end pair (or add as daterange eagerly).
      }
      continue;
    }
    if (byLabel.has(normalizeHeader(label))) {
      continue;
    }
    let id = slugFieldId(label);
    if (usedIds.has(id)) {
      id = `${id}_${newId().slice(0, 4)}`;
    }
    const field: SchemaField = {
      id,
      label,
      type: inferFieldType(label),
    };
    next.push(field);
    byLabel.set(normalizeHeader(label), field);
    usedIds.add(id);
  }

  startEnd.forEach((sides, baseKey) => {
    if (!sides.start && !sides.end) {
      return;
    }
    if (byLabel.has(baseKey)) {
      const existing = byLabel.get(baseKey)!;
      if (existing.type === "text" || existing.type === "longtext") {
        existing.type = "daterange";
      }
      return;
    }
    // Recover original casing from a header like "Lifespan start".
    const sample =
      formHeaders.find((h) =>
        normalizeHeader(h).startsWith(`${baseKey} `)
      ) || baseKey;
    const baseLabel = sample.replace(/\s+(start|end)$/i, "").trim() || baseKey;
    let id = slugFieldId(baseLabel);
    if (usedIds.has(id)) {
      id = `${id}_${newId().slice(0, 4)}`;
    }
    const field: SchemaField = {
      id,
      label: baseLabel,
      type: "daterange",
    };
    next.push(field);
    byLabel.set(baseKey, field);
    usedIds.add(id);
  });

  return next;
}

function mapFormRowToCells(
  formRow: Record<string, string>,
  schema: SchemaField[]
): Record<string, string> {
  // Keep every form answer under its question title so schema labels match.
  const cells: Record<string, string> = { ...formRow };
  cells.form_timestamp =
    findHeader(formRow, ["Timestamp", "timestamp", "form_timestamp"]) ||
    cells.form_timestamp ||
    "";
  cells.display_name =
    findHeader(formRow, ["display_name", "Display name", "Name"]) ||
    displayNameFromRow(cells, schema);
  cells.source = cells.source || "google_form";
  // Optional: only used if someone still puts relation names on the form.
  if (!cells.parent_1_name) {
    cells.parent_1_name = findHeader(formRow, [
      "Parent 1 name",
      "Mother's name",
      "Mother name",
    ]);
  }
  if (!cells.parent_2_name) {
    cells.parent_2_name = findHeader(formRow, [
      "Parent 2 name",
      "Father's name",
      "Father name",
    ]);
  }
  if (!cells.spouse_name) {
    cells.spouse_name = findHeader(formRow, [
      "Spouse name",
      "Spouse",
      "Partner name",
    ]);
  }
  return cells;
}

async function loadFormResponseRows(): Promise<{
  rows: string[][];
  tabTitle: string | null;
  availableTabs: string[];
}> {
  const meta = await getSpreadsheetMeta();
  const availableTabs = meta.sheets.map((s) => s.title);
  const formTabs = availableTabs.filter((title) =>
    /^form responses/i.test(title.trim())
  );
  const preferred = [
    FORM_RESPONSES_TAB,
    ...formTabs.filter((t) => t !== FORM_RESPONSES_TAB),
  ];
  for (const title of preferred) {
    if (!availableTabs.includes(title)) {
      continue;
    }
    const rows = await getValues(`${title}!A1:ZZ`);
    if (rows.length > 1) {
      return { rows, tabTitle: title, availableTabs };
    }
    if (rows.length === 1) {
      // Header-only — still the right tab.
      return { rows, tabTitle: title, availableTabs };
    }
  }
  return { rows: [], tabTitle: formTabs[0] || null, availableTabs };
}

function schemaToRows(schema: SchemaField[]): string[][] {
  return [
    ["field_id", "label", "type", "order"],
    ...schema.map((field, index) => [
      field.id,
      field.label,
      field.type,
      String(index),
    ]),
  ];
}

function peopleToRows(data: FamilyTreeData): string[][] {
  const headers = peopleHeaders(data.schema);
  const rows: string[][] = [headers];
  for (const node of data.nodes) {
    const cellMap: Record<string, string> = {
      person_id: node.id,
      display_name: node.displayName,
      sibling_order: String(node.siblingOrder ?? 0),
      generation: String(node.generation ?? 0),
      x: node.x == null ? "" : String(node.x),
      y: node.y == null ? "" : String(node.y),
      thumbnail_id: node.thumbnailId || "",
      gallery_ids: (node.galleryIds || []).join(","),
      source: node.source || "app",
      form_timestamp: node.formTimestamp || "",
      parent_1_name: node.parent1Name || "",
      parent_2_name: node.parent2Name || "",
      spouse_name: node.spouseName || "",
    };
    for (const field of data.schema) {
      Object.assign(
        cellMap,
        serializeFieldValue(field, node.fields[field.id])
      );
    }
    rows.push(headers.map((h) => cellMap[h] ?? ""));
  }
  return rows;
}

function relationsToRows(relations: TreeRelation[]): string[][] {
  return [
    ["relation_id", "kind", "from_id", "to_id", "past"],
    ...relations.map((r) => [
      r.id,
      r.kind,
      r.fromId,
      r.toId,
      r.past ? "true" : "false",
    ]),
  ];
}

export async function ensureFamilyTreeWorkbook(): Promise<void> {
  const canWrite = getSheetsAuthMode() === "service_account";
  if (canWrite) {
    await ensureTabs([PEOPLE_TAB, RELATIONS_TAB, SCHEMA_TAB]);
  }
  if (!canWrite) {
    return;
  }
  const schemaRows = await getValues(`${SCHEMA_TAB}!A1:Z`);
  if (!schemaRows.length) {
    await clearAndWriteValues(
      `${SCHEMA_TAB}!A1`,
      schemaToRows(defaultSchema())
    );
  }
  const peopleRows = await getValues(`${PEOPLE_TAB}!A1:ZZ`);
  if (!peopleRows.length) {
    const tree = emptyTree();
    await clearAndWriteValues(`${PEOPLE_TAB}!A1`, peopleToRows(tree));
    await clearAndWriteValues(
      `${RELATIONS_TAB}!A1`,
      relationsToRows(tree.relations)
    );
  }
}

function nodesFromTabRows(
  rows: string[][],
  schema: SchemaField[],
  sourceDefault: string
): PersonNode[] {
  const objects = rowsToObjects(rows);
  return objects
    .filter((row) => Object.values(row).some((v) => String(v || "").trim()))
    .map((row) => {
      const cells =
        sourceDefault === "google_form" ? mapFormRowToCells(row, schema) : row;
      return personFromCells(
        {
          ...cells,
          source: cells.source || sourceDefault,
          person_id: cells.person_id || newId(),
        },
        schema
      );
    });
}

export async function readFamilyTreeFromSheets(): Promise<FamilyTreeData> {
  await ensureFamilyTreeWorkbook();
  const [schemaRows, peopleRows, relationRows, formPack] = await Promise.all([
    getValues(`${SCHEMA_TAB}!A1:Z`).catch(() => [] as string[][]),
    getValues(`${PEOPLE_TAB}!A1:ZZ`).catch(() => [] as string[][]),
    getValues(`${RELATIONS_TAB}!A1:Z`).catch(() => [] as string[][]),
    loadFormResponseRows().catch(() => ({
      rows: [] as string[][],
      tabTitle: null as string | null,
      availableTabs: [] as string[],
    })),
  ]);
  let schema = parseSchema(schemaRows);
  const formHeaders = formPack.rows[0] || [];
  if (formHeaders.length) {
    schema = extendSchemaFromFormHeaders(schema, formHeaders);
  }
  let nodes = nodesFromTabRows(peopleRows, schema, "sheet");
  // Form-only workbook (or empty People): use Form Responses as people source.
  if (!nodes.length && formPack.rows.length > 1) {
    nodes = nodesFromTabRows(formPack.rows, schema, "google_form");
  }
  const relations = parseRelations(relationRows);
  const tree: FamilyTreeData = {
    schema,
    nodes: nodes.length ? nodes : emptyTree().nodes,
    relations,
    updatedAt: Date.now(),
  };
  return resolveNameLinks(tree);
}

export async function writeFamilyTreeToSheets(
  data: FamilyTreeData
): Promise<FamilyTreeData> {
  await ensureFamilyTreeWorkbook();
  const payload: FamilyTreeData = {
    ...data,
    schema: data.schema?.length ? data.schema : defaultSchema(),
    updatedAt: Date.now(),
  };
  await clearAndWriteValues(`${SCHEMA_TAB}!A1`, schemaToRows(payload.schema));
  await clearAndWriteValues(`${PEOPLE_TAB}!A1`, peopleToRows(payload));
  await clearAndWriteValues(
    `${RELATIONS_TAB}!A1`,
    relationsToRows(payload.relations || [])
  );
  return payload;
}

/**
 * Pull Google Form rows into People as metadata only.
 * - New names → new people (link them in the web app)
 * - Matching display names → merge fields onto the existing person
 * - Parent/spouse form questions are optional and not required
 */
export async function syncFormResponsesIntoPeople(opts?: {
  /** Live Edit-fields schema from the web app — wins over sheet defaults. */
  clientSchema?: SchemaField[];
}): Promise<{
  tree: FamilyTreeData;
  imported: number;
  skipped: number;
  formTab?: string | null;
}> {
  await ensureFamilyTreeWorkbook();
  const tree = await readFamilyTreeFromSheets();
  const formPack = await loadFormResponseRows();
  const formRows = formPack.rows;
  if (formRows.length <= 1) {
    const tabs = formPack.availableTabs.join(", ") || "(none)";
    throw new Error(
      `No form responses found${
        formPack.tabTitle ? ` in “${formPack.tabTitle}”` : ""
      }. Available tabs: ${tabs}. Link the Form to this spreadsheet and submit at least one response.`
    );
  }

  const formHeaders = formRows[0] || [];
  // Edit fields (client) → sheet schema → any new form question titles.
  const schema = extendSchemaFromFormHeaders(
    mergeSchemas(opts?.clientSchema, tree.schema),
    formHeaders
  );
  const formObjects = rowsToObjects(formRows);
  const seenTimestamps = new Set(
    tree.nodes
      .map((n) => n.formTimestamp)
      .filter((t): t is string => Boolean(t))
      .map((t) => normalizeHeader(t))
  );
  // Also match timestamps loosely (Sheets may reformat dates).
  const seenNameKeys = new Set(
    tree.nodes.map((n) => personNameKey(n.displayName))
  );

  let imported = 0;
  let skipped = 0;
  const nextNodes = [...tree.nodes];

  for (const formRow of formObjects) {
    const cells = mapFormRowToCells(formRow, schema);
    const stamp = cells.form_timestamp?.trim();
    const stampKey = stamp ? normalizeHeader(stamp) : "";
    const name = displayNameFromRow(cells, schema);
    const nameKey = personNameKey(name);
    if (stampKey && seenTimestamps.has(stampKey)) {
      skipped += 1;
      continue;
    }
    if (
      !Object.entries(cells).some(
        ([k, v]) =>
          !FORM_SKIP_HEADERS.has(normalizeHeader(k)) &&
          String(v || "").trim() &&
          normalizeHeader(k) !== "source" &&
          normalizeHeader(k) !== "display_name"
      )
    ) {
      skipped += 1;
      continue;
    }

    const fromForm = personFromCells(
      {
        ...cells,
        person_id: newId(),
        source: "google_form",
      },
      schema
    );

    // Prefer merging metadata onto an existing web person with the same name.
    const existingIdx =
      nameKey && nameKey !== "unnamed"
        ? nextNodes.findIndex((n) => personNameKey(n.displayName) === nameKey)
        : -1;
    if (existingIdx >= 0) {
      const prev = nextNodes[existingIdx];
      nextNodes[existingIdx] = {
        ...prev,
        displayName: fromForm.displayName || prev.displayName,
        fields: { ...prev.fields, ...fromForm.fields },
        formTimestamp: fromForm.formTimestamp || prev.formTimestamp,
        source: prev.source || fromForm.source,
        parent1Name: fromForm.parent1Name || prev.parent1Name,
        parent2Name: fromForm.parent2Name || prev.parent2Name,
        spouseName: fromForm.spouseName || prev.spouseName,
      };
      imported += 1;
      if (stampKey) {
        seenTimestamps.add(stampKey);
      }
      continue;
    }

    nextNodes.push(fromForm);
    if (stampKey) {
      seenTimestamps.add(stampKey);
    }
    seenNameKeys.add(personNameKey(fromForm.displayName));
    imported += 1;
  }

  const merged = resolveNameLinks({
    ...tree,
    schema,
    nodes: nextNodes,
    updatedAt: Date.now(),
  });
  if (getSheetsAuthMode() === "service_account") {
    const saved = await writeFamilyTreeToSheets(merged);
    return {
      tree: saved,
      imported,
      skipped,
      formTab: formPack.tabTitle,
    };
  }
  return {
    tree: merged,
    imported,
    skipped,
    formTab: formPack.tabTitle,
  };
}

export async function getFamilyTreeSheetsStatus(): Promise<{
  configured: boolean;
  canWrite?: boolean;
  mode?: string;
  reason?: string;
  spreadsheetId: string;
  title?: string;
  tabs?: string[];
}> {
  const creds = getSheetsCredentialsStatus();
  const spreadsheetId = getFamilyTreeSheetId();
  if (!creds.ok) {
    return {
      configured: false,
      mode: creds.mode,
      reason: creds.reason,
      spreadsheetId,
    };
  }
  try {
    const meta = await getSpreadsheetMeta();
    return {
      configured: true,
      canWrite: creds.canWrite,
      mode: creds.mode,
      spreadsheetId: meta.spreadsheetId,
      title: meta.title,
      tabs: meta.sheets.map((s) => s.title),
    };
  } catch (err) {
    return {
      configured: false,
      canWrite: creds.canWrite,
      mode: creds.mode,
      spreadsheetId,
      reason:
        err instanceof Error
          ? err.message
          : "Could not reach the spreadsheet. For an API key, share it as “Anyone with the link can view.”",
    };
  }
}

/** Exported for form setup UI — expected People headers for the linked form. */
export function expectedPeopleHeaders(schema?: SchemaField[]): string[] {
  return peopleHeaders(schema?.length ? schema : defaultSchema());
}

/** Metadata-only form questions — relationships stay in the web app. */
export function expectedFormFieldHints(schema?: SchemaField[]): string[] {
  const s = schema?.length ? schema : defaultSchema();
  return fieldHeaders(s);
}

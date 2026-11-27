"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// scripts/family-tree-handler.ts
var family_tree_handler_exports = {};
__export(family_tree_handler_exports, {
  default: () => handler
});
module.exports = __toCommonJS(family_tree_handler_exports);

// server-lib/familyTree/familyTreeModel.ts
var PEOPLE_TAB = "People";
var RELATIONS_TAB = "Relations";
var SCHEMA_TAB = "Schema";
var FORM_RESPONSES_TAB = "Form Responses 1";
var PEOPLE_FIXED_HEADERS = [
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
  "spouse_name"
];
function defaultSchema() {
  return [
    { id: "en_first", label: "English first name", type: "text" },
    { id: "en_middle", label: "English middle name", type: "text" },
    { id: "en_last", label: "English last name", type: "text" },
    { id: "zh_name", label: "Chinese name", type: "text" },
    { id: "lifespan", label: "Lifespan", type: "daterange" },
    { id: "cities", label: "Cities lived in", type: "citylist" },
    { id: "occupations", label: "Occupations", type: "stringlist" },
    { id: "other", label: "Other details", type: "longtext" }
  ];
}
function cellValue(cells, ...labels) {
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
function newId() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `n_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}
function emptyTree() {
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
        generation: 0
      }
    ],
    relations: [],
    updatedAt: Date.now()
  };
}
function fieldHeaders(schema) {
  const headers = [];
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
function peopleHeaders(schema) {
  return [...PEOPLE_FIXED_HEADERS, ...fieldHeaders(schema)];
}
function serializeFieldValue(field, value) {
  if (field.type === "photo" || field.type === "video") {
    return {};
  }
  if (field.type === "daterange") {
    const range = value || {};
    return {
      [`${field.label} start`]: range.start || "",
      [`${field.label} end`]: range.end || ""
    };
  }
  if (field.type === "stringlist") {
    return {
      [field.label]: Array.isArray(value) ? value.filter(Boolean).join("; ") : ""
    };
  }
  if (field.type === "citylist") {
    if (!Array.isArray(value)) {
      return { [field.label]: "" };
    }
    return {
      [field.label]: value.map(
        (s) => [s.city, s.start, s.end].filter(Boolean).join("|")
      ).filter(Boolean).join("; ")
    };
  }
  return { [field.label]: value == null ? "" : String(value) };
}
function parseFieldValue(field, cells) {
  if (field.type === "photo" || field.type === "video") {
    return void 0;
  }
  if (field.type === "daterange") {
    return {
      start: cellValue(cells, `${field.label} start`),
      end: cellValue(cells, `${field.label} end`)
    };
  }
  if (field.type === "stringlist") {
    const raw = cellValue(cells, field.label);
    return raw ? raw.split(/;|\n/).map((s) => s.trim()).filter(Boolean) : [];
  }
  if (field.type === "citylist") {
    const raw = cellValue(cells, field.label);
    if (!raw.trim()) {
      return [];
    }
    if (raw.includes(";")) {
      return raw.split(/;/).map((chunk) => {
        const [city = "", start = "", end = ""] = chunk.split("|").map((s) => s.trim());
        return { city, start, end };
      });
    }
    const parts = raw.split("|").map((s) => s.trim());
    const stays = [];
    for (let i = 0; i < parts.length; i += 3) {
      const city = parts[i] || "";
      if (!city) {
        continue;
      }
      stays.push({
        city,
        start: parts[i + 1] || "",
        end: parts[i + 2] || ""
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
function displayNameFromRow(cells, schema) {
  const explicit = cellValue(cells, "display_name", "Display name", "Name").trim();
  if (explicit) {
    return explicit;
  }
  const nameFields = schema.filter(
    (f) => (f.type === "text" || f.type === "longtext") && /name/i.test(f.label) && !/file|user|user.?name|parent|spouse|sibling/i.test(f.label)
  );
  const rank = (label) => {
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
  const parts = [...nameFields].sort((a, b) => rank(a.label) - rank(b.label)).map((f) => cellValue(cells, f.label).trim()).filter(Boolean);
  if (parts.length) {
    return parts.join(" ");
  }
  return "Unnamed";
}
function normalizeHeader(value) {
  return String(value || "").trim().toLowerCase().replace(/[\s_]+/g, " ");
}

// server-lib/familyTree/sheetsAuth.ts
var import_google_auth_library = require("google-auth-library");
var SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets";
var DEFAULT_FAMILY_TREE_SHEET_ID = "12EylE3fm83UhmpmZanB6BMtnrFAMHkZV5VMiJ5M398Y";
function getFamilyTreeSheetId() {
  return process.env.FAMILY_TREE_SHEET_ID?.trim() || DEFAULT_FAMILY_TREE_SHEET_ID;
}
function getSheetsApiKey() {
  const key = process.env.REACT_APP_GOOGLE_SHEETS_API_KEY?.trim() || process.env.GOOGLE_SHEETS_API_KEY?.trim() || "";
  return key || null;
}
function loadServiceAccountCredentials() {
  const rawJson = process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
  if (rawJson) {
    try {
      const decoded = rawJson.startsWith("{") ? rawJson : Buffer.from(rawJson, "base64").toString("utf8");
      return JSON.parse(decoded);
    } catch {
      return null;
    }
  }
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim();
  const key = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY?.trim();
  if (email && key) {
    return {
      type: "service_account",
      client_email: email,
      private_key: key.replace(/\\n/g, "\n")
    };
  }
  return null;
}
function getSheetsAuthMode() {
  if (loadServiceAccountCredentials()) {
    return "service_account";
  }
  if (getSheetsApiKey()) {
    return "api_key";
  }
  return "none";
}
function getSheetsCredentialsStatus() {
  const mode = getSheetsAuthMode();
  if (mode === "service_account") {
    return { ok: true, mode, canWrite: true };
  }
  if (mode === "api_key") {
    return {
      ok: true,
      mode,
      canWrite: false
    };
  }
  return {
    ok: false,
    mode: "none",
    reason: "Missing Google Sheets credentials. Set REACT_APP_GOOGLE_SHEETS_API_KEY (read, sheet must be shared \u201CAnyone with the link can view\u201D) or a service account JSON for read+write."
  };
}
function assertSheetsWriteAccess() {
  const status = getSheetsCredentialsStatus();
  if (!status.ok) {
    throw new Error(status.reason);
  }
  if (!status.canWrite) {
    throw new Error(
      "REACT_APP_GOOGLE_SHEETS_API_KEY can only read public sheets. To write People/Relations (or sync Forms back into People), add a Google service account (GOOGLE_SERVICE_ACCOUNT_JSON) and share the sheet with that email as Editor."
    );
  }
}
var authClientPromise = null;
async function getSheetsAuthClient() {
  if (!authClientPromise) {
    authClientPromise = (async () => {
      const credentials = loadServiceAccountCredentials();
      if (!credentials) {
        throw new Error(
          "Service account required for this Sheets operation"
        );
      }
      const auth = new import_google_auth_library.GoogleAuth({
        credentials,
        scopes: [SHEETS_SCOPE]
      });
      return await auth.getClient();
    })();
  }
  return authClientPromise;
}
async function sheetsAccessToken() {
  const client = await getSheetsAuthClient();
  const token = await client.getAccessToken();
  if (!token.token) {
    throw new Error("Failed to obtain Google Sheets access token");
  }
  return token.token;
}

// server-lib/familyTree/sheetsClient.ts
var SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets";
function withApiKey(url) {
  const key = getSheetsApiKey();
  if (!key) {
    return url;
  }
  const join = url.includes("?") ? "&" : "?";
  return `${url}${join}key=${encodeURIComponent(key)}`;
}
async function sheetsFetch(path, init) {
  const requireWrite = Boolean(init?.requireWrite);
  if (requireWrite) {
    assertSheetsWriteAccess();
  }
  const mode = getSheetsAuthMode();
  const headers = {
    "Content-Type": "application/json",
    ...init?.headers || {}
  };
  let url = `${SHEETS_API}${path}`;
  if (mode === "service_account") {
    const token = await sheetsAccessToken();
    headers.Authorization = `Bearer ${token}`;
  } else if (mode === "api_key") {
    url = withApiKey(url);
  } else {
    throw new Error("Google Sheets credentials are not configured");
  }
  const { requireWrite: _rw, ...rest } = init || {};
  return fetch(url, { ...rest, headers });
}
async function readError(res) {
  try {
    const body = await res.json();
    return body.error?.message || res.statusText || `HTTP ${res.status}`;
  } catch {
    return res.statusText || `HTTP ${res.status}`;
  }
}
function publicShareHint(message) {
  if (/PERMISSION_DENIED|permission|403|401|unauth/i.test(message)) {
    return `${message} \u2014 with an API key, set the sheet to \u201CAnyone with the link can view\u201D (or use a service account for private sheets).`;
  }
  return message;
}
async function getSpreadsheetMeta() {
  const id = getFamilyTreeSheetId();
  const res = await sheetsFetch(
    `/${id}?fields=spreadsheetId,properties.title,sheets.properties`
  );
  if (!res.ok) {
    throw new Error(publicShareHint(await readError(res)));
  }
  const data = await res.json();
  return {
    spreadsheetId: data.spreadsheetId,
    title: data.properties?.title || "Family tree",
    sheets: (data.sheets || []).map((s) => ({
      title: s.properties?.title || "",
      sheetId: s.properties?.sheetId ?? -1
    })).filter((s) => s.title && s.sheetId >= 0)
  };
}
async function ensureTabs(titles) {
  if (getSheetsAuthMode() !== "service_account") {
    return;
  }
  const meta = await getSpreadsheetMeta();
  const existing = new Set(meta.sheets.map((s) => s.title));
  const missing = titles.filter((t) => !existing.has(t));
  if (!missing.length) {
    return;
  }
  const id = getFamilyTreeSheetId();
  const res = await sheetsFetch(`/${id}:batchUpdate`, {
    method: "POST",
    requireWrite: true,
    body: JSON.stringify({
      requests: missing.map((title) => ({
        addSheet: { properties: { title } }
      }))
    })
  });
  if (!res.ok) {
    throw new Error(await readError(res));
  }
}
async function getValues(rangeA1) {
  const id = getFamilyTreeSheetId();
  const res = await sheetsFetch(
    `/${id}/values/${encodeURIComponent(rangeA1)}?valueRenderOption=FORMATTED_VALUE`
  );
  if (res.status === 400 || res.status === 404) {
    return [];
  }
  if (!res.ok) {
    throw new Error(publicShareHint(await readError(res)));
  }
  const data = await res.json();
  return (data.values || []).map(
    (row) => row.map((cell) => cell == null ? "" : String(cell))
  );
}
async function clearAndWriteValues(rangeA1, values) {
  assertSheetsWriteAccess();
  const id = getFamilyTreeSheetId();
  const clearRes = await sheetsFetch(
    `/${id}/values/${encodeURIComponent(rangeA1)}:clear`,
    { method: "POST", requireWrite: true, body: "{}" }
  );
  if (!clearRes.ok && clearRes.status !== 400) {
    throw new Error(await readError(clearRes));
  }
  if (!values.length) {
    return;
  }
  const putRes = await sheetsFetch(
    `/${id}/values/${encodeURIComponent(
      rangeA1
    )}?valueInputOption=USER_ENTERED`,
    {
      method: "PUT",
      requireWrite: true,
      body: JSON.stringify({ values })
    }
  );
  if (!putRes.ok) {
    throw new Error(await readError(putRes));
  }
}

// server-lib/familyTree/familyTreeSheetsStore.ts
function rowsToObjects(rows) {
  if (!rows.length) {
    return [];
  }
  const headers = rows[0].map((h) => String(h || "").trim());
  return rows.slice(1).map((row) => {
    const obj = {};
    headers.forEach((header, i) => {
      if (!header) {
        return;
      }
      obj[header] = row[i] ?? "";
    });
    return obj;
  });
}
function findHeader(cells, candidates) {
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
function parseSchema(rows) {
  const objects = rowsToObjects(rows);
  if (!objects.length) {
    return defaultSchema();
  }
  const fields = [];
  for (const row of objects) {
    const id = (row.field_id || row.id || "").trim();
    const label = (row.label || "").trim();
    const type = (row.type || "text").trim();
    if (!id || !label) {
      continue;
    }
    fields.push({ id, label, type });
  }
  return fields.length ? fields : defaultSchema();
}
function personFromCells(cells, schema) {
  const id = (cells.person_id || findHeader(cells, ["person_id", "id"])).trim() || newId();
  const fields = {};
  for (const field of schema) {
    if (field.type === "photo" || field.type === "video") {
      continue;
    }
    fields[field.id] = parseFieldValue(field, cells);
  }
  const galleryRaw = cells.gallery_ids || findHeader(cells, ["gallery_ids", "gallery"]);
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
    thumbnailId: (cells.thumbnail_id || findHeader(cells, ["thumbnail_id"])).trim() || null,
    galleryIds: galleryRaw ? galleryRaw.split(/[,;]/).map((s) => s.trim()).filter(Boolean) : [],
    fields,
    x: xRaw !== "" && Number.isFinite(Number(xRaw)) ? Number(xRaw) : void 0,
    y: yRaw !== "" && Number.isFinite(Number(yRaw)) ? Number(yRaw) : void 0,
    generation: Number.isFinite(generation) ? generation : 0,
    source: (cells.source || "").trim() || void 0,
    formTimestamp: (cells.form_timestamp || findHeader(cells, ["form_timestamp", "Timestamp", "timestamp"])).trim() || void 0,
    parent1Name: (cells.parent_1_name || findHeader(cells, [
      "parent_1_name",
      "Parent 1 name",
      "Mother's name",
      "Mother name",
      "Your mother's name"
    ])).trim() || void 0,
    parent2Name: (cells.parent_2_name || findHeader(cells, [
      "parent_2_name",
      "Parent 2 name",
      "Father's name",
      "Father name",
      "Your father's name"
    ])).trim() || void 0,
    spouseName: (cells.spouse_name || findHeader(cells, ["spouse_name", "Spouse name", "Spouse"])).trim() || void 0
  };
}
function parseRelations(rows) {
  const objects = rowsToObjects(rows);
  const out = [];
  for (const row of objects) {
    const id = (row.relation_id || row.id || newId()).trim();
    const kind = (row.kind || "").trim();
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
      past: pastRaw === "true" || pastRaw === "1" || pastRaw === "yes"
    });
  }
  return out;
}
function personNameKey(name) {
  return normalizeHeader(name);
}
function resolveNameLinks(data) {
  const byName = /* @__PURE__ */ new Map();
  for (const node of data.nodes) {
    byName.set(personNameKey(node.displayName), node.id);
    const first = String(node.fields.en_first || "").trim();
    const last = String(node.fields.en_last || "").trim();
    if (first || last) {
      byName.set(personNameKey(`${first} ${last}`), node.id);
    }
  }
  const relations = [...data.relations];
  const hasParent = (childId, parentId) => relations.some(
    (r) => r.kind === "parent" && r.fromId === parentId && r.toId === childId
  );
  const hasSpouse = (a, b) => relations.some(
    (r) => r.kind === "spouse" && (r.fromId === a && r.toId === b || r.fromId === b && r.toId === a)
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
          past: false
        });
      }
    }
    if (node.spouseName) {
      const spouseId = byName.get(personNameKey(node.spouseName));
      if (spouseId && spouseId !== node.id && !hasSpouse(node.id, spouseId)) {
        relations.push({
          id: newId(),
          kind: "spouse",
          fromId: node.id,
          toId: spouseId,
          past: false
        });
      }
    }
  }
  return { ...data, relations };
}
var FORM_SKIP_HEADERS = new Set(
  [
    "timestamp",
    "form_timestamp",
    "email address",
    "email",
    "score"
  ].map(normalizeHeader)
);
function slugFieldId(label) {
  const slug = normalizeHeader(label).replace(/\s+/g, "_").replace(/[^a-z0-9_]/g, "");
  return slug || `field_${newId().slice(0, 8)}`;
}
function inferFieldType(label) {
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
function mergeSchemas(...lists) {
  const next = [];
  const byLabel = /* @__PURE__ */ new Map();
  const usedIds = /* @__PURE__ */ new Set();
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
function extendSchemaFromFormHeaders(schema, formHeaders) {
  const next = mergeSchemas(schema);
  const byLabel = new Map(
    next.map((f) => [normalizeHeader(f.label), f])
  );
  const usedIds = new Set(next.map((f) => f.id));
  const startEnd = /* @__PURE__ */ new Map();
  for (const header of formHeaders) {
    const label = String(header || "").trim();
    if (!label || FORM_SKIP_HEADERS.has(normalizeHeader(label))) {
      continue;
    }
    const rangeMatch = label.match(/^(.+?)\s+(start|end)$/i);
    if (rangeMatch) {
      const base = rangeMatch[1].trim();
      const side = rangeMatch[2].toLowerCase();
      const entry = startEnd.get(normalizeHeader(base)) || {};
      entry[side] = true;
      startEnd.set(normalizeHeader(base), entry);
      if (!byLabel.has(normalizeHeader(base))) {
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
    const field = {
      id,
      label,
      type: inferFieldType(label)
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
      const existing = byLabel.get(baseKey);
      if (existing.type === "text" || existing.type === "longtext") {
        existing.type = "daterange";
      }
      return;
    }
    const sample = formHeaders.find(
      (h) => normalizeHeader(h).startsWith(`${baseKey} `)
    ) || baseKey;
    const baseLabel = sample.replace(/\s+(start|end)$/i, "").trim() || baseKey;
    let id = slugFieldId(baseLabel);
    if (usedIds.has(id)) {
      id = `${id}_${newId().slice(0, 4)}`;
    }
    const field = {
      id,
      label: baseLabel,
      type: "daterange"
    };
    next.push(field);
    byLabel.set(baseKey, field);
    usedIds.add(id);
  });
  return next;
}
function mapFormRowToCells(formRow, schema) {
  const cells = { ...formRow };
  cells.form_timestamp = findHeader(formRow, ["Timestamp", "timestamp", "form_timestamp"]) || cells.form_timestamp || "";
  cells.display_name = findHeader(formRow, ["display_name", "Display name", "Name"]) || displayNameFromRow(cells, schema);
  cells.source = cells.source || "google_form";
  if (!cells.parent_1_name) {
    cells.parent_1_name = findHeader(formRow, [
      "Parent 1 name",
      "Mother's name",
      "Mother name"
    ]);
  }
  if (!cells.parent_2_name) {
    cells.parent_2_name = findHeader(formRow, [
      "Parent 2 name",
      "Father's name",
      "Father name"
    ]);
  }
  if (!cells.spouse_name) {
    cells.spouse_name = findHeader(formRow, [
      "Spouse name",
      "Spouse",
      "Partner name"
    ]);
  }
  return cells;
}
async function loadFormResponseRows() {
  const meta = await getSpreadsheetMeta();
  const availableTabs = meta.sheets.map((s) => s.title);
  const formTabs = availableTabs.filter(
    (title) => /^form responses/i.test(title.trim())
  );
  const preferred = [
    FORM_RESPONSES_TAB,
    ...formTabs.filter((t) => t !== FORM_RESPONSES_TAB)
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
      return { rows, tabTitle: title, availableTabs };
    }
  }
  return { rows: [], tabTitle: formTabs[0] || null, availableTabs };
}
function schemaToRows(schema) {
  return [
    ["field_id", "label", "type", "order"],
    ...schema.map((field, index) => [
      field.id,
      field.label,
      field.type,
      String(index)
    ])
  ];
}
function peopleToRows(data) {
  const headers = peopleHeaders(data.schema);
  const rows = [headers];
  for (const node of data.nodes) {
    const cellMap = {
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
      spouse_name: node.spouseName || ""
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
function relationsToRows(relations) {
  return [
    ["relation_id", "kind", "from_id", "to_id", "past"],
    ...relations.map((r) => [
      r.id,
      r.kind,
      r.fromId,
      r.toId,
      r.past ? "true" : "false"
    ])
  ];
}
async function ensureFamilyTreeWorkbook() {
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
function nodesFromTabRows(rows, schema, sourceDefault) {
  const objects = rowsToObjects(rows);
  return objects.filter((row) => Object.values(row).some((v) => String(v || "").trim())).map((row) => {
    const cells = sourceDefault === "google_form" ? mapFormRowToCells(row, schema) : row;
    return personFromCells(
      {
        ...cells,
        source: cells.source || sourceDefault,
        person_id: cells.person_id || newId()
      },
      schema
    );
  });
}
async function readFamilyTreeFromSheets() {
  await ensureFamilyTreeWorkbook();
  const [schemaRows, peopleRows, relationRows, formPack] = await Promise.all([
    getValues(`${SCHEMA_TAB}!A1:Z`).catch(() => []),
    getValues(`${PEOPLE_TAB}!A1:ZZ`).catch(() => []),
    getValues(`${RELATIONS_TAB}!A1:Z`).catch(() => []),
    loadFormResponseRows().catch(() => ({
      rows: [],
      tabTitle: null,
      availableTabs: []
    }))
  ]);
  let schema = parseSchema(schemaRows);
  const formHeaders = formPack.rows[0] || [];
  if (formHeaders.length) {
    schema = extendSchemaFromFormHeaders(schema, formHeaders);
  }
  let nodes = nodesFromTabRows(peopleRows, schema, "sheet");
  if (!nodes.length && formPack.rows.length > 1) {
    nodes = nodesFromTabRows(formPack.rows, schema, "google_form");
  }
  const relations = parseRelations(relationRows);
  const tree = {
    schema,
    nodes: nodes.length ? nodes : emptyTree().nodes,
    relations,
    updatedAt: Date.now()
  };
  return resolveNameLinks(tree);
}
async function writeFamilyTreeToSheets(data) {
  await ensureFamilyTreeWorkbook();
  const payload = {
    ...data,
    schema: data.schema?.length ? data.schema : defaultSchema(),
    updatedAt: Date.now()
  };
  await clearAndWriteValues(`${SCHEMA_TAB}!A1`, schemaToRows(payload.schema));
  await clearAndWriteValues(`${PEOPLE_TAB}!A1`, peopleToRows(payload));
  await clearAndWriteValues(
    `${RELATIONS_TAB}!A1`,
    relationsToRows(payload.relations || [])
  );
  return payload;
}
async function syncFormResponsesIntoPeople(opts) {
  await ensureFamilyTreeWorkbook();
  const tree = await readFamilyTreeFromSheets();
  const formPack = await loadFormResponseRows();
  const formRows = formPack.rows;
  if (formRows.length <= 1) {
    const tabs = formPack.availableTabs.join(", ") || "(none)";
    throw new Error(
      `No form responses found${formPack.tabTitle ? ` in \u201C${formPack.tabTitle}\u201D` : ""}. Available tabs: ${tabs}. Link the Form to this spreadsheet and submit at least one response.`
    );
  }
  const formHeaders = formRows[0] || [];
  const schema = extendSchemaFromFormHeaders(
    mergeSchemas(opts?.clientSchema, tree.schema),
    formHeaders
  );
  const formObjects = rowsToObjects(formRows);
  const seenTimestamps = new Set(
    tree.nodes.map((n) => n.formTimestamp).filter((t) => Boolean(t)).map((t) => normalizeHeader(t))
  );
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
    if (!Object.entries(cells).some(
      ([k, v]) => !FORM_SKIP_HEADERS.has(normalizeHeader(k)) && String(v || "").trim() && normalizeHeader(k) !== "source" && normalizeHeader(k) !== "display_name"
    )) {
      skipped += 1;
      continue;
    }
    const fromForm = personFromCells(
      {
        ...cells,
        person_id: newId(),
        source: "google_form"
      },
      schema
    );
    const existingIdx = nameKey && nameKey !== "unnamed" ? nextNodes.findIndex((n) => personNameKey(n.displayName) === nameKey) : -1;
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
        spouseName: fromForm.spouseName || prev.spouseName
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
    updatedAt: Date.now()
  });
  if (getSheetsAuthMode() === "service_account") {
    const saved = await writeFamilyTreeToSheets(merged);
    return {
      tree: saved,
      imported,
      skipped,
      formTab: formPack.tabTitle
    };
  }
  return {
    tree: merged,
    imported,
    skipped,
    formTab: formPack.tabTitle
  };
}
async function getFamilyTreeSheetsStatus() {
  const creds = getSheetsCredentialsStatus();
  const spreadsheetId = getFamilyTreeSheetId();
  if (!creds.ok) {
    return {
      configured: false,
      mode: creds.mode,
      reason: creds.reason,
      spreadsheetId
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
      tabs: meta.sheets.map((s) => s.title)
    };
  } catch (err) {
    return {
      configured: false,
      canWrite: creds.canWrite,
      mode: creds.mode,
      spreadsheetId,
      reason: err instanceof Error ? err.message : "Could not reach the spreadsheet. For an API key, share it as \u201CAnyone with the link can view.\u201D"
    };
  }
}
function expectedPeopleHeaders(schema) {
  return peopleHeaders(schema?.length ? schema : defaultSchema());
}
function expectedFormFieldHints(schema) {
  const s = schema?.length ? schema : defaultSchema();
  return fieldHeaders(s);
}

// server-lib/familyTree/familyTreeHandlers.ts
function sendJson(res, status, body) {
  res.status(status).json(body);
}
function readWriteSecret(req) {
  const header = req.headers["x-family-tree-secret"];
  if (typeof header === "string" && header.trim()) {
    return header.trim();
  }
  if (Array.isArray(header) && header[0]) {
    return String(header[0]).trim();
  }
  const body = req.body;
  if (body && typeof body.secret === "string") {
    return body.secret.trim();
  }
  return null;
}
function assertWriteAccess(req) {
  const expected = process.env.FAMILY_TREE_API_SECRET?.trim() || process.env.FAMILY_TREE_PASSWORD?.trim();
  if (!expected) {
    return;
  }
  const got = readWriteSecret(req);
  if (got !== expected) {
    const error = new Error("Unauthorized family tree write");
    error.statusCode = 401;
    throw error;
  }
}
function parseTreeBody(req) {
  const body = req.body;
  if (!body) {
    throw Object.assign(new Error("Missing body"), { statusCode: 400 });
  }
  if ("tree" in body && body.tree) {
    return body.tree;
  }
  return body;
}
async function handleFamilyTreeRoute(route, req, res) {
  const path = String(route || "").replace(/^\/+|\/+$/g, "").toLowerCase();
  try {
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    if ((path === "" || path === "tree") && req.method === "GET") {
      const status = await getFamilyTreeSheetsStatus();
      if (!status.configured) {
        sendJson(res, 503, {
          error: status.reason || "Google Sheets not configured",
          status
        });
        return;
      }
      const tree = await readFamilyTreeFromSheets();
      sendJson(res, 200, { tree, status });
      return;
    }
    if ((path === "" || path === "tree") && req.method === "PUT") {
      assertWriteAccess(req);
      const status = await getFamilyTreeSheetsStatus();
      if (!status.configured) {
        sendJson(res, 503, {
          error: status.reason || "Google Sheets not configured",
          status
        });
        return;
      }
      const tree = parseTreeBody(req);
      const saved = await writeFamilyTreeToSheets(tree);
      sendJson(res, 200, { tree: saved, status });
      return;
    }
    if (path === "status" && req.method === "GET") {
      const status = await getFamilyTreeSheetsStatus();
      sendJson(res, 200, {
        ...status,
        peopleHeaders: expectedPeopleHeaders(),
        formFieldHints: expectedFormFieldHints(),
        formResponsesTab: "Form Responses 1"
      });
      return;
    }
    if (path === "sync-forms" && req.method === "POST") {
      assertWriteAccess(req);
      const status = await getFamilyTreeSheetsStatus();
      if (!status.configured) {
        sendJson(res, 503, {
          error: status.reason || "Google Sheets not configured",
          status
        });
        return;
      }
      const body = req.body || {};
      const result = await syncFormResponsesIntoPeople({
        clientSchema: Array.isArray(body.schema) ? body.schema : void 0
      });
      sendJson(res, 200, {
        tree: result.tree,
        imported: result.imported,
        skipped: result.skipped,
        formTab: result.formTab,
        status
      });
      return;
    }
    sendJson(res, 404, { error: `Unknown family-tree route: ${path || "/"}` });
  } catch (err) {
    const statusCode = typeof err?.statusCode === "number" ? err.statusCode : 500;
    sendJson(res, statusCode, {
      error: err instanceof Error ? err.message : "Family tree API error"
    });
  }
}

// scripts/family-tree-handler.ts
var getFamilyTreeRoute = (req) => {
  const pathParts = req.query.path;
  if (pathParts) {
    return Array.isArray(pathParts) ? pathParts.join("/") : String(pathParts);
  }
  const requestUrl = req.url ?? "";
  const match = requestUrl.match(/\/api\/family-tree\/?([^?]*)/);
  return match?.[1] ?? "";
};
async function handler(req, res) {
  await handleFamilyTreeRoute(getFamilyTreeRoute(req), req, res);
}

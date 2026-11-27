import {
  assertSheetsWriteAccess,
  getFamilyTreeSheetId,
  getSheetsApiKey,
  getSheetsAuthMode,
  sheetsAccessToken,
} from "./sheetsAuth";

const SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets";

function withApiKey(url: string): string {
  const key = getSheetsApiKey();
  if (!key) {
    return url;
  }
  const join = url.includes("?") ? "&" : "?";
  return `${url}${join}key=${encodeURIComponent(key)}`;
}

async function sheetsFetch(
  path: string,
  init?: RequestInit & { requireWrite?: boolean }
): Promise<Response> {
  const requireWrite = Boolean(init?.requireWrite);
  if (requireWrite) {
    assertSheetsWriteAccess();
  }

  const mode = getSheetsAuthMode();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...((init?.headers as Record<string, string>) || {}),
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

async function readError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: { message?: string } };
    return body.error?.message || res.statusText || `HTTP ${res.status}`;
  } catch {
    return res.statusText || `HTTP ${res.status}`;
  }
}

function publicShareHint(message: string): string {
  if (/PERMISSION_DENIED|permission|403|401|unauth/i.test(message)) {
    return `${message} — with an API key, set the sheet to “Anyone with the link can view” (or use a service account for private sheets).`;
  }
  return message;
}

export type SheetMeta = { title: string; sheetId: number };

export async function getSpreadsheetMeta(): Promise<{
  spreadsheetId: string;
  title: string;
  sheets: SheetMeta[];
}> {
  const id = getFamilyTreeSheetId();
  const res = await sheetsFetch(
    `/${id}?fields=spreadsheetId,properties.title,sheets.properties`
  );
  if (!res.ok) {
    throw new Error(publicShareHint(await readError(res)));
  }
  const data = (await res.json()) as {
    spreadsheetId: string;
    properties?: { title?: string };
    sheets?: Array<{ properties?: { title?: string; sheetId?: number } }>;
  };
  return {
    spreadsheetId: data.spreadsheetId,
    title: data.properties?.title || "Family tree",
    sheets: (data.sheets || [])
      .map((s) => ({
        title: s.properties?.title || "",
        sheetId: s.properties?.sheetId ?? -1,
      }))
      .filter((s) => s.title && s.sheetId >= 0),
  };
}

export async function ensureTabs(titles: string[]): Promise<void> {
  // Creating tabs requires write access (service account).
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
        addSheet: { properties: { title } },
      })),
    }),
  });
  if (!res.ok) {
    throw new Error(await readError(res));
  }
}

export async function getValues(rangeA1: string): Promise<string[][]> {
  const id = getFamilyTreeSheetId();
  // FORMATTED_VALUE keeps Timestamp / dates as humans typed them in Forms.
  const res = await sheetsFetch(
    `/${id}/values/${encodeURIComponent(rangeA1)}?valueRenderOption=FORMATTED_VALUE`
  );
  if (res.status === 400 || res.status === 404) {
    return [];
  }
  if (!res.ok) {
    throw new Error(publicShareHint(await readError(res)));
  }
  const data = (await res.json()) as { values?: unknown[][] };
  return (data.values || []).map((row) =>
    row.map((cell) => (cell == null ? "" : String(cell)))
  );
}

export async function clearAndWriteValues(
  rangeA1: string,
  values: string[][]
): Promise<void> {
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
      body: JSON.stringify({ values }),
    }
  );
  if (!putRes.ok) {
    throw new Error(await readError(putRes));
  }
}

export async function appendValues(
  rangeA1: string,
  values: string[][]
): Promise<void> {
  if (!values.length) {
    return;
  }
  assertSheetsWriteAccess();
  const id = getFamilyTreeSheetId();
  const res = await sheetsFetch(
    `/${id}/values/${encodeURIComponent(
      rangeA1
    )}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
    {
      method: "POST",
      requireWrite: true,
      body: JSON.stringify({ values }),
    }
  );
  if (!res.ok) {
    throw new Error(await readError(res));
  }
}

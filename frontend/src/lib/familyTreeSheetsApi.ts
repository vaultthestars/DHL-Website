import { FAMILY_TREE_PASSWORD, type FamilyTreeData } from "./familyTreeStore";

export type FamilyTreeSheetsStatus = {
  configured: boolean;
  canWrite?: boolean;
  mode?: string;
  reason?: string;
  spreadsheetId: string;
  title?: string;
  tabs?: string[];
  peopleHeaders?: string[];
  formFieldHints?: string[];
  formResponsesTab?: string;
};

async function parseJson(res: Response): Promise<Record<string, unknown>> {
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function secretHeaders(): HeadersInit {
  return {
    "Content-Type": "application/json",
    "x-family-tree-secret":
      process.env.REACT_APP_FAMILY_TREE_API_SECRET?.trim() ||
      FAMILY_TREE_PASSWORD,
  };
}

export async function fetchFamilyTreeSheetsStatus(): Promise<FamilyTreeSheetsStatus> {
  const res = await fetch("/api/family-tree/status");
  const body = await parseJson(res);
  if (!res.ok) {
    throw new Error(
      typeof body.error === "string"
        ? body.error
        : "Could not reach family-tree Sheets API"
    );
  }
  return body as unknown as FamilyTreeSheetsStatus;
}

export async function fetchFamilyTreeFromSheets(): Promise<{
  tree: FamilyTreeData;
  status: FamilyTreeSheetsStatus;
}> {
  const res = await fetch("/api/family-tree");
  const body = await parseJson(res);
  if (!res.ok) {
    throw new Error(
      typeof body.error === "string"
        ? body.error
        : "Could not load tree from Google Sheets"
    );
  }
  return {
    tree: body.tree as FamilyTreeData,
    status: (body.status || body) as FamilyTreeSheetsStatus,
  };
}

export async function pushFamilyTreeToSheets(
  tree: FamilyTreeData
): Promise<FamilyTreeData> {
  const res = await fetch("/api/family-tree", {
    method: "PUT",
    headers: secretHeaders(),
    body: JSON.stringify({ tree }),
  });
  const body = await parseJson(res);
  if (!res.ok) {
    throw new Error(
      typeof body.error === "string"
        ? body.error
        : "Could not save tree to Google Sheets"
    );
  }
  return body.tree as FamilyTreeData;
}

export async function syncFamilyTreeFormResponses(
  treeOrSchema?: FamilyTreeData | FamilyTreeData["schema"]
): Promise<{
  tree: FamilyTreeData;
  imported: number;
  skipped: number;
}> {
  const payload =
    treeOrSchema && Array.isArray(treeOrSchema)
      ? { schema: treeOrSchema }
      : treeOrSchema && typeof treeOrSchema === "object" && "nodes" in treeOrSchema
        ? {
            tree: treeOrSchema as FamilyTreeData,
            schema: (treeOrSchema as FamilyTreeData).schema,
          }
        : {};
  const res = await fetch("/api/family-tree/sync-forms", {
    method: "POST",
    headers: secretHeaders(),
    body: JSON.stringify(payload),
  });
  const body = await parseJson(res);
  if (!res.ok) {
    throw new Error(
      typeof body.error === "string"
        ? body.error
        : "Could not sync Google Form responses"
    );
  }
  return {
    tree: body.tree as FamilyTreeData,
    imported: Number(body.imported) || 0,
    skipped: Number(body.skipped) || 0,
  };
}

import type { VercelRequest, VercelResponse } from "@vercel/node";
import type { FamilyTreeData } from "./familyTreeModel";
import {
  expectedFormFieldHints,
  expectedPeopleHeaders,
  getFamilyTreeSheetsStatus,
  readFamilyTreeFromSheets,
  syncFormResponsesIntoPeople,
  writeFamilyTreeToSheets,
} from "./familyTreeSheetsStore";

function sendJson(res: VercelResponse, status: number, body: unknown) {
  res.status(status).json(body);
}

function readWriteSecret(req: VercelRequest): string | null {
  const header = req.headers["x-family-tree-secret"];
  if (typeof header === "string" && header.trim()) {
    return header.trim();
  }
  if (Array.isArray(header) && header[0]) {
    return String(header[0]).trim();
  }
  const body = req.body as { secret?: string } | undefined;
  if (body && typeof body.secret === "string") {
    return body.secret.trim();
  }
  return null;
}

function assertWriteAccess(req: VercelRequest): void {
  const expected =
    process.env.FAMILY_TREE_API_SECRET?.trim() ||
    process.env.FAMILY_TREE_PASSWORD?.trim();
  if (!expected) {
    return;
  }
  const got = readWriteSecret(req);
  if (got !== expected) {
    const error = new Error("Unauthorized family tree write") as Error & {
      statusCode?: number;
    };
    error.statusCode = 401;
    throw error;
  }
}

function parseTreeBody(req: VercelRequest): FamilyTreeData {
  const body = req.body as { tree?: FamilyTreeData } | FamilyTreeData | undefined;
  if (!body) {
    throw Object.assign(new Error("Missing body"), { statusCode: 400 });
  }
  if ("tree" in body && body.tree) {
    return body.tree;
  }
  return body as FamilyTreeData;
}

export async function handleFamilyTreeRoute(
  route: string,
  req: VercelRequest,
  res: VercelResponse
): Promise<void> {
  const path = String(route || "")
    .replace(/^\/+|\/+$/g, "")
    .toLowerCase();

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
          status,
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
          status,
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
        formResponsesTab: "Form Responses 1",
      });
      return;
    }

    if (path === "sync-forms" && req.method === "POST") {
      assertWriteAccess(req);
      const status = await getFamilyTreeSheetsStatus();
      if (!status.configured) {
        sendJson(res, 503, {
          error: status.reason || "Google Sheets not configured",
          status,
        });
        return;
      }
      const body = (req.body || {}) as {
        schema?: FamilyTreeData["schema"];
        tree?: FamilyTreeData;
      };
      const result = await syncFormResponsesIntoPeople({
        clientSchema: Array.isArray(body.schema) ? body.schema : undefined,
        clientTree: body.tree,
      });
      sendJson(res, 200, {
        tree: result.tree,
        imported: result.imported,
        skipped: result.skipped,
        formTab: result.formTab,
        status,
      });
      return;
    }

    sendJson(res, 404, { error: `Unknown family-tree route: ${path || "/"}` });
  } catch (err) {
    const statusCode =
      typeof (err as { statusCode?: number })?.statusCode === "number"
        ? (err as { statusCode: number }).statusCode
        : 500;
    sendJson(res, statusCode, {
      error: err instanceof Error ? err.message : "Family tree API error",
    });
  }
}

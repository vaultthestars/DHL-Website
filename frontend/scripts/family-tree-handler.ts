import type { VercelRequest, VercelResponse } from "@vercel/node";
import { handleFamilyTreeRoute } from "../server-lib/familyTree/familyTreeHandlers";

const getFamilyTreeRoute = (req: VercelRequest): string => {
  const pathParts = req.query.path;
  if (pathParts) {
    return Array.isArray(pathParts) ? pathParts.join("/") : String(pathParts);
  }

  const requestUrl = req.url ?? "";
  const match = requestUrl.match(/\/api\/family-tree\/?([^?]*)/);
  return match?.[1] ?? "";
};

export default async function handler(req: VercelRequest, res: VercelResponse) {
  await handleFamilyTreeRoute(getFamilyTreeRoute(req), req, res);
}

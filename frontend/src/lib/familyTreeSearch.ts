/**
 * Fuzzy person search — ported from Rive File Surgeon hierarchySearch so typos
 * and partial names still match, with whole-word hits ranked above loose ones.
 * Searches display name and every non-media metadata field.
 */

import {
  displayNameFromFields,
  type CityStay,
  type FamilyTreeData,
  type PersonNode,
  type SchemaField,
} from "./familyTreeStore";

const MIN_FUZZY_SCORE = 0.24;
const MAX_RESULTS = 120;

export function normalizeSearchText(text: string): string {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

/** Query letters in order inside the candidate, rewarding long unbroken runs. */
function subsequenceScore(queryKey: string, targetKey: string): number {
  if (!queryKey || !targetKey) {
    return 0;
  }
  let qi = 0;
  let run = 0;
  let bestRun = 0;
  let gaps = 0;
  for (let i = 0; i < targetKey.length && qi < queryKey.length; i += 1) {
    if (targetKey[i] === queryKey[qi]) {
      qi += 1;
      run += 1;
      if (run > bestRun) {
        bestRun = run;
      }
    } else if (qi > 0) {
      gaps += 1;
      run = 0;
    }
  }
  if (qi < queryKey.length) {
    return 0;
  }
  const coverage = queryKey.length / Math.max(targetKey.length, queryKey.length);
  const continuity = bestRun / Math.max(queryKey.length, 1);
  const gapPenalty = gaps / Math.max(targetKey.length, 1);
  return Math.max(0, 0.55 * coverage + 0.55 * continuity - 0.25 * gapPenalty);
}

/** Shared letter pairs — survives transposed or dropped letters. */
function bigramSimilarity(queryKey: string, targetKey: string): number {
  if (!queryKey || !targetKey) {
    return 0;
  }
  if (queryKey.length === 1) {
    return targetKey.includes(queryKey) ? 1 : 0;
  }
  const queryCounts = new Map<string, number>();
  const targetCounts = new Map<string, number>();
  for (let i = 0; i < queryKey.length - 1; i += 1) {
    const bigram = queryKey.slice(i, i + 2);
    queryCounts.set(bigram, (queryCounts.get(bigram) || 0) + 1);
  }
  for (let i = 0; i < targetKey.length - 1; i += 1) {
    const bigram = targetKey.slice(i, i + 2);
    targetCounts.set(bigram, (targetCounts.get(bigram) || 0) + 1);
  }
  let overlap = 0;
  queryCounts.forEach((count, bigram) => {
    overlap += Math.min(count, targetCounts.get(bigram) || 0);
  });
  const denominator = queryKey.length - 1 + Math.max(0, targetKey.length - 1);
  if (denominator <= 0) {
    return 0;
  }
  return (2 * overlap) / denominator;
}

export function fuzzySearchScore(query: string, candidate: string): number {
  const queryNorm = normalizeSearchText(query);
  const candidateNorm = normalizeSearchText(candidate);
  if (!queryNorm || !candidateNorm) {
    return 0;
  }
  const queryKey = queryNorm.replace(/\s+/g, "");
  const candidateKey = candidateNorm.replace(/\s+/g, "");
  if (!queryKey || !candidateKey) {
    return 0;
  }
  if (queryKey === candidateKey) {
    return 1.3;
  }
  if (candidateKey.startsWith(queryKey)) {
    return 1.1 - Math.min(0.15, (candidateKey.length - queryKey.length) * 0.01);
  }
  if (candidateNorm.includes(queryNorm)) {
    return (
      0.95 - Math.min(0.15, (candidateNorm.length - queryNorm.length) * 0.005)
    );
  }
  const subsequence = subsequenceScore(queryKey, candidateKey);
  const bigram = bigramSimilarity(queryKey, candidateKey);
  const queryTokens = queryNorm.split(" ").filter(Boolean);
  const candidateTokens = candidateNorm.split(" ").filter(Boolean);
  let tokenHits = 0;
  for (const token of queryTokens) {
    if (candidateTokens.some((c) => c.includes(token))) {
      tokenHits += 1;
    }
  }
  const tokenScore = queryTokens.length > 0 ? tokenHits / queryTokens.length : 0;
  return 0.55 * subsequence + 0.35 * bigram + 0.25 * tokenScore;
}

/**
 * Perfect = every query word is a whole segment of the candidate
 * (spaces / underscores), so "lee" is perfect for "Emmie Lee" but not "Leeds".
 */
export function isPerfectKeywordMatch(
  queryNormalized: string,
  displayName: string
): boolean {
  const query = String(queryNormalized || "").trim();
  if (!query) {
    return false;
  }
  const queryTokens = query.split(/\s+/).filter(Boolean);
  if (!queryTokens.length) {
    return false;
  }
  const nameTokens = new Set(
    String(displayName || "")
      .toLowerCase()
      .split(/[\s_]+/)
      .filter(Boolean)
  );
  return queryTokens.every((token) => nameTokens.has(token));
}

function fieldValueToSearchText(field: SchemaField, value: unknown): string {
  if (value === undefined || value === null) {
    return "";
  }
  if (field.type === "photo" || field.type === "video") {
    return "";
  }
  if (field.type === "daterange") {
    const range = value as { start?: string; end?: string };
    return [range.start, range.end].filter(Boolean).join(" ");
  }
  if (field.type === "stringlist") {
    return Array.isArray(value)
      ? (value as string[]).filter(Boolean).join(" ")
      : "";
  }
  if (field.type === "citylist") {
    if (!Array.isArray(value)) {
      return "";
    }
    return (value as CityStay[])
      .map((s) => [s.city, s.start, s.end].filter(Boolean).join(" "))
      .filter(Boolean)
      .join(" ");
  }
  return String(value);
}

export type PersonSearchRow = {
  id: string;
  name: string;
  nameKey: string;
  /** Flattened searchable blob of name + metadata. */
  haystack: string;
  haystackKey: string;
  /** Per-field snippets used to explain why a hit matched. */
  fieldSnippets: Array<{ label: string; text: string; key: string }>;
};

export type PersonSearchHit = PersonSearchRow & {
  score: number;
  perfect: boolean;
  matchIndex: number;
  /** Best-matching field label, or "Name". */
  matchedIn: string;
};

export function buildPersonSearchRows(data: FamilyTreeData): PersonSearchRow[] {
  return data.nodes.map((node) => {
    const name = displayNameFromFields(node, data.schema);
    const fieldSnippets: PersonSearchRow["fieldSnippets"] = [
      {
        label: "Name",
        text: [node.displayName, name].filter(Boolean).join(" "),
        key: normalizeSearchText(
          [node.displayName, name].filter(Boolean).join(" ")
        ),
      },
    ];
    for (const field of data.schema) {
      const text = fieldValueToSearchText(field, node.fields[field.id]);
      const key = normalizeSearchText(text);
      if (!key) {
        continue;
      }
      fieldSnippets.push({ label: field.label, text, key });
    }
    const haystack = fieldSnippets.map((f) => f.text).join(" ");
    return {
      id: node.id,
      name,
      nameKey: normalizeSearchText(name),
      haystack,
      haystackKey: normalizeSearchText(haystack),
      fieldSnippets,
    };
  });
}

function bestFieldMatch(
  row: PersonSearchRow,
  queryNorm: string,
  queryKey: string
): { score: number; perfect: boolean; matchIndex: number; matchedIn: string } {
  let bestScore = 0;
  let bestPerfect = false;
  let bestIndex = Number.MAX_SAFE_INTEGER;
  let matchedIn = "Name";
  let hadDirect = false;

  for (const field of row.fieldSnippets) {
    if (!field.key) {
      continue;
    }
    const matchIndex = field.key.indexOf(queryNorm);
    const compactIndex = field.key.replace(/\s+/g, "").indexOf(queryKey);
    const perfect = isPerfectKeywordMatch(queryNorm, field.text);
    if (matchIndex >= 0 || compactIndex >= 0) {
      const idx = matchIndex >= 0 ? matchIndex : compactIndex;
      // Prefer name / earlier fields, then earlier index.
      const directScore = 10 + (perfect ? 1 : 0);
      if (
        !hadDirect ||
        directScore > bestScore ||
        (directScore === bestScore && idx < bestIndex)
      ) {
        hadDirect = true;
        bestScore = directScore;
        bestPerfect = perfect;
        bestIndex = idx;
        matchedIn = field.label;
      }
      continue;
    }
    if (hadDirect) {
      continue;
    }
    const score = fuzzySearchScore(queryNorm, field.key);
    if (score > bestScore) {
      bestScore = score;
      bestPerfect = perfect;
      bestIndex = Number.MAX_SAFE_INTEGER;
      matchedIn = field.label;
    }
  }

  return {
    score: bestScore,
    perfect: bestPerfect,
    matchIndex: bestIndex,
    matchedIn,
  };
}

/**
 * Substring hits first (perfect whole-word ahead of partial), then fuzzy hits
 * above the score floor. Metadata fields compete with the display name.
 */
export function searchPeople(
  rows: PersonSearchRow[],
  query: string
): PersonSearchHit[] {
  const queryNorm = normalizeSearchText(query);
  if (!queryNorm) {
    return [];
  }
  const queryKey = queryNorm.replace(/\s+/g, "");

  const directWord: PersonSearchHit[] = [];
  const directOther: PersonSearchHit[] = [];
  const fuzzy: PersonSearchHit[] = [];

  for (const row of rows) {
    if (!row.haystackKey && !row.nameKey) {
      continue;
    }
    const best = bestFieldMatch(row, queryNorm, queryKey);
    if (best.score >= 10) {
      const entry: PersonSearchHit = {
        ...row,
        score: best.score,
        perfect: best.perfect,
        matchIndex: best.matchIndex,
        matchedIn: best.matchedIn,
      };
      (best.perfect ? directWord : directOther).push(entry);
      continue;
    }
    if (best.score < MIN_FUZZY_SCORE) {
      continue;
    }
    fuzzy.push({
      ...row,
      score: best.score,
      perfect: best.perfect,
      matchIndex: Number.MAX_SAFE_INTEGER,
      matchedIn: best.matchedIn,
    });
  }

  const byPosition = (a: PersonSearchHit, b: PersonSearchHit) =>
    a.matchIndex - b.matchIndex ||
    a.name.length - b.name.length ||
    a.name.localeCompare(b.name);
  const byScore = (a: PersonSearchHit, b: PersonSearchHit) =>
    Number(b.perfect) - Number(a.perfect) ||
    b.score - a.score ||
    a.name.length - b.name.length ||
    a.name.localeCompare(b.name);

  directWord.sort(byPosition);
  directOther.sort(byPosition);
  fuzzy.sort(byScore);
  return [...directWord, ...directOther, ...fuzzy].slice(0, MAX_RESULTS);
}

/** Convenience: search a live tree in one call. */
export function searchFamilyTree(
  data: FamilyTreeData,
  query: string
): PersonSearchHit[] {
  return searchPeople(buildPersonSearchRows(data), query);
}

export function personMatchesSearch(
  node: PersonNode,
  schema: SchemaField[],
  query: string
): PersonSearchHit | null {
  const rows = buildPersonSearchRows({
    schema,
    nodes: [node],
    relations: [],
    updatedAt: 0,
  });
  return searchPeople(rows, query)[0] || null;
}

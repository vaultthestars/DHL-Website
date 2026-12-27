/** MusicBrainz artist → genre lookups (≤1 request/sec, one search per artist). */

const CACHE_KEY = "music-cue-2-mb-artist-genres";
/** MB asks for ≤1 req/sec; stay a bit slower to reduce 503s under load. */
const MIN_INTERVAL_MS = 1600;

export type ArtistGenreCacheEntry = {
  genre: string;
  tags: string[];
  mbid: string | null;
  fetchedAt: string;
  /**
   * true = resolved (even if no genre found).
   * false = MusicBrainz was busy/unavailable — retry on next genre visit.
   * Missing on older cache entries → treated as success.
   */
  ok?: boolean;
};

type ArtistSearchPayload = {
  artists?: Array<{
    id?: string;
    name?: string;
    score?: number;
    tags?: Array<{ count?: number; name?: string }>;
    genres?: Array<{ count?: number; name?: string }>;
  }>;
  error?: string;
};

let lastRequestAt = 0;
let chain: Promise<void> = Promise.resolve();

const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));

export const normalizeArtistKey = (artist: string): string =>
  artist.trim().toLowerCase().replace(/\s+/g, " ");

export const loadArtistGenreCache = (): Record<string, ArtistGenreCacheEntry> => {
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as Record<string, ArtistGenreCacheEntry>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
};

export const saveArtistGenreCache = (
  cache: Record<string, ArtistGenreCacheEntry>
): void => {
  try {
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    /* ignore quota */
  }
};

export const clearArtistGenreCache = (): void => {
  try {
    window.localStorage.removeItem(CACHE_KEY);
  } catch {
    /* ignore */
  }
};

/** Merge imported entries into the local cache (imported wins on conflict). */
export const mergeArtistGenreCache = (
  incoming: Record<string, ArtistGenreCacheEntry>
): { merged: number; total: number } => {
  const cache = loadArtistGenreCache();
  let merged = 0;
  for (const [key, entry] of Object.entries(incoming)) {
    if (!key || !entry || typeof entry !== "object") {
      continue;
    }
    cache[key] = {
      genre: typeof entry.genre === "string" ? entry.genre : "",
      tags: Array.isArray(entry.tags)
        ? entry.tags.filter((t) => typeof t === "string")
        : [],
      mbid: typeof entry.mbid === "string" ? entry.mbid : null,
      fetchedAt:
        typeof entry.fetchedAt === "string"
          ? entry.fetchedAt
          : new Date().toISOString(),
      ok: entry.ok !== false,
    };
    merged += 1;
  }
  saveArtistGenreCache(cache);
  return { merged, total: Object.keys(cache).length };
};

export const countArtistGenreCache = (): number =>
  Object.keys(loadArtistGenreCache()).length;

export const downloadArtistGenreCache = (): void => {
  const cache = loadArtistGenreCache();
  const blob = new Blob([JSON.stringify(cache, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `music-cue-2-genre-cache-${new Date()
    .toISOString()
    .slice(0, 10)}.json`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
};

export const parseArtistGenreCacheFile = async (
  file: File
): Promise<Record<string, ArtistGenreCacheEntry>> => {
  const text = await file.text();
  const parsed = JSON.parse(text) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Genre cache file must be a JSON object.");
  }
  return parsed as Record<string, ArtistGenreCacheEntry>;
};

/** Skip artists that already resolved; retry prior 503/network failures. */
export const cacheEntryIsFinal = (
  entry: ArtistGenreCacheEntry | undefined
): boolean => Boolean(entry && entry.ok !== false);

const titleCaseGenre = (value: string): string => {
  if (!value) {
    return "";
  }
  return value
    .split(/(\s|\/|-)/)
    .map((part) => {
      if (part === " " || part === "/" || part === "-") {
        return part;
      }
      if (part.length <= 2) {
        return part.toUpperCase();
      }
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join("");
};

const pickPrimaryGenre = (
  tagList: Array<{ count?: number; name?: string }> | undefined,
  genreList: Array<{ count?: number; name?: string }> | undefined
): { genre: string; tags: string[] } => {
  const pool = [
    ...(genreList ?? []).map((g) => ({
      name: (g.name ?? "").trim(),
      count: g.count ?? 0,
    })),
    ...(tagList ?? []).map((t) => ({
      name: (t.name ?? "").trim(),
      count: t.count ?? 0,
    })),
  ].filter((entry) => entry.name);

  pool.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const unique: string[] = [];
  for (const entry of pool) {
    if (!unique.some((name) => name.toLowerCase() === entry.name.toLowerCase())) {
      unique.push(entry.name);
    }
  }
  // Cap membership so one artist doesn't join dozens of clusters.
  const tags = unique.slice(0, 5).map(titleCaseGenre);
  const genre = tags[0] ?? "";
  return { genre, tags };
};

/** Title-cased genre list from a cache entry (tags preferred). */
export const genresFromCacheEntry = (
  entry: ArtistGenreCacheEntry | undefined
): string[] => {
  if (!entry || entry.ok === false) {
    return [];
  }
  const raw =
    entry.tags.length > 0 ? entry.tags : entry.genre ? [entry.genre] : [];
  const out: string[] = [];
  for (const name of raw) {
    const titled = titleCaseGenre(name.trim());
    if (!titled || titled.toLowerCase() === "unknown") {
      continue;
    }
    if (!out.some((g) => g.toLowerCase() === titled.toLowerCase())) {
      out.push(titled);
    }
  }
  return out.slice(0, 5);
};

const emptyFailure = (): ArtistGenreCacheEntry => ({
  genre: "",
  tags: [],
  mbid: null,
  fetchedAt: new Date().toISOString(),
  ok: false,
});

/**
 * One MusicBrainz artist search (tags included in search results).
 * Serialized + spaced to respect the 1 req/sec limit; 503/429 get long backoff.
 */
export const fetchArtistGenreFromMusicBrainz = (
  artist: string
): Promise<ArtistGenreCacheEntry> => {
  const key = normalizeArtistKey(artist);
  const run = async (): Promise<ArtistGenreCacheEntry> => {
    if (!key) {
      return {
        genre: "",
        tags: [],
        mbid: null,
        fetchedAt: new Date().toISOString(),
        ok: true,
      };
    }

    const query = `artist:"${artist.trim().replace(/"/g, " ")}"`;
    const url = `https://musicbrainz.org/ws/2/artist?query=${encodeURIComponent(
      query
    )}&fmt=json&limit=1`;

    // Up to 5 attempts with growing pauses when MB says it's busy.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const wait = Math.max(0, MIN_INTERVAL_MS - (Date.now() - lastRequestAt));
      if (wait > 0) {
        await sleep(wait);
      }
      lastRequestAt = Date.now();

      let response: Response;
      try {
        // Don't set User-Agent — browsers forbid it; they send their own.
        response = await fetch(url, {
          headers: {
            Accept: "application/json",
          },
        });
      } catch {
        await sleep(3000 + attempt * 2000);
        lastRequestAt = Date.now();
        continue;
      }

      if (response.status === 503 || response.status === 429) {
        // MB "currently busy" / rate limit — cool down before the next try.
        await sleep(5000 + attempt * 5000);
        lastRequestAt = Date.now();
        continue;
      }

      if (!response.ok) {
        return emptyFailure();
      }

      let payload: ArtistSearchPayload;
      try {
        payload = (await response.json()) as ArtistSearchPayload;
      } catch {
        return emptyFailure();
      }

      if (payload.error) {
        await sleep(5000 + attempt * 5000);
        lastRequestAt = Date.now();
        continue;
      }

      const hit = payload.artists?.[0];
      const picked = pickPrimaryGenre(hit?.tags, hit?.genres);
      return {
        genre: titleCaseGenre(picked.genre),
        tags: picked.tags,
        mbid: hit?.id ?? null,
        fetchedAt: new Date().toISOString(),
        ok: true,
      };
    }

    return emptyFailure();
  };

  const scheduled = chain.then(run, run);
  chain = scheduled.then(
    () => undefined,
    () => undefined
  );
  return scheduled;
};

export const songNeedsGenreLookup = (song: {
  genre?: string | null;
  genres?: string[] | null;
}): boolean => {
  const fromList = (song.genres ?? [])
    .map((g) => g.trim().toLowerCase())
    .filter((g) => g && g !== "unknown" && g !== "unknown genre");
  if (fromList.length > 0) {
    return false;
  }
  const g = (song.genre ?? "").trim().toLowerCase();
  return !g || g === "unknown" || g === "unknown genre";
};

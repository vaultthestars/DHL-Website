/** MusicBrainz artist → genre lookups (≤1 request/sec, one search per artist). */

const CACHE_KEY = "music-cue-2-mb-artist-genres";
const MIN_INTERVAL_MS = 1200;

export type ArtistGenreCacheEntry = {
  genre: string;
  tags: string[];
  mbid: string | null;
  fetchedAt: string;
};

type ArtistSearchPayload = {
  artists?: Array<{
    id?: string;
    name?: string;
    score?: number;
    tags?: Array<{ count?: number; name?: string }>;
    genres?: Array<{ count?: number; name?: string }>;
  }>;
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

const pickPrimaryGenre = (
  tags: Array<{ count?: number; name?: string }> | undefined,
  genres: Array<{ count?: number; name?: string }> | undefined
): { genre: string; tags: string[] } => {
  const pool = [
    ...(genres ?? []).map((g) => ({
      name: (g.name ?? "").trim(),
      count: g.count ?? 0,
    })),
    ...(tags ?? []).map((t) => ({
      name: (t.name ?? "").trim(),
      count: t.count ?? 0,
    })),
  ].filter((entry) => entry.name);

  pool.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const unique: string[] = [];
  for (const entry of pool) {
    if (!unique.includes(entry.name)) {
      unique.push(entry.name);
    }
  }
  const genre = unique[0] ?? "";
  return { genre, tags: unique.slice(0, 8) };
};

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

/**
 * One MusicBrainz artist search (tags included in search results).
 * Serialized + spaced to respect the 1 req/sec limit.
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
      };
    }

    const wait = Math.max(0, MIN_INTERVAL_MS - (Date.now() - lastRequestAt));
    if (wait > 0) {
      await sleep(wait);
    }
    lastRequestAt = Date.now();

    const query = `artist:"${artist.trim().replace(/"/g, " ")}"`;
    const url = `https://musicbrainz.org/ws/2/artist?query=${encodeURIComponent(
      query
    )}&fmt=json&limit=1`;

    let response: Response | null = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        // Don't set User-Agent — browsers forbid it; they send their own.
        response = await fetch(url, {
          headers: {
            Accept: "application/json",
          },
        });
      } catch {
        return {
          genre: "",
          tags: [],
          mbid: null,
          fetchedAt: new Date().toISOString(),
        };
      }
      if (response.status === 503 || response.status === 429) {
        await sleep(2500 + attempt * 1500);
        lastRequestAt = Date.now();
        continue;
      }
      break;
    }

    if (!response || !response.ok) {
      return {
        genre: "",
        tags: [],
        mbid: null,
        fetchedAt: new Date().toISOString(),
      };
    }

    const payload = (await response.json()) as ArtistSearchPayload;
    const hit = payload.artists?.[0];
    const picked = pickPrimaryGenre(hit?.tags, hit?.genres);
    return {
      genre: titleCaseGenre(picked.genre),
      tags: picked.tags,
      mbid: hit?.id ?? null,
      fetchedAt: new Date().toISOString(),
    };
  };

  const scheduled = chain.then(run, run);
  chain = scheduled.then(
    () => undefined,
    () => undefined
  );
  return scheduled;
};

export const songNeedsGenreLookup = (genre: string | undefined | null): boolean => {
  const g = (genre ?? "").trim().toLowerCase();
  return !g || g === "unknown" || g === "unknown genre";
};

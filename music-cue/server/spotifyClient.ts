import {
  assembleSpotifyLibrary,
  filterReadablePlaylists,
  mapWithConcurrency,
  type SpotifyLibraryPayload,
  type SpotifyPlaylistItem,
  type SpotifyPlaylistSummary,
  type SpotifySavedTrackItem,
} from "../shared/spotifyLibraryAssembly.js";
import {
  isMusicCuePlaybackPlaylist,
  isNowPlayingPlaylistName,
} from "../shared/playlistNames.js";
import {
  getCachedArtistGenres,
  saveCachedArtistGenres,
} from "./artistGenreCache.js";
import {
  SpotifyTokens,
  buildSpotifySessionSetCookie,
  getSpotifySessionCookie,
} from "./spotifySession.js";

export type { SpotifyLibraryPayload, SpotifyLibrarySong, SpotifyLibraryStats } from "../shared/spotifyLibraryAssembly.js";

export class SpotifyRateLimitError extends Error {
  readonly retryAfterSeconds: number;

  constructor(message: string, retryAfterSeconds: number) {
    super(message);
    this.name = "SpotifyRateLimitError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export type ArtistGenreLookupStats = {
  requested: number;
  cacheHits: number;
  resolved: number;
  withGenres: number;
  emptyGenres: number;
  error?: string;
};

export type ArtistGenreBatchResult = {
  genresByArtistId: Record<string, string[]>;
  stats: ArtistGenreLookupStats;
};

export type ArtistGenreLookupResult = {
  artistId: string;
  genres: string[];
  fromCache: boolean;
};

const SPOTIFY_ACCOUNTS_URL = "https://accounts.spotify.com";
const SPOTIFY_API_URL = "https://api.spotify.com/v1";
export const SPOTIFY_NOW_PLAYING_PLAYLIST_NAME = "MusicCue — Now Playing";

const SPOTIFY_SCOPES = [
  "user-library-read",
  "playlist-read-private",
  "playlist-modify-private",
  "user-read-playback-state",
  "user-modify-playback-state",
].join(" ");

type SpotifyDevice = {
  id: string;
  is_active: boolean;
  is_restricted: boolean;
  name: string;
  type: string;
  volume_percent: number | null;
};

const NO_DEVICES_MESSAGE =
  "No active Spotify player. On iPhone: open the Spotify app, play any song for a second, return here, then tap Play Queue again.";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const parseRetryAfterMs = (retryAfterHeader: string | null, attempt: number): number => {
  if (retryAfterHeader) {
    const seconds = Number.parseInt(retryAfterHeader, 10);
    if (Number.isFinite(seconds) && seconds > 0) {
      return seconds * 1000;
    }
  }
  return Math.min(1000 * 2 ** attempt, 10_000);
};

const SPOTIFY_API_ORIGIN = "https://api.spotify.com";
/** Keep each serverless invocation under Vercel Hobby's 10s limit. */
const SPOTIFY_REQUEST_TIMEOUT_MS = 6_000;
const SPOTIFY_FETCH_MAX_ATTEMPTS = 3;
const SPOTIFY_TRANSIENT_STATUSES = new Set([502, 503, 504]);
const SPOTIFY_TOKEN_TIMEOUT_MS = 4_000;
const PLAYLISTS_PAGE_DEFAULT_PATH = "/me/playlists?limit=50";
/** Match client PAGE_REQUEST_DELAY_MS — one Spotify call per serverless invocation. */
const SPOTIFY_PAGE_REQUEST_DELAY_MS = 750;

const tryDecodeURIComponent = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const toSpotifyRelativePath = (raw: string | null | undefined): string => {
  const trimmed = tryDecodeURIComponent(raw?.trim() ?? "");
  if (!trimmed) {
    return "";
  }
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    const url = new URL(trimmed);
    if (url.origin !== SPOTIFY_API_ORIGIN) {
      throw new Error("Invalid Spotify pagination path.");
    }
    const pathname = url.pathname.startsWith("/v1") ? url.pathname.slice(3) : url.pathname;
    return `${pathname}${url.search}`;
  }
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
};

const toSpotifyNextCursor = (next: string | null | undefined): string | null => {
  if (!next) {
    return null;
  }
  try {
    const relative = toSpotifyRelativePath(next);
    return relative || null;
  } catch {
    return null;
  }
};

const resolveSpotifyPagePath = (
  nextPath: string | null | undefined,
  defaultPath: string,
  allowedPrefixes: string[]
): string => {
  const normalized = toSpotifyRelativePath(nextPath);
  if (!normalized) {
    return defaultPath;
  }
  if (normalized.includes("..")) {
    throw new Error("Invalid Spotify pagination path.");
  }
  if (!allowedPrefixes.some((prefix) => normalized.startsWith(prefix))) {
    throw new Error("Invalid Spotify pagination path.");
  }
  return normalized;
};

const formatSpotifyApiError = (status: number, path: string, spotifyMessage?: string): string => {
  const normalizedMessage = spotifyMessage?.toLowerCase() ?? "";
  if (status === 429) {
    return `Spotify rate limit reached (${path}). Wait a moment and try again.`;
  }
  if (status === 504) {
    return `Spotify request timed out (${path}). Try again in a moment.`;
  }
  if (status === 503 || status === 502) {
    return `Spotify is temporarily unavailable (${path}).`;
  }
  if (normalizedMessage.includes("timed out") || normalizedMessage.includes("timeout")) {
    return `Spotify API timed out (${path}).`;
  }
  if (
    status === 403 &&
    (normalizedMessage.includes("not registered") ||
      normalizedMessage.includes("developer dashboard") ||
      normalizedMessage.includes("check settings on developer.spotify.com"))
  ) {
    return (
      "This Spotify account is not allowlisted for this app yet. The site owner must add your Spotify " +
      "email in the Spotify Developer Dashboard (User Management), then you can disconnect and connect again."
    );
  }
  if (spotifyMessage) {
    return `${spotifyMessage} (${path})`;
  }
  return `Spotify API error (${status}) (${path})`;
};

const pickPlaybackDevice = (
  devices: SpotifyDevice[],
  preferMobile = false
): SpotifyDevice | null => {
  const available = devices.filter((device) => device.id && !device.is_restricted);
  const pool =
    available.length > 0
      ? available
      : // Last resort: some iOS clients report as restricted but still accept play.
        devices.filter((device) => Boolean(device.id));
  if (pool.length === 0) {
    return null;
  }
  const byType = (type: string) => pool.find((device) => device.type === type);
  const active = pool.find((device) => device.is_active);
  if (active) {
    return active;
  }
  if (preferMobile) {
    return byType("Smartphone") ?? byType("Tablet") ?? byType("Computer") ?? pool[0];
  }
  return byType("Computer") ?? byType("Smartphone") ?? byType("Tablet") ?? pool[0];
};

export type SpotifySessionStore = {
  getTokens: () => SpotifyTokens | null;
  setTokens: (tokens: SpotifyTokens | null) => void;
};

export const getSpotifyRedirectUri = (): string => {
  if (process.env.SPOTIFY_REDIRECT_URI) {
    return process.env.SPOTIFY_REDIRECT_URI;
  }
  if (process.env.SITE_URL) {
    return `${process.env.SITE_URL.replace(/\/$/, "")}/music-cue/spotify/callback`;
  }
  return "http://127.0.0.1:5174/spotify/callback";
};

export const isSpotifyConfigured = (): boolean =>
  Boolean(process.env.SPOTIFY_CLIENT_ID && process.env.SPOTIFY_CLIENT_SECRET);

export const createCookieSessionStore = (
  cookieHeader: string | undefined,
  setCookie: (value: string) => void
): SpotifySessionStore => {
  let tokens = getSpotifySessionCookie(cookieHeader);
  return {
    getTokens: () => tokens,
    setTokens: (nextTokens) => {
      tokens = nextTokens;
      setCookie(buildSpotifySessionSetCookie(nextTokens));
    },
  };
};

export const createSpotifyClient = (store: SpotifySessionStore) => {
  const buildAuthorizeUrl = (codeChallenge: string, state: string): string => {
    const clientId = process.env.SPOTIFY_CLIENT_ID;
    if (!clientId) {
      throw new Error("SPOTIFY_CLIENT_ID is not configured.");
    }
    const params = new URLSearchParams({
      client_id: clientId,
      response_type: "code",
      redirect_uri: getSpotifyRedirectUri(),
      scope: SPOTIFY_SCOPES,
      code_challenge_method: "S256",
      code_challenge: codeChallenge,
      state,
    });
    return `${SPOTIFY_ACCOUNTS_URL}/authorize?${params.toString()}`;
  };

  const refreshAccessToken = async (refreshToken: string): Promise<SpotifyTokens> => {
    const clientId = process.env.SPOTIFY_CLIENT_ID;
    const clientSecret = process.env.SPOTIFY_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      throw new Error("Spotify credentials are not configured.");
    }
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    });
    const response = await fetch(`${SPOTIFY_ACCOUNTS_URL}/api/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(SPOTIFY_TOKEN_TIMEOUT_MS),
    });
    if (!response.ok) {
      store.setTokens(null);
      throw new Error("Spotify session expired. Connect again.");
    }
    const payload = (await response.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in: number;
      scope?: string;
    };
    const existing = store.getTokens();
    const nextTokens: SpotifyTokens = {
      accessToken: payload.access_token,
      refreshToken: payload.refresh_token ?? refreshToken,
      expiresAt: Date.now() + payload.expires_in * 1000 - 60_000,
      scope: payload.scope ?? existing?.scope ?? SPOTIFY_SCOPES,
      userId: existing?.userId,
      displayName: existing?.displayName,
    };
    store.setTokens(nextTokens);
    return nextTokens;
  };

  const cacheProfileInSession = async (): Promise<{ id: string; name: string }> => {
    const tokens = store.getTokens();
    if (tokens?.userId) {
      return {
        id: tokens.userId,
        name: tokens.displayName?.trim() || "Spotify user",
      };
    }
    const profile = await spotifyFetch<{ id: string; display_name?: string }>("/me");
    const contributor = {
      id: profile.id,
      name: profile.display_name?.trim() || "Spotify user",
    };
    if (tokens) {
      store.setTokens({
        ...tokens,
        userId: contributor.id,
        displayName: contributor.name,
      });
    }
    return contributor;
  };

  const getAccessToken = async (): Promise<string> => {
    const tokens = store.getTokens();
    if (!tokens?.refreshToken) {
      throw new Error("Not connected to Spotify.");
    }
    if (tokens.expiresAt > Date.now()) {
      return tokens.accessToken;
    }
    const refreshed = await refreshAccessToken(tokens.refreshToken);
    return refreshed.accessToken;
  };

  const spotifyFetch = async <T>(
    path: string,
    init?: RequestInit,
    attempt = 0,
    timeoutMs = SPOTIFY_REQUEST_TIMEOUT_MS
  ): Promise<T> => {
    const accessToken = await getAccessToken();
    let response: Response;
    try {
      response = await fetch(`${SPOTIFY_API_URL}${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          ...(init?.headers ?? {}),
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const timedOut =
        error instanceof Error &&
        (error.name === "TimeoutError" ||
          error.name === "AbortError" ||
          error.message.includes("timeout"));
      if (timedOut && attempt < SPOTIFY_FETCH_MAX_ATTEMPTS - 1) {
        await sleep(parseRetryAfterMs(null, attempt));
        return spotifyFetch<T>(path, init, attempt + 1, timeoutMs);
      }
      if (timedOut) {
        throw new Error(`Spotify API timed out (${path}).`);
      }
      throw error;
    }
    if (response.status === 429) {
      const payload = (await response.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      const retryAfterRaw = response.headers.get("Retry-After");
      const parsedRetryAfter = retryAfterRaw
        ? Number.parseInt(retryAfterRaw, 10)
        : Number.NaN;
      const retryAfterSeconds =
        Number.isFinite(parsedRetryAfter) && parsedRetryAfter > 0
          ? Math.min(parsedRetryAfter, 3_600)
          : 300;
      throw new SpotifyRateLimitError(
        formatSpotifyApiError(429, path, payload.error?.message),
        retryAfterSeconds
      );
    }
    if (!response.ok) {
      const payload = (await response.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      if (
        SPOTIFY_TRANSIENT_STATUSES.has(response.status) &&
        attempt < SPOTIFY_FETCH_MAX_ATTEMPTS - 1
      ) {
        await sleep(
          parseRetryAfterMs(response.headers.get("Retry-After"), attempt)
        );
        return spotifyFetch<T>(path, init, attempt + 1, timeoutMs);
      }
      throw new Error(
        formatSpotifyApiError(response.status, path, payload.error?.message)
      );
    }
    // Spotify often returns 201 Created with an empty body for playlist item adds.
    const rawText = await response.text();
    if (!rawText) {
      return {} as T;
    }
    try {
      return JSON.parse(rawText) as T;
    } catch {
      return {} as T;
    }
  };

  const fetchAllPages = async <T>(
    firstPath: string,
    collect: (payload: T) => unknown[],
    nextPath: (payload: T) => string | null
  ): Promise<unknown[]> => {
    const items: unknown[] = [];
    let path = firstPath;
    while (path) {
      const payload = await spotifyFetch<T>(path);
      items.push(...collect(payload));
      const next = nextPath(payload);
      path = next ?? "";
    }
    return items;
  };

  const verifyContributorId = async (contributorId: string): Promise<void> => {
    const profile = await cacheProfileInSession();
    if (profile.id !== contributorId) {
      throw new Error("Contributor id does not match connected Spotify account.");
    }
  };

  const exchangeAuthCode = async (code: string, codeVerifier: string): Promise<void> => {
    const clientId = process.env.SPOTIFY_CLIENT_ID;
    const clientSecret = process.env.SPOTIFY_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      throw new Error("Spotify credentials are not configured.");
    }
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: getSpotifyRedirectUri(),
      client_id: clientId,
      client_secret: clientSecret,
      code_verifier: codeVerifier,
    });
    const response = await fetch(`${SPOTIFY_ACCOUNTS_URL}/api/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!response.ok) {
      const payload = (await response.json().catch(() => ({}))) as { error_description?: string; error?: string };
      throw new Error(payload.error_description ?? payload.error ?? "Spotify token exchange failed.");
    }
    const payload = (await response.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in: number;
      scope: string;
    };
    const existing = store.getTokens();
    store.setTokens({
      accessToken: payload.access_token,
      refreshToken: payload.refresh_token ?? existing?.refreshToken ?? "",
      expiresAt: Date.now() + payload.expires_in * 1000 - 60_000,
      scope: payload.scope,
    });
    await cacheProfileInSession();
  };

  const fetchContributorProfile = async (): Promise<SpotifyLibraryPayload["contributor"]> => {
    const contributor = await cacheProfileInSession();
    return contributor;
  };

  const fetchSavedTrackItems = async (): Promise<SpotifySavedTrackItem[]> =>
    (await fetchAllPages<{ items: SpotifySavedTrackItem[]; next: string | null }>(
      "/me/tracks?limit=50",
      (payload) => payload.items,
      (payload) => (payload.next ? toSpotifyNextCursor(payload.next) : null)
    )) as SpotifySavedTrackItem[];

  const fetchSavedTracksPage = async (
    nextPath?: string | null
  ): Promise<{ items: SpotifySavedTrackItem[]; next: string | null }> => {
    const path = resolveSpotifyPagePath(nextPath, "/me/tracks?limit=50", ["/me/tracks"]);
    const payload = await spotifyFetch<{ items: SpotifySavedTrackItem[]; next: string | null }>(path);
    return {
      items: payload.items,
      next: toSpotifyNextCursor(payload.next),
    };
  };

  const fetchPlaylistSummaries = async (): Promise<SpotifyPlaylistSummary[]> =>
    (await fetchAllPages<{ items: SpotifyPlaylistSummary[]; next: string | null }>(
      PLAYLISTS_PAGE_DEFAULT_PATH,
      (payload) => payload.items,
      (payload) => toSpotifyNextCursor(payload.next)
    )) as SpotifyPlaylistSummary[];

  const fetchPlaylistsPage = async (
    nextPath?: string | null
  ): Promise<{ items: SpotifyPlaylistSummary[]; next: string | null }> => {
    const path = resolveSpotifyPagePath(nextPath, PLAYLISTS_PAGE_DEFAULT_PATH, ["/me/playlists"]);
    const payload = await spotifyFetch<{ items: SpotifyPlaylistSummary[]; next: string | null }>(path);
    return {
      items: payload.items ?? [],
      next: toSpotifyNextCursor(payload.next),
    };
  };

  const warmupAccessToken = async (): Promise<{ ok: true }> => {
    const tokens = store.getTokens();
    if (!tokens?.refreshToken) {
      throw new Error("Not connected to Spotify.");
    }
    if (tokens.expiresAt <= Date.now() + 60_000) {
      await refreshAccessToken(tokens.refreshToken);
    }
    return { ok: true };
  };

  const fetchPlaylistTrackItems = async (playlistId: string): Promise<SpotifyPlaylistItem[]> =>
    (await fetchAllPages<{ items: SpotifyPlaylistItem[]; next: string | null }>(
      `/playlists/${playlistId}/items?limit=50`,
      (payload) => payload.items,
      (payload) => toSpotifyNextCursor(payload.next)
    )) as SpotifyPlaylistItem[];

  const fetchPlaylistTracksPage = async (
    playlistId: string,
    nextPath?: string | null
  ): Promise<{ items: SpotifyPlaylistItem[]; next: string | null }> => {
    if (!playlistId || !/^[A-Za-z0-9]+$/.test(playlistId)) {
      throw new Error("Invalid playlistId.");
    }
    const defaultPath = `/playlists/${playlistId}/items?limit=50`;
    const path = resolveSpotifyPagePath(nextPath, defaultPath, [`/playlists/${playlistId}/`]);
    const payload = await spotifyFetch<{ items: SpotifyPlaylistItem[]; next: string | null }>(path);
    return {
      items: payload.items,
      next: toSpotifyNextCursor(payload.next),
    };
  };

  const normalizeArtistIds = (artistIds: string[]): string[] =>
    [...new Set(artistIds.filter((artistId) => typeof artistId === "string" && artistId.trim()))];

  /** One artist per call — mirrors saved-tracks-page (one Spotify request per serverless invocation). */
  const fetchArtistGenre = async (artistId: string): Promise<ArtistGenreLookupResult> => {
    const normalized = artistId.trim();
    if (!normalized) {
      return { artistId: normalized, genres: [], fromCache: false };
    }

    const cached = await getCachedArtistGenres([normalized]);
    if (normalized in cached) {
      return {
        artistId: normalized,
        genres: cached[normalized] ?? [],
        fromCache: true,
      };
    }

    const artist = await spotifyFetch<{ id: string; genres: string[] }>(`/artists/${normalized}`);
    const resolvedId = artist?.id ?? normalized;
    const genres = artist?.id ? (artist.genres ?? []) : [];
    await saveCachedArtistGenres({ [resolvedId]: genres });
    return { artistId: resolvedId, genres, fromCache: false };
  };

  const fetchArtistGenreBatch = async (artistIds: string[]): Promise<ArtistGenreBatchResult> => {
    const chunk = normalizeArtistIds(artistIds).slice(0, 1);
    const stats: ArtistGenreLookupStats = {
      requested: chunk.length,
      cacheHits: 0,
      resolved: 0,
      withGenres: 0,
      emptyGenres: 0,
    };
    const genresByArtistId: Record<string, string[]> = {};
    if (chunk.length === 0) {
      return { genresByArtistId, stats };
    }

    try {
      const result = await fetchArtistGenre(chunk[0]);
      genresByArtistId[result.artistId] = result.genres;
      stats.resolved = 1;
      if (result.fromCache) {
        stats.cacheHits = 1;
      }
      if (result.genres.length > 0) {
        stats.withGenres = 1;
      } else {
        stats.emptyGenres = 1;
      }
    } catch (error) {
      stats.error = error instanceof Error ? error.message : String(error);
      if (error instanceof SpotifyRateLimitError) {
        throw error;
      }
      console.warn("[spotify] Artist genre lookup failed:", stats.error);
    }

    return { genresByArtistId, stats };
  };

  const fetchArtistGenres = async (artistIds: string[]): Promise<ArtistGenreBatchResult> => {
    const genresByArtistId: Record<string, string[]> = {};
    const uniqueArtistIds = normalizeArtistIds(artistIds);
    const stats: ArtistGenreLookupStats = {
      requested: uniqueArtistIds.length,
      cacheHits: 0,
      resolved: 0,
      withGenres: 0,
      emptyGenres: 0,
    };
    const errors: string[] = [];
    for (let index = 0; index < uniqueArtistIds.length; index += 1) {
      if (index > 0) {
        await sleep(SPOTIFY_PAGE_REQUEST_DELAY_MS);
      }
      try {
        const result = await fetchArtistGenre(uniqueArtistIds[index]);
        genresByArtistId[result.artistId] = result.genres;
        stats.resolved += 1;
        if (result.fromCache) {
          stats.cacheHits += 1;
        }
        if (result.genres.length > 0) {
          stats.withGenres += 1;
        } else {
          stats.emptyGenres += 1;
        }
      } catch (error) {
        if (error instanceof SpotifyRateLimitError) {
          throw error;
        }
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
    if (errors.length > 0) {
      stats.error = errors[0];
    }
    return { genresByArtistId, stats };
  };

  const buildLibraryPayload = (input: {
    contributor: SpotifyLibraryPayload["contributor"];
    savedItems: SpotifySavedTrackItem[];
    readablePlaylists: SpotifyPlaylistSummary[];
    playlistItemsByPlaylistId: Record<string, SpotifyPlaylistItem[]>;
  }): SpotifyLibraryPayload =>
    assembleSpotifyLibrary({
      contributor: input.contributor,
      savedItems: input.savedItems,
      readablePlaylists: input.readablePlaylists,
      playlistItemsByPlaylistId: input.playlistItemsByPlaylistId,
      genresByArtistId: {},
    });

  const fetchLibrary = async (): Promise<SpotifyLibraryPayload> => {
    const contributor = await fetchContributorProfile();
    const [savedItems, playlists] = await Promise.all([fetchSavedTrackItems(), fetchPlaylistSummaries()]);
    const readablePlaylists = filterReadablePlaylists(playlists, contributor.id);
    const playlistItemsByPlaylistId: Record<string, SpotifyPlaylistItem[]> = {};
    await mapWithConcurrency(readablePlaylists, 4, async (playlist) => {
      try {
        playlistItemsByPlaylistId[playlist.id] = await fetchPlaylistTrackItems(playlist.id);
      } catch {
        playlistItemsByPlaylistId[playlist.id] = [];
      }
    });
    return buildLibraryPayload({
      contributor,
      savedItems,
      readablePlaylists,
      playlistItemsByPlaylistId,
    });
  };

  const listPlaybackDevices = async (): Promise<SpotifyDevice[]> => {
    const payload = await spotifyFetch<{ devices: SpotifyDevice[] }>("/me/player/devices");
    return payload.devices ?? [];
  };

  const resolvePlaybackDeviceId = async (
    preferMobile = false
  ): Promise<string | null> => {
    let devices = await listPlaybackDevices();
    let device = pickPlaybackDevice(devices, preferMobile);
    // iOS often needs a beat before the Spotify app shows up as a Connect target.
    if (!device) {
      await sleep(700);
      devices = await listPlaybackDevices();
      device = pickPlaybackDevice(devices, preferMobile);
    }
    if (!device?.id) {
      return null;
    }

    if (!device.is_active) {
      try {
        await spotifyFetch("/me/player", {
          method: "PUT",
          body: JSON.stringify({ device_ids: [device.id], play: false }),
        });
      } catch {
        // Transfer can fail on backgrounded iOS — still try play on that device id.
      }
    }

    return device.id;
  };

  const startPlayback = async (
    body: Record<string, unknown>,
    opts?: { preferMobile?: boolean }
  ): Promise<void> => {
    const preferMobile = Boolean(opts?.preferMobile);
    const deviceId = await resolvePlaybackDeviceId(preferMobile);

    const attemptPlay = async (targetDeviceId: string | null) => {
      const path = targetDeviceId
        ? `/me/player/play?device_id=${encodeURIComponent(targetDeviceId)}`
        : "/me/player/play";
      await spotifyFetch(path, {
        method: "PUT",
        body: JSON.stringify(body),
      });
    };

    try {
      await attemptPlay(deviceId);
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const noDevice =
        message.includes("404") ||
        message.toLowerCase().includes("no active device") ||
        message.toLowerCase().includes("device not found");
      // Retry once without a device pin (uses Spotify's last active player).
      if (deviceId) {
        try {
          await attemptPlay(null);
          return;
        } catch {
          /* fall through */
        }
      }
      if (noDevice || !deviceId) {
        throw new Error(NO_DEVICES_MESSAGE);
      }
      throw error;
    }
  };

  const cacheNowPlayingPlaylistId = (playlistId: string | undefined): void => {
    const tokens = store.getTokens();
    if (!tokens) {
      return;
    }
    store.setTokens({
      ...tokens,
      nowPlayingPlaylistId: playlistId,
    });
  };

  const getCachedNowPlayingPlaylistId = (): string | undefined => store.getTokens()?.nowPlayingPlaylistId;

  const verifyPlaylistExists = async (playlistId: string): Promise<boolean> => {
    try {
      await spotifyFetch<{ id: string }>(`/playlists/${playlistId}?fields=id`);
      return true;
    } catch {
      return false;
    }
  };

  const findOwnedPlaylistByName = async (
    name: string,
    ownerId: string
  ): Promise<SpotifyPlaylistSummary | null> => {
    const playlists = (await fetchPlaylistSummaries()) as SpotifyPlaylistSummary[];
    return playlists.find((playlist) => playlist.name === name && playlist.owner.id === ownerId) ?? null;
  };

  const toSpotifyTrackUri = (id: string): string => {
    const trimmed = id.trim();
    if (trimmed.startsWith("spotify:track:")) {
      return trimmed;
    }
    return `spotify:track:${trimmed}`;
  };

  /** Spotify track IDs are 22-char base62. Reject mock/Apple Music ids early. */
  const isSpotifyTrackId = (id: string): boolean => {
    const trimmed = id.trim();
    if (trimmed.startsWith("spotify:track:")) {
      return /^spotify:track:[A-Za-z0-9]{22}$/.test(trimmed);
    }
    return /^[A-Za-z0-9]{22}$/.test(trimmed);
  };

  const isTransientSpotifyFailure = (message: string): boolean =>
    /temporarily unavailable|502|503|504|timed out|timeout|rate limit/i.test(
      message
    );

  const playlistItemCount = async (playlistId: string): Promise<number> => {
    const page = await spotifyFetch<{ total?: number; items?: unknown[] }>(
      `/playlists/${playlistId}/items?limit=1&fields=total,items`
    );
    if (typeof page.total === "number") {
      return page.total;
    }
    return page.items?.length ?? 0;
  };

  /** POST one small URI batch with long timeout + extra retries (70-track PUTs 502 easily). */
  const postTrackBatch = async (
    playlistId: string,
    uris: string[]
  ): Promise<void> => {
    const path = `/playlists/${playlistId}/items`;
    let lastError: Error | null = null;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try {
        if (attempt > 0) {
          await sleep(400 * 2 ** (attempt - 1));
        }
        await spotifyFetch(
          path,
          { method: "POST", body: JSON.stringify({ uris }) },
          0,
          15_000
        );
        return;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (!isTransientSpotifyFailure(lastError.message)) {
          throw lastError;
        }
      }
    }
    throw lastError ?? new Error(`Failed to add tracks to ${playlistId}.`);
  };

  /**
   * Append tracks in tiny batches. Returns how many items the playlist reports
   * afterward (may be partial if a later batch keeps 502ing).
   */
  const fillPlaylistTracks = async (
    playlistId: string,
    trackIds: string[]
  ): Promise<number> => {
    if (trackIds.length === 0) {
      return 0;
    }
    const uris = trackIds.map((id) => toSpotifyTrackUri(id));
    const batchSize = 10;
    let lastError: Error | null = null;
    for (let index = 0; index < uris.length; index += batchSize) {
      if (index > 0) {
        await sleep(450);
      }
      const batch = uris.slice(index, index + batchSize);
      try {
        await postTrackBatch(playlistId, batch);
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        const count = await playlistItemCount(playlistId).catch(() => 0);
        if (count > 0) {
          // Partial fill beats an empty playlist.
          return count;
        }
        throw lastError;
      }
    }
    await sleep(600);
    const total = await playlistItemCount(playlistId).catch(() => 0);
    if (total === 0 && lastError) {
      throw lastError;
    }
    return total;
  };

  const addTracksToPlaylist = async (
    playlistId: string,
    trackIds: string[]
  ): Promise<void> => {
    const count = await fillPlaylistTracks(playlistId, trackIds);
    if (count === 0 && trackIds.length > 0) {
      throw new Error("Could not add tracks to the MusicCue playlist.");
    }
  };

  const clearPlaylistItems = async (playlistId: string): Promise<void> => {
    type PlaylistItemPage = {
      items: { track: { uri: string } | null }[];
      next: string | null;
    };
    const tracksToRemove: { uri: string }[] = [];
    let path: string | null = `/playlists/${playlistId}/items?limit=100&fields=items(track(uri)),next`;
    while (path) {
      const page: PlaylistItemPage = await spotifyFetch<PlaylistItemPage>(path);
      for (const item of page.items ?? []) {
        if (item.track?.uri) {
          tracksToRemove.push({ uri: item.track.uri });
        }
      }
      path = page.next ? toSpotifyRelativePath(page.next) : null;
    }
    for (let index = 0; index < tracksToRemove.length; index += 100) {
      await spotifyFetch(`/playlists/${playlistId}/items`, {
        method: "DELETE",
        body: JSON.stringify({ tracks: tracksToRemove.slice(index, index + 100) }),
      });
    }
  };

  const replacePlaylistTracks = async (
    playlistId: string,
    trackIds: string[]
  ): Promise<void> => {
    if (trackIds.length === 0) {
      return;
    }
    // Avoid one giant PUT of 70+ uris — that 502s often. Seed with a small PUT,
    // then append the rest in tiny POSTs.
    const uris = trackIds.map((id) => toSpotifyTrackUri(id));
    const seed = uris.slice(0, 10);
    try {
      await spotifyFetch(
        `/playlists/${playlistId}/items`,
        { method: "PUT", body: JSON.stringify({ uris: seed }) },
        0,
        15_000
      );
    } catch {
      try {
        await clearPlaylistItems(playlistId);
      } catch {
        /* empty ok */
      }
      await postTrackBatch(playlistId, seed);
    }
    if (trackIds.length > 10) {
      await fillPlaylistTracks(playlistId, trackIds.slice(10));
    }
    await sleep(500);
    const count = await playlistItemCount(playlistId).catch(() => 0);
    if (count === 0) {
      throw new Error("Could not write tracks into the MusicCue playlist.");
    }
  };

  const buildPlaylistResult = (playlistId: string, playlistName: string, trackIds: string[]) => ({
    playlistId,
    playlistName,
    matchedCount: trackIds.length,
    matchedTrackIds: trackIds,
  });

  /** Prefer exact now-playing names, then any MusicCue* playlist the user owns (e.g. MusicCue_01). */
  const findExistingNowPlayingPlaylist = async (
    ownerId: string
  ): Promise<SpotifyPlaylistSummary | null> => {
    let next: string | null | undefined;
    let renamedFallback: SpotifyPlaylistSummary | null = null;
    // Keep this tiny — each page is another Spotify round-trip and mobile play-cue
    // already races serverless / API transient 502s.
    for (let pageIndex = 0; pageIndex < 2; pageIndex += 1) {
      const page = await fetchPlaylistsPage(next);
      const owned = page.items.filter((playlist) => playlist.owner?.id === ownerId);
      const exact = owned.find((playlist) => isNowPlayingPlaylistName(playlist.name));
      if (exact) {
        return exact;
      }
      if (!renamedFallback) {
        renamedFallback =
          owned.find((playlist) => isMusicCuePlaybackPlaylist(playlist.name)) ?? null;
      }
      next = page.next;
      if (!next) {
        break;
      }
    }
    return renamedFallback;
  };

  const addTracksWithRetry = async (playlistId: string, trackIds: string[]): Promise<void> => {
    let lastError: Error | null = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        if (attempt > 0) {
          await sleep(400 * attempt);
        }
        await addTracksToPlaylist(playlistId, trackIds);
        if ((await playlistItemCount(playlistId)) > 0) {
          return;
        }
        lastError = new Error("Playlist write returned success but stayed empty.");
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
      }
    }
    throw lastError ?? new Error("Could not add tracks to the MusicCue playlist.");
  };

  const getOrCreateNowPlayingPlaylist = async (
    trackIds: string[],
    preferredPlaylistId?: string | null
  ) => {
    const profile = await cacheProfileInSession();
    let playlistId =
      (preferredPlaylistId && preferredPlaylistId.trim()) ||
      getCachedNowPlayingPlaylistId();
    let playlistName = SPOTIFY_NOW_PLAYING_PLAYLIST_NAME;
    if (playlistId && !(await verifyPlaylistExists(playlistId))) {
      playlistId = undefined;
      cacheNowPlayingPlaylistId(undefined);
    }
    if (!playlistId) {
      try {
        const existing = await findExistingNowPlayingPlaylist(profile.id);
        if (existing) {
          playlistId = existing.id;
          playlistName = existing.name;
        }
      } catch {
        // Create below if lookup fails.
      }
    }
    if (playlistId) {
      await replacePlaylistTracks(playlistId, trackIds);
      cacheNowPlayingPlaylistId(playlistId);
      return buildPlaylistResult(playlistId, playlistName, trackIds);
    }
    const created = await spotifyFetch<{ id: string; name: string }>("/me/playlists", {
      method: "POST",
      body: JSON.stringify({
        name: SPOTIFY_NOW_PLAYING_PLAYLIST_NAME,
        public: false,
        description: "Created by Music Cue",
      }),
    });
    // New playlists sometimes reject items for a beat after create.
    await sleep(350);
    await addTracksWithRetry(created.id, trackIds);
    cacheNowPlayingPlaylistId(created.id);
    return buildPlaylistResult(created.id, created.name, trackIds);
  };

  const createPlaylist = async (name: string, trackIds: string[]) => {
    if (isNowPlayingPlaylistName(name)) {
      return getOrCreateNowPlayingPlaylist(trackIds);
    }
    const created = await spotifyFetch<{ id: string; name: string }>("/me/playlists", {
      method: "POST",
      body: JSON.stringify({ name, public: false, description: "Created by Music Cue" }),
    });
    await addTracksToPlaylist(created.id, trackIds);
    return buildPlaylistResult(created.id, created.name, trackIds);
  };

  /** Diagnostic / mobile path: always mint a brand-new playlist and fill it. */
  const createFreshCuePlaylist = async (trackIds: string[]) => {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const name = `MusicCue Cue ${stamp}`;
    const created = await spotifyFetch<{ id: string; name: string }>(
      "/me/playlists",
      {
        method: "POST",
        body: JSON.stringify({
          name,
          public: false,
          description: "Created by Music Cue (fresh cue playlist)",
        }),
      },
      0,
      15_000
    );
    if (!created?.id) {
      throw new Error("Spotify created a playlist but returned no id.");
    }
    // Give Spotify a moment before writing items into a brand-new playlist.
    await sleep(1200);
    let fillError: Error | null = null;
    let count = 0;
    try {
      count = await fillPlaylistTracks(created.id, trackIds);
    } catch (error) {
      fillError = error instanceof Error ? error : new Error(String(error));
      count = await playlistItemCount(created.id).catch(() => 0);
    }
    if (count === 0) {
      const detail = fillError?.message ?? "no error detail";
      throw new Error(
        `Created "${name}" (${created.id}) but it has 0/${trackIds.length} tracks. Last error: ${detail}`
      );
    }
    cacheNowPlayingPlaylistId(created.id);
    return {
      ...buildPlaylistResult(created.id, created.name || name, trackIds),
      matchedCount: count,
    };
  };

  const playCue = async (
    trackIds: string[],
    startIndex = 0,
    opts?: { preferMobile?: boolean; playlistId?: string | null }
  ) => {
    if (trackIds.length === 0) {
      throw new Error("No tracks to play.");
    }

    const spotifyIds = trackIds.filter((id) => isSpotifyTrackId(id));
    if (spotifyIds.length === 0) {
      throw new Error(
        "These tracks aren't Spotify IDs (looks like the mock library). Connect Spotify and click Reload library, then draw the cue again."
      );
    }
    if (spotifyIds.length < trackIds.length) {
      throw new Error(
        `Only ${spotifyIds.length}/${trackIds.length} tracks have Spotify IDs. Reload your Spotify library and redraw the cue.`
      );
    }

    const safeIndex = Math.max(0, Math.min(Math.floor(startIndex), spotifyIds.length - 1));
    const preferMobile = Boolean(opts?.preferMobile);
    const uris = spotifyIds.map((id) => toSpotifyTrackUri(id));
    const playOpts = { preferMobile };

    // Diagnostic: always mint a fresh timestamped playlist (skip overwrite path).
    // preferMobile alone was unreliable (iOS "Request Desktop Website" spoofs UA).
    let playlist: ReturnType<typeof buildPlaylistResult>;
    try {
      playlist = await createFreshCuePlaylist(spotifyIds);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Keep the underlying Spotify detail — mobile status UI now wraps so it's readable.
      if (/temporarily unavailable|502|503|timed out|timeout/i.test(message)) {
        throw new Error(
          `Spotify API hiccup while filling the new playlist: ${message}`
        );
      }
      throw error;
    }

    const trackCount = await playlistItemCount(playlist.playlistId).catch(() => 0);
    if (trackCount === 0) {
      throw new Error(
        `Created "${playlist.playlistName}" but it still has 0 tracks after add. Check that the library was reloaded from Spotify (not mock).`
      );
    }

    let lastError: Error | null = null;

    try {
      await startPlayback(
        {
          context_uri: `spotify:playlist:${playlist.playlistId}`,
          offset: { position: safeIndex },
        },
        playOpts
      );
      return {
        playlistId: playlist.playlistId,
        playlistName: playlist.playlistName,
        matchedCount: trackCount,
        requestedCount: spotifyIds.length,
        matchedTrackIds: playlist.matchedTrackIds,
      };
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
    }

    // URI list fallback when playlist context / Connect is flaky (common on iOS).
    try {
      await startPlayback({ uris, offset: { position: safeIndex } }, playOpts);
      return {
        playlistId: playlist.playlistId,
        playlistName: playlist.playlistName,
        matchedCount: trackCount,
        requestedCount: spotifyIds.length,
        matchedTrackIds: spotifyIds,
      };
    } catch (error) {
      const playMessage =
        error instanceof Error ? error.message : String(error);
      const prior = lastError?.message ?? playMessage;
      // Playlist create/add succeeded — keep that visible even when Connect fails.
      throw new Error(
        `Created "${playlist.playlistName}" with ${trackCount} tracks, but playback failed: ${prior}`
      );
    }
  };

  const getPlaybackState = async () => {
    try {
      const payload = await spotifyFetch<{
        item: {
          id: string;
          name: string;
          duration_ms?: number;
          artists: { name: string }[];
        } | null;
        progress_ms: number;
        is_playing?: boolean;
        context: { uri: string } | null;
      }>("/me/player/currently-playing");
      if (!payload.item) {
        return null;
      }
      return {
        artist: payload.item.artists.map((artist) => artist.name).join(", "),
        title: payload.item.name,
        trackIndex: 0,
        playlistName: payload.context?.uri?.includes("playlist") ? SPOTIFY_NOW_PLAYING_PLAYLIST_NAME : "",
        persistentId: payload.item.id,
        playerPosition: payload.progress_ms ?? 0,
        durationMs: payload.item.duration_ms ?? 0,
        isPlaying: Boolean(payload.is_playing),
      };
    } catch {
      return null;
    }
  };

  const getConnectionStatus = async () => {
    if (!isSpotifyConfigured()) {
      return {
        connected: false,
        configured: false,
        message: "Spotify credentials are not configured on the server.",
      };
    }
    const tokens = store.getTokens();
    if (!tokens?.refreshToken) {
      return {
        connected: false,
        configured: true,
        message: "Not connected to Spotify.",
      };
    }
    if (tokens.userId) {
      return {
        connected: true,
        configured: true,
        message: "Connected to Spotify.",
        displayName: tokens.displayName?.trim() || "Spotify user",
        userId: tokens.userId,
      };
    }
    try {
      const contributor = await cacheProfileInSession();
      return {
        connected: true,
        configured: true,
        message: "Connected to Spotify.",
        displayName: contributor.name,
        userId: contributor.id,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Spotify connection could not be verified.";
      if (message.toLowerCase().includes("rate limit")) {
        return {
          connected: true,
          configured: true,
          message: "Spotify rate limited — wait a minute, then try again.",
        };
      }
      return {
        connected: false,
        configured: true,
        message,
      };
    }
  };

  return {
    getConnectionStatus,
    buildAuthorizeUrl,
    exchangeAuthCode,
    fetchLibrary,
    fetchContributorProfile,
    fetchSavedTrackItems,
    fetchSavedTracksPage,
    fetchPlaylistSummaries,
    fetchPlaylistsPage,
    fetchPlaylistTrackItems,
    fetchPlaylistTracksPage,
    fetchArtistGenres,
    fetchArtistGenre,
    fetchArtistGenreBatch,
    warmupAccessToken,
    buildLibraryPayload,
    verifyContributorId,
    createPlaylist,
    playCue,
    getPlaybackState,
    disconnect: () => store.setTokens(null),
  };
};

"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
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
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// scripts/spotify-handler.ts
var spotify_handler_exports = {};
__export(spotify_handler_exports, {
  default: () => handler
});
module.exports = __toCommonJS(spotify_handler_exports);

// server-lib/spotify/playlistNames.ts
var NOW_PLAYING_PLAYLIST_NAMES = [
  "MusicCue \u2014 Now Playing",
  "MusicCue-Now Playing",
  "Music Cue \u2014 Now Playing"
];
var EXCLUDED_PLAYLIST_NAMES = /* @__PURE__ */ new Set([
  "Library",
  "Music",
  "Downloaded",
  "every song in my library atm",
  ...NOW_PLAYING_PLAYLIST_NAMES
]);
var isExcludedPlaylistName = (name) => {
  if (!name) {
    return false;
  }
  if (EXCLUDED_PLAYLIST_NAMES.has(name)) {
    return true;
  }
  return name.startsWith("MusicCue-") || name.startsWith("MusicCue \u2014");
};
var isNowPlayingPlaylistName = (name) => NOW_PLAYING_PLAYLIST_NAMES.includes(name);
var isMusicCuePlaybackPlaylist = (name) => {
  if (!name) {
    return false;
  }
  if (isNowPlayingPlaylistName(name)) {
    return true;
  }
  return /^music\s*cue([_\s\-—–]|$)/i.test(name.trim());
};

// server-lib/spotify/spotifyLibraryAssembly.ts
var getPlaylistItemTrack = (entry) => {
  const candidate = entry.item ?? entry.track;
  if (!candidate?.id) {
    return null;
  }
  if (candidate.type && candidate.type !== "track") {
    return null;
  }
  return candidate;
};
var filterReadablePlaylists = (playlists, profileId) => playlists.filter(
  (playlist) => (playlist.owner.id === profileId || playlist.collaborative) && !isExcludedPlaylistName(playlist.name)
);
var assembleSpotifyLibrary = (input) => {
  const playlistNames = {};
  const playlistCounts = {};
  const trackPlaylists = /* @__PURE__ */ new Map();
  const trackById = /* @__PURE__ */ new Map();
  input.savedItems.forEach((item) => {
    if (item.track?.id) {
      trackById.set(item.track.id, item.track);
    }
  });
  input.readablePlaylists.forEach((playlist) => {
    playlistNames[playlist.id] = playlist.name;
    playlistCounts[playlist.id] = 0;
    const playlistItems = input.playlistItemsByPlaylistId[playlist.id] ?? [];
    playlistItems.forEach((entry) => {
      const track = getPlaylistItemTrack(entry);
      const trackId = track?.id;
      if (!trackId) {
        return;
      }
      trackById.set(trackId, track);
      playlistCounts[playlist.id] = (playlistCounts[playlist.id] ?? 0) + 1;
      const memberships = trackPlaylists.get(trackId) ?? /* @__PURE__ */ new Set();
      memberships.add(playlist.id);
      trackPlaylists.set(trackId, memberships);
    });
  });
  const songs = [...trackById.entries()].map(([trackId, track]) => {
    const primaryArtist = track.artists[0];
    const genres = primaryArtist ? input.genresByArtistId[primaryArtist.id] ?? [] : [];
    const savedItem = input.savedItems.find((item) => item.track?.id === trackId);
    return {
      id: trackId,
      title: track.name,
      artist: track.artists.map((artist) => artist.name).join(", "),
      album: track.album.name,
      // Store only the primary artist's first Spotify genre to keep snapshots small.
      genre: genres[0] ?? "Unknown",
      year: Number.parseInt(track.album.release_date.slice(0, 4), 10) || (/* @__PURE__ */ new Date()).getFullYear(),
      playCount: track.popularity,
      rating: 0,
      loved: true,
      dateAdded: savedItem?.added_at ?? "",
      trackType: "File",
      durationMs: track.duration_ms,
      playlists: [...trackPlaylists.get(trackId) ?? []]
    };
  });
  const genreCounts = {};
  songs.forEach((song) => {
    genreCounts[song.genre] = (genreCounts[song.genre] ?? 0) + 1;
  });
  const years = songs.map((song) => song.year);
  return {
    contributor: input.contributor,
    songs,
    stats: {
      minYear: years.length ? Math.min(...years) : 1970,
      maxYear: years.length ? Math.max(...years) : (/* @__PURE__ */ new Date()).getFullYear(),
      genres: Object.keys(genreCounts).sort((left, right) => left.localeCompare(right)),
      genreCounts,
      maxPlayCount: songs.reduce((max, song) => Math.max(max, song.playCount), 1),
      playlistIds: input.readablePlaylists.map((playlist) => playlist.id),
      playlistNames,
      playlistCounts
    }
  };
};
var mapWithConcurrency = async (items, concurrency, mapper) => {
  if (items.length === 0) {
    return [];
  }
  const results = new Array(items.length);
  let nextIndex = 0;
  const worker = async () => {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await mapper(items[currentIndex], currentIndex);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, () => worker())
  );
  return results;
};

// server-lib/spotify/sharedLibraryRemoteStore.ts
var import_client_s3 = require("@aws-sdk/client-s3");
var isVercelProduction = () => process.env.VERCEL === "1";
var useS3Storage = () => {
  const override = process.env.SHARED_LIBRARY_STORAGE?.toLowerCase();
  if (override === "blob") {
    return false;
  }
  if (override === "s3" || override === "r2") {
    return Boolean(
      process.env.SHARED_LIBRARY_S3_BUCKET && process.env.SHARED_LIBRARY_S3_ACCESS_KEY_ID && process.env.SHARED_LIBRARY_S3_SECRET_ACCESS_KEY
    );
  }
  return Boolean(
    process.env.SHARED_LIBRARY_S3_BUCKET && process.env.SHARED_LIBRARY_S3_ACCESS_KEY_ID && process.env.SHARED_LIBRARY_S3_SECRET_ACCESS_KEY
  );
};
var useBlobStorage = () => {
  const override = process.env.SHARED_LIBRARY_STORAGE?.toLowerCase();
  if (override === "s3" || override === "r2") {
    return false;
  }
  if (override === "blob") {
    return Boolean(process.env.BLOB_READ_WRITE_TOKEN || isVercelProduction() && process.env.BLOB_STORE_ID);
  }
  if (useS3Storage()) {
    return false;
  }
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    return true;
  }
  if (isVercelProduction() && process.env.BLOB_STORE_ID) {
    return true;
  }
  return false;
};
var streamToString = async (body) => {
  if (!body) {
    return "";
  }
  if (typeof body === "string") {
    return body;
  }
  if (body instanceof Uint8Array) {
    return new TextDecoder().decode(body);
  }
  if (typeof body.transformToByteArray === "function") {
    const bytes = await body.transformToByteArray();
    return new TextDecoder().decode(bytes);
  }
  const stream = body;
  if (stream && typeof stream[Symbol.asyncIterator] === "function") {
    const chunks = [];
    for await (const chunk of stream) {
      chunks.push(chunk);
    }
    if (chunks.length === 0) {
      return "";
    }
    const totalLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const merged = new Uint8Array(totalLength);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }
    return new TextDecoder().decode(merged);
  }
  return "";
};
var s3Client = null;
var getS3Client = () => {
  if (s3Client) {
    return s3Client;
  }
  const endpoint = process.env.SHARED_LIBRARY_S3_ENDPOINT;
  s3Client = new import_client_s3.S3Client({
    region: process.env.SHARED_LIBRARY_S3_REGION ?? "auto",
    endpoint: endpoint || void 0,
    forcePathStyle: Boolean(endpoint),
    credentials: {
      accessKeyId: process.env.SHARED_LIBRARY_S3_ACCESS_KEY_ID,
      secretAccessKey: process.env.SHARED_LIBRARY_S3_SECRET_ACCESS_KEY
    }
  });
  return s3Client;
};
var createS3RemoteStore = () => {
  const bucket = process.env.SHARED_LIBRARY_S3_BUCKET;
  return {
    backend: "s3",
    readJson: async (key) => {
      try {
        const result = await getS3Client().send(
          new import_client_s3.GetObjectCommand({
            Bucket: bucket,
            Key: key
          })
        );
        const text = await streamToString(result.Body);
        if (!text) {
          return null;
        }
        return JSON.parse(text);
      } catch {
        return null;
      }
    },
    writeJson: async (key, payload) => {
      await getS3Client().send(
        new import_client_s3.PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: JSON.stringify(payload),
          ContentType: "application/json"
        })
      );
    },
    listJsonKeys: async (prefix) => {
      const entries = [];
      let continuationToken;
      do {
        const result = await getS3Client().send(
          new import_client_s3.ListObjectsV2Command({
            Bucket: bucket,
            Prefix: prefix,
            ContinuationToken: continuationToken
          })
        );
        (result.Contents ?? []).forEach((object) => {
          if (!object.Key) {
            return;
          }
          entries.push({
            key: object.Key,
            updatedAt: object.LastModified ?? /* @__PURE__ */ new Date(0)
          });
        });
        continuationToken = result.IsTruncated ? result.NextContinuationToken : void 0;
      } while (continuationToken);
      return entries;
    }
  };
};
var getBlobModule = async () => import("@vercel/blob");
var createBlobRemoteStore = () => ({
  backend: "blob",
  readJson: async (key) => {
    const { get } = await getBlobModule();
    try {
      const result = await get(key, { access: "private", useCache: false });
      if (!result || result.statusCode !== 200 || !result.stream) {
        return null;
      }
      const text = await new Response(result.stream).text();
      return JSON.parse(text);
    } catch {
      return null;
    }
  },
  writeJson: async (key, payload) => {
    const { put } = await getBlobModule();
    await put(key, JSON.stringify(payload), {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "application/json"
    });
  },
  listJsonKeys: async (prefix) => {
    const { list } = await getBlobModule();
    const { blobs } = await list({ prefix });
    return blobs.map((blob) => ({
      key: blob.pathname,
      updatedAt: blob.uploadedAt
    }));
  }
});
var getRemoteJsonStore = () => {
  if (useS3Storage()) {
    return createS3RemoteStore();
  }
  if (useBlobStorage()) {
    return createBlobRemoteStore();
  }
  return null;
};
var isRemoteStorageConfigured = () => getRemoteJsonStore() !== null;

// server-lib/spotify/artistGenreCache.ts
var CACHE_PREFIX = "music-cue/artist-genres/by-id";
var cacheKey = (artistId) => `${CACHE_PREFIX}/${artistId}.json`;
var readLocalGenreCache = () => {
  return /* @__PURE__ */ new Map();
};
var localGenreCache = null;
var getLocalGenreCache = () => {
  if (!localGenreCache) {
    localGenreCache = readLocalGenreCache();
  }
  return localGenreCache;
};
var getCachedArtistGenres = async (artistIds) => {
  const uniqueIds = [...new Set(artistIds.filter((artistId) => artistId.trim()))];
  const genresByArtistId = {};
  if (uniqueIds.length === 0) {
    return genresByArtistId;
  }
  const remote = getRemoteJsonStore();
  if (!remote) {
    const local = getLocalGenreCache();
    uniqueIds.forEach((artistId) => {
      const cached = local.get(artistId);
      if (cached) {
        genresByArtistId[artistId] = cached.genres;
      }
    });
    return genresByArtistId;
  }
  await Promise.all(
    uniqueIds.map(async (artistId) => {
      const cached = await remote.readJson(cacheKey(artistId));
      if (cached && Array.isArray(cached.genres)) {
        genresByArtistId[artistId] = cached.genres;
      }
    })
  );
  return genresByArtistId;
};
var saveCachedArtistGenres = async (genresByArtistId) => {
  const entries = Object.entries(genresByArtistId);
  if (entries.length === 0) {
    return;
  }
  const updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  const remote = getRemoteJsonStore();
  if (!remote) {
    const local = getLocalGenreCache();
    entries.forEach(([artistId, genres]) => {
      local.set(artistId, { genres, updatedAt });
    });
    return;
  }
  await Promise.all(
    entries.map(
      ([artistId, genres]) => remote.writeJson(cacheKey(artistId), {
        genres,
        updatedAt
      })
    )
  );
};

// server-lib/spotify/spotifySession.ts
var import_node_crypto = require("node:crypto");
var SPOTIFY_SESSION_COOKIE = "music_cue_spotify_session";
var getSessionSecret = () => {
  const secret = process.env.SPOTIFY_SESSION_SECRET;
  if (secret) {
    return secret;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("SPOTIFY_SESSION_SECRET is required in production.");
  }
  return "music-cue-dev-session-secret";
};
var sealSpotifySession = (tokens) => {
  const payload = Buffer.from(JSON.stringify(tokens), "utf8").toString("base64url");
  const signature = (0, import_node_crypto.createHmac)("sha256", getSessionSecret()).update(payload).digest("base64url");
  return `${payload}.${signature}`;
};
var unsealSpotifySession = (value) => {
  if (!value) {
    return null;
  }
  const [payload, signature] = value.split(".");
  if (!payload || !signature) {
    return null;
  }
  const expected = (0, import_node_crypto.createHmac)("sha256", getSessionSecret()).update(payload).digest("base64url");
  const signatureBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  if (signatureBuffer.length !== expectedBuffer.length || !(0, import_node_crypto.timingSafeEqual)(signatureBuffer, expectedBuffer)) {
    return null;
  }
  try {
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
};
var parseCookieHeader = (cookieHeader) => {
  if (!cookieHeader) {
    return {};
  }
  return cookieHeader.split(";").reduce((cookies, part) => {
    const [rawKey, ...rawValue] = part.trim().split("=");
    if (!rawKey) {
      return cookies;
    }
    cookies[rawKey] = decodeURIComponent(rawValue.join("="));
    return cookies;
  }, {});
};
var getSpotifySessionCookie = (cookieHeader) => unsealSpotifySession(parseCookieHeader(cookieHeader)[SPOTIFY_SESSION_COOKIE]);
var buildSpotifySessionSetCookie = (tokens) => {
  if (!tokens?.refreshToken) {
    return `${SPOTIFY_SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
  }
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${SPOTIFY_SESSION_COOKIE}=${sealSpotifySession(tokens)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}${secure}`;
};

// server-lib/spotify/spotifyClient.ts
var SpotifyRateLimitError = class extends Error {
  constructor(message, retryAfterSeconds) {
    super(message);
    this.name = "SpotifyRateLimitError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
};
var SPOTIFY_ACCOUNTS_URL = "https://accounts.spotify.com";
var SPOTIFY_API_URL = "https://api.spotify.com/v1";
var SPOTIFY_NOW_PLAYING_PLAYLIST_NAME = "MusicCue \u2014 Now Playing";
var SPOTIFY_SCOPES = [
  "user-library-read",
  "playlist-read-private",
  "playlist-modify-private",
  "user-read-playback-state",
  "user-modify-playback-state"
].join(" ");
var NO_DEVICES_MESSAGE = "No active Spotify player. On iPhone: open the Spotify app, play any song for a second, return here, then tap Play Queue again.";
var sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
var parseRetryAfterMs = (retryAfterHeader, attempt) => {
  if (retryAfterHeader) {
    const seconds = Number.parseInt(retryAfterHeader, 10);
    if (Number.isFinite(seconds) && seconds > 0) {
      return seconds * 1e3;
    }
  }
  return Math.min(1e3 * 2 ** attempt, 1e4);
};
var SPOTIFY_API_ORIGIN = "https://api.spotify.com";
var SPOTIFY_REQUEST_TIMEOUT_MS = 6e3;
var SPOTIFY_FETCH_MAX_ATTEMPTS = 3;
var SPOTIFY_TRANSIENT_STATUSES = /* @__PURE__ */ new Set([502, 503, 504]);
var SPOTIFY_TOKEN_TIMEOUT_MS = 4e3;
var PLAYLISTS_PAGE_DEFAULT_PATH = "/me/playlists?limit=50";
var SPOTIFY_PAGE_REQUEST_DELAY_MS = 750;
var tryDecodeURIComponent = (value) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};
var toSpotifyRelativePath = (raw) => {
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
var toSpotifyNextCursor = (next) => {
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
var resolveSpotifyPagePath = (nextPath, defaultPath, allowedPrefixes) => {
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
var formatSpotifyApiError = (status, path2, spotifyMessage) => {
  const normalizedMessage = spotifyMessage?.toLowerCase() ?? "";
  if (status === 429) {
    return `Spotify rate limit reached (${path2}). Wait a moment and try again.`;
  }
  if (status === 504) {
    return `Spotify request timed out (${path2}). Try again in a moment.`;
  }
  if (status === 503 || status === 502) {
    return `Spotify is temporarily unavailable (${path2}).`;
  }
  if (normalizedMessage.includes("timed out") || normalizedMessage.includes("timeout")) {
    return `Spotify API timed out (${path2}).`;
  }
  if (status === 403 && (normalizedMessage.includes("not registered") || normalizedMessage.includes("developer dashboard") || normalizedMessage.includes("check settings on developer.spotify.com"))) {
    return "This Spotify account is not allowlisted for this app yet. The site owner must add your Spotify email in the Spotify Developer Dashboard (User Management), then you can disconnect and connect again.";
  }
  if (spotifyMessage) {
    return `${spotifyMessage} (${path2})`;
  }
  return `Spotify API error (${status}) (${path2})`;
};
var pickPlaybackDevice = (devices, preferMobile = false) => {
  const available = devices.filter((device) => device.id && !device.is_restricted);
  const pool = available.length > 0 ? available : (
    // Last resort: some iOS clients report as restricted but still accept play.
    devices.filter((device) => Boolean(device.id))
  );
  if (pool.length === 0) {
    return null;
  }
  const byType = (type) => pool.find((device) => device.type === type);
  const active = pool.find((device) => device.is_active);
  if (active) {
    return active;
  }
  if (preferMobile) {
    return byType("Smartphone") ?? byType("Tablet") ?? byType("Computer") ?? pool[0];
  }
  return byType("Computer") ?? byType("Smartphone") ?? byType("Tablet") ?? pool[0];
};
var getSpotifyRedirectUri = () => {
  if (process.env.SPOTIFY_REDIRECT_URI) {
    return process.env.SPOTIFY_REDIRECT_URI;
  }
  if (process.env.SITE_URL) {
    return `${process.env.SITE_URL.replace(/\/$/, "")}/music-cue/spotify/callback`;
  }
  return "http://127.0.0.1:5174/spotify/callback";
};
var isSpotifyConfigured = () => Boolean(process.env.SPOTIFY_CLIENT_ID && process.env.SPOTIFY_CLIENT_SECRET);
var createCookieSessionStore = (cookieHeader, setCookie) => {
  let tokens = getSpotifySessionCookie(cookieHeader);
  return {
    getTokens: () => tokens,
    setTokens: (nextTokens) => {
      tokens = nextTokens;
      setCookie(buildSpotifySessionSetCookie(nextTokens));
    }
  };
};
var createSpotifyClient = (store) => {
  const buildAuthorizeUrl = (codeChallenge, state) => {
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
      state
    });
    return `${SPOTIFY_ACCOUNTS_URL}/authorize?${params.toString()}`;
  };
  const refreshAccessToken = async (refreshToken) => {
    const clientId = process.env.SPOTIFY_CLIENT_ID;
    const clientSecret = process.env.SPOTIFY_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      throw new Error("Spotify credentials are not configured.");
    }
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret
    });
    const response = await fetch(`${SPOTIFY_ACCOUNTS_URL}/api/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(SPOTIFY_TOKEN_TIMEOUT_MS)
    });
    if (!response.ok) {
      store.setTokens(null);
      throw new Error("Spotify session expired. Connect again.");
    }
    const payload = await response.json();
    const existing = store.getTokens();
    const nextTokens = {
      accessToken: payload.access_token,
      refreshToken: payload.refresh_token ?? refreshToken,
      expiresAt: Date.now() + payload.expires_in * 1e3 - 6e4,
      scope: payload.scope ?? existing?.scope ?? SPOTIFY_SCOPES,
      userId: existing?.userId,
      displayName: existing?.displayName
    };
    store.setTokens(nextTokens);
    return nextTokens;
  };
  const cacheProfileInSession = async () => {
    const tokens = store.getTokens();
    if (tokens?.userId) {
      return {
        id: tokens.userId,
        name: tokens.displayName?.trim() || "Spotify user"
      };
    }
    const profile = await spotifyFetch("/me");
    const contributor = {
      id: profile.id,
      name: profile.display_name?.trim() || "Spotify user"
    };
    if (tokens) {
      store.setTokens({
        ...tokens,
        userId: contributor.id,
        displayName: contributor.name
      });
    }
    return contributor;
  };
  const getAccessToken = async () => {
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
  const spotifyFetch = async (path2, init, attempt = 0, timeoutMs = SPOTIFY_REQUEST_TIMEOUT_MS) => {
    const accessToken = await getAccessToken();
    let response;
    try {
      response = await fetch(`${SPOTIFY_API_URL}${path2}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          ...init?.headers ?? {}
        },
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError" || error.message.includes("timeout"));
      if (timedOut && attempt < SPOTIFY_FETCH_MAX_ATTEMPTS - 1) {
        await sleep(parseRetryAfterMs(null, attempt));
        return spotifyFetch(path2, init, attempt + 1, timeoutMs);
      }
      if (timedOut) {
        throw new Error(`Spotify API timed out (${path2}).`);
      }
      throw error;
    }
    if (response.status === 429) {
      const payload = await response.json().catch(() => ({}));
      const retryAfterRaw = response.headers.get("Retry-After");
      const parsedRetryAfter = retryAfterRaw ? Number.parseInt(retryAfterRaw, 10) : Number.NaN;
      const retryAfterSeconds = Number.isFinite(parsedRetryAfter) && parsedRetryAfter > 0 ? Math.min(parsedRetryAfter, 3600) : 300;
      throw new SpotifyRateLimitError(
        formatSpotifyApiError(429, path2, payload.error?.message),
        retryAfterSeconds
      );
    }
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      if (SPOTIFY_TRANSIENT_STATUSES.has(response.status) && attempt < SPOTIFY_FETCH_MAX_ATTEMPTS - 1) {
        await sleep(
          parseRetryAfterMs(response.headers.get("Retry-After"), attempt)
        );
        return spotifyFetch(path2, init, attempt + 1, timeoutMs);
      }
      throw new Error(
        formatSpotifyApiError(response.status, path2, payload.error?.message)
      );
    }
    const rawText = await response.text();
    if (!rawText) {
      return {};
    }
    try {
      return JSON.parse(rawText);
    } catch {
      return {};
    }
  };
  const fetchAllPages = async (firstPath, collect, nextPath) => {
    const items = [];
    let path2 = firstPath;
    while (path2) {
      const payload = await spotifyFetch(path2);
      items.push(...collect(payload));
      const next = nextPath(payload);
      path2 = next ?? "";
    }
    return items;
  };
  const verifyContributorId = async (contributorId) => {
    const profile = await cacheProfileInSession();
    if (profile.id !== contributorId) {
      throw new Error("Contributor id does not match connected Spotify account.");
    }
  };
  const exchangeAuthCode = async (code, codeVerifier) => {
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
      code_verifier: codeVerifier
    });
    const response = await fetch(`${SPOTIFY_ACCOUNTS_URL}/api/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body
    });
    if (!response.ok) {
      const payload2 = await response.json().catch(() => ({}));
      throw new Error(payload2.error_description ?? payload2.error ?? "Spotify token exchange failed.");
    }
    const payload = await response.json();
    const existing = store.getTokens();
    store.setTokens({
      accessToken: payload.access_token,
      refreshToken: payload.refresh_token ?? existing?.refreshToken ?? "",
      expiresAt: Date.now() + payload.expires_in * 1e3 - 6e4,
      scope: payload.scope
    });
    await cacheProfileInSession();
  };
  const fetchContributorProfile = async () => {
    const contributor = await cacheProfileInSession();
    return contributor;
  };
  const fetchSavedTrackItems = async () => await fetchAllPages(
    "/me/tracks?limit=50",
    (payload) => payload.items,
    (payload) => payload.next ? toSpotifyNextCursor(payload.next) : null
  );
  const fetchSavedTracksPage = async (nextPath) => {
    const path2 = resolveSpotifyPagePath(nextPath, "/me/tracks?limit=50", ["/me/tracks"]);
    const payload = await spotifyFetch(path2);
    return {
      items: payload.items,
      next: toSpotifyNextCursor(payload.next)
    };
  };
  const fetchPlaylistSummaries = async () => await fetchAllPages(
    PLAYLISTS_PAGE_DEFAULT_PATH,
    (payload) => payload.items,
    (payload) => toSpotifyNextCursor(payload.next)
  );
  const fetchPlaylistsPage = async (nextPath) => {
    const path2 = resolveSpotifyPagePath(nextPath, PLAYLISTS_PAGE_DEFAULT_PATH, ["/me/playlists"]);
    const payload = await spotifyFetch(path2);
    return {
      items: payload.items ?? [],
      next: toSpotifyNextCursor(payload.next)
    };
  };
  const warmupAccessToken = async () => {
    const tokens = store.getTokens();
    if (!tokens?.refreshToken) {
      throw new Error("Not connected to Spotify.");
    }
    if (tokens.expiresAt <= Date.now() + 6e4) {
      await refreshAccessToken(tokens.refreshToken);
    }
    return { ok: true };
  };
  const fetchPlaylistTrackItems = async (playlistId) => await fetchAllPages(
    `/playlists/${playlistId}/items?limit=50`,
    (payload) => payload.items,
    (payload) => toSpotifyNextCursor(payload.next)
  );
  const fetchPlaylistTracksPage = async (playlistId, nextPath) => {
    if (!playlistId || !/^[A-Za-z0-9]+$/.test(playlistId)) {
      throw new Error("Invalid playlistId.");
    }
    const defaultPath = `/playlists/${playlistId}/items?limit=50`;
    const path2 = resolveSpotifyPagePath(nextPath, defaultPath, [`/playlists/${playlistId}/`]);
    const payload = await spotifyFetch(path2);
    return {
      items: payload.items,
      next: toSpotifyNextCursor(payload.next)
    };
  };
  const normalizeArtistIds = (artistIds) => [...new Set(artistIds.filter((artistId) => typeof artistId === "string" && artistId.trim()))];
  const fetchArtistGenre = async (artistId) => {
    const normalized = artistId.trim();
    if (!normalized) {
      return { artistId: normalized, genres: [], fromCache: false };
    }
    const cached = await getCachedArtistGenres([normalized]);
    if (normalized in cached) {
      return {
        artistId: normalized,
        genres: cached[normalized] ?? [],
        fromCache: true
      };
    }
    const artist = await spotifyFetch(`/artists/${normalized}`);
    const resolvedId = artist?.id ?? normalized;
    const genres = artist?.id ? artist.genres ?? [] : [];
    await saveCachedArtistGenres({ [resolvedId]: genres });
    return { artistId: resolvedId, genres, fromCache: false };
  };
  const fetchArtistGenreBatch = async (artistIds) => {
    const chunk = normalizeArtistIds(artistIds).slice(0, 1);
    const stats = {
      requested: chunk.length,
      cacheHits: 0,
      resolved: 0,
      withGenres: 0,
      emptyGenres: 0
    };
    const genresByArtistId = {};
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
  const fetchArtistGenres = async (artistIds) => {
    const genresByArtistId = {};
    const uniqueArtistIds = normalizeArtistIds(artistIds);
    const stats = {
      requested: uniqueArtistIds.length,
      cacheHits: 0,
      resolved: 0,
      withGenres: 0,
      emptyGenres: 0
    };
    const errors = [];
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
  const buildLibraryPayload = (input) => assembleSpotifyLibrary({
    contributor: input.contributor,
    savedItems: input.savedItems,
    readablePlaylists: input.readablePlaylists,
    playlistItemsByPlaylistId: input.playlistItemsByPlaylistId,
    genresByArtistId: {}
  });
  const fetchLibrary = async () => {
    const contributor = await fetchContributorProfile();
    const [savedItems, playlists] = await Promise.all([fetchSavedTrackItems(), fetchPlaylistSummaries()]);
    const readablePlaylists = filterReadablePlaylists(playlists, contributor.id);
    const playlistItemsByPlaylistId = {};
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
      playlistItemsByPlaylistId
    });
  };
  const listPlaybackDevices = async () => {
    const payload = await spotifyFetch("/me/player/devices");
    return payload.devices ?? [];
  };
  const resolvePlaybackDeviceId = async (preferMobile = false) => {
    let devices = await listPlaybackDevices();
    let device = pickPlaybackDevice(devices, preferMobile);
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
          body: JSON.stringify({ device_ids: [device.id], play: false })
        });
      } catch {
      }
    }
    return device.id;
  };
  const startPlayback = async (body, opts) => {
    const preferMobile = Boolean(opts?.preferMobile);
    const deviceId = await resolvePlaybackDeviceId(preferMobile);
    const attemptPlay = async (targetDeviceId) => {
      const path2 = targetDeviceId ? `/me/player/play?device_id=${encodeURIComponent(targetDeviceId)}` : "/me/player/play";
      await spotifyFetch(path2, {
        method: "PUT",
        body: JSON.stringify(body)
      });
    };
    try {
      await attemptPlay(deviceId);
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const noDevice = message.includes("404") || message.toLowerCase().includes("no active device") || message.toLowerCase().includes("device not found");
      if (deviceId) {
        try {
          await attemptPlay(null);
          return;
        } catch {
        }
      }
      if (noDevice || !deviceId) {
        throw new Error(NO_DEVICES_MESSAGE);
      }
      throw error;
    }
  };
  const cacheNowPlayingPlaylistId = (playlistId) => {
    const tokens = store.getTokens();
    if (!tokens) {
      return;
    }
    store.setTokens({
      ...tokens,
      nowPlayingPlaylistId: playlistId
    });
  };
  const getCachedNowPlayingPlaylistId = () => store.getTokens()?.nowPlayingPlaylistId;
  const verifyPlaylistExists = async (playlistId) => {
    try {
      await spotifyFetch(`/playlists/${playlistId}?fields=id`);
      return true;
    } catch {
      return false;
    }
  };
  const findOwnedPlaylistByName = async (name, ownerId) => {
    const playlists = await fetchPlaylistSummaries();
    return playlists.find((playlist) => playlist.name === name && playlist.owner.id === ownerId) ?? null;
  };
  const toSpotifyTrackUri = (id) => {
    const trimmed = id.trim();
    if (trimmed.startsWith("spotify:track:")) {
      return trimmed;
    }
    return `spotify:track:${trimmed}`;
  };
  const isSpotifyTrackId = (id) => {
    const trimmed = id.trim();
    if (trimmed.startsWith("spotify:track:")) {
      return /^spotify:track:[A-Za-z0-9]{22}$/.test(trimmed);
    }
    return /^[A-Za-z0-9]{22}$/.test(trimmed);
  };
  const isTransientSpotifyFailure = (message) => /temporarily unavailable|502|503|504|timed out|timeout|rate limit/i.test(
    message
  );
  const playlistItemCount = async (playlistId) => {
    const page = await spotifyFetch(
      `/playlists/${playlistId}/items?limit=1&fields=total,items`
    );
    if (typeof page.total === "number") {
      return page.total;
    }
    return page.items?.length ?? 0;
  };
  const postTrackBatch = async (playlistId, uris) => {
    const path2 = `/playlists/${playlistId}/items`;
    let lastError = null;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try {
        if (attempt > 0) {
          await sleep(400 * 2 ** (attempt - 1));
        }
        await spotifyFetch(
          path2,
          { method: "POST", body: JSON.stringify({ uris }) },
          0,
          15e3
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
  const fillPlaylistTracks = async (playlistId, trackIds) => {
    if (trackIds.length === 0) {
      return 0;
    }
    const uris = trackIds.map((id) => toSpotifyTrackUri(id));
    const batchSize = 10;
    let lastError = null;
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
  const addTracksToPlaylist = async (playlistId, trackIds) => {
    const count = await fillPlaylistTracks(playlistId, trackIds);
    if (count === 0 && trackIds.length > 0) {
      throw new Error("Could not add tracks to the MusicCue playlist.");
    }
  };
  const clearPlaylistItems = async (playlistId) => {
    const tracksToRemove = [];
    let path2 = `/playlists/${playlistId}/items?limit=100&fields=items(track(uri)),next`;
    while (path2) {
      const page = await spotifyFetch(path2);
      for (const item of page.items ?? []) {
        if (item.track?.uri) {
          tracksToRemove.push({ uri: item.track.uri });
        }
      }
      path2 = page.next ? toSpotifyRelativePath(page.next) : null;
    }
    for (let index = 0; index < tracksToRemove.length; index += 100) {
      await spotifyFetch(`/playlists/${playlistId}/items`, {
        method: "DELETE",
        body: JSON.stringify({ tracks: tracksToRemove.slice(index, index + 100) })
      });
    }
  };
  const replacePlaylistTracks = async (playlistId, trackIds) => {
    if (trackIds.length === 0) {
      return;
    }
    const uris = trackIds.map((id) => toSpotifyTrackUri(id));
    const seed = uris.slice(0, 10);
    try {
      await spotifyFetch(
        `/playlists/${playlistId}/items`,
        { method: "PUT", body: JSON.stringify({ uris: seed }) },
        0,
        15e3
      );
    } catch {
      try {
        await clearPlaylistItems(playlistId);
      } catch {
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
  const buildPlaylistResult = (playlistId, playlistName, trackIds) => ({
    playlistId,
    playlistName,
    matchedCount: trackIds.length,
    matchedTrackIds: trackIds
  });
  const findExistingNowPlayingPlaylist = async (ownerId) => {
    let next;
    let renamedFallback = null;
    for (let pageIndex = 0; pageIndex < 2; pageIndex += 1) {
      const page = await fetchPlaylistsPage(next);
      const owned = page.items.filter((playlist) => playlist.owner?.id === ownerId);
      const exact = owned.find((playlist) => isNowPlayingPlaylistName(playlist.name));
      if (exact) {
        return exact;
      }
      if (!renamedFallback) {
        renamedFallback = owned.find((playlist) => isMusicCuePlaybackPlaylist(playlist.name)) ?? null;
      }
      next = page.next;
      if (!next) {
        break;
      }
    }
    return renamedFallback;
  };
  const addTracksWithRetry = async (playlistId, trackIds) => {
    let lastError = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        if (attempt > 0) {
          await sleep(400 * attempt);
        }
        await addTracksToPlaylist(playlistId, trackIds);
        if (await playlistItemCount(playlistId) > 0) {
          return;
        }
        lastError = new Error("Playlist write returned success but stayed empty.");
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
      }
    }
    throw lastError ?? new Error("Could not add tracks to the MusicCue playlist.");
  };
  const getOrCreateNowPlayingPlaylist = async (trackIds, preferredPlaylistId) => {
    const profile = await cacheProfileInSession();
    let playlistId = preferredPlaylistId && preferredPlaylistId.trim() || getCachedNowPlayingPlaylistId();
    let playlistName = SPOTIFY_NOW_PLAYING_PLAYLIST_NAME;
    if (playlistId && !await verifyPlaylistExists(playlistId)) {
      playlistId = void 0;
      cacheNowPlayingPlaylistId(void 0);
    }
    if (!playlistId) {
      try {
        const existing = await findExistingNowPlayingPlaylist(profile.id);
        if (existing) {
          playlistId = existing.id;
          playlistName = existing.name;
        }
      } catch {
      }
    }
    if (playlistId) {
      await replacePlaylistTracks(playlistId, trackIds);
      cacheNowPlayingPlaylistId(playlistId);
      return buildPlaylistResult(playlistId, playlistName, trackIds);
    }
    const created = await spotifyFetch("/me/playlists", {
      method: "POST",
      body: JSON.stringify({
        name: SPOTIFY_NOW_PLAYING_PLAYLIST_NAME,
        public: false,
        description: "Created by Music Cue"
      })
    });
    await sleep(350);
    await addTracksWithRetry(created.id, trackIds);
    cacheNowPlayingPlaylistId(created.id);
    return buildPlaylistResult(created.id, created.name, trackIds);
  };
  const createPlaylist = async (name, trackIds) => {
    if (isNowPlayingPlaylistName(name)) {
      return getOrCreateNowPlayingPlaylist(trackIds);
    }
    const created = await spotifyFetch("/me/playlists", {
      method: "POST",
      body: JSON.stringify({ name, public: false, description: "Created by Music Cue" })
    });
    await addTracksToPlaylist(created.id, trackIds);
    return buildPlaylistResult(created.id, created.name, trackIds);
  };
  const createFreshCuePlaylist = async (trackIds) => {
    const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const name = `MusicCue Cue ${stamp}`;
    const created = await spotifyFetch(
      "/me/playlists",
      {
        method: "POST",
        body: JSON.stringify({
          name,
          public: false,
          description: "Created by Music Cue (fresh cue playlist)"
        })
      },
      0,
      15e3
    );
    if (!created?.id) {
      throw new Error("Spotify created a playlist but returned no id.");
    }
    await sleep(1200);
    let fillError = null;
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
      matchedCount: count
    };
  };
  const playCue = async (trackIds, startIndex = 0, opts) => {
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
    let playlist;
    try {
      playlist = await createFreshCuePlaylist(spotifyIds);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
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
    let lastError = null;
    try {
      await startPlayback(
        {
          context_uri: `spotify:playlist:${playlist.playlistId}`,
          offset: { position: safeIndex }
        },
        playOpts
      );
      return {
        playlistId: playlist.playlistId,
        playlistName: playlist.playlistName,
        matchedCount: trackCount,
        requestedCount: spotifyIds.length,
        matchedTrackIds: playlist.matchedTrackIds
      };
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
    }
    try {
      await startPlayback({ uris, offset: { position: safeIndex } }, playOpts);
      return {
        playlistId: playlist.playlistId,
        playlistName: playlist.playlistName,
        matchedCount: trackCount,
        requestedCount: spotifyIds.length,
        matchedTrackIds: spotifyIds
      };
    } catch (error) {
      const playMessage = error instanceof Error ? error.message : String(error);
      const prior = lastError?.message ?? playMessage;
      throw new Error(
        `Created "${playlist.playlistName}" with ${trackCount} tracks, but playback failed: ${prior}`
      );
    }
  };
  const getPlaybackState = async () => {
    try {
      const payload = await spotifyFetch("/me/player/currently-playing");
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
        isPlaying: Boolean(payload.is_playing)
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
        message: "Spotify credentials are not configured on the server."
      };
    }
    const tokens = store.getTokens();
    if (!tokens?.refreshToken) {
      return {
        connected: false,
        configured: true,
        message: "Not connected to Spotify."
      };
    }
    if (tokens.userId) {
      return {
        connected: true,
        configured: true,
        message: "Connected to Spotify.",
        displayName: tokens.displayName?.trim() || "Spotify user",
        userId: tokens.userId
      };
    }
    try {
      const contributor = await cacheProfileInSession();
      return {
        connected: true,
        configured: true,
        message: "Connected to Spotify.",
        displayName: contributor.name,
        userId: contributor.id
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Spotify connection could not be verified.";
      if (message.toLowerCase().includes("rate limit")) {
        return {
          connected: true,
          configured: true,
          message: "Spotify rate limited \u2014 wait a minute, then try again."
        };
      }
      return {
        connected: false,
        configured: true,
        message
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
    disconnect: () => store.setTokens(null)
  };
};

// server-lib/spotify/sharedLibraryStore.ts
var import_node_fs = require("node:fs");
var import_node_path = __toESM(require("node:path"));

// server-lib/spotify/arrayUtils.ts
var asStringArray = (value) => Array.isArray(value) ? value.filter((entry) => typeof entry === "string") : [];
var getSongPlaylists = (song) => asStringArray(song.playlists);

// server-lib/spotify/sharedLibrary.ts
var defaultStats = () => ({
  minYear: 1970,
  maxYear: (/* @__PURE__ */ new Date()).getFullYear(),
  genres: [],
  genreCounts: {},
  maxPlayCount: 1,
  playlistIds: [],
  playlistNames: {},
  playlistCounts: {}
});
var buildLibraryStatsFromSongs = (songs, playlistNames = {}) => {
  if (songs.length === 0) {
    return defaultStats();
  }
  const genreCounts = {};
  const playlistCounts = {};
  const playlistIdSet = /* @__PURE__ */ new Set();
  let minYear = songs[0].year;
  let maxYear = songs[0].year;
  let maxPlayCount = 1;
  songs.forEach((song) => {
    genreCounts[song.genre] = (genreCounts[song.genre] ?? 0) + 1;
    minYear = Math.min(minYear, song.year);
    maxYear = Math.max(maxYear, song.year);
    maxPlayCount = Math.max(maxPlayCount, song.playCount);
    getSongPlaylists(song).forEach((playlistId) => {
      playlistIdSet.add(playlistId);
      playlistCounts[playlistId] = (playlistCounts[playlistId] ?? 0) + 1;
    });
  });
  const mergedPlaylistNames = { ...playlistNames };
  playlistIdSet.forEach((playlistId) => {
    if (!mergedPlaylistNames[playlistId]) {
      mergedPlaylistNames[playlistId] = playlistId;
    }
  });
  return {
    minYear,
    maxYear,
    genres: Object.keys(genreCounts).sort((left, right) => left.localeCompare(right)),
    genreCounts,
    maxPlayCount,
    playlistIds: [...playlistIdSet].sort(
      (left, right) => (mergedPlaylistNames[left] ?? left).localeCompare(mergedPlaylistNames[right] ?? right)
    ),
    playlistNames: mergedPlaylistNames,
    playlistCounts
  };
};

// server-lib/spotify/librarySanitize.ts
var sanitizeLibraryPayload = (payload) => {
  const playlistNames = payload.stats.playlistNames ?? {};
  const keptNames = {};
  Object.entries(playlistNames).forEach(([playlistId, name]) => {
    if (!isExcludedPlaylistName(name)) {
      keptNames[playlistId] = name;
    }
  });
  const songs = payload.songs.map((song) => ({
    ...song,
    playlists: getSongPlaylists(song).filter((playlistId) => Boolean(keptNames[playlistId]))
  }));
  return {
    ...payload,
    songs,
    stats: buildLibraryStatsFromSongs(songs, keptNames)
  };
};

// server-lib/spotify/sharedLibraryStore.ts
var LOCAL_LIBRARY_DIR = import_node_path.default.resolve(process.cwd(), ".data/shared-libraries");
var STORAGE_PREFIX = "music-cue/libraries";
var INDEX_KEY = `${STORAGE_PREFIX}/index.json`;
var SHARED_LIBRARY_STORAGE_ERROR = "Shared library storage is not configured. Set Cloudflare R2 / S3 env vars (SHARED_LIBRARY_S3_*) or reconnect Vercel Blob, then redeploy.";
var isVercelProduction2 = () => process.env.VERCEL === "1";
var isSharedLibraryStorageConfigured = () => {
  if (!isVercelProduction2()) {
    return true;
  }
  return isRemoteStorageConfigured();
};
var assertSharedLibraryStorageConfigured = () => {
  if (!isSharedLibraryStorageConfigured()) {
    throw new Error(SHARED_LIBRARY_STORAGE_ERROR);
  }
};
var snapshotKey = (contributorId) => `${STORAGE_PREFIX}/${contributorId}.json`;
var readLocalSnapshot = (contributorId) => {
  const filePath = import_node_path.default.join(LOCAL_LIBRARY_DIR, `${contributorId}.json`);
  if (!(0, import_node_fs.existsSync)(filePath)) {
    return null;
  }
  try {
    return JSON.parse((0, import_node_fs.readFileSync)(filePath, "utf8"));
  } catch {
    return null;
  }
};
var writeLocalSnapshot = (snapshot) => {
  (0, import_node_fs.mkdirSync)(LOCAL_LIBRARY_DIR, { recursive: true });
  (0, import_node_fs.writeFileSync)(
    import_node_path.default.join(LOCAL_LIBRARY_DIR, `${snapshot.contributor.id}.json`),
    `${JSON.stringify(snapshot, null, 2)}
`,
    "utf8"
  );
};
var readLocalIndex = () => {
  const contributors = [];
  if (!(0, import_node_fs.existsSync)(LOCAL_LIBRARY_DIR)) {
    return { contributors };
  }
  for (const fileName of (0, import_node_fs.readdirSync)(LOCAL_LIBRARY_DIR)) {
    if (!fileName.endsWith(".json") || fileName === "index.json") {
      continue;
    }
    const snapshot = readLocalSnapshot(fileName.replace(/\.json$/, ""));
    if (!snapshot) {
      continue;
    }
    contributors.push({
      id: snapshot.contributor.id,
      name: snapshot.contributor.name,
      updatedAt: snapshot.updatedAt,
      trackCount: snapshot.songs.length
    });
  }
  contributors.sort((left, right) => left.name.localeCompare(right.name));
  return { contributors };
};
var writeLocalIndex = (index) => {
  (0, import_node_fs.mkdirSync)(LOCAL_LIBRARY_DIR, { recursive: true });
  (0, import_node_fs.writeFileSync)(import_node_path.default.join(LOCAL_LIBRARY_DIR, "index.json"), `${JSON.stringify(index, null, 2)}
`, "utf8");
};
var upsertContributor = (index, snapshot) => {
  const contributor = {
    id: snapshot.contributor.id,
    name: snapshot.contributor.name,
    updatedAt: snapshot.updatedAt,
    trackCount: snapshot.songs.length
  };
  const contributors = index.contributors.filter((entry) => entry.id !== contributor.id);
  contributors.push(contributor);
  contributors.sort((left, right) => left.name.localeCompare(right.name));
  return { contributors };
};
var saveSharedLibrarySnapshot = async (snapshot) => {
  assertSharedLibraryStorageConfigured();
  const sanitized = sanitizeLibraryPayload({
    songs: snapshot.songs,
    stats: snapshot.stats
  });
  const cleanedSnapshot = {
    ...snapshot,
    songs: sanitized.songs,
    stats: sanitized.stats
  };
  const remote = getRemoteJsonStore();
  if (!remote) {
    writeLocalSnapshot(cleanedSnapshot);
    const index = readLocalIndex();
    writeLocalIndex(upsertContributor(index, cleanedSnapshot));
    return;
  }
  await remote.writeJson(snapshotKey(cleanedSnapshot.contributor.id), cleanedSnapshot);
  const currentIndex = await remote.readJson(INDEX_KEY) ?? { contributors: [] };
  await remote.writeJson(INDEX_KEY, upsertContributor(currentIndex, cleanedSnapshot));
};

// server-lib/spotify/spotifyHandlers.ts
var getQueryValue = (query, key) => {
  const value = query?.[key];
  if (Array.isArray(value)) {
    return typeof value[0] === "string" ? value[0] : "";
  }
  return typeof value === "string" ? value : "";
};
var readNextCursor = (req) => {
  if (req.method === "POST" && req.body && typeof req.body === "object") {
    const next = req.body.next;
    if (typeof next === "string" && next.trim()) {
      return next.trim();
    }
  }
  const fromQuery = getQueryValue(req.query, "next");
  return fromQuery || null;
};
var isPublishedLibraryPayload = (body) => {
  if (!body || typeof body !== "object") {
    return false;
  }
  const candidate = body;
  return Boolean(candidate.contributor?.id && candidate.contributor?.name) && Array.isArray(candidate.songs) && Boolean(candidate.stats);
};
var handleSpotifyRoute = async (route, req, res) => {
  const cookiesToSet = [];
  const store = createCookieSessionStore(req.headers?.cookie, (cookie) => {
    cookiesToSet.push(cookie);
  });
  const client = createSpotifyClient(store);
  const finish = (statusCode, body) => {
    if (cookiesToSet.length > 0) {
      res.setHeader("Set-Cookie", cookiesToSet.length === 1 ? cookiesToSet[0] : cookiesToSet);
    }
    res.status(statusCode).json(body);
  };
  try {
    if (route === "status" && req.method === "GET") {
      finish(200, await client.getConnectionStatus());
      return;
    }
    if (route === "auth-url" && req.method === "POST") {
      if (!isSpotifyConfigured()) {
        finish(400, { error: "Spotify is not configured on the server." });
        return;
      }
      const body = req.body;
      const codeChallenge = typeof body?.codeChallenge === "string" ? body.codeChallenge : "";
      const state = typeof body?.state === "string" ? body.state : "";
      if (!codeChallenge || !state) {
        finish(400, { error: "codeChallenge and state are required." });
        return;
      }
      finish(200, { authorizeUrl: client.buildAuthorizeUrl(codeChallenge, state), state });
      return;
    }
    if (route === "auth-callback" && req.method === "POST") {
      const body = req.body;
      const code = typeof body?.code === "string" ? body.code : "";
      const codeVerifier = typeof body?.codeVerifier === "string" ? body.codeVerifier : "";
      if (!code || !codeVerifier) {
        finish(400, { error: "code and codeVerifier are required." });
        return;
      }
      await client.exchangeAuthCode(code, codeVerifier);
      finish(200, { ok: true });
      return;
    }
    if (route === "disconnect" && req.method === "POST") {
      client.disconnect();
      finish(200, { ok: true });
      return;
    }
    if (route === "library" && req.method === "GET") {
      finish(200, await client.fetchLibrary());
      return;
    }
    if (route === "profile" && req.method === "GET") {
      finish(200, await client.fetchContributorProfile());
      return;
    }
    if (route === "saved-tracks-page" && (req.method === "GET" || req.method === "POST")) {
      finish(200, await client.fetchSavedTracksPage(readNextCursor(req)));
      return;
    }
    if (route === "warmup" && req.method === "GET") {
      finish(200, await client.warmupAccessToken());
      return;
    }
    if (route === "playlists-page" && (req.method === "GET" || req.method === "POST")) {
      finish(200, await client.fetchPlaylistsPage(readNextCursor(req)));
      return;
    }
    if (route === "playlist-tracks-page" && (req.method === "GET" || req.method === "POST")) {
      const playlistId = req.method === "POST" && req.body && typeof req.body === "object" ? typeof req.body.playlistId === "string" ? req.body.playlistId : "" : getQueryValue(req.query, "playlistId");
      if (!playlistId) {
        finish(400, { error: "playlistId is required." });
        return;
      }
      finish(200, await client.fetchPlaylistTracksPage(playlistId, readNextCursor(req)));
      return;
    }
    if (route === "saved-tracks" && req.method === "GET") {
      finish(200, { items: await client.fetchSavedTrackItems() });
      return;
    }
    if (route === "playlists" && req.method === "GET") {
      finish(200, { playlists: await client.fetchPlaylistSummaries() });
      return;
    }
    if (route === "playlist-tracks" && req.method === "GET") {
      const playlistId = getQueryValue(req.query, "playlistId");
      if (!playlistId) {
        finish(400, { error: "playlistId is required." });
        return;
      }
      finish(200, { items: await client.fetchPlaylistTrackItems(playlistId) });
      return;
    }
    if (route === "artist-genres" && req.method === "POST") {
      const body = req.body;
      const artistId = typeof body?.artistId === "string" && body.artistId.trim() ? body.artistId.trim() : Array.isArray(body?.artistIds) && typeof body.artistIds[0] === "string" ? body.artistIds[0].trim() : "";
      if (!artistId) {
        finish(400, { error: "artistId is required." });
        return;
      }
      const result = await client.fetchArtistGenre(artistId);
      finish(200, {
        genresByArtistId: { [result.artistId]: result.genres },
        fromCache: result.fromCache,
        genreLookupStats: {
          requested: 1,
          cacheHits: result.fromCache ? 1 : 0,
          resolved: 1,
          withGenres: result.genres.length > 0 ? 1 : 0,
          emptyGenres: result.genres.length === 0 ? 1 : 0
        }
      });
      return;
    }
    if (route === "publish-shared-library" && req.method === "POST") {
      const body = req.body;
      let library;
      if (isPublishedLibraryPayload(body)) {
        await client.verifyContributorId(body.contributor.id);
        library = sanitizeLibraryPayload(body);
      } else {
        library = sanitizeLibraryPayload(await client.fetchLibrary());
      }
      const updatedAt = (/* @__PURE__ */ new Date()).toISOString();
      await saveSharedLibrarySnapshot({
        contributor: library.contributor,
        updatedAt,
        songs: library.songs,
        stats: library.stats
      });
      finish(200, {
        ok: true,
        contributor: library.contributor,
        trackCount: library.songs.length,
        updatedAt
      });
      return;
    }
    if (route === "validate-tracks" && req.method === "POST") {
      const body = req.body;
      const trackIds = Array.isArray(body?.trackIds) ? body.trackIds : [];
      const availability = {};
      trackIds.forEach((trackId) => {
        availability[trackId] = true;
      });
      finish(200, { availability });
      return;
    }
    if (route === "play-cue" && req.method === "POST") {
      const body = req.body;
      const trackIds = Array.isArray(body?.trackIds) ? body.trackIds : [];
      const startIndex = typeof body?.startIndex === "number" && Number.isFinite(body.startIndex) ? body.startIndex : 0;
      const preferMobile = Boolean(body?.preferMobile);
      const playlistId = typeof body?.playlistId === "string" && body.playlistId.trim() ? body.playlistId.trim() : null;
      if (trackIds.length === 0) {
        finish(400, { error: "trackIds array is required." });
        return;
      }
      finish(
        200,
        await client.playCue(trackIds, startIndex, { preferMobile, playlistId })
      );
      return;
    }
    if (route === "save-playlist" && req.method === "POST") {
      const body = req.body;
      const trackIds = Array.isArray(body?.trackIds) ? body.trackIds : [];
      const playlistName = typeof body?.playlistName === "string" ? body.playlistName.trim() : "";
      if (!trackIds.length || !playlistName) {
        finish(400, { error: "trackIds and playlistName are required." });
        return;
      }
      const result = await client.createPlaylist(playlistName, trackIds);
      finish(200, {
        playlistName: result.playlistName,
        matchedCount: result.matchedCount,
        requestedCount: trackIds.length,
        matchedTrackIds: result.matchedTrackIds
      });
      return;
    }
    if (route === "playback-state" && req.method === "GET") {
      const state = await client.getPlaybackState();
      finish(200, state ?? { title: "" });
      return;
    }
    finish(404, { error: `Unknown Spotify route: ${route}` });
  } catch (error) {
    if (error instanceof SpotifyRateLimitError) {
      finish(429, { error: error.message, retryAfterSeconds: error.retryAfterSeconds });
      return;
    }
    const message = error instanceof Error ? error.message : "Spotify request failed.";
    const rateLimited = message.toLowerCase().includes("rate limit");
    const timedOut = message.toLowerCase().includes("timed out") || message.toLowerCase().includes("timeout");
    finish(rateLimited ? 429 : timedOut ? 504 : 500, {
      error: message,
      ...rateLimited ? { retryAfterSeconds: 300 } : {}
    });
  }
};

// scripts/spotify-handler.ts
var getSpotifyRoute = (req) => {
  const pathParts = req.query.path;
  if (pathParts) {
    return Array.isArray(pathParts) ? pathParts.join("/") : pathParts;
  }
  const requestUrl = req.url ?? "";
  const match = requestUrl.match(/\/api\/spotify\/?([^?]*)/);
  return match?.[1] ?? "";
};
async function handler(req, res) {
  await handleSpotifyRoute(getSpotifyRoute(req), req, res);
}

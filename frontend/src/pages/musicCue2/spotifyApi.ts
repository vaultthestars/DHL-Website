import { saveCachedSpotifyLibrary } from "./libraryCache";
import { sanitizeMusicCue2Library } from "./playlistFilter";
import { beginSpotifyAuth } from "./spotifyAuth";
import type {
  MusicCue2ConnectionStatus,
  MusicCue2LibraryStats,
  MusicCue2Song,
} from "./types";

type LibraryPayload = {
  contributor?: { id: string; name: string };
  songs: MusicCue2Song[];
  stats: MusicCue2LibraryStats;
};

const fetchJson = async <T>(url: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(url, {
    credentials: "include",
    ...init,
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(payload.error ?? `Request failed (${response.status}).`);
  }
  return (await response.json()) as T;
};

export const getSpotifyStatus = (): Promise<MusicCue2ConnectionStatus> =>
  fetchJson<MusicCue2ConnectionStatus>("/api/spotify/status");

export const connectSpotify = async (): Promise<void> => {
  const { authorizeUrl } = await beginSpotifyAuth();
  const target = window.top ?? window;
  target.location.href = authorizeUrl;
};

export const disconnectSpotify = (): Promise<{ ok: true }> =>
  fetchJson("/api/spotify/disconnect", { method: "POST" });

const isMobileClient = (): boolean => {
  if (typeof navigator === "undefined") {
    return false;
  }
  return /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
};

const NOW_PLAYING_PLAYLIST_KEY = "music-cue-2-now-playing-playlist-id";

const getStoredNowPlayingPlaylistId = (): string | null => {
  try {
    return window.localStorage.getItem(NOW_PLAYING_PLAYLIST_KEY);
  } catch {
    return null;
  }
};

const storeNowPlayingPlaylistId = (playlistId: string): void => {
  try {
    window.localStorage.setItem(NOW_PLAYING_PLAYLIST_KEY, playlistId);
  } catch {
    /* ignore quota / private mode */
  }
};

/** Start Spotify playback for a drawn cue (requires an active Spotify device). */
export const playSpotifyCue = async (
  trackIds: string[],
  startIndex = 0
): Promise<{
  ok?: boolean;
  playlistId?: string;
  playlistName?: string;
  matchedCount?: number;
  playlistUrl?: string | null;
}> => {
  const result = await fetchJson<{
    ok?: boolean;
    playlistId?: string;
    playlistName?: string;
    matchedCount?: number;
    playlistUrl?: string | null;
  }>("/api/spotify/play-cue", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      trackIds,
      startIndex,
      preferMobile: isMobileClient(),
      // Survive mobile Safari's separate cookie/session vs desktop.
      playlistId: getStoredNowPlayingPlaylistId(),
    }),
  });
  if (result.playlistId) {
    storeNowPlayingPlaylistId(result.playlistId);
  }
  return result;
};

/** Best-effort wake of the Spotify mobile app so it registers as a Connect device. */
export const wakeSpotifyMobileApp = (): void => {
  if (typeof document === "undefined" || !isMobileClient()) {
    return;
  }
  try {
    // Hidden iframe avoids navigating away from Music Cue.
    const iframe = document.createElement("iframe");
    iframe.style.display = "none";
    iframe.src = "spotify://";
    document.body.appendChild(iframe);
    window.setTimeout(() => iframe.remove(), 1500);
  } catch {
    /* ignore */
  }
};

export type SpotifyPlaybackState = {
  persistentId: string;
  title: string;
  artist: string;
  playerPosition: number;
  durationMs: number;
  isPlaying: boolean;
};

/** Live Spotify player state (track + progress). Returns null when nothing is playing. */
export const getSpotifyPlaybackState = async (): Promise<SpotifyPlaybackState | null> => {
  const payload = await fetchJson<Partial<SpotifyPlaybackState> & { title?: string }>(
    "/api/spotify/playback-state"
  );
  if (!payload?.persistentId || !payload.title) {
    return null;
  }
  return {
    persistentId: payload.persistentId,
    title: payload.title,
    artist: payload.artist ?? "",
    playerPosition: payload.playerPosition ?? 0,
    durationMs: payload.durationMs ?? 0,
    isPlaying: Boolean(payload.isPlaying),
  };
};

const normalizeLibrary = (payload: LibraryPayload) => {
  const songs = (payload.songs ?? []).map((song) => ({
    id: song.id,
    title: song.title ?? "",
    artist: song.artist ?? "",
    album: song.album ?? "",
    genre: song.genre ?? "",
    year: song.year ?? 0,
    durationMs: song.durationMs ?? 0,
    playlists: Array.isArray(song.playlists) ? song.playlists : [],
  }));
  const sanitized = sanitizeMusicCue2Library(songs, payload.stats ?? null);
  return {
    songs: sanitized.songs,
    stats: sanitized.stats,
    displayName: payload.contributor?.name ?? null,
  };
};

export const loadSpotifyLibrary = async (): Promise<{
  songs: MusicCue2Song[];
  stats: MusicCue2LibraryStats | null;
  displayName: string | null;
}> => {
  const payload = await fetchJson<LibraryPayload>("/api/spotify/library");
  const normalized = normalizeLibrary(payload);
  await saveCachedSpotifyLibrary(normalized.songs, normalized.stats);
  return normalized;
};

/** Local mock in Spotify library payload shape (from Apple Music Library.xml). */
export const loadMockSpotifyLibrary = async (
  size: "full" | "sample" = "full"
): Promise<{
  songs: MusicCue2Song[];
  stats: MusicCue2LibraryStats | null;
  displayName: string | null;
}> => {
  const path =
    size === "sample"
      ? "/music-cue-2/mockSpotifyLibrary.sample.json"
      : "/music-cue-2/mockSpotifyLibrary.json";
  const response = await fetch(path, { credentials: "same-origin" });
  if (!response.ok) {
    throw new Error("Mock Spotify library file is missing.");
  }
  const payload = (await response.json()) as LibraryPayload;
  return normalizeLibrary(payload);
};

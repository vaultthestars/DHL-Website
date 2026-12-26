import { saveCachedSpotifyLibrary } from "./libraryCache";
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

export const loadSpotifyLibrary = async (): Promise<{
  songs: MusicCue2Song[];
  stats: MusicCue2LibraryStats | null;
  displayName: string | null;
}> => {
  const payload = await fetchJson<LibraryPayload>("/api/spotify/library");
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
  const stats = payload.stats ?? null;
  await saveCachedSpotifyLibrary(songs, stats);
  return {
    songs,
    stats,
    displayName: payload.contributor?.name ?? null,
  };
};

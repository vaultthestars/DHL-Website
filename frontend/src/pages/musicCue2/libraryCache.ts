import { sanitizeMusicCue2Library } from "./playlistFilter";
import type { MusicCue2LibraryStats, MusicCue2Song } from "./types";

/** Same IndexedDB as Music Cue 1.0 so a previously loaded personal library is reused. */
const DB_NAME = "music-cue-spotify-library";
const DB_VERSION = 1;
const LIBRARY_STORE = "library";
const LIBRARY_KEY = "personal";

type CachedSpotifyLibrary = {
  songs: MusicCue2Song[];
  stats: MusicCue2LibraryStats | null;
  cachedAt: string;
};

const openLibraryDb = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onerror = () =>
      reject(request.error ?? new Error("Could not open Spotify library cache."));
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(LIBRARY_STORE)) {
        db.createObjectStore(LIBRARY_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
  });

export const loadCachedSpotifyLibrary = async (): Promise<{
  songs: MusicCue2Song[];
  stats: MusicCue2LibraryStats | null;
} | null> => {
  const db = await openLibraryDb();
  try {
    const cached = await new Promise<CachedSpotifyLibrary | null>((resolve, reject) => {
      const transaction = db.transaction(LIBRARY_STORE, "readonly");
      transaction.onerror = () =>
        reject(transaction.error ?? new Error("Could not load Spotify library cache."));
      const request = transaction.objectStore(LIBRARY_STORE).get(LIBRARY_KEY);
      request.onsuccess = () =>
        resolve((request.result as CachedSpotifyLibrary | undefined) ?? null);
      request.onerror = () =>
        reject(request.error ?? new Error("Could not load Spotify library cache."));
    });
    if (!cached?.songs?.length) {
      return null;
    }
    return sanitizeMusicCue2Library(
      cached.songs.map((song) => ({
        id: song.id,
        title: song.title ?? "",
        artist: song.artist ?? "",
        album: song.album ?? "",
        genre: song.genre ?? "",
        genres: Array.isArray(song.genres)
          ? song.genres.filter((g) => typeof g === "string" && g.trim())
          : song.genre?.trim()
            ? [song.genre.trim()]
            : [],
        year: song.year ?? 0,
        durationMs: song.durationMs ?? 0,
        playlists: Array.isArray(song.playlists) ? song.playlists : [],
      })),
      cached.stats
    );
  } finally {
    db.close();
  }
};

export const saveCachedSpotifyLibrary = async (
  songs: MusicCue2Song[],
  stats: MusicCue2LibraryStats | null
): Promise<void> => {
  const db = await openLibraryDb();
  try {
    const payload: CachedSpotifyLibrary = {
      songs,
      stats,
      cachedAt: new Date().toISOString(),
    };
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(LIBRARY_STORE, "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(transaction.error ?? new Error("Could not save Spotify library cache."));
      transaction.objectStore(LIBRARY_STORE).put(payload, LIBRARY_KEY);
    });
  } finally {
    db.close();
  }
};

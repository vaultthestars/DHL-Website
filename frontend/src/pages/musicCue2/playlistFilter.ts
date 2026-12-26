import type { MusicCue2LibraryStats, MusicCue2Song } from "./types";

/** Mirrors music-cue shared playlist exclusions for Music Cue 2.0. */
const NOW_PLAYING_PLAYLIST_NAMES = [
  "MusicCue — Now Playing",
  "MusicCue-Now Playing",
  "Music Cue — Now Playing",
] as const;

const EXCLUDED_PLAYLIST_NAMES = new Set([
  "Library",
  "Music",
  "Downloaded",
  "every song in my library atm",
  ...NOW_PLAYING_PLAYLIST_NAMES,
]);

export const isExcludedPlaylistName = (name: string): boolean => {
  if (!name) {
    return false;
  }
  if (EXCLUDED_PLAYLIST_NAMES.has(name)) {
    return true;
  }
  return name.startsWith("MusicCue-") || name.startsWith("MusicCue —");
};

const filterLibraryStats = (
  stats: MusicCue2LibraryStats | null
): MusicCue2LibraryStats | null => {
  if (!stats) {
    return null;
  }
  const names = stats.playlistNames ?? {};
  const keptIds = (stats.playlistIds ?? Object.keys(names)).filter(
    (id) => !isExcludedPlaylistName(names[id] ?? id)
  );
  const playlistNames: Record<string, string> = {};
  const playlistCounts: Record<string, number> = {};
  for (const id of keptIds) {
    if (names[id]) {
      playlistNames[id] = names[id];
    }
    if (stats.playlistCounts?.[id] != null) {
      playlistCounts[id] = stats.playlistCounts[id];
    }
  }
  return {
    ...stats,
    playlistIds: keptIds,
    playlistNames,
    playlistCounts,
  };
};

/** Drop excluded playlist ids (e.g. "every song in my library atm") from songs + stats. */
export const sanitizeMusicCue2Library = (
  songs: MusicCue2Song[],
  stats: MusicCue2LibraryStats | null
): { songs: MusicCue2Song[]; stats: MusicCue2LibraryStats | null } => {
  const filteredStats = filterLibraryStats(stats);
  const allowed = new Set(filteredStats?.playlistIds ?? []);
  const hasAllowList = Boolean(filteredStats?.playlistIds?.length);
  return {
    songs: songs.map((song) => ({
      ...song,
      playlists: (song.playlists ?? []).filter((id) => {
        if (hasAllowList) {
          return allowed.has(id);
        }
        const name = stats?.playlistNames?.[id] ?? id;
        return !isExcludedPlaylistName(name);
      }),
    })),
    stats: filteredStats,
  };
};

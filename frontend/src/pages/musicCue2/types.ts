export type MusicCue2Song = {
  id: string;
  title: string;
  artist: string;
  album: string;
  genre: string;
  year: number;
  durationMs: number;
  playlists: string[];
};

export type MusicCue2LibraryStats = {
  minYear: number;
  maxYear: number;
  genres: string[];
};

export type MusicCue2ConnectionStatus = {
  configured: boolean;
  connected: boolean;
  displayName?: string | null;
};

/** World-space placement for a song (layout TBD — temporary scatter for now). */
export type SongDot = {
  song: MusicCue2Song;
  x: number;
  y: number;
  colorIndex: number;
};

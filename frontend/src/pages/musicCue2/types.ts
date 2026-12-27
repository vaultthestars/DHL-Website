export type MusicCue2Song = {
  id: string;
  title: string;
  artist: string;
  album: string;
  /** Primary / legacy single genre (first of `genres` when multi). */
  genre: string;
  /** All genres this song belongs to (MusicBrainz may supply several). */
  genres?: string[];
  year: number;
  durationMs: number;
  playlists: string[];
};

export type MusicCue2LibraryStats = {
  minYear: number;
  maxYear: number;
  genres: string[];
  playlistIds?: string[];
  playlistNames?: Record<string, string>;
  playlistCounts?: Record<string, number>;
};

export type MusicCue2ConnectionStatus = {
  configured: boolean;
  connected: boolean;
  displayName?: string | null;
};

export type ClusterMode = "artist" | "playlist" | "genre";
export type ViewMode = "2d" | "3d";
/** Overlay cluster↔cluster lines. */
export type LineMode = "off" | "on";
/** Canvas pointer behavior. */
export type InteractionMode = "pan" | "draw";

/** Visual / mock queue playback state. */
export type QueuePlayback = {
  songIds: string[];
  index: number;
  /** performance.now() when the current track started (adjusted for Spotify seek). */
  songStartedAt: number;
  autoFollow: boolean;
  /** True when Spotify accepted play-cue — poll player for sync. */
  spotifySync: boolean;
  /** When false, freeze local progress (Spotify paused). */
  isPlaying: boolean;
};

export type ClusterNode = {
  id: string;
  label: string;
  x: number;
  y: number;
  z: number;
  /** World-space radius of the cluster sphere / ring. */
  radius: number;
  memberCount: number;
  birth: number;
  /** Genre-meta mock: large parent ring vs leaf genre. */
  kind?: "leaf" | "meta";
  /** Leaf genres nested under a `__meta__:…` cluster. */
  parentMetaId?: string | null;
};

/** World-space placement for a song. */
export type SongDot = {
  song: MusicCue2Song;
  x: number;
  y: number;
  z: number;
  colorIndex: number;
  clusterIds: string[];
};

/** Line from a multi-cluster song to a cluster, clipped at the sphere surface. */
export type MembershipSegment = {
  x1: number;
  y1: number;
  z1: number;
  x2: number;
  y2: number;
  z2: number;
};

/** Line between two clusters that share one or more songs. */
export type ClusterLinkSegment = {
  aId: string;
  bId: string;
  sharedCount: number;
  /** 0..1 brightness weight from sharedCount / maxShared. */
  weight: number;
  x1: number;
  y1: number;
  z1: number;
  x2: number;
  y2: number;
  z2: number;
};

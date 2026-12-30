import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { pagesetter, reactvar } from "../../App";
import type { Viewport } from "../../hooks/useWindowSize";
import { stepClusterSimulation } from "./clusterPhysics";
import { attachGenreMetaClusters } from "./genreMeta";
import { stepGenreMetaSimulation } from "./genreMetaPhysics";
import {
  buildClusteredSongDots,
  buildClusterLinkSegments,
  buildGenreLinkSegments,
  buildInitialClusters,
  WORLD_CENTER,
} from "./layout";
import { applyQueuePlaybackAdvance } from "./cuePlaybackTracking";
import { loadCachedSpotifyLibrary, saveCachedSpotifyLibrary } from "./libraryCache";
import "./musicCue2.css";
import {
  cacheEntryIsFinal,
  clearArtistGenreCache,
  countArtistGenreCache,
  downloadArtistGenreCache,
  fetchArtistGenreFromMusicBrainz,
  genresFromCacheEntry,
  loadArtistGenreCache,
  mergeArtistGenreCache,
  normalizeArtistKey,
  parseArtistGenreCacheFile,
  saveArtistGenreCache,
  songNeedsGenreLookup,
} from "./musicBrainzGenres";
import { QueueRail } from "./QueueRail";
import { SongDotsCanvas } from "./SongDotsCanvas";
import {
  connectSpotify,
  disconnectSpotify,
  getSpotifyPlaybackState,
  getSpotifyStatus,
  loadMockSpotifyLibrary,
  loadSpotifyLibrary,
  playSpotifyCue,
  syncSpotifyCuePlaylist,
} from "./spotifyApi";
import type {
  ClusterMode,
  ClusterNode,
  LineMode,
  MusicCue2ConnectionStatus,
  MusicCue2LibraryStats,
  MusicCue2Song,
  QueuePlayback,
  ViewMode,
} from "./types";

type Point = { x: number; y: number };

const isLocalHost = (): boolean => {
  if (typeof window === "undefined") {
    return false;
  }
  const host = window.location.hostname;
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
};

const MusicCue2Page = ({ setPage }: { setPage: pagesetter }) => {
  const [songs, setSongs] = useState<MusicCue2Song[]>([]);
  const [stats, setStats] = useState<MusicCue2LibraryStats | null>(null);
  const [status, setStatus] = useState<MusicCue2ConnectionStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [loadingLibrary, setLoadingLibrary] = useState(false);
  const [loadProgress, setLoadProgress] = useState<number | null>(null);
  const [message, setMessage] = useState<string>("Loading…");
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null);
  const [clusterMode, setClusterMode] = useState<ClusterMode>("playlist");
  const [viewMode, setViewMode] = useState<ViewMode>("2d");
  const [lineMode, setLineMode] = useState<LineMode>("on");
  const [nearbySongsEnabled, setNearbySongsEnabled] = useState(false);
  const [genreCacheRev, setGenreCacheRev] = useState(0);
  const genreImportRef = useRef<HTMLInputElement | null>(null);
  const [queueSongIds, setQueueSongIds] = useState<string[]>([]);
  const [drawingQueue, setDrawingQueue] = useState(false);
  const [playback, setPlayback] = useState<QueuePlayback | null>(null);
  const [playbackProgress, setPlaybackProgress] = useState(0);
  const [clusters, setClusters] = useState<ClusterNode[]>([]);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const progressTimerRef = useRef<number | null>(null);
  const clustersRef = useRef<ClusterNode[]>([]);
  const draggingIdsRef = useRef<Set<string>>(new Set());
  const queueUndoRef = useRef<Array<{ songId: string; index: number }>>([]);
  const viewModeRef = useRef<ViewMode>(viewMode);
  const clusterModeRef = useRef<ClusterMode>(clusterMode);
  const playbackRef = useRef<QueuePlayback | null>(null);
  const queueSongIdsRef = useRef<string[]>(queueSongIds);
  const drawingQueueRef = useRef(drawingQueue);
  const spotifyTrackRef = useRef<{
    persistentId: string | null;
    cueIndex: number;
  }>({ persistentId: null, cueIndex: -1 });
  const songByIdRef = useRef(new Map<string, MusicCue2Song>());
  const local = isLocalHost();

  viewModeRef.current = viewMode;
  clusterModeRef.current = clusterMode;
  playbackRef.current = playback;
  queueSongIdsRef.current = queueSongIds;
  drawingQueueRef.current = drawingQueue;

  // 3D starts on a Fibonacci sphere (artist stays put; playlist/genre then force-sims).
  const useFibonacciLayout = viewMode === "3d";
  const forceSimEnabled = !(viewMode === "3d" && clusterMode === "artist");

  const songById = useMemo(() => {
    const map = new Map<string, MusicCue2Song>();
    for (const song of songs) {
      map.set(song.id, song);
    }
    return map;
  }, [songs]);
  songByIdRef.current = songById;

  const dots = useMemo(
    () => buildClusteredSongDots(songs, clusters, clusterMode),
    [songs, clusters, clusterMode]
  );

  const clusterLinkSegments = useMemo(() => {
    if (lineMode !== "on") {
      return [];
    }
    return clusterMode === "genre"
      ? buildGenreLinkSegments(songs, clusters)
      : buildClusterLinkSegments(songs, clusters, clusterMode);
  }, [lineMode, songs, clusters, clusterMode]);

  const hoveredSong = hoveredId ? songById.get(hoveredId) ?? null : null;
  const selectedSong = selectedId ? songById.get(selectedId) ?? null : null;
  const focusSong = hoveredSong ?? selectedSong;

  const stopProgressCrawl = useCallback(() => {
    if (progressTimerRef.current != null) {
      window.clearInterval(progressTimerRef.current);
      progressTimerRef.current = null;
    }
    setLoadProgress(null);
  }, []);

  const startProgressCrawl = useCallback(() => {
    stopProgressCrawl();
    setLoadProgress(0.04);
    progressTimerRef.current = window.setInterval(() => {
      setLoadProgress((prev) => {
        const current = prev ?? 0.04;
        return current + (0.9 - current) * 0.045;
      });
    }, 120);
  }, [stopProgressCrawl]);

  useEffect(() => () => stopProgressCrawl(), [stopProgressCrawl]);

  const refreshStatus = useCallback(async () => {
    setStatusLoading(true);
    try {
      const next = await getSpotifyStatus();
      setStatus(next);
    } catch (error) {
      setStatus({ configured: local, connected: false });
      if (!local) {
        setMessage(
          error instanceof Error ? error.message : "Could not check Spotify."
        );
      }
    } finally {
      setStatusLoading(false);
    }
  }, [local]);

  const handleLoadMock = useCallback(async () => {
    setLoadingLibrary(true);
    startProgressCrawl();
    setMessage("Loading mock library…");
    try {
      const loaded = await loadMockSpotifyLibrary("full");
      setSongs(loaded.songs);
      setStats(loaded.stats);
      await saveCachedSpotifyLibrary(loaded.songs, loaded.stats);
      setLoadProgress(1);
      setMessage(
        `Mock library · ${loaded.songs.length.toLocaleString()} tracks`
      );
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Could not load mock library."
      );
    } finally {
      window.setTimeout(() => stopProgressCrawl(), 280);
      setLoadingLibrary(false);
    }
  }, [startProgressCrawl, stopProgressCrawl]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let nextStatus: MusicCue2ConnectionStatus | null = null;
      try {
        nextStatus = await getSpotifyStatus();
        if (!cancelled) {
          setStatus(nextStatus);
        }
      } catch (error) {
        nextStatus = { configured: local, connected: false };
        if (!cancelled) {
          setStatus(nextStatus);
          if (!local) {
            setMessage(
              error instanceof Error
                ? error.message
                : "Could not check Spotify."
            );
          }
        }
      } finally {
        if (!cancelled) {
          setStatusLoading(false);
        }
      }
      if (cancelled) {
        return;
      }

      if (nextStatus?.connected) {
        try {
          const cached = await loadCachedSpotifyLibrary();
          if (cancelled) {
            return;
          }
          if (cached?.songs.length) {
            setSongs(cached.songs);
            setStats(cached.stats);
            setMessage(
              `Cached library · ${cached.songs.length.toLocaleString()} tracks`
            );
          } else {
            setMessage("Connected — reload your library.");
          }
        } catch {
          if (!cancelled) {
            setMessage("Connected — reload your library.");
          }
        }
        return;
      }

      // Logged out: always start on the mock library.
      await handleLoadMock();
    })();
    return () => {
      cancelled = true;
    };
  }, [handleLoadMock, local]);

  // Rebuild clusters when library / cluster mode / layout changes.
  useEffect(() => {
    const layoutKind = useFibonacciLayout
      ? "fibonacci-sphere"
      : clusterMode === "playlist"
        ? "ring"
        : "disc";
    const now = performance.now();
    let next = buildInitialClusters(
      songs,
      clusterMode,
      stats,
      now,
      layoutKind
    );
    if (clusterMode === "genre") {
      next = attachGenreMetaClusters(next, now);
    }
    clustersRef.current = next;
    setClusters(next);
  }, [clusterMode, songs, stats, useFibonacciLayout]);

  // Genre view: slowly resolve missing artist genres via MusicBrainz (1 req/artist, cached).
  useEffect(() => {
    if (clusterMode !== "genre" || songs.length === 0) {
      return undefined;
    }

    let cancelled = false;
    const cache = loadArtistGenreCache();

    // Apply cached genres immediately (including multi-tag upgrades).
    setSongs((prev) => {
      let changed = false;
      const next = prev.map((song) => {
        const key = normalizeArtistKey(song.artist);
        const genres = genresFromCacheEntry(cache[key]);
        if (genres.length === 0) {
          return song;
        }
        // Fill missing genres, or expand a prior single-genre MB apply.
        const needsFill = songNeedsGenreLookup(song);
        const existing = song.genres ?? [];
        const canUpgrade =
          needsFill ||
          existing.length < genres.length ||
          genres.some(
            (g) => !existing.some((e) => e.toLowerCase() === g.toLowerCase())
          );
        if (!canUpgrade) {
          return song;
        }
        changed = true;
        return { ...song, genre: genres[0], genres };
      });
      return changed ? next : prev;
    });

    const pendingArtists: string[] = [];
    const seen = new Set<string>();
    for (const song of songs) {
      if (!songNeedsGenreLookup(song)) {
        continue;
      }
      const key = normalizeArtistKey(song.artist);
      // Retry artists that previously failed with MB 503 / network errors.
      if (!key || seen.has(key) || cacheEntryIsFinal(cache[key])) {
        continue;
      }
      seen.add(key);
      pendingArtists.push(song.artist.trim() || key);
    }

    if (pendingArtists.length === 0) {
      return undefined;
    }

    setMessage(
      `Looking up genres · 0/${pendingArtists.length} artists (MusicBrainz)…`
    );

    (async () => {
      let done = 0;
      let failed = 0;
      for (const artist of pendingArtists) {
        if (cancelled) {
          return;
        }
        const key = normalizeArtistKey(artist);
        const entry = await fetchArtistGenreFromMusicBrainz(artist);
        if (cancelled) {
          return;
        }
        cache[key] = entry;
        saveArtistGenreCache(cache);
        done += 1;
        if (entry.ok === false) {
          failed += 1;
        }

        const genres = genresFromCacheEntry(entry);
        if (genres.length > 0) {
          setSongs((prev) => {
            let changed = false;
            const next = prev.map((song) => {
              if (normalizeArtistKey(song.artist) !== key) {
                return song;
              }
              if (!songNeedsGenreLookup(song)) {
                return song;
              }
              changed = true;
              return { ...song, genre: genres[0], genres };
            });
            return changed ? next : prev;
          });
        }

        setMessage(
          `Looking up genres · ${done}/${pendingArtists.length} artists (MusicBrainz)…`
        );
      }
      if (!cancelled) {
        setMessage(
          failed > 0
            ? `Genre lookup paused · ${failed} artists deferred (MusicBrainz busy — reopen Genre to retry)`
            : `Genre clusters ready · ${pendingArtists.length} artist lookups cached`
        );
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [clusterMode, songs.length, genreCacheRev]);

  // Continuous cluster force sim — skipped for 3D artist Fibonacci layout.
  useEffect(() => {
    if (!forceSimEnabled) {
      return undefined;
    }
    let raf = 0;
    let frame = 0;
    const loop = (now: number) => {
      if (
        clustersRef.current.length > 0 &&
        !(
          viewModeRef.current === "3d" &&
          clusterModeRef.current === "artist"
        )
      ) {
        const dim = viewModeRef.current === "3d" ? 3 : 2;
        const simOpts = {
          now,
          dim: dim as 2 | 3,
          draggingIds: draggingIdsRef.current,
          centerX: WORLD_CENTER,
          centerY: WORLD_CENTER,
          centerZ: 0,
        };
        clustersRef.current =
          clusterModeRef.current === "genre"
            ? stepGenreMetaSimulation(clustersRef.current, simOpts)
            : stepClusterSimulation(clustersRef.current, {
                ...simOpts,
                // 2D: no universal center spring (avoids a tight trypophobic clump).
                centerPull: viewModeRef.current === "3d",
              });
        frame += 1;
        if (frame % 2 === 0 || draggingIdsRef.current.size > 0) {
          setClusters(clustersRef.current);
        }
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [forceSimEnabled]);

  const handleConnect = async () => {
    setMessage("Redirecting to Spotify…");
    try {
      await connectSpotify();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not connect Spotify.");
    }
  };

  const handleLoadLibrary = async () => {
    setLoadingLibrary(true);
    startProgressCrawl();
    setMessage("Loading library from Spotify…");
    try {
      const loaded = await loadSpotifyLibrary();
      setSongs(loaded.songs);
      setStats(loaded.stats);
      await saveCachedSpotifyLibrary(loaded.songs, loaded.stats);
      setLoadProgress(1);
      setMessage(
        loaded.displayName
          ? `${loaded.displayName} · ${loaded.songs.length.toLocaleString()} tracks`
          : `${loaded.songs.length.toLocaleString()} tracks loaded`
      );
      await refreshStatus();
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Could not load Spotify library."
      );
    } finally {
      window.setTimeout(() => stopProgressCrawl(), 280);
      setLoadingLibrary(false);
    }
  };

  const handleDisconnect = async () => {
    try {
      await disconnectSpotify();
      clearArtistGenreCache();
      setStatus((prev) =>
        prev ? { ...prev, connected: false, displayName: null } : prev
      );
      await handleLoadMock();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not log out.");
    }
  };

  const handleClusterDragStart = useCallback((clusterId: string) => {
    draggingIdsRef.current = new Set([clusterId]);
  }, []);

  const handleClusterDragEnd = useCallback(() => {
    draggingIdsRef.current = new Set();
  }, []);

  const handleClusterMove = useCallback((clusterId: string, x: number, y: number) => {
    clustersRef.current = clustersRef.current.map((cluster) =>
      cluster.id === clusterId ? { ...cluster, x, y } : cluster
    );
    setClusters(clustersRef.current);
  }, []);

  const queueSongs = useMemo(
    () =>
      queueSongIds
        .map((id) => songById.get(id))
        .filter((song): song is MusicCue2Song => Boolean(song)),
    [queueSongIds, songById]
  );

  const beginPlayback = useCallback(
    (ids: string[], index: number, spotifySync: boolean) => {
      const safeIndex = Math.max(0, Math.min(index, ids.length - 1));
      const next: QueuePlayback = {
        songIds: ids,
        index: safeIndex,
        songStartedAt: performance.now(),
        autoFollow: true,
        spotifySync,
        isPlaying: true,
      };
      spotifyTrackRef.current = {
        persistentId: ids[safeIndex] ?? null,
        cueIndex: safeIndex,
      };
      setPlayback(next);
      setPlaybackProgress(0);
      setMessage(
        spotifySync
          ? `Playing queue · ${ids.length} tracks`
          : `Visual playback · ${ids.length} tracks`
      );
    },
    []
  );

  const handlePlayQueue = useCallback(
    async (ids: string[], startIndex = 0) => {
      if (!ids.length) {
        return;
      }
      const safeIndex = Math.max(0, Math.min(startIndex, ids.length - 1));

      if (!status?.connected) {
        beginPlayback(ids, safeIndex, false);
        return;
      }

      setMessage(`Starting playback · ${ids.length} tracks…`);
      try {
        await playSpotifyCue(ids, safeIndex);
        beginPlayback(ids, safeIndex, true);
      } catch (error) {
        // Still run the visual mock so the cue is playable offline / without a device.
        beginPlayback(ids, safeIndex, false);
        setMessage(
          error instanceof Error
            ? `${error.message} · visual playback`
            : "Visual playback (Spotify unavailable)."
        );
      }
    },
    [beginPlayback, status?.connected]
  );

  const handleSelectQueueTrack = useCallback(
    (index: number) => {
      const ids = queueSongIdsRef.current;
      if (!ids.length || index < 0 || index >= ids.length) {
        return;
      }
      void handlePlayQueue(ids, index);
    },
    [handlePlayQueue]
  );

  const syncQueuePlaylistQuietly = useCallback(
    (ids: string[]) => {
      const current = playbackRef.current;
      if (!current?.spotifySync || !status?.connected || ids.length === 0) {
        return;
      }
      void syncSpotifyCuePlaylist(ids).catch((error) => {
        setMessage(
          error instanceof Error
            ? `${error.message} · queue updated locally`
            : "Queue updated locally (Spotify sync failed)."
        );
      });
    },
    [status?.connected]
  );

  /** Apply a new queue id list, keeping playback index coherent. */
  const commitQueueIds = useCallback(
    (
      ids: string[],
      opts?: {
        preferPlayingId?: string | null;
        restartCurrent?: boolean;
        message?: string;
      }
    ) => {
      queueSongIdsRef.current = ids;
      setQueueSongIds(ids);

      const current = playbackRef.current;
      if (!current) {
        if (opts?.message) {
          setMessage(opts.message);
        }
        return;
      }

      if (ids.length === 0) {
        playbackRef.current = null;
        setPlayback(null);
        setPlaybackProgress(0);
        spotifyTrackRef.current = { persistentId: null, cueIndex: -1 };
        if (opts?.message) {
          setMessage(opts.message);
        }
        return;
      }

      const preferId = opts?.preferPlayingId ?? current.songIds[current.index];
      let nextIndex = preferId ? ids.indexOf(preferId) : -1;
      if (nextIndex < 0) {
        nextIndex = Math.min(current.index, ids.length - 1);
      }
      const nextId = ids[nextIndex];
      const switchedTrack = nextId !== current.songIds[current.index];
      const nextPlayback: QueuePlayback = {
        ...current,
        songIds: ids,
        index: nextIndex,
        songStartedAt:
          switchedTrack || opts?.restartCurrent
            ? performance.now()
            : current.songStartedAt,
      };
      playbackRef.current = nextPlayback;
      setPlayback(nextPlayback);
      spotifyTrackRef.current = {
        persistentId: nextId,
        cueIndex: nextIndex,
      };
      if (switchedTrack || opts?.restartCurrent) {
        setPlaybackProgress(0);
      }
      if (opts?.message) {
        setMessage(opts.message);
      }

      if (current.spotifySync && status?.connected) {
        if (switchedTrack) {
          void playSpotifyCue(ids, nextIndex).catch(() => {
            syncQueuePlaylistQuietly(ids);
          });
        } else {
          syncQueuePlaylistQuietly(ids);
        }
      }
    },
    [status?.connected, syncQueuePlaylistQuietly]
  );

  /** Insert a song right after the current track without interrupting playback. */
  const handleInsertNext = useCallback(
    (songId: string) => {
      const current = playbackRef.current;
      if (!current) {
        return;
      }
      const playingId = current.songIds[current.index];
      if (!playingId || songId === playingId) {
        return;
      }

      const ids = current.songIds.filter((id) => id !== songId);
      const playIdx = ids.indexOf(playingId);
      if (playIdx < 0) {
        return;
      }
      ids.splice(playIdx + 1, 0, songId);

      const title = songByIdRef.current.get(songId)?.title || "track";
      commitQueueIds(ids, {
        preferPlayingId: playingId,
        message: `Next up · ${title}`,
      });
    },
    [commitQueueIds]
  );

  const handleRemoveQueueTrack = useCallback(
    (index: number) => {
      const ids = queueSongIdsRef.current.slice();
      if (index < 0 || index >= ids.length) {
        return;
      }
      const [removedId] = ids.splice(index, 1);
      queueUndoRef.current.push({ songId: removedId, index });
      const title = songByIdRef.current.get(removedId)?.title || "track";
      const playingId = playbackRef.current?.songIds[playbackRef.current.index];
      const removedCurrent = Boolean(playingId && removedId === playingId);
      commitQueueIds(ids, {
        preferPlayingId: removedCurrent ? null : playingId,
        restartCurrent: removedCurrent,
        message: ids.length
          ? `Removed · ${title}`
          : `Removed · ${title} · queue cleared`,
      });
    },
    [commitQueueIds]
  );

  const handleUndoQueueRemove = useCallback(() => {
    const entry = queueUndoRef.current.pop();
    if (!entry) {
      return;
    }
    const ids = queueSongIdsRef.current.slice();
    const at = Math.max(0, Math.min(entry.index, ids.length));
    ids.splice(at, 0, entry.songId);
    const playingId = playbackRef.current?.songIds[playbackRef.current.index];
    const title = songByIdRef.current.get(entry.songId)?.title || "track";
    commitQueueIds(ids, {
      preferPlayingId: playingId ?? null,
      message: `Restored · ${title}`,
    });
  }, [commitQueueIds]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) {
        return;
      }
      if (event.key !== "z" && event.key !== "Z") {
        return;
      }
      if (event.shiftKey) {
        return;
      }
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        target?.isContentEditable
      ) {
        return;
      }
      if (queueUndoRef.current.length === 0) {
        return;
      }
      event.preventDefault();
      handleUndoQueueRemove();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleUndoQueueRemove]);

  // Starting a new draw clears the queue — stop any running playback too.
  useEffect(() => {
    if (queueSongIds.length === 0 && playback) {
      setPlayback(null);
      setPlaybackProgress(0);
      spotifyTrackRef.current = { persistentId: null, cueIndex: -1 };
    }
  }, [queueSongIds.length, playback]);

  // Poll Spotify for track skips / seeks / pause while sync is active.
  useEffect(() => {
    if (!playback?.spotifySync) {
      return undefined;
    }

    let cancelled = false;

    const poll = async () => {
      try {
        const state = await getSpotifyPlaybackState();
        if (cancelled) {
          return;
        }
        // Never reshape the queue from Spotify while the user is drawing a new cue.
        if (drawingQueueRef.current) {
          return;
        }
        const current = playbackRef.current;
        if (!current?.spotifySync) {
          return;
        }
        if (!state?.persistentId) {
          return;
        }

        const tracking = spotifyTrackRef.current;
        if (state.persistentId !== tracking.persistentId) {
          const result = applyQueuePlaybackAdvance(
            queueSongIdsRef.current,
            (id) => songByIdRef.current.has(id),
            state.persistentId,
            tracking.persistentId,
            tracking.cueIndex
          );

          if (result.nextIds !== queueSongIdsRef.current) {
            const idsChanged =
              result.nextIds.length !== queueSongIdsRef.current.length ||
              result.nextIds.some((id, i) => id !== queueSongIdsRef.current[i]);
            if (idsChanged) {
              setQueueSongIds(result.nextIds);
            }
          }

          const duration = Math.max(
            1200,
            state.durationMs ||
              songByIdRef.current.get(state.persistentId)?.durationMs ||
              30000
          );
          const progressMs = Math.max(0, state.playerPosition || 0);
          const next: QueuePlayback = {
            ...current,
            songIds: result.nextIds,
            index: Math.max(0, result.cueIndex),
            songStartedAt: performance.now() - progressMs,
            isPlaying: state.isPlaying,
          };
          spotifyTrackRef.current = {
            persistentId: state.persistentId,
            cueIndex: result.cueIndex,
          };
          playbackRef.current = next;
          setPlayback(next);
          setPlaybackProgress(Math.min(0.999, progressMs / duration));
          if (result.message) {
            setMessage(result.message);
          }
          return;
        }

        // Same track — sync seek / pause.
        const duration = Math.max(
          1200,
          state.durationMs ||
            songByIdRef.current.get(state.persistentId)?.durationMs ||
            30000
        );
        const progressMs = Math.max(0, state.playerPosition || 0);
        const nextStartedAt = performance.now() - progressMs;
        const playingChanged = current.isPlaying !== state.isPlaying;
        const seekDelta = Math.abs(nextStartedAt - current.songStartedAt);
        if (playingChanged || seekDelta > 900) {
          const next: QueuePlayback = {
            ...current,
            songStartedAt: nextStartedAt,
            isPlaying: state.isPlaying,
          };
          playbackRef.current = next;
          setPlayback(next);
          setPlaybackProgress(Math.min(0.999, progressMs / duration));
        }
      } catch {
        // Ignore transient Spotify poll failures.
      }
    };

    void poll();
    const intervalId = window.setInterval(() => {
      void poll();
    }, 2000);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [playback?.spotifySync, playback?.songIds]);

  // Advance visual playback using each track's durationMs (paused when Spotify pauses).
  useEffect(() => {
    if (!playback) {
      return undefined;
    }
    let raf = 0;
    const loop = (now: number) => {
      const current = playbackRef.current;
      if (!current) {
        return;
      }
      if (!current.isPlaying) {
        raf = requestAnimationFrame(loop);
        return;
      }
      const song = songByIdRef.current.get(current.songIds[current.index]);
      const duration = Math.max(1200, song?.durationMs || 30000);
      const t = (now - current.songStartedAt) / duration;
      if (t >= 1) {
        // Spotify sync waits for the player; mock advances locally.
        if (current.spotifySync) {
          setPlaybackProgress(0.999);
          raf = requestAnimationFrame(loop);
          return;
        }
        if (current.index + 1 < current.songIds.length) {
          const next = {
            ...current,
            index: current.index + 1,
            songStartedAt: now,
          };
          spotifyTrackRef.current = {
            persistentId: next.songIds[next.index] ?? null,
            cueIndex: next.index,
          };
          playbackRef.current = next;
          setPlayback(next);
          setPlaybackProgress(0);
        } else {
          playbackRef.current = null;
          setPlayback(null);
          setPlaybackProgress(0);
          spotifyTrackRef.current = { persistentId: null, cueIndex: -1 };
          setMessage("Queue finished.");
          return;
        }
      } else {
        setPlaybackProgress(t);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [playback?.songIds, playback?.index, playback?.songStartedAt, playback?.isPlaying]);

  const connected = Boolean(status?.connected);

  return (
    <div className="music-cue-2">
      <header className="music-cue-2__chrome">
        <div className="music-cue-2__brand">
          <button
            type="button"
            className="music-cue-2__btn music-cue-2__btn--home"
            onClick={() => setPage(0)}
            aria-label="Home"
            title="Home"
          >
            <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
              <path
                d="M4 12 L12 4 L20 12"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.25"
                strokeLinejoin="round"
              />
              <path
                d="M7 11 V19 H17 V11"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.25"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          <h1 className="music-cue-2__title">Music Cue 2.0</h1>
          <span className="music-cue-2__subtitle music-cue-2__subtitle--desktop">
            click and drag to navigate, shift drag to draw queue
          </span>
          <span className="music-cue-2__subtitle music-cue-2__subtitle--mobile">
            pinch to navigate, drag to draw queue
          </span>
        </div>

        <div className="music-cue-2__actions">
          <div className="music-cue-2__swatches" aria-hidden="true">
            {Array.from({ length: 8 }, (_, i) => (
              <span key={i} className="music-cue-2__swatch" />
            ))}
          </div>

          <div className="music-cue-2__segment" role="group" aria-label="View mode">
            {(
              [
                { id: "2d", label: "2D" },
                { id: "3d", label: "3D" },
              ] as const
            ).map((option) => (
              <button
                key={option.id}
                type="button"
                className={`music-cue-2__segment-btn${
                  viewMode === option.id ? " is-active" : ""
                }`}
                onClick={() => setViewMode(option.id)}
              >
                {option.label}
              </button>
            ))}
          </div>

          <div className="music-cue-2__segment" role="group" aria-label="Cluster mode">
            {(
              [
                { id: "artist", label: "Artist" },
                { id: "playlist", label: "Playlist" },
                { id: "genre", label: "Genre" },
              ] as const
            ).map((option) => (
              <button
                key={option.id}
                type="button"
                className={`music-cue-2__segment-btn${
                  clusterMode === option.id ? " is-active" : ""
                }`}
                onClick={() => setClusterMode(option.id)}
              >
                {option.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            className={`music-cue-2__btn${
              lineMode === "on" ? " music-cue-2__btn--filled" : ""
            }`}
            aria-pressed={lineMode === "on"}
            onClick={() =>
              setLineMode((prev) => (prev === "on" ? "off" : "on"))
            }
          >
            {lineMode === "on" ? "Lines on" : "Lines off"}
          </button>

          <button
            type="button"
            className={`music-cue-2__btn${
              nearbySongsEnabled ? " music-cue-2__btn--filled" : ""
            }`}
            aria-pressed={nearbySongsEnabled}
            title="During playback, show nearest songs as edge arrows — click to play next"
            onClick={() => setNearbySongsEnabled((prev) => !prev)}
          >
            {nearbySongsEnabled ? "Nearby on" : "Nearby off"}
          </button>

          <button
            type="button"
            className="music-cue-2__btn music-cue-2__btn--ghost"
            title="Download MusicBrainz genre cache as JSON"
            onClick={() => {
              const n = countArtistGenreCache();
              downloadArtistGenreCache();
              setMessage(
                n
                  ? `Exported ${n.toLocaleString()} artist genre lookups`
                  : "Genre cache is empty — nothing to export"
              );
            }}
          >
            Export genres
          </button>
          <button
            type="button"
            className="music-cue-2__btn music-cue-2__btn--ghost"
            title="Import a genre cache JSON from another device"
            onClick={() => genreImportRef.current?.click()}
          >
            Import genres
          </button>
          <input
            ref={genreImportRef}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) {
                return;
              }
              void (async () => {
                try {
                  const incoming = await parseArtistGenreCacheFile(file);
                  const { merged, total } = mergeArtistGenreCache(incoming);
                  setGenreCacheRev((value) => value + 1);
                  if (clusterMode !== "genre") {
                    setClusterMode("genre");
                  }
                  setMessage(
                    `Imported ${merged.toLocaleString()} artists · cache now ${total.toLocaleString()}`
                  );
                } catch (error) {
                  setMessage(
                    error instanceof Error
                      ? error.message
                      : "Could not import genre cache."
                  );
                }
              })();
            }}
          />

          <button
            type="button"
            className="music-cue-2__btn"
            onClick={() => {
              if (connected) {
                void handleLoadLibrary();
              } else {
                void handleConnect();
              }
            }}
            disabled={
              loadingLibrary ||
              statusLoading ||
              (!connected && status?.configured === false && !local)
            }
          >
            {loadingLibrary
              ? "Loading…"
              : connected
                ? "Reload library"
                : "Connect Spotify"}
          </button>
          {connected ? (
            <button
              type="button"
              className="music-cue-2__btn music-cue-2__btn--ghost"
              onClick={() => {
                void handleDisconnect();
              }}
              disabled={loadingLibrary}
            >
              Log out
            </button>
          ) : null}
        </div>

        <div
          className={`music-cue-2__progress-track${
            loadProgress != null ? " is-active" : ""
          }`}
          aria-hidden={loadProgress == null}
        >
          {loadProgress != null ? (
            <div
              className="music-cue-2__progress-bar"
              style={{ width: `${Math.min(100, loadProgress * 100)}%` }}
            />
          ) : null}
        </div>
      </header>

      <div className="music-cue-2__stage" ref={stageRef}>
        <SongDotsCanvas
          viewMode={viewMode}
          lineMode={lineMode}
          dots={dots}
          clusters={clusters}
          clusterLinkSegments={clusterLinkSegments}
          queueSongIds={queueSongIds}
          playback={playback}
          playbackProgress={playbackProgress}
          hoveredId={hoveredId}
          onHover={(id, clientX, clientY) => {
            setHoveredId(id);
            if (!id || !stageRef.current) {
              setHoverPos(null);
              return;
            }
            const rect = stageRef.current.getBoundingClientRect();
            setHoverPos({ x: clientX - rect.left, y: clientY - rect.top });
          }}
          onSelect={setSelectedId}
          onQueueChange={(ids) => {
            if (ids.length === 0) {
              queueUndoRef.current = [];
            }
            setQueueSongIds(ids);
          }}
          onDrawingChange={(drawing) => {
            drawingQueueRef.current = drawing;
            setDrawingQueue(drawing);
            // Starting a new draw while a cue plays: stop local playback sync
            // immediately so Spotify can't reinject the old track into the new list.
            if (drawing) {
              playbackRef.current = null;
              setPlayback(null);
              setPlaybackProgress(0);
              spotifyTrackRef.current = { persistentId: null, cueIndex: -1 };
            }
          }}
          onPlayQueue={(ids) => {
            void handlePlayQueue(ids);
          }}
          onBreakAutoFollow={() => {
            setPlayback((prev) =>
              prev && prev.autoFollow ? { ...prev, autoFollow: false } : prev
            );
          }}
          onResumeAutoFollow={() => {
            setPlayback((prev) =>
              prev && !prev.autoFollow ? { ...prev, autoFollow: true } : prev
            );
          }}
          nearbySongsEnabled={nearbySongsEnabled}
          onInsertNext={handleInsertNext}
          onClusterMove={handleClusterMove}
          onClusterDragStart={handleClusterDragStart}
          onClusterDragEnd={handleClusterDragEnd}
        />

        <QueueRail
          songs={queueSongs}
          drawing={drawingQueue}
          activeIndex={playback?.index ?? -1}
          activeProgress={playback ? playbackProgress : -1}
          autoFollow={Boolean(playback?.autoFollow)}
          onSelectTrack={handleSelectQueueTrack}
          onRemoveTrack={handleRemoveQueueTrack}
        />

        {songs.length === 0 ? (
          <div className="music-cue-2__empty">
            <p>
              Every track appears as a point inside artist, playlist, or genre
              clusters. Drag rings in 2D; orbit a Fibonacci sphere in 3D.
            </p>
          </div>
        ) : null}

        {focusSong && hoverPos ? (
          <div
            className="music-cue-2__hover"
            style={{ left: hoverPos.x, top: hoverPos.y }}
          >
            <p className="music-cue-2__hover-title">{focusSong.title}</p>
            <p className="music-cue-2__hover-meta">
              {focusSong.artist}
              {focusSong.year ? ` · ${focusSong.year}` : ""}
            </p>
          </div>
        ) : null}
      </div>

      <footer className="music-cue-2__status">
        <span className="music-cue-2__status-main">{message}</span>
        <span>
          {songs.length
            ? `${songs.length.toLocaleString()} dots · ${clusters.length.toLocaleString()} clusters · ${viewMode.toUpperCase()}${
                useFibonacciLayout
                  ? clusterMode === "artist"
                    ? " · fibonacci sphere"
                    : " · fibonacci → sim"
                  : clusterMode === "playlist"
                    ? " · drag clusters"
                    : " · disc"
              }${
                queueSongIds.length
                  ? ` · queue ${queueSongIds.length}`
                  : ""
              }`
            : statusLoading
              ? "Checking Spotify…"
              : connected
                ? "Connected — reload your library"
                : "Not connected"}
        </span>
      </footer>
    </div>
  );
};

export default function MusicCue2(
  _timer: number,
  setPage: pagesetter,
  _mouse: Point,
  _extravars: reactvar[],
  _viewport: Viewport
) {
  return <MusicCue2Page setPage={setPage} />;
}

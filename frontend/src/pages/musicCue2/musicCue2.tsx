import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { pagesetter, reactvar } from "../../App";
import type { Viewport } from "../../hooks/useWindowSize";
import { buildTemporarySongDots } from "./layout";
import { loadCachedSpotifyLibrary } from "./libraryCache";
import "./musicCue2.css";
import { SongDotsCanvas } from "./SongDotsCanvas";
import {
  connectSpotify,
  disconnectSpotify,
  getSpotifyStatus,
  loadSpotifyLibrary,
} from "./spotifyApi";
import type { MusicCue2ConnectionStatus, MusicCue2Song } from "./types";

type Point = { x: number; y: number };

const MusicCue2Page = ({ setPage }: { setPage: pagesetter }) => {
  const [songs, setSongs] = useState<MusicCue2Song[]>([]);
  const [status, setStatus] = useState<MusicCue2ConnectionStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [loadingLibrary, setLoadingLibrary] = useState(false);
  const [message, setMessage] = useState<string>("Loading…");
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const dots = useMemo(() => buildTemporarySongDots(songs), [songs]);
  const songById = useMemo(() => {
    const map = new Map<string, MusicCue2Song>();
    for (const song of songs) {
      map.set(song.id, song);
    }
    return map;
  }, [songs]);

  const hoveredSong = hoveredId ? songById.get(hoveredId) ?? null : null;
  const selectedSong = selectedId ? songById.get(selectedId) ?? null : null;
  const focusSong = hoveredSong ?? selectedSong;

  const refreshStatus = useCallback(async () => {
    setStatusLoading(true);
    try {
      const next = await getSpotifyStatus();
      setStatus(next);
    } catch (error) {
      setStatus({ configured: false, connected: false });
      setMessage(error instanceof Error ? error.message : "Could not check Spotify.");
    } finally {
      setStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const cached = await loadCachedSpotifyLibrary();
        if (cancelled) {
          return;
        }
        if (cached?.songs.length) {
          setSongs(cached.songs);
          setMessage(
            `Cached library · ${cached.songs.length.toLocaleString()} tracks`
          );
        } else {
          setMessage("Connect Spotify, then load your library.");
        }
      } catch {
        if (!cancelled) {
          setMessage("Connect Spotify, then load your library.");
        }
      }
      if (!cancelled) {
        await refreshStatus();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshStatus]);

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
    setMessage("Loading library from Spotify…");
    try {
      const loaded = await loadSpotifyLibrary();
      setSongs(loaded.songs);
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
      setLoadingLibrary(false);
    }
  };

  const handleDisconnect = async () => {
    try {
      await disconnectSpotify();
      setStatus((prev) =>
        prev ? { ...prev, connected: false, displayName: null } : prev
      );
      setMessage("Disconnected. Cached tracks stay on this device until you reload.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not disconnect.");
    }
  };

  const canLoad = Boolean(status?.connected) && !loadingLibrary && !statusLoading;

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
          <span className="music-cue-2__subtitle">single-user · gpu dots</span>
        </div>

        <div className="music-cue-2__actions">
          <div className="music-cue-2__swatches" aria-hidden="true">
            {Array.from({ length: 8 }, (_, i) => (
              <span key={i} className="music-cue-2__swatch" />
            ))}
          </div>
          <button
            type="button"
            className="music-cue-2__btn"
            onClick={() => {
              void handleConnect();
            }}
            disabled={status?.configured === false}
          >
            {status?.connected ? "Reconnect" : "Connect Spotify"}
          </button>
          <button
            type="button"
            className="music-cue-2__btn"
            onClick={() => {
              void handleLoadLibrary();
            }}
            disabled={!canLoad}
          >
            {loadingLibrary ? "Loading…" : songs.length ? "Reload library" : "Load library"}
          </button>
          {status?.connected ? (
            <button
              type="button"
              className="music-cue-2__btn music-cue-2__btn--ghost"
              onClick={() => {
                void handleDisconnect();
              }}
            >
              Disconnect
            </button>
          ) : null}
        </div>
      </header>

      <div className="music-cue-2__stage" ref={stageRef}>
        <SongDotsCanvas
          dots={dots}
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
        />

        {songs.length === 0 ? (
          <div className="music-cue-2__empty">
            <p>
              Every track in your Spotify library will appear as a point. Placement is
              temporary — we will shape the layout next.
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
            ? `${songs.length.toLocaleString()} dots · drag to pan · scroll to zoom`
            : statusLoading
              ? "Checking Spotify…"
              : status?.connected
                ? "Connected — load your library"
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

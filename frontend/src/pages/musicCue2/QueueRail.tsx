import React, { useEffect, useRef, useState } from "react";
import { suppressCanvasGestures } from "./canvasGestureGuard";
import type { MusicCue2Song } from "./types";

type QueueRailProps = {
  songs: MusicCue2Song[];
  drawing: boolean;
  activeIndex: number;
  activeProgress: number;
  onSelectTrack?: (index: number) => void;
};

const MOBILE_MQ = "(max-width: 720px)";

const formatDuration = (ms: number): string => {
  if (!Number.isFinite(ms) || ms <= 0) {
    return "—";
  }
  const totalSec = Math.round(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
};

export const QueueRail: React.FC<QueueRailProps> = ({
  songs,
  drawing,
  activeIndex,
  activeProgress,
  onSelectTrack,
}) => {
  const [visibleSongs, setVisibleSongs] = useState<MusicCue2Song[]>([]);
  const [exiting, setExiting] = useState(false);
  const [headerCount, setHeaderCount] = useState(0);
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia(MOBILE_MQ).matches : false
  );
  const [collapsed, setCollapsed] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia(MOBILE_MQ).matches : false
  );
  const exitTimerRef = useRef<number | null>(null);
  const visibleRef = useRef<MusicCue2Song[]>([]);
  const listRef = useRef<HTMLDivElement | null>(null);
  const scrollAnimRef = useRef(0);
  const scrollTargetRef = useRef(0);

  useEffect(() => {
    visibleRef.current = visibleSongs;
  }, [visibleSongs]);

  useEffect(() => {
    const mq = window.matchMedia(MOBILE_MQ);
    const sync = () => {
      const mobile = mq.matches;
      setIsMobile(mobile);
      // Entering mobile → start collapsed; leaving → expand.
      setCollapsed(mobile);
    };
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    if (exitTimerRef.current != null) {
      window.clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }

    if (songs.length > 0) {
      setExiting(false);
      setVisibleSongs(songs);
      setHeaderCount(songs.length);
      return;
    }

    if (visibleRef.current.length === 0) {
      setVisibleSongs([]);
      setExiting(false);
      setHeaderCount(0);
      return;
    }

    setExiting(true);
    exitTimerRef.current = window.setTimeout(() => {
      setVisibleSongs([]);
      setExiting(false);
      setHeaderCount(0);
      exitTimerRef.current = null;
    }, 420);
  }, [songs]);

  useEffect(
    () => () => {
      if (exitTimerRef.current != null) {
        window.clearTimeout(exitTimerRef.current);
      }
      if (scrollAnimRef.current) {
        cancelAnimationFrame(scrollAnimRef.current);
      }
    },
    []
  );

  // While drawing, stick to the bottom; when drawing ends, spring back to top.
  useEffect(() => {
    const el = listRef.current;
    if (!el || (isMobile && collapsed)) {
      return;
    }
    scrollTargetRef.current = drawing ? el.scrollHeight : 0;

    const tick = () => {
      const node = listRef.current;
      if (!node) {
        return;
      }
      const target = drawing ? node.scrollHeight - node.clientHeight : 0;
      scrollTargetRef.current = Math.max(0, target);
      const cur = node.scrollTop;
      const next = cur + (scrollTargetRef.current - cur) * (drawing ? 0.35 : 0.14);
      if (Math.abs(scrollTargetRef.current - next) < 0.5) {
        node.scrollTop = scrollTargetRef.current;
        if (drawing) {
          scrollAnimRef.current = requestAnimationFrame(tick);
        }
        return;
      }
      node.scrollTop = next;
      scrollAnimRef.current = requestAnimationFrame(tick);
    };

    if (scrollAnimRef.current) {
      cancelAnimationFrame(scrollAnimRef.current);
    }
    scrollAnimRef.current = requestAnimationFrame(tick);
  }, [drawing, visibleSongs.length, isMobile, collapsed]);

  if (visibleSongs.length === 0) {
    return null;
  }

  const countLabel = `${headerCount} ${
    headerCount === 1 ? "song" : "songs"
  } in queue`;
  const mobileCollapsed = isMobile && collapsed;

  const blockCanvasBleed = (
    event: React.SyntheticEvent | React.TouchEvent | React.PointerEvent
  ) => {
    event.stopPropagation();
    suppressCanvasGestures(500);
  };

  return (
    <aside
      className={`music-cue-2__queue${exiting ? " is-exiting" : ""}${
        isMobile ? " is-mobile" : ""
      }${mobileCollapsed ? " is-collapsed" : ""}`}
      aria-label="Drawn queue"
      onPointerDown={blockCanvasBleed}
      onTouchStart={blockCanvasBleed}
    >
      {mobileCollapsed ? (
        <button
          type="button"
          className="music-cue-2__queue-tab"
          aria-expanded={false}
          aria-label={`Expand queue · ${countLabel}`}
          onPointerDown={blockCanvasBleed}
          onClick={() => {
            suppressCanvasGestures(500);
            setCollapsed(false);
          }}
        >
          <span className="music-cue-2__queue-tab-label">{countLabel}</span>
        </button>
      ) : (
        <>
          <div className="music-cue-2__queue-card music-cue-2__queue-card--header">
            {isMobile ? (
              <button
                type="button"
                className="music-cue-2__queue-collapse"
                aria-expanded={true}
                aria-label="Collapse queue"
                onPointerDown={blockCanvasBleed}
                onClick={() => {
                  suppressCanvasGestures(500);
                  setCollapsed(true);
                }}
              >
                <span className="music-cue-2__queue-count">{countLabel}</span>
                <span className="music-cue-2__queue-collapse-icon" aria-hidden="true">
                  ›
                </span>
              </button>
            ) : (
              <p className="music-cue-2__queue-count">{countLabel}</p>
            )}
          </div>
          <div className="music-cue-2__queue-list" ref={listRef}>
            {visibleSongs.map((song, index) => {
              const isActive = index === activeIndex && activeProgress >= 0;
              const fill = isActive
                ? Math.min(1, Math.max(0, activeProgress))
                : 0;
              const clickable = Boolean(onSelectTrack);
              return (
                <button
                  key={song.id}
                  type="button"
                  className={`music-cue-2__queue-card music-cue-2__queue-card--track${
                    isActive ? " is-playing" : ""
                  }${clickable ? " is-clickable" : ""}`}
                  onClick={() => onSelectTrack?.(index)}
                  disabled={!clickable}
                >
                  {isActive ? (
                    <div
                      className="music-cue-2__queue-progress"
                      style={{ width: `${fill * 100}%` }}
                    />
                  ) : null}
                  <p className="music-cue-2__queue-title">
                    {song.title || "Untitled"}
                  </p>
                  <p className="music-cue-2__queue-artist">
                    {song.artist || "Unknown artist"}
                  </p>
                  <p className="music-cue-2__queue-duration">
                    {formatDuration(song.durationMs)}
                  </p>
                </button>
              );
            })}
          </div>
        </>
      )}
    </aside>
  );
};

import React, { useEffect, useRef, useState } from "react";
import type { MusicCue2Song } from "./types";

type QueueRailProps = {
  songs: MusicCue2Song[];
  drawing: boolean;
  activeIndex: number;
  activeProgress: number;
  /** When true, advancing tracks scrolls the active song to the top. */
  autoFollow?: boolean;
  onSelectTrack?: (index: number) => void;
  onRemoveTrack?: (index: number) => void;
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
  autoFollow = false,
  onSelectTrack,
  onRemoveTrack,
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
  const prevActiveIndexRef = useRef(-1);
  const trackRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const seenTrackIdsRef = useRef<Set<string>>(new Set());
  const [freshTrackIds, setFreshTrackIds] = useState<Set<string>>(
    () => new Set()
  );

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
      const fresh = new Set<string>();
      if (drawing) {
        for (const song of songs) {
          if (!seenTrackIdsRef.current.has(song.id)) {
            fresh.add(song.id);
          }
        }
      }
      for (const song of songs) {
        seenTrackIdsRef.current.add(song.id);
      }
      // Drop ids no longer in the queue so a re-add can fly in again.
      const live = new Set(songs.map((s) => s.id));
      for (const id of Array.from(seenTrackIdsRef.current)) {
        if (!live.has(id)) {
          seenTrackIdsRef.current.delete(id);
        }
      }
      setFreshTrackIds(fresh);
      setExiting(false);
      setVisibleSongs(songs);
      setHeaderCount(songs.length);
      return;
    }

    seenTrackIdsRef.current.clear();
    setFreshTrackIds(new Set());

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
  }, [songs, drawing]);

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

  // While drawing, stick to the bottom so new picks stay in view. Otherwise free-scroll.
  useEffect(() => {
    if (!drawing || (isMobile && collapsed)) {
      if (scrollAnimRef.current) {
        cancelAnimationFrame(scrollAnimRef.current);
        scrollAnimRef.current = 0;
      }
      return;
    }

    const tick = () => {
      const node = listRef.current;
      if (!node) {
        return;
      }
      const target = Math.max(0, node.scrollHeight - node.clientHeight);
      const cur = node.scrollTop;
      const next = cur + (target - cur) * 0.35;
      if (Math.abs(target - next) < 0.5) {
        node.scrollTop = target;
        scrollAnimRef.current = requestAnimationFrame(tick);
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

  // Auto-follow: only jump when the playing index advances (not on every re-render).
  useEffect(() => {
    const prev = prevActiveIndexRef.current;
    prevActiveIndexRef.current = activeIndex;
    if (!autoFollow || activeIndex < 0 || (isMobile && collapsed)) {
      return;
    }
    if (activeIndex === prev) {
      return;
    }
    const el = listRef.current;
    const card = trackRefs.current.get(activeIndex);
    if (!el || !card) {
      return;
    }
    el.scrollTo({ top: Math.max(0, card.offsetTop - 8), behavior: "smooth" });
  }, [activeIndex, autoFollow, isMobile, collapsed, visibleSongs.length]);

  if (visibleSongs.length === 0) {
    return null;
  }

  const countLabel = `${headerCount} ${
    headerCount === 1 ? "song" : "songs"
  } in queue`;
  const mobileCollapsed = isMobile && collapsed;

  return (
    <aside
      className={`music-cue-2__queue${exiting ? " is-exiting" : ""}${
        isMobile ? " is-mobile" : ""
      }${mobileCollapsed ? " is-collapsed" : ""}`}
      aria-label="Drawn queue"
    >
      {mobileCollapsed ? (
        <button
          type="button"
          className="music-cue-2__queue-tab"
          aria-expanded={false}
          aria-label={`Expand queue · ${countLabel}`}
          onClick={() => setCollapsed(false)}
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
                onClick={() => setCollapsed(true)}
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
              const removable = Boolean(onRemoveTrack);
              return (
                <div
                  key={song.id}
                  ref={(node) => {
                    if (node) {
                      trackRefs.current.set(index, node);
                    } else {
                      trackRefs.current.delete(index);
                    }
                  }}
                  className={`music-cue-2__queue-card music-cue-2__queue-card--track${
                    isActive ? " is-playing" : ""
                  }${clickable ? " is-clickable" : ""}${
                    freshTrackIds.has(song.id) ? " is-new" : ""
                  }`}
                >
                  {isActive ? (
                    <div
                      className="music-cue-2__queue-progress"
                      style={{ width: `${fill * 100}%` }}
                    />
                  ) : null}
                  <button
                    type="button"
                    className="music-cue-2__queue-track-main"
                    onClick={() => onSelectTrack?.(index)}
                    disabled={!clickable}
                    aria-label={`Play ${song.title || "track"}`}
                  >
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
                  {removable ? (
                    <button
                      type="button"
                      className="music-cue-2__queue-remove"
                      aria-label={`Remove ${song.title || "track"} from queue`}
                      title="Remove from queue"
                      onClick={(event) => {
                        event.stopPropagation();
                        onRemoveTrack?.(index);
                      }}
                    >
                      ×
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        </>
      )}
    </aside>
  );
};

import { hash01, paletteIndexForId } from "./palette";
import type { MusicCue2Song, SongDot } from "./types";

/**
 * Temporary placement — deterministic scatter in a unit square.
 * Layout / clustering will be workshopped next; keep this cheap and stable.
 */
export function buildTemporarySongDots(songs: MusicCue2Song[]): SongDot[] {
  const count = songs.length;
  if (count === 0) {
    return [];
  }

  // Mild padding so edge dots stay visible after pan/zoom.
  const pad = 0.04;
  const span = 1 - pad * 2;

  return songs.map((song) => {
    const u = hash01(`${song.id}:x`);
    const v = hash01(`${song.id}:y`);
    return {
      song,
      x: pad + u * span,
      y: pad + v * span,
      colorIndex: paletteIndexForId(song.id),
    };
  });
}

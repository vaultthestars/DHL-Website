/**
 * Updates the drawn queue when Spotify (or Music.app) advances to a new track.
 * Skipped-over tracks are removed so the cue stays in sync with the player.
 */
export type QueuePlaybackAdvanceResult = {
  nextIds: string[];
  cueIndex: number;
  message?: string;
};

export const applyQueuePlaybackAdvance = (
  queueIds: string[],
  libraryHasId: (id: string) => boolean,
  currentId: string,
  previousId: string | null,
  previousCueIndex: number
): QueuePlaybackAdvanceResult => {
  if (previousId === currentId) {
    const stableIndex = queueIds.findIndex((id) => id === currentId);
    return {
      nextIds: queueIds,
      cueIndex: stableIndex >= 0 ? stableIndex : previousCueIndex,
    };
  }

  let nextIds = [...queueIds];
  let message: string | undefined;

  const currentIndex = nextIds.findIndex((id) => id === currentId);

  if (currentIndex >= 0) {
    if (previousCueIndex >= 0 && currentIndex > previousCueIndex + 1) {
      const removed = nextIds.splice(
        previousCueIndex + 1,
        currentIndex - previousCueIndex - 1
      );
      const adjustedIndex = nextIds.findIndex((id) => id === currentId);
      if (removed.length > 0) {
        message = `Skipped ${removed.length} track${
          removed.length === 1 ? "" : "s"
        } in Spotify — removed from queue.`;
      }
      return {
        nextIds,
        cueIndex: adjustedIndex,
        message,
      };
    }

    return {
      nextIds,
      cueIndex: currentIndex,
    };
  }

  if (!libraryHasId(currentId) || previousCueIndex < 0) {
    return {
      nextIds: queueIds,
      cueIndex: previousCueIndex,
    };
  }

  const insertAt = previousCueIndex + 1;
  if (insertAt < nextIds.length) {
    nextIds.splice(insertAt, 1);
    message = "Replaced a skipped track with a newly queued Spotify track.";
  }

  nextIds.splice(insertAt, 0, currentId);
  return {
    nextIds,
    cueIndex: insertAt,
    message: message ?? "Added a track from Spotify to the queue.",
  };
};

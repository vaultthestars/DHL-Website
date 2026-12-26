/** Suppress canvas draw/pan briefly after queue-rail taps (iOS touch bleed-through). */
let suppressUntil = 0;

export const suppressCanvasGestures = (ms = 450): void => {
  suppressUntil = Math.max(suppressUntil, performance.now() + ms);
};

export const canvasGesturesSuppressed = (): boolean =>
  performance.now() < suppressUntil;

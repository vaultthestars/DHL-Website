/** Music Cue 2.0 accent ramp (black field, thin white chrome). */
export const MUSIC_CUE_2_PALETTE_RGB: ReadonlyArray<readonly [number, number, number]> = [
  [255, 0, 0],
  [255, 36.42857142857141, 223.77551020408168],
  [124.89795918367352, 72.85714285714282, 255],
  [109.28571428571429, 192.55102040816325, 255],
  [145.7142857142857, 255, 208.1632653061224],
  [202.95918367346943, 255, 182.14285714285717],
  [255, 249.79591836734693, 218.57142857142858],
  [255, 255, 255],
];

export const MUSIC_CUE_2_PALETTE_CSS = MUSIC_CUE_2_PALETTE_RGB.map(
  ([r, g, b]) => `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`
);

/** Stable 0..1 hash from an id string. */
export function hash01(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000003) / 1000003;
}

export function paletteIndexForId(id: string): number {
  return Math.floor(hash01(id) * MUSIC_CUE_2_PALETTE_RGB.length) % MUSIC_CUE_2_PALETTE_RGB.length;
}

export function paletteRgbForId(id: string): readonly [number, number, number] {
  return MUSIC_CUE_2_PALETTE_RGB[paletteIndexForId(id)];
}

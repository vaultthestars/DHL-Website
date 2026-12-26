/** Shared PKCE keys with Music Cue 1.0 so one Spotify session covers both apps. */
const SPOTIFY_CODE_VERIFIER_KEY = "music-cue-spotify-code-verifier";
const SPOTIFY_AUTH_STATE_KEY = "music-cue-spotify-auth-state";
const SPOTIFY_AUTH_STARTED_AT_KEY = "music-cue-spotify-auth-started-at";
const SPOTIFY_AUTH_TTL_MS = 10 * 60 * 1000;

/** After OAuth callback (lands on 1.0), App.tsx opens Music Cue 2.0 when this is set. */
export const MUSIC_CUE_2_AUTH_RETURN_KEY = "music-cue-2-pending-auth";

const readStorage = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const writeStorage = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private browsing */
  }
};

const removeStorage = (key: string): void => {
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
};

const clearSpotifyAuthStorage = (): void => {
  removeStorage(SPOTIFY_CODE_VERIFIER_KEY);
  removeStorage(SPOTIFY_AUTH_STATE_KEY);
  removeStorage(SPOTIFY_AUTH_STARTED_AT_KEY);
};

const isFreshSpotifyAuth = (): boolean => {
  const startedAt = Number(readStorage(SPOTIFY_AUTH_STARTED_AT_KEY));
  return Number.isFinite(startedAt) && Date.now() - startedAt < SPOTIFY_AUTH_TTL_MS;
};

const randomString = (length: number): string => {
  const values = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(
    values,
    (value) =>
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"[value % 62]
  ).join("");
};

const base64UrlEncode = (buffer: ArrayBuffer): string => {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

const createCodeChallenge = async (codeVerifier: string): Promise<string> => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(codeVerifier)
  );
  return base64UrlEncode(digest);
};

export const markMusicCue2AuthReturn = (): void => {
  try {
    sessionStorage.setItem(MUSIC_CUE_2_AUTH_RETURN_KEY, "1");
  } catch {
    /* ignore */
  }
};

export const peekMusicCue2AuthReturn = (): boolean => {
  try {
    return sessionStorage.getItem(MUSIC_CUE_2_AUTH_RETURN_KEY) === "1";
  } catch {
    return false;
  }
};

export const consumeMusicCue2AuthReturn = (): boolean => {
  try {
    const pending = sessionStorage.getItem(MUSIC_CUE_2_AUTH_RETURN_KEY) === "1";
    if (pending) {
      sessionStorage.removeItem(MUSIC_CUE_2_AUTH_RETURN_KEY);
    }
    return pending;
  } catch {
    return false;
  }
};

export const beginSpotifyAuth = async (): Promise<{ authorizeUrl: string }> => {
  const codeVerifier = randomString(64);
  const state = randomString(16);
  const codeChallenge = await createCodeChallenge(codeVerifier);

  writeStorage(SPOTIFY_CODE_VERIFIER_KEY, codeVerifier);
  writeStorage(SPOTIFY_AUTH_STATE_KEY, state);
  writeStorage(SPOTIFY_AUTH_STARTED_AT_KEY, String(Date.now()));
  markMusicCue2AuthReturn();

  const response = await fetch("/api/spotify/auth-url", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ codeChallenge, state }),
  });

  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(payload.error ?? "Could not start Spotify login.");
  }

  return (await response.json()) as { authorizeUrl: string };
};

export const completeSpotifyAuth = async (code: string, state: string): Promise<void> => {
  if (!isFreshSpotifyAuth()) {
    clearSpotifyAuthStorage();
    throw new Error("Spotify login expired. Try connecting again.");
  }

  const expectedState = readStorage(SPOTIFY_AUTH_STATE_KEY);
  const codeVerifier = readStorage(SPOTIFY_CODE_VERIFIER_KEY);

  if (!expectedState || state !== expectedState) {
    clearSpotifyAuthStorage();
    throw new Error("Spotify login state mismatch. Try connecting again.");
  }
  if (!codeVerifier) {
    clearSpotifyAuthStorage();
    throw new Error("Spotify login verifier missing. Try connecting again.");
  }

  const response = await fetch("/api/spotify/auth-callback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ code, codeVerifier }),
  });

  clearSpotifyAuthStorage();

  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(payload.error ?? "Could not finish Spotify login.");
  }
};

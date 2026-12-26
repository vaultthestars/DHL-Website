import { useEffect, useState } from "react";
import { completeSpotifyAuth } from "../lib/spotifyPkce";

const MUSIC_CUE_2_AUTH_RETURN_KEY = "music-cue-2-pending-auth";

const shouldReturnToMusicCue2 = (): boolean => {
  try {
    return sessionStorage.getItem(MUSIC_CUE_2_AUTH_RETURN_KEY) === "1";
  } catch {
    return false;
  }
};

export const SpotifyCallback = () => {
  const [message, setMessage] = useState("Connecting to Spotify…");

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get("code");
    const state = params.get("state");
    const error = params.get("error");

    if (error) {
      setMessage(`Spotify login failed: ${error}`);
      return;
    }

    if (!code || !state) {
      setMessage("Spotify login response was incomplete.");
      return;
    }

    void completeSpotifyAuth(code, state)
      .then(() => {
        const returnUrl = new URL(window.location.origin);
        if (shouldReturnToMusicCue2()) {
          returnUrl.searchParams.set("open", "music-cue-2");
          returnUrl.searchParams.set("spotify", "connected");
        } else {
          returnUrl.searchParams.set("open", "music");
          returnUrl.searchParams.set("spotify", "connected");
        }
        window.location.replace(returnUrl.toString());
      })
      .catch((authError) => {
        setMessage(authError instanceof Error ? authError.message : "Spotify login failed.");
      });
  }, []);

  return (
    <div
      className="music-cue-spotify-callback"
      style={{
        minHeight: "100dvh",
        margin: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "#000",
        color: "rgba(255,255,255,0.85)",
        fontFamily: "Helvetica Neue, Helvetica, Arial, sans-serif",
        fontSize: "0.85rem",
        letterSpacing: "0.08em",
      }}
    >
      <p style={{ margin: 0 }}>{message}</p>
    </div>
  );
};

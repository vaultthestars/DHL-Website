#!/usr/bin/env python3
"""Convert an Apple Music Library.xml into Spotify-shaped mock JSON for Music Cue 2.0."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import xml.etree.ElementTree as ET
from collections import defaultdict


def children_pairs(dict_el):
    kids = list(dict_el)
    i = 0
    while i < len(kids) - 1:
        if kids[i].tag == "key":
            yield kids[i].text, kids[i + 1]
            i += 2
        else:
            i += 1


def parse_value(el):
    tag = el.tag
    if tag == "string":
        return el.text or ""
    if tag in ("integer", "real"):
        return float(el.text) if tag == "real" else int(el.text or 0)
    if tag == "true":
        return True
    if tag == "false":
        return False
    if tag == "date":
        return el.text or ""
    if tag == "dict":
        return {k: parse_value(v) for k, v in children_pairs(el)}
    if tag == "array":
        return [parse_value(c) for c in list(el)]
    return el.text or ""


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("library_xml")
    parser.add_argument(
        "--out-dir",
        default=os.path.join(
            os.path.dirname(__file__), "..", "public", "music-cue-2"
        ),
    )
    args = parser.parse_args()

    root = ET.parse(args.library_xml).getroot()
    top = {k: parse_value(v) for k, v in children_pairs(root.find("dict"))}
    tracks = top.get("Tracks") or {}
    playlists = top.get("Playlists") or []

    track_playlists = defaultdict(set)
    playlist_names = {}
    playlist_counts = {}
    excluded_names = {
        "Library",
        "Downloaded",
        "Music",
        "every song in my library atm",
    }
    for pl in playlists:
        name = pl.get("Name") or ""
        if not name or name in excluded_names:
            continue
        if name.startswith("MusicCue-") or name.startswith("MusicCue —"):
            continue
        pid = str(pl.get("Playlist Persistent ID") or pl.get("Playlist ID") or name)
        playlist_names[pid] = name
        items = pl.get("Playlist Items") or []
        count = 0
        for item in items:
            tid = item.get("Track ID")
            if tid is None:
                continue
            track_playlists[int(tid)].add(pid)
            count += 1
        playlist_counts[pid] = count

    songs = []
    genres = set()
    years = []
    genre_counts = defaultdict(int)
    for _tid, t in tracks.items():
        kind = (t.get("Kind") or "").lower()
        ttype = t.get("Track Type") or ""
        if ttype in ("Podcast", "PDF Podcast"):
            continue
        if "pdf" in kind or "book" in kind:
            continue
        name = t.get("Name") or ""
        if not name:
            continue
        artist = t.get("Artist") or t.get("Album Artist") or "Unknown Artist"
        album = t.get("Album") or ""
        genre = t.get("Genre") or ""
        year = int(t.get("Year") or 0)
        duration = int(t.get("Total Time") or 0)
        persistent = t.get("Persistent ID") or str(t.get("Track ID") or _tid)
        sid = hashlib.sha1(f"mock:{persistent}".encode()).hexdigest()[:22]
        pl_ids = sorted(track_playlists.get(int(t.get("Track ID") or 0), []))
        songs.append(
            {
                "id": sid,
                "title": name,
                "artist": artist,
                "album": album,
                "genre": genre,
                "year": year,
                "playCount": int(t.get("Play Count") or 0),
                "rating": int(t.get("Rating") or 0),
                "loved": bool(t.get("Loved") or False),
                "dateAdded": t.get("Date Added") or "",
                "trackType": "track",
                "durationMs": duration,
                "playlists": pl_ids,
            }
        )
        if genre:
            genres.add(genre)
            genre_counts[genre] += 1
        if year:
            years.append(year)

    songs.sort(key=lambda s: (s["artist"].lower(), s["title"].lower()))
    payload = {
        "contributor": {"id": "mock-local-user", "name": "Local Mock"},
        "songs": songs,
        "stats": {
            "minYear": min(years) if years else 0,
            "maxYear": max(years) if years else 0,
            "genres": sorted(genres),
            "genreCounts": dict(genre_counts),
            "maxPlayCount": max((s["playCount"] for s in songs), default=0),
            "playlistIds": list(playlist_names.keys()),
            "playlistNames": playlist_names,
            "playlistCounts": playlist_counts,
        },
    }

    out_dir = os.path.abspath(args.out_dir)
    os.makedirs(out_dir, exist_ok=True)
    full_path = os.path.join(out_dir, "mockSpotifyLibrary.json")
    with open(full_path, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=False, separators=(",", ":"))

    sample = dict(payload)
    sample["songs"] = songs[:800]
    sample["contributor"] = {
        "id": "mock-local-sample",
        "name": "Local Mock (sample)",
    }
    sample_path = os.path.join(out_dir, "mockSpotifyLibrary.sample.json")
    with open(sample_path, "w", encoding="utf-8") as handle:
        json.dump(sample, handle, ensure_ascii=False, separators=(",", ":"))

    print(f"wrote {len(songs)} songs → {full_path}")
    print(f"wrote sample → {sample_path}")


if __name__ == "__main__":
    main()

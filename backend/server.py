"""Flowwave live catalog — official audio listings, auto-ingests new singles, never hosts files."""

from __future__ import annotations

import json
import re
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Query
from fastapi.middleware.cors import CORSMiddleware

app = FastAPI(title="Flowwave Catalog", version="1.3.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["GET"],
    allow_headers=["*"],
)

_yt = None
_yt_error: str | None = None

PULSE_QUERIES = (
    "punjabi new song 2026",
    "haryanvi new song 2026",
    "punjabi songs",
    "haryanvi songs",
    "bollywood songs",
)

BROWSE_SHELVES = (
    ("Just in · Punjabi", ("punjabi new song 2026", "punjabi latest song", "punjabi new single")),
    ("Just in · Haryanvi", ("haryanvi new song 2026", "haryanvi latest song", "haryanvi new single")),
    ("Punjabi industry", ("punjabi songs", "punjabi hit songs", "diljit dosanjh songs", "karan aujla songs", "sidhu moose wala songs", "shubh songs")),
    ("Haryanvi industry", ("haryanvi songs", "haryanvi hit songs", "masoom sharma songs", "renuka panwar songs", "ajay hooda songs")),
    ("Punjabi 2019 hits", ("punjabi 2019 songs", "sidhu moose wala 2019", "diljit dosanjh 2019", "karan aujla 2019")),
    ("Haryanvi 2019 hits", ("haryanvi 2019 songs", "haryanvi songs 2019", "renuka panwar 2019")),
    ("Hindi hits", ("bollywood songs", "hindi hit songs", "arijit singh songs")),
)

FRESH_QUERIES = (
    "punjabi new song 2026",
    "punjabi latest song",
    "haryanvi new song 2026",
    "haryanvi latest song",
    "punjabi new single",
    "haryanvi new single",
)

PUNJABI_ARTISTS = (
    "sidhu moose wala",
    "diljit dosanjh",
    "karan aujla",
    "shubh",
    "ap dhillon",
    "guru randhawa",
    "ammy virk",
    "gurnam bhullar",
    "jordan sandhu",
    "ninja punjabi",
    "kaka punjabi",
    "harrdy sandhu",
    "jass manak",
    "parmish verma",
    "mankirt aulakh",
    "satinder sartaaj",
    "babbu maan",
    "honey singh",
    "cheema y",
    "navaan sandhu",
    "prabh singh",
    "intense punjabi",
    "b praak",
    "amrit maan",
    "dilpreet dhillon",
    "ranjit bawa",
    "sharry mann",
    "jassie gill",
    "gippy grewal",
    "the prophec",
)

HARYANVI_ARTISTS = (
    "masoom sharma",
    "renuka panwar",
    "ajay hooda",
    "kd haryanvi",
    "raju punjabi",
    "mukesh foji",
    "amit saini rohtakiya",
    "mohit sharma haryanvi",
    "raj mawar",
    "pranjal dahiya",
    "ashu twinkle",
    "ruchika jangid",
    "sapna choudhary",
    "nd khatri",
    "totaram sondhiya",
    "annu kadyan",
    "gori nagori",
    "vishvajeet choudhary",
    "lokesh gurjar",
    "baani sandhu haryanvi",
)

DATA_DIR = Path(__file__).resolve().parent / "data"
INBOX_PATH = DATA_DIR / "inbox.json"

_store: dict[str, Any] = {
    "pulse": [],
    "shelves": [],
    "fresh": [],
    "punjabi": [],
    "haryanvi": [],
    "seen": [],
    "scannedAt": None,
    "added": 0,
}
_lock = threading.Lock()
_yt_lock = threading.Lock()
_scanner_on = False

JUNK_TITLE = re.compile(
    r"(hits?\s*20\d{2}|non[- ]?stop|mega\s*mix|back to back|top\s*\d+|"
    r"jukebox|playlist|full album|compilation|all songs|speed records|"
    r"latest \w+ songs|\b\d+\s*hours?\b)",
    re.I,
)


def get_yt():
    global _yt, _yt_error
    if _yt is not None:
        return _yt
    with _yt_lock:
        if _yt is not None:
            return _yt
        try:
            from ytmusicapi import YTMusic

            _yt = YTMusic()
            _yt_error = None
            return _yt
        except Exception as exc:  # pragma: no cover - environment dependent
            _yt_error = str(exc)
            return None


def yt_search(query: str, **kwargs: Any) -> list[Any]:
    client = get_yt()
    if client is None:
        return []
    with _yt_lock:
        return client.search(query, **kwargs) or []


def yt_home() -> list[Any]:
    client = get_yt()
    if client is None:
        return []
    with _yt_lock:
        return client.get_home() or []


def yt_watch(video_id: str, limit: int) -> dict[str, Any]:
    client = get_yt()
    if client is None:
        return {}
    with _yt_lock:
        return client.get_watch_playlist(videoId=video_id, limit=limit) or {}


def artist_name(item: dict[str, Any]) -> str:
    artists = item.get("artists") or item.get("artist")
    if isinstance(artists, list):
        names = [
            a.get("name", "").strip()
            for a in artists
            if isinstance(a, dict) and a.get("name")
        ]
        return ", ".join(names) if names else "Unknown"
    if isinstance(artists, dict):
        return (artists.get("name") or "Unknown").strip()
    if isinstance(artists, str) and artists.strip():
        return artists.strip()
    return "Unknown"


def album_name(item: dict[str, Any]) -> str | None:
    album = item.get("album")
    if isinstance(album, dict):
        name = album.get("name")
        return name.strip() if isinstance(name, str) and name.strip() else None
    if isinstance(album, str) and album.strip():
        return album.strip()
    return None


def duration_seconds(value: Any) -> int:
    if isinstance(value, (int, float)) and value > 0:
        return int(value)
    text = str(value or "").strip()
    if not text:
        return 0
    parts = text.split(":")
    try:
        nums = [int(part) for part in parts]
    except ValueError:
        return 0
    if len(nums) == 2:
        return nums[0] * 60 + nums[1]
    if len(nums) == 3:
        return nums[0] * 3600 + nums[1] * 60 + nums[2]
    return 0


def track_kind(item: dict[str, Any]) -> str:
    video_type = str(item.get("videoType") or "")
    result_type = str(item.get("resultType") or "").lower()
    if "ATV" in video_type or result_type == "song":
        return "audio"
    if "OMV" in video_type:
        return "video"
    return "clip"


def map_item(item: dict[str, Any]) -> dict[str, Any] | None:
    if not isinstance(item, dict):
        return None
    if item.get("kind") in {"audio", "video"} and item.get("id") and item.get("title"):
        title = str(item["title"]).strip()
        if JUNK_TITLE.search(title):
            return None
        seconds = duration_seconds(item.get("duration"))
        if seconds and (seconds < 40 or seconds > 12 * 60):
            return None
        return {
            "id": str(item["id"]),
            "title": title,
            "artist": str(item.get("artist") or "Unknown"),
            "album": item.get("album"),
            "duration": item.get("duration"),
            "kind": item["kind"],
            "mood": item.get("mood") or "",
        }
    video_id = item.get("videoId") or item.get("video_id")
    if not video_id or not isinstance(video_id, str):
        return None
    title = item.get("title")
    if not isinstance(title, str) or not title.strip():
        return None
    duration = item.get("duration")
    if duration is not None and not isinstance(duration, str):
        duration = str(duration) if duration else None
    kind = track_kind(item)
    if kind == "clip":
        return None
    mapped = {
        "id": video_id,
        "title": title.strip(),
        "artist": artist_name(item),
        "album": album_name(item),
        "duration": duration,
        "kind": kind,
    }
    if JUNK_TITLE.search(mapped["title"]):
        return None
    seconds = duration_seconds(mapped.get("duration"))
    if seconds and (seconds < 40 or seconds > 12 * 60):
        return None
    return mapped


def unique_tracks(items: list[dict[str, Any]], limit: int) -> list[dict[str, Any]]:
    seen: set[str] = set()
    audio: list[dict[str, Any]] = []
    video: list[dict[str, Any]] = []
    for item in items:
        mapped = map_item(item)
        if not mapped or mapped["id"] in seen:
            continue
        seen.add(mapped["id"])
        if mapped["kind"] == "audio":
            audio.append(mapped)
        else:
            video.append(mapped)
        if len(audio) >= limit:
            break
    return (audio + video)[:limit]


def search_songs(client: Any, query: str, limit: int) -> list[dict[str, Any]]:
    songs = yt_search(query, filter="songs", limit=min(40, max(limit, 20)))
    tracks = unique_tracks(songs, limit)
    if len(tracks) >= limit:
        return tracks
    videos = yt_search(query, filter="videos", limit=min(20, limit))
    return unique_tracks([*songs, *videos], limit)


def fill_shelf(client: Any, queries: tuple[str, ...] | str, limit: int) -> list[dict[str, Any]]:
    names = (queries,) if isinstance(queries, str) else queries
    pooled: list[dict[str, Any]] = []
    for query in names:
        try:
            pooled.extend(yt_search(query, filter="songs", limit=30))
        except Exception:
            continue
        if len(unique_tracks(pooled, limit)) >= limit:
            break
    return unique_tracks(pooled, limit)


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def merge_into(bucket: list[dict[str, Any]], incoming: list[dict[str, Any]], cap: int) -> int:
    seen = {item["id"] for item in bucket if item.get("id")}
    added = 0
    for item in incoming:
        if not item or not item.get("id") or item["id"] in seen:
            continue
        seen.add(item["id"])
        bucket.append(item)
        added += 1
    if len(bucket) > cap:
        del bucket[cap:]
    return added


def load_inbox() -> None:
    if not INBOX_PATH.exists():
        return
    try:
        payload = json.loads(INBOX_PATH.read_text())
    except Exception:
        return
    with _lock:
        for key in ("fresh", "punjabi", "haryanvi", "pulse", "shelves"):
            if isinstance(payload.get(key), list):
                _store[key] = payload[key]
        _store["scannedAt"] = payload.get("scannedAt")
        _store["seen"] = payload.get("seen") or [t["id"] for t in _store["fresh"] + _store["punjabi"] + _store["haryanvi"]]


def persist_inbox() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    with _lock:
        payload = {
            "fresh": _store["fresh"][:120],
            "punjabi": _store["punjabi"][:500],
            "haryanvi": _store["haryanvi"][:500],
            "pulse": _store["pulse"][:40],
            "shelves": _store.get("shelves") or [],
            "scannedAt": _store["scannedAt"],
            "seen": _store["seen"][-4000:],
        }
    INBOX_PATH.write_text(json.dumps(payload, ensure_ascii=False))


def ingest(tag: str, items: list[dict[str, Any]]) -> int:
    mapped = unique_tracks(items, 80)
    for track in mapped:
        track["mood"] = tag
    with _lock:
        seen = set(_store["seen"])
        brand_new = [t for t in mapped if t["id"] not in seen]
        for track in brand_new:
            seen.add(track["id"])
        _store["seen"] = list(seen)
        added = merge_into(_store["fresh"], brand_new, 120)
        if tag == "punjabi":
            merge_into(_store["punjabi"], mapped, 500)
        elif tag == "haryanvi":
            merge_into(_store["haryanvi"], mapped, 500)
        _store["added"] = added
        _store["scannedAt"] = now_iso()
    return added


def scan_fresh(client: Any) -> None:
    for query in FRESH_QUERIES:
        tag = "haryanvi" if "haryanvi" in query.lower() else "punjabi"
        try:
            ingest(tag, yt_search(query, filter="songs", limit=30))
        except Exception:
            continue
    try:
        home = yt_home()
        pooled: list[dict[str, Any]] = []
        for shelf in home:
            if isinstance(shelf, dict):
                pooled.extend(shelf.get("contents") or [])
        ingest("punjabi", pooled)
    except Exception:
        pass


def cycle_slice(seq: tuple[str, ...], start: int, count: int) -> list[str]:
    if not seq:
        return []
    return [seq[(start + i) % len(seq)] for i in range(min(count, len(seq)))]


def scan_artists(client: Any, round_idx: int) -> None:
    for name in cycle_slice(PUNJABI_ARTISTS, round_idx * 4, 4):
        try:
            ingest("punjabi", yt_search(f"{name} songs", filter="songs", limit=25))
        except Exception:
            continue
    for name in cycle_slice(HARYANVI_ARTISTS, round_idx * 4, 4):
        try:
            ingest("haryanvi", yt_search(f"{name} songs", filter="songs", limit=25))
        except Exception:
            continue


def refresh_shelves(client: Any) -> None:
    shelves = []
    for title, queries in BROWSE_SHELVES:
        try:
            tracks = fill_shelf(client, queries, 18)
        except Exception:
            tracks = []
        if tracks:
            shelves.append({"title": title, "tracks": tracks})
    pulse_pool: list[dict[str, Any]] = []
    for query in PULSE_QUERIES:
        try:
            pulse_pool.extend(yt_search(query, filter="songs", limit=20))
        except Exception:
            continue
        if len(unique_tracks(pulse_pool, 30)) >= 30:
            break
    with _lock:
        _store["shelves"] = shelves
        live_pulse = unique_tracks(pulse_pool, 30)
        _store["pulse"] = live_pulse or list(_store["fresh"][:30])


def scanner_loop() -> None:
    load_inbox()
    round_idx = 0
    while True:
        client = get_yt()
        if client is None:
            time.sleep(20)
            continue
        try:
            scan_fresh(client)
            scan_artists(client, round_idx)
            refresh_shelves(client)
            persist_inbox()
        except Exception:
            pass
        round_idx += 1
        time.sleep(90)


def start_scanner() -> None:
    global _scanner_on
    if _scanner_on:
        return
    _scanner_on = True
    load_inbox()
    threading.Thread(target=scanner_loop, daemon=True).start()


@app.get("/api/health")
def health() -> dict[str, Any]:
    client = get_yt()
    return {
        "ok": client is not None,
        "live": client is not None,
        "error": _yt_error,
        "scannedAt": _store.get("scannedAt"),
        "fresh": len(_store.get("fresh") or []),
        "punjabi": len(_store.get("punjabi") or []),
        "haryanvi": len(_store.get("haryanvi") or []),
    }


@app.get("/api/search")
def search(
    q: str = Query("", max_length=200),
    limit: int = Query(40, ge=1, le=50),
) -> dict[str, Any]:
    query = q.strip()
    if not query:
        return {"tracks": [], "source": "live"}
    client = get_yt()
    if client is None:
        return {"tracks": [], "source": "live", "error": _yt_error or "unavailable"}
    try:
        return {"tracks": search_songs(client, query, limit), "source": "live"}
    except Exception as exc:
        return {"tracks": [], "source": "live", "error": str(exc)}


@app.get("/api/pulse")
def pulse(limit: int = Query(30, ge=1, le=48)) -> dict[str, Any]:
    with _lock:
        cached = list(_store["pulse"][:limit])
        scanned = _store["scannedAt"]
    if cached:
        return {"tracks": cached, "source": "live", "scannedAt": scanned}
    return {"tracks": [], "source": "live", "warming": True, "scannedAt": scanned}


@app.get("/api/browse")
def browse(limit: int = Query(20, ge=4, le=40)) -> dict[str, Any]:
    with _lock:
        cached = list(_store["shelves"])
        scanned = _store["scannedAt"]
    if cached:
        return {
            "shelves": [{"title": s["title"], "tracks": s["tracks"][:limit]} for s in cached],
            "source": "live",
            "scannedAt": scanned,
        }
    return {"shelves": [], "source": "live", "warming": True, "scannedAt": scanned}


@app.get("/api/fresh")
def fresh(limit: int = Query(40, ge=1, le=80)) -> dict[str, Any]:
    with _lock:
        tracks = list(_store["fresh"][:limit])
        scanned = _store["scannedAt"]
        added = _store.get("added") or 0
    return {"tracks": tracks, "source": "live", "scannedAt": scanned, "added": added}


@app.get("/api/industry")
def industry(
    tag: str = Query("punjabi"),
    limit: int = Query(80, ge=8, le=200),
) -> dict[str, Any]:
    key = "haryanvi" if tag.lower().startswith("hary") else "punjabi"
    with _lock:
        tracks = list(_store[key][:limit])
        scanned = _store["scannedAt"]
    if tracks:
        return {"tracks": tracks, "source": "live", "tag": key, "scannedAt": scanned}
    return {"tracks": [], "source": "live", "tag": key, "warming": True, "scannedAt": scanned}


@app.get("/api/radio")
def radio(
    q: str = Query("", max_length=200),
    videoId: str = Query("", max_length=32),
    limit: int = Query(16, ge=1, le=30),
) -> dict[str, Any]:
    client = get_yt()
    if client is None:
        return {"tracks": [], "source": "live", "error": _yt_error or "unavailable"}
    pooled: list[dict[str, Any]] = []
    try:
        if videoId.strip():
            watch = yt_watch(videoId.strip(), min(limit + 6, 34))
            pooled.extend(watch.get("tracks") or [])
        query = q.strip()
        if query:
            pooled.extend(yt_search(query, filter="songs"))
        return {"tracks": unique_tracks(pooled, limit), "source": "live"}
    except Exception as exc:
        return {"tracks": [], "source": "live", "error": str(exc)}


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("server:app", host="127.0.0.1", port=8765, reload=False)
else:
    start_scanner()

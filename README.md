# Flowwave

Independent player for Punjabi, Haryanvi, and Hindi official audio. Unofficial — not affiliated with Google or any commercial streaming service.

Playback uses the **official IFrame Player API**. Flowwave never scrapes or hosts audio files. An onboard catalog of Punjabi, Haryanvi, and Hindi hits (including 2019) works with no keys. Optional live search talks to a small FastAPI process on your machine (`ytmusicapi`).

## Product

- Desktop: sidebar + stage + bottom player (visible official player stage).
- Phone (`< 960px`): tab bar + mini-player; tap now-playing to expand.
- Views: Home, Search, Library (likes + recents), Queue.
- Likes and recents persist in `localStorage`.
- Live hits: when the backend is healthy, Home imports Punjabi / Haryanvi / Hindi shelves and Search hits `GET http://127.0.0.1:8765/api/search?q=`.

## Run

Frontend (required):

```bash
python3 -m http.server 8780 --bind 127.0.0.1
```

Open `http://127.0.0.1:8780`.

Live catalog (optional):

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python server.py
```

Health check: `http://127.0.0.1:8765/api/health`. Leave Live hits on in the app to auto-import listings over the network.

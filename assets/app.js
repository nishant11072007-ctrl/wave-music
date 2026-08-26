(() => {
  const API = "http://127.0.0.1:8765/api";
  const KEYS = {
    likes: "flowwave.likes",
    recents: "flowwave.recents",
    live: "flowwave.live",
    volume: "flowwave.volume",
    session: "flowwave.session",
    fresh: "flowwave.fresh",
  };
  const LEGACY = {
    likes: "harmonix.likes",
    recents: "harmonix.recents",
    live: "harmonix.live",
    volume: "harmonix.volume",
    session: "harmonix.session",
  };
  const TITLES = { home: "Home", search: "Search", library: "Library", queue: "Queue" };
  const GENRES = [
    ["Punjabi", "punjabi songs"],
    ["Haryanvi", "haryanvi songs"],
    ["Hindi", "bollywood songs"],
    ["Punjabi 2019", "punjabi 2019 songs"],
    ["Haryanvi 2019", "haryanvi 2019 songs"],
    ["Hindi 2019", "hindi 2019 songs"],
  ];

  const catalog = Array.isArray(window.FLOWWAVE_CATALOG)
    ? window.FLOWWAVE_CATALOG
    : Array.isArray(window.HARMONIX_CATALOG)
      ? window.HARMONIX_CATALOG
      : [];

  const state = {
    view: "home",
    query: "",
    livePreferred: true,
    liveAvailable: false,
    searchResults: null,
    searchNotice: "",
    pulse: [],
    queue: [],
    index: -1,
    likes: asTrackList(loadMigrated(KEYS.likes, LEGACY.likes, [])),
    recents: asTrackList(loadMigrated(KEYS.recents, LEGACY.recents, [])),
    playing: false,
    shuffle: false,
    repeat: "off",
    volume: clamp(Number((localStorage.getItem(KEYS.volume) ?? localStorage.getItem(LEGACY.volume)) || 80), 0, 100),
    currentTime: 0,
    duration: 0,
    seeking: false,
    sheetOpen: false,
    player: null,
    playerReady: false,
    playerCreating: false,
    pendingVideoId: "",
    wantPlay: false,
    skipTries: 0,
    shelves: [],
    loadingLive: false,
    buffering: false,
    activeId: "",
    endTimer: null,
    clockAt: 0,
    fresh: asTrackList(loadMigrated(KEYS.fresh, "", [])),
    punjabiLive: [],
    haryanviLive: [],
    scannedAt: "",
  };

  const $ = (id) => document.getElementById(id);
  const views = {
    home: $("view-home"),
    search: $("view-search"),
    library: $("view-library"),
    queue: $("view-queue"),
  };

  function asTrackList(value) {
    return Array.isArray(value) ? value.map(mapTrack).filter(Boolean) : [];
  }

  function uniqueList(...lists) {
    const seen = new Set();
    const out = [];
    lists.flat().forEach((item) => {
      const track = mapTrack(item);
      if (!track || seen.has(track.id)) return;
      seen.add(track.id);
      out.push(track);
    });
    return out;
  }

  function greeting() {
    const hour = new Date().getHours();
    if (hour < 5) return "Still up?";
    if (hour < 12) return "Good morning";
    if (hour < 17) return "Good afternoon";
    if (hour < 22) return "Good evening";
    return "Good night";
  }

  function loadJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function loadMigrated(key, legacy, fallback) {
    if (localStorage.getItem(key)) return loadJson(key, fallback);
    if (legacy && localStorage.getItem(legacy)) {
      const value = loadJson(legacy, fallback);
      saveJson(key, value);
      return value;
    }
    return fallback;
  }

  function saveJson(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  }

  function clamp(n, min, max) {
    return Math.min(max, Math.max(min, n));
  }

  function thumb(id) {
    return `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
  }

  function fmt(seconds) {
    const n = Math.max(0, Math.floor(Number(seconds) || 0));
    const m = Math.floor(n / 60);
    const s = String(n % 60).padStart(2, "0");
    return `${m}:${s}`;
  }

  function current() {
    return state.queue[state.index] || null;
  }

  function isLiked(id) {
    return state.likes.some((t) => t.id === id);
  }

  function toast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => {
      el.hidden = true;
    }, 2400);
  }

  function liveOn() {
    return state.livePreferred && state.liveAvailable;
  }

  function timeoutSignal(ms) {
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
      return AbortSignal.timeout(ms);
    }
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  }

  async function probeLive() {
    try {
      const res = await fetch(`${API}/health`, { signal: timeoutSignal(1800) });
      if (!res.ok) return false;
      const data = await res.json();
      return Boolean(data.ok || data.live);
    } catch {
      return false;
    }
  }

  function mapTrack(item) {
    if (!item || !item.id || !item.title) return null;
    return {
      id: String(item.id),
      title: String(item.title),
      artist: String(item.artist || "Unknown"),
      album: item.album ? String(item.album) : "",
      duration: item.duration ? String(item.duration) : "",
      mood: item.mood || "",
      kind: item.kind === "audio" || item.kind === "video" ? item.kind : "",
    };
  }

  function libraryAll() {
    const seen = new Set();
    const out = [];
    const bags = [
      state.fresh,
      state.punjabiLive,
      state.haryanviLive,
      state.pulse,
      ...state.shelves.map((s) => s.tracks),
      catalog,
    ];
    bags.flat().forEach((track) => {
      const mapped = mapTrack(track);
      if (!mapped || seen.has(mapped.id)) return;
      seen.add(mapped.id);
      out.push(mapped);
    });
    return out;
  }

  function searchLocal(q) {
    const n = q.trim().toLowerCase();
    const pool = libraryAll();
    if (!n) return pool.slice(0, 80);
    return pool.filter((t) =>
      [t.title, t.artist, t.album].join(" ").toLowerCase().includes(n)
    );
  }

  async function searchLive(q) {
    const res = await fetch(`${API}/search?q=${encodeURIComponent(q)}&limit=40`, {
      signal: timeoutSignal(10000),
    });
    const data = await res.json();
    if (data.error && !(data.tracks && data.tracks.length)) {
      throw new Error(data.error);
    }
    return (data.tracks || []).map(mapTrack).filter(Boolean);
  }

  async function fetchPulse() {
    const res = await fetch(`${API}/pulse?limit=30`, { signal: timeoutSignal(12000) });
    const data = await res.json();
    return (data.tracks || []).map(mapTrack).filter(Boolean);
  }

  async function fetchBrowse() {
    const res = await fetch(`${API}/browse?limit=18`, { signal: timeoutSignal(20000) });
    const data = await res.json();
    return (data.shelves || [])
      .map((shelf) => ({
        title: String(shelf.title || "Mix"),
        tracks: (shelf.tracks || []).map(mapTrack).filter(Boolean),
      }))
      .filter((shelf) => shelf.tracks.length);
  }

  async function fetchRadio(track) {
    const params = new URLSearchParams({ limit: "16" });
    if (track && track.id) params.set("videoId", track.id);
    const seed = track ? `${track.artist || ""} ${track.title || ""}`.trim() : "";
    if (seed) params.set("q", seed);
    const res = await fetch(`${API}/radio?${params}`, {
      signal: timeoutSignal(10000),
    });
    const data = await res.json();
    return (data.tracks || []).map(mapTrack).filter(Boolean);
  }

  async function fetchFresh() {
    const res = await fetch(`${API}/fresh?limit=40`, { signal: timeoutSignal(8000) });
    const data = await res.json();
    if (data.scannedAt) state.scannedAt = data.scannedAt;
    return (data.tracks || []).map(mapTrack).filter(Boolean);
  }

  async function fetchIndustry(tag) {
    const res = await fetch(`${API}/industry?tag=${encodeURIComponent(tag)}&limit=200`, {
      signal: timeoutSignal(12000),
    });
    const data = await res.json();
    return (data.tracks || []).map(mapTrack).filter(Boolean);
  }

  function playerCallable() {
    return Boolean(
      state.playerReady && state.player && typeof state.player.loadVideoById === "function"
    );
  }

  function rememberRecent(track) {
    state.recents = [track, ...state.recents.filter((t) => t.id !== track.id)].slice(0, 40);
    saveJson(KEYS.recents, state.recents);
  }

  function toggleLike(track) {
    if (!track) return;
    if (isLiked(track.id)) {
      state.likes = state.likes.filter((t) => t.id !== track.id);
    } else {
      state.likes = [track, ...state.likes];
    }
    saveJson(KEYS.likes, state.likes);
    syncChrome();
    if (state.view === "library") renderLibrary();
  }

  function playList(list, startId) {
    const tracks = (list || []).map(mapTrack).filter(Boolean);
    if (!tracks.length) return;
    const idx = Math.max(0, tracks.findIndex((t) => t.id === startId));
    const start = tracks[idx === -1 ? 0 : idx];
    const same = current()?.id === start.id && state.activeId === start.id;
    state.queue = tracks;
    state.index = idx === -1 ? 0 : idx;
    persistSession();
    if (same) {
      if (!state.playing) playPause();
      else {
        syncChrome();
        if (state.view === "queue") renderQueue();
      }
      return;
    }
    loadCurrent(true);
    if (state.view === "queue") renderQueue();
  }

  function queueAdd(track, playIfIdle) {
    const mapped = mapTrack(track);
    if (!mapped) return;
    if (!state.queue.some((t) => t.id === mapped.id)) state.queue.push(mapped);
    if (playIfIdle && state.index < 0) {
      state.index = state.queue.findIndex((t) => t.id === mapped.id);
      loadCurrent(true);
    }
    persistSession();
    if (state.view === "queue") renderQueue();
    toast(`Queued · ${mapped.title}`);
  }

  function queueNext(track) {
    const mapped = mapTrack(track);
    if (!mapped) return;
    state.queue = state.queue.filter((t) => t.id !== mapped.id);
    const at = state.index < 0 ? 0 : state.index + 1;
    state.queue.splice(Math.min(at, state.queue.length), 0, mapped);
    persistSession();
    if (state.view === "queue") renderQueue();
    toast(`Play next · ${mapped.title}`);
  }

  function persistSession() {
    saveJson(KEYS.session, {
      queue: state.queue,
      index: state.index,
      shuffle: state.shuffle,
      repeat: state.repeat,
    });
  }

  function loadedVideoId() {
    try {
      return state.player && state.player.getVideoData ? state.player.getVideoData().video_id : "";
    } catch {
      return "";
    }
  }

  function handleEnded() {
    if (handleEnded._at && Date.now() - handleEnded._at < 1000) return;
    handleEnded._at = Date.now();
    nextTrack();
  }

  function parseDuration(value) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    const text = String(value || "");
    const parts = text.split(":").map((p) => Number(p));
    if (parts.length === 2 && parts.every((n) => Number.isFinite(n))) return parts[0] * 60 + parts[1];
    if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return 0;
  }

  function embedSrc(id, autoplay) {
    const params = new URLSearchParams({
      autoplay: autoplay ? "1" : "0",
      playsinline: "1",
      rel: "0",
      modestbranding: "1",
      enablejsapi: "1",
      controls: "1",
      origin: location.origin,
      widget_referrer: location.origin,
    });
    return `https://www.youtube.com/embed/${encodeURIComponent(id)}?${params.toString()}`;
  }

  function ytFrame() {
    const host = $("yt-host");
    if (host && host.tagName === "IFRAME") return host;
    const sheet = $("sheet-yt");
    const stage = $("yt-stage");
    return (sheet && sheet.querySelector("iframe")) || (stage && stage.querySelector("iframe"));
  }

  function playerStage() {
    return state.sheetOpen && $("sheet-yt") ? $("sheet-yt") : $("yt-stage");
  }

  function placePlayer() {
    const dest = playerStage();
    const host = $("yt-host") || ytFrame();
    if (dest && host && host.parentElement !== dest) dest.appendChild(host);
    const sheet = $("sheet");
    if (sheet) sheet.classList.toggle("has-video", Boolean(state.sheetOpen && ytFrame()));
  }

  function ytCommand(func, args) {
    const frame = ytFrame();
    if (!frame || !frame.contentWindow) return false;
    frame.contentWindow.postMessage(
      JSON.stringify({ event: "command", func, args: args || [], id: 1 }),
      "*"
    );
    return true;
  }

  function listenToEmbed(iframe) {
    const send = () => {
      try {
        iframe.contentWindow.postMessage('{"event":"listening","id":1}', "*");
        ytCommand("addEventListener", ["onReady"]);
        ytCommand("addEventListener", ["onStateChange"]);
        ytCommand("addEventListener", ["onError"]);
        if (state.wantPlay) {
          ytCommand("unMute");
          ytCommand("setVolume", [state.volume]);
          ytCommand("playVideo");
        }
      } catch {
        /* cross-origin until load */
      }
    };
    iframe.addEventListener("load", send);
    setTimeout(send, 400);
    setTimeout(send, 1200);
  }

  function injectIframe(id, autoplay) {
    const stage = playerStage();
    if (!stage) return null;
    const other = stage.id === "sheet-yt" ? $("yt-stage") : $("sheet-yt");
    if (other) other.replaceChildren();
    const iframe = document.createElement("iframe");
    iframe.id = "yt-host";
    iframe.src = embedSrc(id, autoplay);
    iframe.setAttribute(
      "allow",
      "autoplay; encrypted-media; picture-in-picture; fullscreen; clipboard-write"
    );
    iframe.setAttribute("allowfullscreen", "true");
    iframe.setAttribute("title", "Official player");
    iframe.referrerPolicy = "strict-origin-when-cross-origin";
    stage.replaceChildren(iframe);
    listenToEmbed(iframe);
    placePlayer();
    return iframe;
  }

  function markActive(id, autoplay) {
    state.activeId = id;
    state.pendingVideoId = id;
    state.wantPlay = Boolean(autoplay);
    state.playing = Boolean(autoplay);
    state.buffering = Boolean(autoplay);
    state.currentTime = 0;
    state.duration = parseDuration(current() && current().duration);
    state.clockAt = autoplay ? Date.now() : 0;
    state.player = null;
    state.playerReady = false;
    state.playerCreating = false;
  }

  function mountViaApi(id, autoplay) {
    const stage = playerStage();
    if (!stage) return false;
    const other = stage.id === "sheet-yt" ? $("yt-stage") : $("sheet-yt");
    if (other) other.replaceChildren();
    stage.innerHTML = '<div id="yt-host"></div>';
    state.playerCreating = true;
    try {
      state.player = new window.YT.Player("yt-host", {
        width: "148",
        height: "84",
        videoId: id,
        playerVars: {
          autoplay: autoplay ? 1 : 0,
          controls: 1,
          rel: 0,
          modestbranding: 1,
          playsinline: 1,
          enablejsapi: 1,
          origin: location.origin,
        },
        events: {
          onReady: onPlayerReady,
          onStateChange: onPlayerState,
          onError: onPlayerError,
        },
      });
      placePlayer();
      return true;
    } catch {
      state.player = null;
      state.playerCreating = false;
      return false;
    }
  }

  function attachApiToHost() {
    const host = ytFrame();
    if (!host || !window.YT || !window.YT.Player) return;
    if (state.playerCreating) return;
    if (state.player && typeof state.player.playVideo === "function") return;
    state.playerCreating = true;
    try {
      state.player = new window.YT.Player(host, {
        events: {
          onReady: onPlayerReady,
          onStateChange: onPlayerState,
          onError: onPlayerError,
        },
      });
    } catch {
      state.player = null;
      state.playerCreating = false;
    }
  }

  function mountEmbed(id, autoplay) {
    markActive(id, autoplay);
    if (window.YT && window.YT.Player) {
      if (!mountViaApi(id, autoplay)) injectIframe(id, autoplay);
    } else {
      injectIframe(id, autoplay);
      bootPlayerApi();
    }
    armEndTimer();
    syncChrome();
  }

  function armEndTimer() {
    clearTimeout(state.endTimer);
    if (!state.playing) return;
    const dur = state.duration || parseDuration(current() && current().duration);
    if (!dur) return;
    const left = Math.max(1200, (dur - (state.currentTime || 0)) * 1000 + 400);
    state.endTimer = setTimeout(() => {
      if (state.playing) handleEnded();
    }, left);
  }

  function loadCurrent(autoplay) {
    const track = current();
    if (!track) {
      syncChrome();
      return;
    }
    rememberRecent(track);
    state.wantPlay = autoplay;
    persistSession();
    if (state.activeId === track.id && (ytFrame() || playerCallable())) {
      state.wantPlay = autoplay;
      if (autoplay) {
        ytCommand("playVideo");
        ytCommand("unMute");
        if (playerCallable()) {
          try {
            state.player.unMute();
            state.player.playVideo();
          } catch {
            /* already loaded */
          }
        }
        state.playing = true;
        armEndTimer();
      }
      syncChrome();
      if (state.view === "queue") renderQueue();
      extendQueue();
      return;
    }
    mountEmbed(track.id, autoplay);
    if (state.view === "queue") renderQueue();
    if (state.view === "library") renderLibrary();
    extendQueue();
  }

  function playPause() {
    if (!current()) {
      const list = state.pulse.length
        ? state.pulse
        : state.fresh.length
          ? state.fresh
          : catalog;
      if (list[0]) playList(list, list[0].id);
      return;
    }
    const frame = ytFrame();
    const same = state.activeId === current().id && (Boolean(frame) || playerCallable());
    if (state.playing && same) {
      ytCommand("pauseVideo");
      if (playerCallable()) {
        try {
          state.player.pauseVideo();
        } catch {
          /* ignore */
        }
      }
      state.playing = false;
      state.clockAt = 0;
      clearTimeout(state.endTimer);
      syncChrome();
      return;
    }
    if (same) {
      ytCommand("playVideo");
      ytCommand("unMute");
      if (playerCallable()) {
        try {
          state.player.unMute();
          state.player.playVideo();
        } catch {
          /* ignore */
        }
      }
      state.playing = true;
      state.wantPlay = true;
      state.clockAt = Date.now() - state.currentTime * 1000;
      armEndTimer();
      syncChrome();
      return;
    }
    loadCurrent(true);
  }

  async function nextTrack() {
    if (!state.queue.length) return;
    if (state.repeat === "one") {
      loadCurrent(true);
      return;
    }
    if (state.index + 1 < state.queue.length) {
      state.index += 1;
      loadCurrent(true);
      return;
    }
    if (state.repeat === "all" && state.queue.length) {
      state.index = 0;
      loadCurrent(true);
      return;
    }
    await extendQueue();
    if (state.index + 1 < state.queue.length) {
      state.index += 1;
      loadCurrent(true);
    }
  }

  function seekToStart() {
    state.currentTime = 0;
    state.clockAt = state.playing ? Date.now() : 0;
    if (playerCallable()) {
      try {
        state.player.seekTo(0, true);
      } catch {
        ytCommand("seekTo", [0, true]);
      }
    } else ytCommand("seekTo", [0, true]);
    syncChrome();
  }

  function prevTrack() {
    let elapsed = state.currentTime || 0;
    if (playerCallable()) {
      try {
        elapsed = state.player.getCurrentTime() || elapsed;
      } catch {
        /* use clock */
      }
    }
    if (elapsed > 3) {
      seekToStart();
      return;
    }
    if (state.index > 0) {
      state.index -= 1;
      loadCurrent(true);
    } else {
      seekToStart();
    }
  }

  function setView(name) {
    state.view = name;
    Object.entries(views).forEach(([key, el]) => {
      const on = key === name;
      el.hidden = !on;
      el.classList.toggle("is-active", on);
    });
    document.querySelectorAll("[data-nav]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.nav === name);
    });
    $("view-title").textContent = TITLES[name];
    if (name === "home") renderHome();
    if (name === "library") renderLibrary();
    if (name === "queue") renderQueue();
    if (name === "search") $("search-input").focus();
  }

  function cardButton(track, list) {
    const btn = document.createElement("button");
    btn.className = "card" + (current()?.id === track.id ? " is-current" : "");
    btn.type = "button";
    btn.dataset.trackId = track.id;
    btn.innerHTML = `<img src="${thumb(track.id)}" alt=""><b>${escapeHtml(track.title)}</b><small>${escapeHtml(track.artist)}${track.kind === "audio" ? ' <span class="badge-audio">Official audio</span>' : ""}</small>`;
    btn.addEventListener("click", () => playList(list, track.id));
    return btn;
  }

  function trackRow(track, list, extra) {
    const row = document.createElement("div");
    row.className = "track" + (current()?.id === track.id ? " is-current" : "");
    row.dataset.trackId = track.id;
    row.innerHTML = `
      <img src="${thumb(track.id)}" alt="">
      <div class="meta"><b>${escapeHtml(track.title)}</b><small>${escapeHtml(track.artist)}${track.album ? " · " + escapeHtml(track.album) : ""}${track.kind === "audio" ? ' · Official audio' : ""}</small></div>
      <span class="dur">${escapeHtml(track.duration || "")}</span>
      <span class="row-actions"></span>
    `;
    row.addEventListener("click", (e) => {
      if (e.target.closest("button")) return;
      playList(list, track.id);
    });
    const actions = row.querySelector(".row-actions");
    const next = iconButton("Play next", "M8 5v14l11-7zM4 5v14", () => queueNext(track));
    const add = iconButton("Add to queue", "M12 5v14M5 12h14", () => queueAdd(track, true));
    const like = iconButton("Like", "M12 20s-7-4.4-9-9.2C1.8 7.6 3.6 5 6.5 5 8.4 5 10 6.2 12 8.2 14 6.2 15.6 5 17.5 5 20.4 5 22.2 7.6 21 10.8 19 15.6 12 20 12 20z", () => toggleLike(track));
    if (isLiked(track.id)) like.classList.add("is-on");
    actions.append(next, add, like);
    if (extra) actions.prepend(extra);
    return row;
  }

  function iconButton(label, path, onClick) {
    const btn = document.createElement("button");
    btn.className = "icon-btn";
    btn.type = "button";
    btn.setAttribute("aria-label", label);
    btn.innerHTML = `<svg viewBox="0 0 24 24"><path d="${path}"/></svg>`;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      onClick();
    });
    return btn;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function section(title, actionLabel, onAction) {
    const wrap = document.createElement("div");
    wrap.innerHTML = `<div class="row-head"><h3>${escapeHtml(title)}</h3></div>`;
    if (actionLabel && onAction) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = actionLabel;
      btn.addEventListener("click", onAction);
      wrap.querySelector(".row-head").append(btn);
    }
    return wrap;
  }

  function shufflePlay(list) {
    const tracks = (list || []).map(mapTrack).filter(Boolean);
    if (!tracks.length) return;
    for (let i = tracks.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = tracks[i];
      tracks[i] = tracks[j];
      tracks[j] = tmp;
    }
    state.shuffle = true;
    playList(tracks, tracks[0].id);
  }

  function catalogMood(...moods) {
    return catalog.filter((t) => moods.includes(t.mood));
  }

  function ingestNew(tracks) {
    const known = new Set([
      ...state.fresh.map((t) => t.id),
      ...catalog.map((t) => t.id),
    ]);
    let added = 0;
    (tracks || []).forEach((item) => {
      const mapped = mapTrack(item);
      if (!mapped || known.has(mapped.id)) return;
      known.add(mapped.id);
      mapped.kind = mapped.kind || "audio";
      state.fresh.unshift(mapped);
      added += 1;
    });
    if (added) {
      state.fresh = state.fresh.slice(0, 120);
      saveJson(KEYS.fresh, state.fresh);
    }
    return added;
  }

  function appendRail(root, title, list) {
    if (!list.length) return;
    const block = section(title, "Play all", () => playList(list, list[0].id));
    const cards = document.createElement("div");
    cards.className = "rail";
    list.slice(0, 28).forEach((t) => cards.append(cardButton(t, list)));
    root.append(block, cards);
  }

  function renderHome() {
    const root = views.home;
    const scroll = root.parentElement ? root.parentElement.scrollTop : 0;
    root.replaceChildren();

    const punjabi = uniqueList(state.punjabiLive, catalogMood("punjabi19", "punjabi"));
    const haryanvi = uniqueList(state.haryanviLive, catalogMood("haryanvi19", "haryanvi"));
    const hindi = uniqueList(catalogMood("hindi19", "hindi"));
    const fresh = uniqueList(state.fresh, state.pulse).slice(0, 28);

    const welcome = document.createElement("div");
    welcome.className = "welcome";
    welcome.innerHTML = `<div class="kicker">Flowwave</div><h2>${escapeHtml(greeting())}</h2><p>Tap a song. We’ll keep the next ones coming.</p>`;
    root.append(welcome);

    const lanes = document.createElement("div");
    lanes.className = "lanes";
    [
      ["Punjabi", punjabi, "lane-punjabi"],
      ["Haryanvi", haryanvi, "lane-haryanvi"],
      ["Hindi", hindi, "lane-hindi"],
    ].forEach(([label, list, cls]) => {
      if (!list.length) return;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `lane ${cls}`;
      btn.innerHTML = `<b>${escapeHtml(label)}</b><small>Play · ${list.length} songs</small>`;
      btn.addEventListener("click", () => playList(list, list[0].id));
      lanes.append(btn);
    });
    if (lanes.children.length) root.append(lanes);

    const chips = document.createElement("div");
    chips.className = "chips";
    [
      ["Punjabi", "punjabi songs"],
      ["Haryanvi", "haryanvi songs"],
      ["Hindi", "bollywood songs"],
    ].forEach(([label, query]) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chip-btn";
      btn.textContent = label;
      btn.addEventListener("click", () => jumpSearch(query));
      chips.append(btn);
    });
    root.append(chips);

    const spotlight = current() || state.recents[0] || fresh[0] || punjabi[0] || catalog[0];
    if (spotlight) {
      const list = current()
        ? state.queue
        : state.recents[0]
          ? state.recents
          : fresh.length
            ? fresh
            : punjabi.length
              ? punjabi
              : catalog;
      const hero = document.createElement("article");
      hero.className = "hero";
      const kicker = current()
        ? state.playing
          ? "Now playing"
          : "Pick up"
        : state.recents[0]
          ? "Continue"
          : "Start here";
      hero.innerHTML = `
        <img src="${thumb(spotlight.id)}" alt="">
        <div>
          <div class="kicker">${kicker}</div>
          <h2>${escapeHtml(spotlight.title)}</h2>
          <p>${escapeHtml(spotlight.artist)}${spotlight.album ? " · " + escapeHtml(spotlight.album) : ""}</p>
          <button class="btn-gold" type="button">${current()?.id === spotlight.id && state.playing ? "Pause" : "Play"}</button>
        </div>`;
      hero.querySelector("button").addEventListener("click", () => {
        if (current()?.id === spotlight.id) playPause();
        else playList(list, spotlight.id);
      });
      root.append(hero);
    }

    if (state.recents.length) appendRail(root, "Continue listening", state.recents);
    if (fresh.length) appendRail(root, "New for you", fresh);
    appendRail(root, "Punjabi", punjabi);
    appendRail(root, "Haryanvi", haryanvi);
    appendRail(root, "Hindi", hindi);
    if (state.likes.length) appendRail(root, "Liked songs", state.likes);

    if (root.parentElement) root.parentElement.scrollTop = scroll;
  }

  function renderSearch(tracks) {
    const root = $("search-results");
    root.replaceChildren();
    if (state.searchNotice) {
      const hint = document.createElement("p");
      hint.className = "hint";
      hint.textContent = state.searchNotice;
      root.append(hint);
    }
    if (!tracks) return;
    if (!tracks.length) {
      const empty = document.createElement("p");
      empty.className = "empty";
      empty.textContent = state.query ? "No matches. Try another title or artist." : "Search a song, artist, or album.";
      root.append(empty);
      return;
    }
    const stack = document.createElement("div");
    stack.className = "stack";
    tracks.forEach((t) => stack.append(trackRow(t, tracks)));
    root.append(stack);
  }

  function renderLibrary() {
    const root = views.library;
    root.replaceChildren();
    const grid = document.createElement("div");
    grid.className = "library-grid";
    const likes = document.createElement("div");
    likes.append(
      section("Liked songs", state.likes.length ? "Play all" : null, () => playList(state.likes, state.likes[0].id))
    );
    if (!state.likes.length) {
      const empty = document.createElement("p");
      empty.className = "empty";
      empty.textContent = "Tap the heart on any song. They stay on this phone.";
      likes.append(empty);
    } else {
      const stack = document.createElement("div");
      stack.className = "stack";
      state.likes.forEach((t) => stack.append(trackRow(t, state.likes)));
      likes.append(stack);
    }
    const recents = document.createElement("div");
    recents.append(
      section("Recently played", state.recents.length ? "Play all" : null, () => playList(state.recents, state.recents[0].id))
    );
    if (!state.recents.length) {
      const empty = document.createElement("p");
      empty.className = "empty";
      empty.textContent = "Play a song and it will land here.";
      recents.append(empty);
    } else {
      const stack = document.createElement("div");
      stack.className = "stack";
      state.recents.forEach((t) => stack.append(trackRow(t, state.recents)));
      recents.append(stack);
    }
    grid.append(likes, recents);
    root.append(grid);
  }

  function renderQueue() {
    const root = views.queue;
    root.replaceChildren();
    if (!state.queue.length) {
      const empty = document.createElement("p");
      empty.className = "empty";
      empty.textContent = "Nothing queued. Play a song and we’ll keep going.";
      root.append(empty);
      return;
    }
    const head = section("Up next", "Clear", () => {
      const keep = current();
      state.queue = keep ? [keep] : [];
      state.index = keep ? 0 : -1;
      persistSession();
      renderQueue();
    });
    const stack = document.createElement("div");
    stack.className = "stack";
    state.queue.forEach((t, i) => {
      const remove = iconButton("Remove", "M6 6l12 12M18 6 6 18", () => {
        const removingPlaying = i === state.index;
        state.queue.splice(i, 1);
        if (!state.queue.length) {
          state.index = -1;
          state.playing = false;
          state.wantPlay = false;
          state.activeId = "";
          resetPlayerHost();
        } else if (removingPlaying) {
          state.index = Math.min(i, state.queue.length - 1);
          loadCurrent(state.playing || state.wantPlay);
        } else if (i < state.index) {
          state.index -= 1;
        }
        persistSession();
        renderQueue();
        syncChrome();
      });
      stack.append(trackRow(t, state.queue, remove));
    });
    root.append(head, stack);
  }

  function syncChrome() {
    const track = current();
    const title = track ? track.title : "Tap a song to play";
    const artist = track ? track.artist : "Flowwave";
    const art = track ? thumb(track.id) : "assets/icon.svg";
    $("np-title").textContent = title;
    $("np-artist").textContent = artist;
    $("np-art").src = art;
    $("np-art").alt = track ? title : "";
    $("sheet-title").textContent = title;
    $("sheet-artist").textContent = artist;
    $("sheet-art").src = art;
    $("btn-like").classList.toggle("is-on", Boolean(track && isLiked(track.id)));
    $("btn-like").setAttribute("aria-pressed", Boolean(track && isLiked(track.id)));
    $("sheet-like").classList.toggle("is-on", Boolean(track && isLiked(track.id)));
    $("sheet-like").textContent = track && isLiked(track.id) ? "Saved to likes" : "Save to likes";
    $("icon-play").hidden = state.playing;
    $("icon-pause").hidden = !state.playing;
    $("btn-play").setAttribute("aria-label", state.playing ? "Pause" : "Play");
    document.querySelectorAll(".sheet-play-icon").forEach((el) => {
      el.hidden = state.playing;
    });
    document.querySelectorAll(".sheet-pause-icon").forEach((el) => {
      el.hidden = !state.playing;
    });
    $("btn-shuffle").setAttribute("aria-pressed", String(state.shuffle));
    $("btn-repeat").setAttribute("aria-pressed", String(state.repeat !== "off"));
    $("time-cur").textContent = fmt(state.currentTime);
    $("time-dur").textContent = fmt(state.duration);
    $("sheet-cur").textContent = fmt(state.currentTime);
    $("sheet-dur").textContent = fmt(state.duration);
    if (!state.seeking) {
      $("seek").max = Math.max(0, Math.floor(state.duration));
      $("seek").value = Math.floor(state.currentTime);
      $("sheet-seek").max = $("seek").max;
      $("sheet-seek").value = $("seek").value;
    }
    $("volume").value = String(state.volume);
    document.title = track ? `${track.title} · Flowwave` : "Flowwave";
    $("btn-play").classList.toggle("is-busy", state.buffering);
    $("sheet-play").classList.toggle("is-busy", state.buffering);
    document.querySelectorAll("[data-track-id]").forEach((el) => {
      el.classList.toggle("is-current", el.dataset.trackId === (track && track.id));
    });
    updateMediaSession();
    updateLiveStatus();
  }

  function updateLiveStatus() {
    const label = $("live-status");
    if (state.livePreferred && state.liveAvailable) label.textContent = "Ready";
    else if (state.livePreferred && !state.liveAvailable) label.textContent = "Offline · saved songs";
    else label.textContent = "Saved songs";
    $("live-toggle").checked = state.livePreferred;
    $("live-toggle-mobile").checked = state.livePreferred;
    $("search-hint").textContent = liveOn()
      ? "Search any song or artist. Playback continues while you browse."
      : "Search the songs on this device.";
  }

  async function runSearch(q) {
    const token = (runSearch._t = (runSearch._t || 0) + 1);
    state.query = q;
    $("search-input").value = q;
    if ($("top-search-input")) $("top-search-input").value = q;
    if (!q.trim()) {
      state.searchResults = [];
      state.searchNotice = "";
      renderSearch([]);
      return;
    }
    if (liveOn()) {
      const local = searchLocal(q);
      if (local.length) {
        state.searchResults = local;
        state.searchNotice = "";
        renderSearch(local);
      } else {
        state.searchNotice = "Searching the network…";
        renderSearch([]);
      }
      try {
        const tracks = await searchLive(q);
        if (token !== runSearch._t) return;
        if (tracks.length) {
          state.searchResults = tracks;
          state.searchNotice = "";
        } else {
          state.searchResults = local;
          state.searchNotice = local.length
            ? "No live match — songs on this device."
            : "Nothing matched. Try the artist name.";
        }
        renderSearch(state.searchResults);
        return;
      } catch {
        if (token !== runSearch._t) return;
        state.searchResults = local.length ? local : searchLocal(q);
        state.searchNotice = "Showing songs saved on this device.";
        renderSearch(state.searchResults);
        return;
      }
    }
    if (token !== runSearch._t) return;
    state.searchResults = searchLocal(q);
    state.searchNotice = "";
    renderSearch(state.searchResults);
  }

  function setLivePreferred(on) {
    state.livePreferred = on;
    localStorage.setItem(KEYS.live, on ? "1" : "0");
    updateLiveStatus();
    if (on) connectLive(true);
    else {
      state.pulse = [];
      if (state.view === "home") renderHome();
    }
  }

  async function connectLive(userIntent) {
    state.liveAvailable = await probeLive();
    updateLiveStatus();
    if (!state.livePreferred) return;
    if (!state.liveAvailable) return;
    try {
      const settled = await Promise.allSettled([
        fetchPulse(),
        fetchBrowse(),
        fetchFresh(),
        fetchIndustry("punjabi"),
        fetchIndustry("haryanvi"),
      ]);
      const value = (idx, fallback) =>
        settled[idx].status === "fulfilled" ? settled[idx].value : fallback;
      state.pulse = value(0, []);
      state.shelves = value(1, []);
      ingestNew(value(2, []));
      state.punjabiLive = value(3, []);
      state.haryanviLive = value(4, []);
      state.loadingLive = false;
      if (state.view === "home") renderHome();
    } catch {
      state.loadingLive = false;
    }
  }

  function extendQueue() {
    const track = current();
    if (!track) return Promise.resolve();
    if (state.queue.length - state.index > 4) return Promise.resolve();
    if (extendQueue._busy) return extendQueue._pending || Promise.resolve();
    extendQueue._busy = true;
    const known = new Set(state.queue.map((t) => t.id));
    const finish = (more) => {
      (more || []).forEach((item) => {
        const mapped = mapTrack(item);
        if (!mapped || known.has(mapped.id)) return;
        known.add(mapped.id);
        state.queue.push(mapped);
      });
      persistSession();
      if (state.view === "queue") renderQueue();
    };
    if (!liveOn()) {
      finish((catalog || []).filter((item) => item && !known.has(item.id)).slice(0, 16));
      extendQueue._busy = false;
      return Promise.resolve();
    }
    extendQueue._pending = fetchRadio(track)
      .then(finish)
      .catch(() => finish(catalog))
      .finally(() => {
        extendQueue._busy = false;
        extendQueue._pending = null;
      });
    return extendQueue._pending;
  }

  function jumpSearch(query) {
    setView("search");
    $("search-input").value = query;
    $("top-search-input").value = query;
    runSearch(query);
  }

  function fillGenreChips() {
    const root = $("genre-chips");
    if (!root || root.childElementCount) return;
    GENRES.forEach(([label, query]) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chip-btn";
      btn.textContent = label;
      btn.addEventListener("click", () => jumpSearch(query));
      root.append(btn);
    });
  }

  function shuffleUpcoming() {
    if (state.index < 0) return;
    const head = state.queue.slice(0, state.index + 1);
    const rest = state.queue.slice(state.index + 1);
    for (let i = rest.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = rest[i];
      rest[i] = rest[j];
      rest[j] = tmp;
    }
    state.queue = head.concat(rest);
    persistSession();
    if (state.view === "queue") renderQueue();
  }

  function updateMediaSession() {
    if (!navigator.mediaSession) return;
    const track = current();
    try {
      navigator.mediaSession.playbackState = state.playing ? "playing" : "paused";
      if (!track) return;
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist,
        album: track.album || "Flowwave",
        artwork: [{ src: thumb(track.id), sizes: "480x360", type: "image/jpeg" }],
      });
    } catch {
      /* unsupported */
    }
  }

  function bootPlayerApi() {
    if (window.YT && window.YT.Player) {
      attachApiToHost();
      return;
    }
    if (!document.querySelector("script[src*='iframe_api'], script[data-flowwave-yt]")) {
      const tag = document.createElement("script");
      tag.src = "https://www.youtube.com/iframe_api";
      tag.dataset.flowwaveYt = "1";
      tag.onerror = () => toast("Could not load the official player. Check the network.");
      document.head.appendChild(tag);
    }
    if (!bootPlayerApi._poll) {
      bootPlayerApi._poll = setInterval(() => {
        if (window.YT && window.YT.Player) {
          clearInterval(bootPlayerApi._poll);
          bootPlayerApi._poll = null;
          attachApiToHost();
        }
      }, 300);
    }
  }

  function openSheet() {
    if (window.matchMedia("(min-width: 960px)").matches) {
      setView("queue");
      return;
    }
    state.sheetOpen = true;
    $("sheet").hidden = false;
    placePlayer();
  }

  function closeSheet() {
    state.sheetOpen = false;
    $("sheet").hidden = true;
    placePlayer();
  }

  function resetPlayerHost() {
    state.player = null;
    state.playerReady = false;
    state.playerCreating = false;
    const stage = $("yt-stage");
    const sheet = $("sheet-yt");
    if (stage) stage.innerHTML = '<div id="yt-host"></div>';
    if (sheet) sheet.replaceChildren();
    const sheetRoot = $("sheet");
    if (sheetRoot) sheetRoot.classList.remove("has-video");
  }

  function onPlayerReady(event) {
    state.playerReady = true;
    state.playerCreating = false;
    state.player = event.target;
    try {
      event.target.setVolume(state.volume);
      if (typeof event.target.unMute === "function") event.target.unMute();
      let loaded = "";
      try {
        loaded = event.target.getVideoData().video_id;
      } catch {
        loaded = "";
      }
      const want = state.pendingVideoId || (current() && current().id);
      if (state.wantPlay) {
        if (want && loaded && want !== loaded) event.target.loadVideoById(want);
        else event.target.playVideo();
      } else if (want && loaded !== want) {
        event.target.cueVideoById(want);
      }
      state.pendingVideoId = "";
    } catch {
      /* ignore */
    }
    syncChrome();
  }

  function onPlayerState(event) {
    const YTRef = window.YT;
    if (!YTRef) return;
    state.playing = event.data === YTRef.PlayerState.PLAYING;
    state.buffering = event.data === YTRef.PlayerState.BUFFERING;
    if (state.playing) {
      state.skipTries = 0;
      state.clockAt = Date.now() - (state.currentTime || 0) * 1000;
    } else {
      state.clockAt = 0;
    }
    if (event.data === YTRef.PlayerState.ENDED) handleEnded();
    if (state.playing || event.data === YTRef.PlayerState.PAUSED) {
      try {
        const dur = state.player.getDuration();
        if (dur) state.duration = dur;
        state.currentTime = state.player.getCurrentTime() || 0;
      } catch {
        /* ignore */
      }
    }
    syncChrome();
  }

  function onPlayerError() {
    state.skipTries += 1;
    if (state.skipTries > 8) {
      toast("This mix cannot play in the official player. Try another search.");
      state.skipTries = 0;
      return;
    }
    toast("Couldn’t play that — next");
    nextTrack();
  }

  function createPlayer(videoId, autoplay) {
    if (!videoId && current()) videoId = current().id;
    if (!videoId) return;
    if (ytFrame() && state.activeId === videoId) {
      attachApiToHost();
      return;
    }
    mountEmbed(videoId, autoplay);
  }

  window.onYouTubeIframeAPIReady = () => {
    attachApiToHost();
  };

  function bind() {
    document.querySelectorAll("[data-nav]").forEach((btn) => {
      btn.addEventListener("click", () => setView(btn.dataset.nav));
    });
    $("live-toggle").addEventListener("change", (e) => setLivePreferred(e.target.checked));
    $("live-toggle-mobile").addEventListener("change", (e) => setLivePreferred(e.target.checked));
    $("top-search").addEventListener("submit", (e) => {
      e.preventDefault();
      jumpSearch($("top-search-input").value);
    });
    $("top-search-input").addEventListener("input", () => {
      clearTimeout(bind._top);
      bind._top = setTimeout(() => {
        const q = $("top-search-input").value;
        if (!q.trim()) return;
        jumpSearch(q);
      }, 320);
    });
    $("search-form").addEventListener("submit", (e) => {
      e.preventDefault();
      runSearch($("search-input").value);
    });
    $("search-input").addEventListener("input", () => {
      clearTimeout(bind._st);
      bind._st = setTimeout(() => runSearch($("search-input").value), 280);
    });
    $("btn-play").addEventListener("click", playPause);
    $("sheet-play").addEventListener("click", playPause);
    $("btn-next").addEventListener("click", nextTrack);
    $("sheet-next").addEventListener("click", nextTrack);
    $("btn-prev").addEventListener("click", prevTrack);
    $("sheet-prev").addEventListener("click", prevTrack);
    $("btn-like").addEventListener("click", () => toggleLike(current()));
    $("sheet-like").addEventListener("click", () => toggleLike(current()));
    $("btn-shuffle").addEventListener("click", () => {
      state.shuffle = !state.shuffle;
      if (state.shuffle) shuffleUpcoming();
      persistSession();
      syncChrome();
    });
    $("btn-repeat").addEventListener("click", () => {
      state.repeat = state.repeat === "off" ? "all" : state.repeat === "all" ? "one" : "off";
      persistSession();
      syncChrome();
    });
    $("np-open").addEventListener("click", openSheet);
    $("sheet-close").addEventListener("click", closeSheet);
    $("sheet").addEventListener("click", (e) => {
      if (e.target.id === "sheet") closeSheet();
    });
    const onSeekInput = (el) => {
      const applySeek = () => {
        const value = Number(el.value);
        if (playerCallable()) {
          try {
            state.player.seekTo(value, true);
          } catch {
            ytCommand("seekTo", [value, true]);
          }
        } else ytCommand("seekTo", [value, true]);
        state.currentTime = value;
        state.clockAt = state.playing ? Date.now() - value * 1000 : 0;
        state.seeking = false;
        syncChrome();
      };
      el.addEventListener("pointerdown", () => {
        state.seeking = true;
      });
      el.addEventListener("pointerup", () => {
        if (state.seeking) applySeek();
      });
      el.addEventListener("pointercancel", () => {
        state.seeking = false;
      });
      el.addEventListener("input", () => {
        state.seeking = true;
        state.currentTime = Number(el.value);
        $("time-cur").textContent = fmt(state.currentTime);
        $("sheet-cur").textContent = fmt(state.currentTime);
      });
      el.addEventListener("change", applySeek);
    };
    onSeekInput($("seek"));
    onSeekInput($("sheet-seek"));
    $("volume").addEventListener("input", (e) => {
      state.volume = Number(e.target.value);
      localStorage.setItem(KEYS.volume, String(state.volume));
      if (playerCallable()) {
        try {
          state.player.setVolume(state.volume);
        } catch {
          /* ignore */
        }
      }
      ytCommand("setVolume", [state.volume]);
    });
    document.addEventListener("keydown", (e) => {
      if (e.target.matches("input, textarea")) return;
      if (e.code === "Space") {
        e.preventDefault();
        playPause();
      } else if (e.code === "ArrowRight") nextTrack();
      else if (e.code === "ArrowLeft") prevTrack();
    });
    window.addEventListener("message", (event) => {
      if (!event.origin || event.origin.indexOf("youtube.com") === -1) return;
      let data = event.data;
      if (typeof data === "string") {
        try {
          data = JSON.parse(data);
        } catch {
          return;
        }
      }
      if (!data || typeof data !== "object") return;
      if (data.event === "onReady") {
        ytCommand("unMute");
        ytCommand("setVolume", [state.volume]);
        if (state.wantPlay) ytCommand("playVideo");
      }
      if (data.event === "infoDelivery" && data.info) {
        if (typeof data.info.duration === "number" && data.info.duration > 0) state.duration = data.info.duration;
        if (typeof data.info.currentTime === "number") state.currentTime = data.info.currentTime;
        syncChrome();
      }
      if (data.event === "onStateChange") {
        const code = typeof data.info === "number" ? data.info : data.info && data.info.playerState;
        if (code === 1) {
          state.playing = true;
          state.buffering = false;
          state.skipTries = 0;
          state.clockAt = Date.now() - state.currentTime * 1000;
          armEndTimer();
        } else if (code === 2) {
          state.playing = false;
          state.clockAt = 0;
          clearTimeout(state.endTimer);
        } else if (code === 0) {
          handleEnded();
        } else if (code === 3) {
          state.buffering = true;
        }
        syncChrome();
      }
    });
    if (navigator.mediaSession) {
      try {
        navigator.mediaSession.setActionHandler("play", () => playPause());
        navigator.mediaSession.setActionHandler("pause", () => playPause());
        navigator.mediaSession.setActionHandler("previoustrack", () => prevTrack());
        navigator.mediaSession.setActionHandler("nexttrack", () => nextTrack());
      } catch {
        /* ignore */
      }
    }
  }

  function tick() {
    if (state.seeking) return;
    if (playerCallable()) {
      try {
        const dur = state.player.getDuration() || 0;
        if (dur) state.duration = dur;
        if (state.playing) state.currentTime = state.player.getCurrentTime() || 0;
        syncChrome();
      } catch {
        /* player not ready */
      }
      return;
    }
    if (!state.playing) return;
    ytCommand("getCurrentTime");
    ytCommand("getDuration");
    if (state.clockAt) {
      state.currentTime = Math.max(0, (Date.now() - state.clockAt) / 1000);
      if (state.duration && state.currentTime >= state.duration + 1.5) handleEnded();
      else syncChrome();
    }
  }

  function restoreSession() {
    const session = loadMigrated(KEYS.session, LEGACY.session, null);
    if (!session || !Array.isArray(session.queue) || !session.queue.length) return;
    state.queue = session.queue.map(mapTrack).filter(Boolean);
    if (!state.queue.length) return;
    state.index = clamp(Number(session.index ?? 0), 0, state.queue.length - 1);
    state.shuffle = Boolean(session.shuffle);
    if (session.repeat === "all" || session.repeat === "one") state.repeat = session.repeat;
  }

  async function init() {
    restoreSession();
    bind();
    fillGenreChips();
    syncChrome();
    renderHome();
    renderSearch([]);
    renderLibrary();
    renderQueue();
    if (window.YT && window.YT.Player) {
      /* wait for a user play click so autoplay is allowed */
    } else bootPlayerApi();
    setInterval(tick, 400);
    state.livePreferred = true;
    localStorage.setItem(KEYS.live, "1");
    await connectLive(false);
    setTimeout(() => {
      if (!state.punjabiLive.length || !state.haryanviLive.length) connectLive(false);
    }, 8000);
    setInterval(() => {
      if (liveOn()) {
        fetchFresh()
          .then((tracks) => {
            ingestNew(tracks);
          })
          .catch(() => {});
      }
    }, 90000);
    if ("serviceWorker" in navigator) {
      try {
        await navigator.serviceWorker.register("./sw.js");
      } catch {
        /* ignore */
      }
    }
  }

  init();
})();

// Instagram home-feed auto-advance.
//
// Walks the main feed one post at a time:
//   - video post  -> let it play to the end, then scroll to the next post
//   - photo post  -> either skip immediately, or dwell for N seconds, then
//                    scroll to the next post (configurable from the popup)
(function () {
  const api = typeof browser !== "undefined" ? browser : chrome;

  // Photo handling options, kept live in sync with the popup.
  const OPT_DEFAULTS = { igPhotoMode: "dwell", igPhotoSeconds: 4 };
  let options = { ...OPT_DEFAULTS };

  const HEADER_OFFSET = 70; // Instagram's sticky top bar, so posts aren't hidden.

  const state = {
    current: null, // the <article> we are currently sitting on
    photoTimer: null, // dwell / skip timer for photo posts
    tick: null, // safety-net interval
    pendingAdvance: null, // article we tried to advance past but next isn't loaded yet
    videoListeners: [], // [video, type, fn] for cleanup
    stuckSince: null, // when a video first looked stuck (paused / not progressing)
    lastVideoTime: 0,
    debug: false,
  };

  const log = (m, ...a) => {
    if (state.debug) console.log(`[AutoFlick:IGFeed] ${m}`, ...a);
  };

  function isFeedPage() {
    return location.pathname === "/";
  }

  function clampSeconds(n) {
    n = Number(n);
    if (!Number.isFinite(n)) return OPT_DEFAULTS.igPhotoSeconds;
    return Math.min(30, Math.max(1, Math.round(n)));
  }

  function loadOptions() {
    api.storage.local.get("options", (res) => {
      options = { ...OPT_DEFAULTS, ...((res && res.options) || {}) };
      log("options loaded", options);
    });
  }

  // Keep options current even while running (popup changes apply instantly).
  api.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.options) {
      options = { ...OPT_DEFAULTS, ...(changes.options.newValue || {}) };
      log("options changed", options);
    }
  });

  // Feed posts are <article> elements in the main column. Filter out tiny /
  // hidden ones (the stories tray, suggestion chrome, etc).
  function getArticles() {
    return Array.from(document.querySelectorAll("article")).filter(
      (a) => a.offsetParent !== null && a.getBoundingClientRect().height > 200
    );
  }

  function topmostVisibleArticle() {
    let best = null;
    let bestVisible = 0;
    for (const a of getArticles()) {
      const r = a.getBoundingClientRect();
      const visible = Math.max(0, Math.min(window.innerHeight, r.bottom) - Math.max(0, r.top));
      if (visible > bestVisible) {
        bestVisible = visible;
        best = a;
      }
    }
    return best;
  }

  function nextArticle(current) {
    const articles = getArticles();
    if (!current) return articles[0] || null;
    const curTop = current.getBoundingClientRect().top;
    return (
      articles
        .filter((a) => a !== current && a.getBoundingClientRect().top > curTop + 10)
        .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0] || null
    );
  }

  function scrollToArticle(a) {
    const r = a.getBoundingClientRect();
    const top = Math.max(0, window.scrollY + r.top - HEADER_OFFSET);
    window.scrollTo({ top, behavior: "smooth" });
  }

  function clearPhotoTimer() {
    if (state.photoTimer) {
      clearTimeout(state.photoTimer);
      state.photoTimer = null;
    }
  }

  function tryPlay(v) {
    const p = v.play();
    if (p && typeof p.catch === "function") p.catch(() => {});
  }

  function bindVideo(video) {
    if (video.__igFeedBound) return;
    video.__igFeedBound = true;

    const maybeAdvance = () => {
      if (video.__igAdvanced) return;
      if (!state.current || !state.current.contains(video)) return;
      if (Number.isFinite(video.duration) && video.duration > 0 && video.currentTime >= video.duration - 0.35) {
        video.__igAdvanced = true;
        advanceFrom(state.current);
      }
    };
    const onEnded = () => {
      if (video.__igAdvanced) return;
      if (state.current && state.current.contains(video)) {
        video.__igAdvanced = true;
        advanceFrom(state.current);
      }
    };

    video.addEventListener("timeupdate", maybeAdvance, { passive: true });
    video.addEventListener("ended", onEnded, { passive: true });
    state.videoListeners.push([video, "timeupdate", maybeAdvance], [video, "ended", onEnded]);
  }

  // Adopt `a` as the current post and start its behaviour.
  function focusArticle(a, doScroll) {
    if (!a) return;
    clearPhotoTimer();
    state.current = a;
    state.stuckSince = null;
    state.lastVideoTime = 0;
    if (doScroll) scrollToArticle(a);

    const video = a.querySelector("video");
    if (video) {
      log("focus video post");
      video.__igAdvanced = false; // track a fresh play-through for this focus
      bindVideo(video);
      tryPlay(video);
      // The video's "ended"/timeupdate handler (or the tick) will advance.
    } else {
      log("focus photo post, mode =", options.igPhotoMode);
      if (options.igPhotoMode === "skip") {
        // small delay so the smooth scroll settles before jumping again
        state.photoTimer = setTimeout(() => advanceFrom(a), doScroll ? 650 : 250);
      } else {
        state.photoTimer = setTimeout(() => advanceFrom(a), clampSeconds(options.igPhotoSeconds) * 1000);
      }
    }
  }

  // Move from `article` to the post after it.
  function advanceFrom(article) {
    if (article !== state.current) return; // stale callback
    clearPhotoTimer();
    const next = nextArticle(article);
    if (next) {
      focusArticle(next, true);
    } else {
      // Next post isn't in the DOM yet — nudge the feed to load more and retry on the tick.
      state.pendingAdvance = article;
      window.scrollBy({ top: Math.round(window.innerHeight * 0.9), behavior: "smooth" });
    }
  }

  // Safety net: resolves stuck states the events can miss.
  function tick() {
    // A pending load-more finally produced the next post.
    if (state.pendingAdvance) {
      const next = nextArticle(state.pendingAdvance);
      if (next && state.pendingAdvance === state.current) {
        state.pendingAdvance = null;
        focusArticle(next, true);
        return;
      }
    }

    // Lost the current post (scrolled away / unloaded) — re-sync.
    if (!state.current || !document.contains(state.current)) {
      const a = topmostVisibleArticle();
      if (a) focusArticle(a, false);
      return;
    }

    const v = state.current.querySelector("video");
    if (!v || !Number.isFinite(v.duration) || v.duration <= 0) return;

    if (!v.__igAdvanced && v.currentTime >= v.duration - 0.35) {
      v.__igAdvanced = true;
      advanceFrom(state.current);
      return;
    }

    // Keep the current video playing; if it refuses to play and never
    // progresses, don't get stuck — move on after a grace period.
    if (v.paused) {
      tryPlay(v);
      if (state.stuckSince == null) {
        state.stuckSince = Date.now();
      } else if (Date.now() - state.stuckSince > 6000) {
        state.stuckSince = null;
        advanceFrom(state.current);
      }
    } else {
      state.stuckSince = null;
    }
    state.lastVideoTime = v.currentTime;
  }

  function start() {
    loadOptions();
    const a = topmostVisibleArticle();
    if (a) focusArticle(a, false); // adopt without yanking the page on start
    state.tick = setInterval(tick, 1000);
    console.log("[AutoFlick] Instagram feed active.");
  }

  function stop() {
    clearInterval(state.tick);
    state.tick = null;
    clearPhotoTimer();
    for (const [video, type, fn] of state.videoListeners) {
      try {
        video.removeEventListener(type, fn);
        delete video.__igFeedBound;
      } catch (e) {}
    }
    state.videoListeners = [];
    state.current = null;
    state.pendingAdvance = null;
    state.stuckSince = null;
    console.log("[AutoFlick] Instagram feed stopped.");
  }

  window.__RAA.register("instagramFeed", { start, stop, shouldRun: isFeedPage });
})();

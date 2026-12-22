// Instagram Reels auto-advance.
(function () {
  const LOG = (...args) => console.log("[AutoFlick:Reels]", ...args);

  // How close to the end of a clip counts as finished.
  const END_SLACK = 0.3;
  // Ignore further end-of-reel triggers for this long after an advance.
  const COOLDOWN_MS = 1200;
  // How often we re-check which reel is on screen.
  const POLL_MS = 250;
  // How much of a reel has to be on screen for it to count as the one being
  // watched. Measured against the video's own box, not the viewport: reels are
  // portrait and on a wide window fill barely a quarter of it.
  const ACTIVE_VISIBILITY = 0.6;
  // How much of a reel we must actually see play, under the current binding,
  // before it may trigger an advance. Capped at half the clip so very short
  // reels still advance.
  const MIN_WATCH_S = 1.5;
  // currentTime jumps bigger than this are seeks/loops/src swaps, not playback.
  const MAX_STEP_S = 1.5;

  let boundVideo = null; // the one reel we listen to
  let boundSrc = ""; // its source, so a recycled element re-arms
  let armed = false; // true until we have advanced for this reel
  let lastTime = NaN; // previous observed currentTime, for loop-wrap detection
  let watched = 0; // seconds of playback seen under this binding
  let lastAdvanceAt = -Infinity;
  let poll = null;

  // The Reels feed (/reels/...) plus single posts, which is where a reel opened
  // from a profile grid lands: /reel/<id>/ or /p/<id>/, sometimes prefixed with
  // the username.
  function isReelsPage() {
    return /^\/reels(\/|$)|^\/([^/]+\/)?(reel|p)\//.test(location.pathname);
  }

  // The pop-up viewer a post opens in from a profile grid, if it is showing one.
  function getViewer(video) {
    return video.closest('[role="dialog"]');
  }

  function getNextButton(video) {
    const viewer = getViewer(video);
    if (!viewer) return document.querySelector('[aria-label="Navigate to next Reel"]');
    // The viewer's arrow is a button wrapping a labelled icon. A carousel's own
    // "Next" carries the label on the button itself, so it does not match.
    const icon = viewer.querySelector('button svg[aria-label="Next"]');
    return icon && icon.closest("button");
  }

  function srcOf(video) {
    return video.currentSrc || video.src || "";
  }

  // Instagram keeps around seven preloaded reels in the DOM at once, stacked
  // below the fold and every one of them reporting as visible, so "every
  // <video> on the page" is far too wide a net: a preloaded clip reaching its
  // end would flick the feed while the user is still watching something else.
  // Pick out the single reel that is actually on screen.
  function getActiveVideo() {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let best = null;
    let bestArea = 0;

    // A pop-up viewer covers whatever is playing on the page behind it.
    const inViewer = document.querySelectorAll('[role="dialog"] video');
    const videos = inViewer.length ? inViewer : document.querySelectorAll("video");

    for (const video of videos) {
      const r = video.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const iw = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
      const ih = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
      const area = iw * ih;
      if (area > bestArea && area >= r.width * r.height * ACTIVE_VISIBILITY) {
        bestArea = area;
        best = video;
      }
    }

    // Null mid-scroll, when no reel is settled enough to claim: callers keep
    // watching whichever one they already had.
    return best;
  }

  function bind(video) {
    if (video === boundVideo && srcOf(video) === boundSrc) return;

    unbind();
    boundVideo = video;
    boundSrc = srcOf(video);
    armed = true;
    resetProgress();
    video.addEventListener("ended", onEnded);
    video.addEventListener("timeupdate", onTimeupdate);
    LOG("watching reel", { duration: video.duration });
  }

  // Forget everything we know about the bound clip's progress. A newly bound
  // reel (or a recycled element that just got a new src) can still report the
  // previous clip's currentTime/duration for a moment, so nothing read at bind
  // time may count towards "finished" or "looped": only playback we then watch.
  function resetProgress() {
    lastTime = NaN;
    watched = 0;
  }

  function hasWatchedEnough(video) {
    const d = video.duration;
    const need = Number.isFinite(d) && d > 0 ? Math.min(MIN_WATCH_S, d * 0.5) : MIN_WATCH_S;
    return watched >= need;
  }

  function unbind() {
    if (!boundVideo) return;
    boundVideo.removeEventListener("ended", onEnded);
    boundVideo.removeEventListener("timeupdate", onTimeupdate);
    boundVideo = null;
    boundSrc = "";
  }

  // One advance per reel, and never two in quick succession. Both `ended` and
  // the closing `timeupdate` land at the end of a clip, and every extra click
  // of the next button costs the user a whole reel.
  function advance(reason) {
    if (!armed || !isReelsPage()) return;
    // Never advance on a reel we have not seen play: otherwise stale state on
    // the reel we just flicked to reads as "finished" and costs a second reel.
    if (!boundVideo || !hasWatchedEnough(boundVideo)) return;
    if (performance.now() - lastAdvanceAt < COOLDOWN_MS) return;
    // Mid-scroll, or if the bound reel has drifted off screen, sit tight.
    if (boundVideo !== getActiveVideo()) return;

    armed = false;
    lastAdvanceAt = performance.now();

    const btn = getNextButton(boundVideo);
    if (btn) {
      btn.click();
    } else if (!getViewer(boundVideo)) {
      // Narrow windows have no arrow buttons. Instagram listens for keys on the
      // feed itself, so the event has to start at the reel: sent to document or
      // body it never gets there.
      boundVideo.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
      );
    }
    LOG("advanced", reason);
  }

  function finished(video) {
    if (!Number.isFinite(video.duration) || video.duration <= 0) return false;
    return video.ended || video.duration - video.currentTime <= END_SLACK;
  }

  function onEnded() {
    if (this !== boundVideo) return;
    advance("ended");
  }

  function onTimeupdate() {
    if (this !== boundVideo || this.seeking) return;

    // Same element, new clip: start counting from scratch.
    if (srcOf(this) !== boundSrc) {
      boundSrc = srcOf(this);
      armed = true;
      resetProgress();
      LOG("reel src changed", { duration: this.duration });
    }

    const t = this.currentTime;
    const step = t - lastTime;
    if (step > 0 && step <= MAX_STEP_S) watched += step;

    // Reels restart rather than stop, so a clip that wrapped back to the start
    // finished while we were not looking and still owes us an advance. Only
    // trust a lastTime we observed ourselves (NaN fails the comparison).
    const wrapped =
      Number.isFinite(this.duration) &&
      this.duration > 0 &&
      lastTime >= this.duration - 1 &&
      t < 0.5;
    lastTime = t;

    // Still here and playing again after we advanced: it did not take. Watch
    // this play-through afresh and try again at the end of it.
    if (wrapped && !armed) {
      armed = true;
      resetProgress();
      return;
    }

    if (wrapped || finished(this)) advance(wrapped ? "looped" : "near-end");
  }

  function sync() {
    const active = getActiveVideo();
    if (!active) return;
    bind(active);
    // Backstop for a tab that was throttled and missed its timeupdate events.
    if (!active.paused && finished(active)) advance("poll");
  }

  function start() {
    sync();
    poll = setInterval(sync, POLL_MS);
    LOG("armed");
  }

  function stop() {
    if (poll) {
      clearInterval(poll);
      poll = null;
    }
    unbind();
    armed = false;
    LOG("disarmed");
  }

  window.__RAA.register("instagram", { start, stop, shouldRun: isReelsPage });
})();

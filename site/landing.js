// Landing page behavior for site/index.html. No dependencies.
// Ported from the Svelte landing: hero.svelte (demo state machine), caption-glide.ts,
// ground-parallax.ts and marquee.ts. Word times live in the markup as data-start/data-end.
(() => {
  "use strict";

  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const root = document.documentElement;

  // ---- Theme --------------------------------------------------------------
  document.getElementById("theme-toggle").addEventListener("click", () => {
    const dark = !root.classList.contains("dark");
    root.classList.toggle("dark", dark);
    try {
      localStorage.setItem("copyspeech-theme", dark ? "dark" : "light");
    } catch {
      // Storage can be blocked; the toggle still works for this page view.
    }
  });

  document.getElementById("year").textContent = String(new Date().getFullYear());

  // ---- Ground parallax: the background drifts as the landing scrolls -------
  function groundParallax(scroller, ground) {
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    const update = () => {
      frame = 0;
      if (motion.matches) {
        ground.style.removeProperty("--bg-shift");
        return;
      }
      const scrollRange = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const maxShift = Math.min(scrollRange * 0.12, scroller.clientHeight * 0.145);
      const progress = scrollRange ? Math.max(0, Math.min(scroller.scrollTop / scrollRange, 1)) : 0;
      ground.style.setProperty("--bg-shift", `${(-progress * maxShift).toFixed(1)}px`);
    };
    const queue = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    scroller.addEventListener("scroll", queue, { passive: true });
    window.addEventListener("resize", queue);
    motion.addEventListener("change", queue);
    update();
  }
  groundParallax(document.querySelector(".landing"), document.querySelector(".landing-bg"));

  // ---- Provider marquee: endless drag-and-hover scroll per row ------------
  // Reduced motion stops the loop and leaves the row scrollable. The loop pauses offscreen.
  function marquee(viewport, direction) {
    const track = viewport.querySelector(".track");
    const row = viewport.querySelector(".provider-list");
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let offset = 0;
    let speed = 0;
    let last = 0;
    let hover = false;
    let focus = false;
    let pointerId = null;
    let startX = 0;
    let previousX = 0;
    let moved = false;
    let frame = 0;
    let visible = true;
    let width = 0;

    // The row width only changes on resize, so it is cached instead of read per frame.
    const measure = () => {
      width = row.getBoundingClientRect().width;
    };
    const updatePosition = () => {
      if (width > 0) offset = ((offset % width) + width) % width;
      track.style.transform = `translateX(${-offset}px)`;
    };
    const start = () => {
      if (frame || !visible || motion.matches) return;
      last = 0;
      frame = requestAnimationFrame(animate);
    };
    const stop = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    };
    function animate(time) {
      const elapsed = last ? Math.min(time - last, 100) : 0;
      const target = hover || focus || pointerId !== null ? 0 : direction * 0.03;
      speed += (target - speed) * (1 - Math.exp(-elapsed / 250));
      if (elapsed) {
        offset += speed * elapsed;
        updatePosition();
      }
      last = time;
      frame = requestAnimationFrame(animate);
    }
    const syncMotion = () => {
      if (motion.matches) {
        stop();
        pointerId = null;
        offset = 0;
        speed = 0;
        last = 0;
        updatePosition();
      } else {
        viewport.scrollLeft = 0;
        measure();
        start();
      }
    };

    const io = new IntersectionObserver((entries) => {
      visible = entries.some((entry) => entry.isIntersecting);
      if (visible) {
        measure();
        start();
      } else {
        stop();
      }
    });
    io.observe(viewport);

    viewport.addEventListener("pointerenter", () => (hover = true));
    viewport.addEventListener("pointerleave", () => (hover = false));
    viewport.addEventListener("pointerdown", (event) => {
      if (motion.matches || !event.isPrimary || event.button !== 0) return;
      pointerId = event.pointerId;
      startX = previousX = event.clientX;
      moved = false;
    });
    viewport.addEventListener("pointermove", (event) => {
      if (event.pointerId !== pointerId) return;
      if (!moved && Math.abs(event.clientX - startX) >= 5) {
        moved = true;
        viewport.setPointerCapture(event.pointerId);
        previousX = startX;
      }
      if (moved) {
        offset -= event.clientX - previousX;
        updatePosition();
      }
      previousX = event.clientX;
    });
    const pointerEnd = (event) => {
      if (event.pointerId === pointerId) pointerId = null;
    };
    viewport.addEventListener("pointerup", pointerEnd);
    viewport.addEventListener("pointercancel", pointerEnd);
    viewport.addEventListener("lostpointercapture", pointerEnd);
    viewport.addEventListener("focusin", (event) => {
      focus = true;
      if (motion.matches || !(event.target instanceof HTMLAnchorElement)) return;
      // Keyboard focus scrolls the focused logo fully into view.
      viewport.scrollLeft = 0;
      const bounds = viewport.getBoundingClientRect();
      const link = event.target.getBoundingClientRect();
      if (link.left < bounds.left + 12) offset += link.left - bounds.left - 12;
      if (link.right > bounds.right - 12) offset += link.right - bounds.right + 12;
      updatePosition();
    });
    viewport.addEventListener("focusout", (event) => {
      if (!(event.relatedTarget instanceof Node) || !viewport.contains(event.relatedTarget))
        focus = false;
    });
    window.addEventListener("resize", measure);
    motion.addEventListener("change", syncMotion);
    syncMotion();
  }
  document.querySelectorAll(".marquee").forEach((viewport, index) => {
    marquee(viewport, index === 0 ? 1 : -1);
  });

  // ---- Caption glide: a pill behind the spoken word that slides to the next one ----
  // Ported from caption-glide.ts. Painting is pure DOM; the pill is an absolutely
  // positioned child of the heading, so it moves with the words.
  const PROMISE = document.querySelector(".promise");
  const GLIDE_MS = 120;
  const FRAME_CAP_MS = 40;
  const PAD_X = 4;
  const PAD_Y = 2;

  // cubic-bezier(x1, y1, x2, y2) as an easing function over [0, 1].
  function cubicBezier(x1, y1, x2, y2) {
    const axis = (a1, a2, t) =>
      ((1 - 3 * a2 + 3 * a1) * t + (3 * a2 - 6 * a1)) * t * t + 3 * a1 * t;
    return (x) => {
      if (x <= 0) return 0;
      if (x >= 1) return 1;
      let low = 0;
      let high = 1;
      let t = x;
      for (let i = 0; i < 20; i += 1) {
        t = (low + high) / 2;
        if (axis(x1, x2, t) < x) low = t;
        else high = t;
      }
      return axis(y1, y2, t);
    };
  }
  const ease = cubicBezier(0.4, 0, 0.2, 1);

  let pill = null;
  let painted = null; // the word element the pill rests on
  let drawn = null; // the pill's visible rect, including a glide in progress
  let tween = null;

  function removePill() {
    pill?.remove();
    pill = null;
  }

  function cancelTween() {
    if (!tween) return;
    cancelAnimationFrame(tween.raf);
    tween = null;
    if (pill?.isConnected) pill.style.transform = "";
  }

  function positionPill(rect) {
    pill.style.left = `${rect.left}px`;
    pill.style.top = `${rect.top}px`;
    pill.style.width = `${rect.width}px`;
    pill.style.height = `${rect.height}px`;
  }

  // Positions the pill over el's first inked line box and returns that target rect.
  function place(el) {
    const rect = Array.from(el.getClientRects()).find((r) => r.width > 0 && r.height > 0);
    if (!rect) {
      removePill();
      return null;
    }
    if (!pill) {
      pill = document.createElement("div");
      pill.className = "caption-glide-mark";
      pill.setAttribute("aria-hidden", "true");
      PROMISE.appendChild(pill);
    }
    const host = PROMISE.getBoundingClientRect();
    const baseX = -host.left - PROMISE.clientLeft + PROMISE.scrollLeft;
    const baseY = -host.top - PROMISE.clientTop + PROMISE.scrollTop;
    const target = {
      left: Math.round(rect.left + baseX - PAD_X),
      top: Math.round(rect.top + baseY - PAD_Y),
      width: Math.round(rect.width + PAD_X * 2),
      height: Math.round(rect.height + PAD_Y * 2)
    };
    positionPill(target);
    return target;
  }

  function settle(el, rect) {
    cancelTween();
    painted = el;
    drawn = rect;
  }

  // Transform only: the base rect is the target word, so translate and scale
  // stay off the layout path.
  function glideTransform(x, y, sx) {
    return `translate(${x}px,${y}px) scale(${sx},1)`;
  }

  // A word on another line is not slid to: a diagonal sweep would cross the text.
  // The pill only morphs its width there.
  function startTween(target, from, to) {
    cancelTween();
    painted = target;
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    const crossesLines = Math.abs(dy) >= 1;
    const travelX = crossesLines ? 0 : dx;
    const travelY = crossesLines ? 0 : dy;
    const sx0 = from.width / to.width;
    const mark = pill;
    const state = { raf: 0, elapsed: 0, last: null };
    tween = state;
    mark.style.transform = glideTransform(travelX, travelY, sx0);
    const frame = () => {
      if (tween !== state) return;
      if (!target.isConnected) {
        cancelTween();
        return;
      }
      const now = performance.now();
      const step = state.last === null ? 0 : Math.min(now - state.last, FRAME_CAP_MS);
      state.last = now;
      state.elapsed = Math.min(state.elapsed + step, GLIDE_MS);
      const p = ease(state.elapsed / GLIDE_MS);
      const sx = sx0 + (1 - sx0) * p;
      mark.style.transform = glideTransform(travelX * (1 - p), travelY * (1 - p), sx);
      drawn = {
        left: to.left + travelX * (1 - p),
        top: to.top + travelY * (1 - p),
        width: to.width * sx,
        height: to.height
      };
      if (state.elapsed < GLIDE_MS) state.raf = requestAnimationFrame(frame);
      else settle(target, to);
    };
    state.raf = requestAnimationFrame(frame);
  }

  // Moves the pill to el (a word element), or holds it where it is when el is null.
  function paintGlide(el) {
    if (el === null || el === painted) {
      if (!tween && painted) drawn = place(painted);
      return;
    }
    const previous = painted;
    const from = drawn;
    const to = place(el);
    if (previous === null || from === null || pill === null || to === null || reduceMotion.matches)
      settle(el, to);
    else startTween(el, from, to);
  }

  function clearGlide() {
    cancelTween();
    removePill();
    painted = null;
    drawn = null;
  }

  // ---- Hero demo: copy the poem twice, then the recording plays with captions ----
  const stage = document.getElementById("stage");
  const audio = document.getElementById("hero-audio");
  const demoToggle = document.getElementById("demo-toggle");
  const chip = stage.querySelector(".chip");
  const chipText = stage.querySelector(".chip-text");
  const words = Array.from(PROMISE.querySelectorAll(".w"));
  const starts = words.map((w) => Number(w.dataset.start));
  const STATIC_WORD = 4; // "reads": the frame shown before playback
  const highlights = "highlights" in CSS ? CSS.highlights : null;

  let phase = null; // null (static) | idle | selected | copy1 | copy2 | speaking | done
  let live = -1; // index of the word being spoken
  let playing = false;
  let unlocked = false; // once audio has played, replays may start from a timer
  let frame = 0;
  let timers = [];

  // Which word the pill rests on for the current phase.
  function glideWord() {
    const index = phase === null ? STATIC_WORD : phase === "speaking" ? live : -1;
    return index >= 0 ? words[index] : null;
  }

  // Syncs the DOM to phase, playing and live. Every write is idempotent.
  function show() {
    if (phase === null) delete stage.dataset.phase;
    else stage.dataset.phase = phase;
    stage.classList.toggle("paused", !playing);
    words.forEach((w, i) => w.classList.toggle("unsaid", phase === "speaking" && i > live));
  }

  function setPhase(next) {
    if (next === phase) return;
    phase = next;
    clearGlide(); // a new phase starts with a clean pill
    paintGlide(glideWord());
    show();
  }

  function setLive(index) {
    if (index === live) return;
    live = index;
    paintGlide(glideWord());
    show();
  }

  function setPlaying(value) {
    playing = value;
    show();
  }

  // Replaces the chip text and replays its pop animation (the Svelte version re-keyed it).
  function setChip(text) {
    chipText.textContent = text;
    chip.style.animation = "none";
    chip.getBoundingClientRect(); // force reflow so landing-pop restarts on copy2
    chip.style.animation = "";
  }

  // Highlights the whole intro as one selection (CSS Highlight API), or the .sel class.
  function select(on) {
    if (highlights) {
      if (on) {
        const range = document.createRange();
        range.selectNodeContents(PROMISE);
        highlights.set("copied", new Highlight(range));
      } else {
        highlights.delete("copied");
      }
    } else {
      PROMISE.classList.toggle("sel", on);
    }
  }

  /** @param {() => void} fn */
  const at = (ms, fn) => timers.push(setTimeout(fn, ms));

  function halt() {
    timers.forEach((t) => clearTimeout(t));
    timers = [];
    cancelAnimationFrame(frame);
    audio.pause();
    setPlaying(false);
  }

  function indexAt(ms) {
    let index = -1;
    for (let j = 0; j < starts.length && starts[j] <= ms; j += 1) index = j;
    return index;
  }

  // The illustration: select the poem, copy it twice in quick succession, then speak it.
  function run() {
    halt();
    setLive(-1);
    setPlaying(true);
    setPhase("idle");
    audio.currentTime = 0;
    at(400, () => {
      setPhase("selected");
      select(true);
    });
    at(1100, () => {
      setChip("Copied");
      setPhase("copy1");
    });
    at(1500, () => {
      setChip("Copied ×2");
      setPhase("copy2");
    });
    at(2200, speak);
  }

  // Plays from the audio's current position. The highlight reads audio.currentTime, so it
  // cannot drift from the recording.
  async function speak() {
    select(false);
    setPhase("speaking");
    setPlaying(true);
    try {
      await audio.play();
    } catch (error) {
      setPlaying(false);
      // Autoplay blocked: hold the frame and start on the visitor's first click anywhere.
      // A pause during the pending play() rejects too (AbortError) and must stay paused.
      if (error instanceof DOMException && error.name === "NotAllowedError")
        document.addEventListener("click", resume, { once: true });
      return;
    }
    unlocked = true;
    const tick = () => {
      setLive(indexAt(audio.currentTime * 1000));
      // Stop only on audio.ended, read inside the frame (see FAILURE_LOG on the old app).
      if (audio.ended) {
        setPlaying(false);
        setLive(-1);
        setPhase("done");
      } else if (playing) {
        frame = requestAnimationFrame(tick);
      }
    };
    frame = requestAnimationFrame(tick);
  }

  function resume() {
    if (!playing && phase === "speaking") void speak();
  }

  demoToggle.addEventListener("click", () => {
    if (playing) halt();
    else if (phase === "speaking") void speak();
    else if (unlocked) run();
    else {
      audio.currentTime = 0;
      void speak();
    }
  });

  // Before the demo starts, the static frame rests on STATIC_WORD. The pill is repositioned
  // when the window resizes or the web fonts finish loading (their metrics change line breaks).
  const reposition = () => {
    if (!tween && painted) place(painted);
  };
  window.addEventListener("resize", reposition);
  void document.fonts?.ready.then(reposition);

  paintGlide(glideWord());
  show();
  if (!reduceMotion.matches) run();
})();

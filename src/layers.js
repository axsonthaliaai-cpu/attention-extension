/*
 * Attention layered dimming (brand motion spec).
 *
 * One slider level (0..1) drives three stacked layers on every off-topic
 * block and off-topic sentence:
 *
 *   Ink draw      bottom  40% -> 100%  one frosted glass strip per text line. At 40% the
 *                                      strips spring in to full width, line after line,
 *                                      and stay; above that the slider only makes them
 *                                      less see-through. They never go solid: at 100%
 *                                      a strip is still glass and the area it covers
 *                                      reads exactly 10% darker than the page (10%
 *                                      lighter on dark pages). They retract only when
 *                                      the level drops below 40%.
 *   Reading wipe         0% -> 50%    text and strips fade along the reading direction.
 *   Blur-out             20% -> 100%  up to 3 px blur, text opacity x 0.7.
 *
 * Off-topic words always sit at 20% opacity (even at 0%). Hovering a block peels
 * its layers off on the Settle spring and lifts the words to 50%; leaving waits
 * 250 ms and layers it back in on the Drift spring.
 *
 * Strips are drawn on one overlay layer (the page's HTML is never rewrapped).
 * The layer sits just above ordinary content (z-index 1), so the page's own
 * menus, dialogs and sticky bars, which stack higher, always cover the strips.
 * blur is applied only to blocks in view, and lines are re-measured on load
 * and resize. Pinned (fixed/sticky) blocks only fade: blur bleeds over the
 * content scrolling under them and strips can't follow them. Text inside
 * buttons and fields never gets a strip. With reduced motion, springs and blur are replaced by a 120 ms
 * plain fade.
 */
(function (root) {
  "use strict";

  const SPRINGS = {
    snap: { k: 500, c: 30 },
    settle: { k: 300, c: 26 },
    drift: { k: 120, c: 20 },
  };
  const RANGES = { wipe: [0, 0.5], blur: [0.2, 1], ink: [0.4, 1] };
  const BASE_TEXT = 0.2; // off-topic words, any level
  const HOVER_TEXT = 0.5; // ...while hovered
  const MAX_BLUR_PX = 3;
  const BLUR_TEXT_FACTOR = 0.3; // blur also takes text opacity down to 70%
  const WIPE_DEPTH = 0.35; // a full wipe leaves 65% alpha
  const INK_ALPHA_MIN = 0.22; // barely-there glass at 40%
  const INK_ALPHA_MAX = 0.55; // still see-through at 100% (no grey "loading" blocks)
  const INK_SHIFT = 0.1; // at 100% the covered area reads 10% darker on light pages
  const INK_SHIFT_DARK = 0.05; // ...and only 5% lighter on dark pages, where light bars read as skeletons
  const FROST_PX = 1.5; // backdrop blur that makes the strip read as glass
  const STRIP_SOFT_PX = 1.2; // softens the strip's own edges
  const LINE_STAGGER_MS = 70;
  const CASCADE_MS = 20; // blocks follow each other top to bottom
  const LEAVE_DELAY_MS = 250;
  const MAX_STRIPS = 4000; // cap work on very long pages
  const LAYER_ID = "attention-ext-layers";
  const STYLE_ID = "attention-ext-layers-style";

  const clamp = (v) => Math.max(0, Math.min(1, v));

  /** How far along each layer is at a level (0..1), given which layers are on. */
  function layerAmounts(level, on) {
    const o = on || { ink: true, wipe: true, blur: true };
    const t = (r) => clamp((level - r[0]) / (r[1] - r[0]));
    return {
      wipe: o.wipe ? t(RANGES.wipe) : 0,
      blur: o.blur ? t(RANGES.blur) : 0,
      ink: o.ink ? t(RANGES.ink) : 0,
    };
  }

  /** Mask for the reading-direction wipe (same curve as the brand demo). */
  function wipeMask(t) {
    if (t <= 0) return "";
    const e = (1 - t) * 140 - 20;
    return `linear-gradient(90deg, #000 ${(e - 40).toFixed(1)}%, rgba(0,0,0,${(1 - t * WIPE_DEPTH).toFixed(3)}) ${e.toFixed(1)}%)`;
  }

  function isDark(bg) {
    return 0.2126 * bg[0] + 0.7152 * bg[1] + 0.0722 * bg[2] < 128;
  }

  /**
   * Strip colour so that, at full ink (alpha INK_ALPHA_MAX over the page), the
   * area under the strip reads exactly 10% darker than the page background, or
   * 10% lighter on a dark page, where darker would be invisible.
   * @param {number[]} bg page background [r, g, b]
   */
  function stripColor(bg) {
    const dark = isDark(bg);
    const k = (dark ? INK_SHIFT_DARK : INK_SHIFT) / INK_ALPHA_MAX;
    return bg.map((c) => Math.round(Math.max(0, Math.min(255, dark ? c + (255 - c) * k : c * (1 - k)))));
  }

  function inkAlpha(ink) {
    return INK_ALPHA_MIN + (INK_ALPHA_MAX - INK_ALPHA_MIN) * ink;
  }

  // ---- springs (mass 1, retargetable, from the brand demo) ----
  function makeSpring(x) {
    return { x, v: 0, to: x, raf: 0, cfg: SPRINGS.drift, draw: null };
  }
  function springTo(s, to, cfg, draw, instant, win) {
    s.to = to;
    s.cfg = cfg;
    s.draw = draw;
    if (instant) {
      if (s.raf) win.cancelAnimationFrame(s.raf);
      s.raf = 0;
      s.x = to;
      s.v = 0;
      draw(to);
      return;
    }
    if (s.raf) return;
    let last = win.performance.now();
    const tick = (now) => {
      const dt = Math.min(0.032, (now - last) / 1000);
      last = now;
      for (let i = 0; i < 4; i++) {
        const h = dt / 4;
        const a = -s.cfg.k * (s.x - s.to) - s.cfg.c * s.v;
        s.v += a * h;
        s.x += s.v * h;
      }
      s.draw(s.x);
      if (Math.abs(s.v) < 0.001 && Math.abs(s.x - s.to) < 0.0005) {
        s.x = s.to;
        s.draw(s.x);
        s.raf = 0;
        return;
      }
      s.raf = win.requestAnimationFrame(tick);
    };
    s.raf = win.requestAnimationFrame(tick);
  }
  function stopSpring(s, win) {
    if (s && s.raf) win.cancelAnimationFrame(s.raf);
    if (s) s.raf = 0;
  }

  const CSS = `
#${LAYER_ID} { position: absolute; top: 0; left: 0; width: 0; height: 0; z-index: 1; pointer-events: none; }
#${LAYER_ID} .attn-box { position: absolute; pointer-events: none; }
#${LAYER_ID} .attn-strip {
  position: absolute; border-radius: 3px; transform-origin: left center; transform: scaleX(0);
  filter: blur(${STRIP_SOFT_PX}px); /* soft edges (a little blur on the ink) */
}
html.attention-rm #${LAYER_ID} .attn-strip { filter: none; }
html.attention-rm #${LAYER_ID} .attn-box { transition: opacity .12s linear; }
html.attention-rm [data-attention-layered] { transition: opacity .12s linear !important; }`;

  // Inline styles we take over on a block; the originals are put back on clear.
  const OWNED = ["opacity", "filter", "mask-image", "-webkit-mask-image"];

  function parseRgb(s) {
    const m = (s || "").match(/[\d.]+/g);
    if (!m || m.length < 3) return null;
    return { rgb: [+m[0], +m[1], +m[2]], a: m.length > 3 ? +m[3] : 1 };
  }

  function luminance(rgb) {
    return (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
  }

  /**
   * The colour behind a block. Many dark sites paint the page with a gradient or
   * image and no solid colour; then the text colour tells us: light text means a
   * dark page (assuming white there turned strips into grey boxes).
   */
  function backgroundOf(el) {
    const win = el.ownerDocument.defaultView;
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const c = parseRgb(win.getComputedStyle(n).backgroundColor);
      if (c && c.a > 0.5) return c.rgb;
    }
    // The page's own text colour (not this block's, which may be a muted grey).
    const doc = el.ownerDocument;
    const ink = parseRgb(win.getComputedStyle(doc.body || doc.documentElement).color);
    return ink && luminance(ink.rgb) > 0.5 ? [18, 18, 18] : [255, 255, 255];
  }

  // Text sitting on its own fill inside the block (a pill button, a badge) gets no
  // strip: a bar over a button reads as an empty skeleton.
  function onOwnFill(p, el, win, cache) {
    for (let n = p; n && n !== el; n = n.parentElement) {
      if (cache.has(n)) { if (cache.get(n)) return true; continue; }
      const cs = win.getComputedStyle(n);
      const c = parseRgb(cs.backgroundColor);
      const filled = !!(c && c.a > 0.3) || (n.tagName === "A" && parseFloat(cs.borderTopWidth) > 0 && parseFloat(cs.paddingLeft) >= 6);
      cache.set(n, filled);
      if (filled) return true;
    }
    return false;
  }

  // Text that is in the layout but not seen (visibility:hidden, opacity 0, a hidden
  // narrow-screen copy) or that spills outside its part must not get strips:
  // on GitHub such text left grey boxes over a kept file list.
  function seen(p, cache) {
    if (cache.has(p)) return cache.get(p);
    const v = typeof p.checkVisibility === "function"
      ? p.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })
      : true;
    cache.set(p, v);
    return v;
  }
  function inside(r, box) {
    if (!box.width || !box.height) return true; // display:contents and the like have no box
    const ix = Math.min(r.right, box.right + 2) - Math.max(r.left, box.left - 2);
    const iy = Math.min(r.bottom, box.bottom + 2) - Math.max(r.top, box.top - 2);
    return ix > 1 && iy > 1 && iy >= 0.6 * r.height;
  }
  function textRects(el, doc, skipControls) {
    const out = [];
    const win = doc.defaultView;
    const fillCache = new Map(), seenCache = new Map();
    const box = el.getBoundingClientRect();
    const walker = doc.createTreeWalker(el, 4 /* SHOW_TEXT */);
    const range = doc.createRange();
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.nodeValue.trim()) continue;
      const p = n.parentElement;
      if (p && p.closest("script,style,noscript,textarea")) continue;
      if (p && !seen(p, seenCache)) continue;
      if (skipControls) {
        // Buttons, fields and tabs stay readable: you may need to press them.
        if (p && p.closest("button,input,select,label,[role=button],[role=tab],[role=menuitem]")) continue;
        if (p && onOwnFill(p, el, win, fillCache)) continue;
      }
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) if (r.width > 1 && r.height > 1 && inside(r, box)) out.push(r);
    }
    return out;
  }
  const lineRects = (el, doc) => textRects(el, doc, true);
  /** Where a part's visible text actually is (for its margin mark), or null. */
  function textBounds(el, doc) {
    const rs = textRects(el, doc || el.ownerDocument, false);
    // Pictures count too (a video card's thumbnail is most of the card).
    const box = el.getBoundingClientRect(), seenCache = new Map();
    for (const m of el.querySelectorAll("img,video,canvas,svg,picture")) {
      const r = m.getBoundingClientRect();
      if (r.width > 24 && r.height > 24 && inside(r, box) && seen(m, seenCache)) rs.push(r);
    }
    if (!rs.length) return null;
    return { top: Math.min(...rs.map((r) => r.top)), bottom: Math.max(...rs.map((r) => r.bottom)) };
  }

  // a strip covers the middle 72% of a line's text box, so big type with
  // tight line height doesn't turn into tall overlapping slabs.
  const STRIP_BAND = 0.72;

  /** Shrink each line to its middle band, then split any overlap between lines. */
  function bandLines(lines) {
    const out = lines.map((l) => {
      const h = l.bottom - l.top;
      const pad = (h * (1 - STRIP_BAND)) / 2;
      return { left: l.left, right: l.right, top: l.top + pad, bottom: l.bottom - pad };
    });
    for (let i = 1; i < out.length; i++) {
      const a = out[i - 1], b = out[i];
      const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0;
      if (overlapX && b.top < a.bottom + 2) {
        const mid = (a.bottom + b.top) / 2;
        a.bottom = mid - 1;
        b.top = mid + 1;
      }
    }
    return out.filter((l) => l.bottom - l.top > 2);
  }

  /** Join fragments on the same line into one strip per line. */
  function mergeLines(rects) {
    const sorted = rects
      .map((r) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom }))
      .sort((a, b) => a.top - b.top || a.left - b.left);
    const out = [];
    for (const r of sorted) {
      const last = out[out.length - 1];
      if (last && Math.abs(last.top - r.top) < 4 && r.left - last.right < 12) {
        last.right = Math.max(last.right, r.right);
        last.top = Math.min(last.top, r.top);
        last.bottom = Math.max(last.bottom, r.bottom);
      } else out.push({ ...r });
    }
    return out;
  }

  function createLayers(doc, hooks) {
    const win = doc.defaultView;
    const h = Object.assign({ onSentenceText: null }, hooks);
    const rm = win.matchMedia ? win.matchMedia("(prefers-reduced-motion: reduce)") : { matches: false };
    let level = 0;
    let on = { ink: true, wipe: true, blur: true };
    let targets = []; // [{key, el, kind, pinned, ranges, box, strips, springs...}]
    const byKey = new Map();
    let layer = null;
    let io = null;
    let stripCount = 0;

    function reduced() {
      return !!rm.matches;
    }

    function ensureLayer() {
      if (!doc.getElementById(STYLE_ID)) {
        const style = doc.createElement("style");
        style.id = STYLE_ID;
        style.textContent = CSS;
        (doc.head || doc.documentElement).appendChild(style);
      }
      if (!layer || !layer.isConnected) {
        layer = doc.createElement("div");
        layer.id = LAYER_ID;
        layer.setAttribute("aria-hidden", "true");
        doc.documentElement.appendChild(layer);
      }
      doc.documentElement.classList.toggle("attention-rm", reduced());
    }

    function own(el) {
      if (el.__attnSaved) return;
      el.__attnSaved = OWNED.map((p) => [p, el.style.getPropertyValue(p), el.style.getPropertyPriority(p)]);
      el.setAttribute("data-attention-layered", "");
    }
    function release(el) {
      if (!el.__attnSaved) return;
      for (const [p, v, pr] of el.__attnSaved) {
        if (v) el.style.setProperty(p, v, pr);
        else el.style.removeProperty(p);
      }
      delete el.__attnSaved;
      el.removeAttribute("data-attention-layered");
    }

    // ---- geometry ----
    function measure(t) {
      if (t.box) t.box.remove();
      t.box = null;
      t.strips = [];
      if (t.pinned) return; // strips can't follow pinned elements as the page scrolls
      let rects = [];
      if (t.kind === "block") rects = lineRects(t.el, doc);
      else for (const r of t.ranges) for (const rr of r.getClientRects()) if (rr.width > 1) rects.push(rr);
      const lines = bandLines(mergeLines(rects));
      if (!lines.length || stripCount >= MAX_STRIPS) return;
      const sx = win.scrollX, sy = win.scrollY;
      const left = Math.min(...lines.map((l) => l.left)) - 3;
      const top = Math.min(...lines.map((l) => l.top));
      const right = Math.max(...lines.map((l) => l.right)) + 3;
      const bottom = Math.max(...lines.map((l) => l.bottom));
      const box = doc.createElement("div");
      box.className = "attn-box";
      box.style.cssText = `left:${left + sx}px;top:${top + sy}px;width:${right - left}px;height:${bottom - top}px`;
      for (const l of lines) {
        if (stripCount >= MAX_STRIPS) break;
        const s = doc.createElement("i");
        s.className = "attn-strip";
        s.style.cssText = `left:${l.left - left - 3}px;top:${l.top - top}px;width:${l.right - l.left + 6}px;height:${l.bottom - l.top}px;transform:scaleX(${t.drawn ? 1 : 0})`;
        box.appendChild(s);
        t.strips.push(s);
        stripCount++;
      }
      t.bg = backgroundOf(t.el);
      layer.appendChild(box);
      t.box = box;
      t.lineSprings = t.strips.map(() => makeSpring(t.drawn ? 1 : 0));
    }

    // ---- painting one target at an animated level `a` ----
    function paint(t, a) {
      const amt = layerAmounts(a, on);
      const blurOk = !reduced() && t.visible && !t.pinned;
      if (t.kind === "block") {
        const opacity = t.bright * (1 - amt.blur * BLUR_TEXT_FACTOR);
        t.el.style.setProperty("opacity", opacity.toFixed(3), "important");
        const blur = blurOk ? amt.blur * MAX_BLUR_PX : 0;
        if (blur > 0.05) t.el.style.setProperty("filter", `blur(${blur.toFixed(2)}px)`, "important");
        else t.el.style.removeProperty("filter");
        const m = wipeMask(amt.wipe);
        if (m) {
          t.el.style.setProperty("mask-image", m, "important");
          t.el.style.setProperty("-webkit-mask-image", m, "important");
        } else {
          t.el.style.removeProperty("mask-image");
          t.el.style.removeProperty("-webkit-mask-image");
        }
      } else if (h.onSentenceText) {
        h.onSentenceText(t.key, t.bright);
      }
      if (t.box) {
        const m = wipeMask(amt.wipe);
        t.box.style.maskImage = t.box.style.webkitMaskImage = m;
        const alpha = inkAlpha(amt.ink);
        const [r, g, b] = stripColor(t.bg || [255, 255, 255]);
        const frost = reduced() ? 0 : FROST_PX;
        for (const s of t.strips) {
          s.style.background = `rgba(${r},${g},${b},${alpha.toFixed(3)})`;
          s.style.backdropFilter = s.style.webkitBackdropFilter = frost ? `blur(${frost}px)` : "";
        }
      }
    }

    // ---- ink strips spring in / retract ----
    function setInk(t, want, instant) {
      if (!!t.drawn === want) return;
      t.drawn = want;
      if (!t.strips || !t.strips.length) return;
      const n = t.strips.length;
      t.strips.forEach((s, k) => {
        const sp = t.lineSprings[k];
        const go = () => springTo(sp, want ? 1 : 0, SPRINGS.settle, (x) => { s.style.transform = `scaleX(${Math.max(0, x).toFixed(3)})`; }, instant || reduced(), win);
        const order = want ? k : n - 1 - k;
        if (instant || reduced()) go();
        else setTimeout(go, order * LINE_STAGGER_MS + (t.cascade || 0));
      });
    }

    let peeking = false;
    function targetLevel(t) {
      return t.hover || peeking ? 0 : level;
    }

    function update(t, opts) {
      const o = Object.assign({ instant: false, cascade: 0, spring: SPRINGS.drift }, opts);
      const instant = o.instant || reduced() || !t.visible;
      const goal = targetLevel(t);
      t.cascade = o.cascade;
      const run = () => springTo(t.lvl, goal, o.spring, (a) => paint(t, a), instant, win);
      if (!instant && o.cascade) setTimeout(run, o.cascade);
      else run();
      setInk(t, on.ink && goal >= RANGES.ink[0], instant);
    }

    function setBright(t, v, instant, spring) {
      springTo(t.brightSpring, v, spring || SPRINGS.settle, (x) => {
        t.bright = x;
        paint(t, t.lvl.x);
      }, instant || reduced() || !t.visible, win);
    }

    function observe() {
      if (io) io.disconnect();
      if (typeof win.IntersectionObserver === "undefined") {
        for (const t of targets) t.visible = true;
        return;
      }
      io = new win.IntersectionObserver((entries) => {
        for (const e of entries) {
          const t = byKey.get(e.target);
          if (!t) continue;
          t.visible = e.isIntersecting;
          paint(t, t.lvl.x); // adds or drops blur as blocks enter or leave view
        }
      }, { rootMargin: "200px" });
      for (const t of targets) io.observe(t.key);
    }

    function clearTargets() {
      for (const t of targets) {
        stopSpring(t.lvl, win);
        stopSpring(t.brightSpring, win);
        (t.lineSprings || []).forEach((s) => stopSpring(s, win));
        clearTimeout(t.leaveTimer);
        if (t.kind === "block") release(t.el);
      }
      targets = [];
      byKey.clear();
      stripCount = 0;
      if (layer) layer.textContent = "";
      if (io) io.disconnect();
    }

    return {
      /**
       * Set what to dim. Keeps hover and drawn state for blocks seen before.
       * @param {{el: Element, pinned: boolean}[]} blocks off-topic blocks
       * @param {Map<Element, Range[]>} sentences off-topic sentence ranges per kept block
       */
      setTargets(blocks, sentences, opts) {
        const animateIn = !(opts && opts.instant);
        const prev = new Map(targets.map((t) => [t.key, t]));
        clearTargets();
        ensureLayer();
        const vh = win.innerHeight;
        const make = (key, el, kind, extra) => {
          const old = prev.get(key);
          const t = Object.assign({
            key, el, kind,
            lvl: makeSpring(old ? old.lvl.x : 0),
            brightSpring: makeSpring(old ? old.bright : 1),
            bright: old ? old.bright : 1,
            hover: false,
            drawn: old ? old.drawn : false,
            visible: (() => { const r = el.getBoundingClientRect(); return r.bottom > -200 && r.top < vh + 200; })(),
          }, extra);
          if (kind === "block") own(el);
          targets.push(t);
          byKey.set(key, t);
          return t;
        };
        for (const b of blocks) make(b.el, b.el, "block", { pinned: b.pinned });
        for (const [el, ranges] of sentences || []) if (ranges.length) make(el, el, "sentences", { ranges, pinned: false });
        targets.sort((a, b) => a.el.getBoundingClientRect().top - b.el.getBoundingClientRect().top);
        for (const t of targets) measure(t);
        observe();
        let i = 0;
        for (const t of targets) {
          setBright(t, BASE_TEXT, !animateIn);
          update(t, { instant: !animateIn, cascade: t.visible ? (i++) * CASCADE_MS : 0 });
        }
      },
      /** Move the slider. Blocks in view follow one after another (cascade). */
      setLevel(v, opts) {
        const changed = Math.abs(v - level) > 0.02;
        level = clamp(v);
        let i = 0;
        for (const t of targets) update(t, { instant: opts && opts.instant, cascade: changed && t.visible ? (i++) * CASCADE_MS : 0 });
      },
      setLayers(next) {
        on = Object.assign({ ink: true, wipe: true, blur: true }, next);
        for (const t of targets) {
          if (!on.ink) setInk(t, false, false);
          update(t, {});
        }
      },
      /** Hover: peel layers off (Settle), words to 50%. Leave: wait 250 ms, layer back (Drift). */
      hover(key, entering) {
        const t = byKey.get(key);
        if (!t) return;
        clearTimeout(t.leaveTimer);
        if (entering) {
          t.hover = true;
          setBright(t, HOVER_TEXT, false);
          update(t, { spring: SPRINGS.settle });
        } else {
          t.leaveTimer = setTimeout(() => {
            t.hover = false;
            setBright(t, BASE_TEXT, false);
            update(t, { spring: SPRINGS.drift });
          }, LEAVE_DELAY_MS);
        }
      },
      /** Peek: lift every layer and show the words at full strength until released. */
      peek(on, calm) {
        peeking = !!on;
        for (const t of targets) {
          setBright(t, on ? 1 : t.hover ? HOVER_TEXT : BASE_TEXT, false, calm ? SPRINGS.drift : null);
          update(t, { spring: calm ? SPRINGS.drift : on ? SPRINGS.snap : SPRINGS.settle });
        }
      },
      /** Re-measure lines (after load, resize, font swap). No animation. */
      relayout() {
        stripCount = 0;
        if (layer) layer.textContent = "";
        for (const t of targets) {
          if (t.kind === "block" && !t.el.isConnected) continue;
          measure(t);
          paint(t, t.lvl.x);
        }
      },
      has(key) {
        return byKey.has(key);
      },
      clear() {
        peeking = false; // a power-off fade lifts everything; the next start must dim again
        clearTargets();
        if (layer) layer.remove();
        layer = null;
        doc.documentElement.classList.remove("attention-rm");
      },
      isOurs(el) {
        return el.id === LAYER_ID || el.id === STYLE_ID;
      },
    };
  }

  const api = { createLayers, textBounds, layerAmounts, wipeMask, stripColor, inkAlpha, mergeLines, bandLines, SPRINGS, RANGES, BASE_TEXT, HOVER_TEXT, INK_ALPHA_MAX };
  root.Attention = Object.assign(root.Attention || {}, { layers: api });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);

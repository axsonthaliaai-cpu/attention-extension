/*
 * Attention content script: reads the user's settings, labels page blocks
 * with the scorer, and dims off-topic content with the layered motion system
 * (src/layers.js). Re-runs when the page changes, once scrolling has stopped.
 */
(function () {
  "use strict";
  const { scorer, segmenter, sentences, layers } = globalThis.Attention;

  const DEFAULTS = {
    enabled: false,
    intent: "",
    intensity: 70,
    showLabels: false,
    sentenceFocus: true,
    hoverLock: false,
  };
  // Brand: the three layers always stack; the strength step decides how far.
  const LAYERS = { ink: true, wipe: true, blur: true };
  // Locked = no hover reveal: hovering or tabbing doesn't lift a dimmed part. Blackout (100) is always locked.
  const isLocked = () => !!settings.hoverLock || Number(settings.intensity) >= 100;
  const ATTR = "data-attention";
  // Why each part got its label, for the testing tooltip. Kept inside the
  // extension, never written onto the page, so websites can't read the focus
  // words or the scoring behind them.
  const why = new WeakMap();
  const STYLE_ID = "attention-ext-style";
  const TIP_ID = "attention-ext-tip";
  const SCROLL_IDLE_MS = 150; // brand: changes wait until you stop scrolling
  // anything that appears or opens this soon after a click or key press
  // was opened by you (a menu, a dropdown, a dialog), so it is never dimmed.
  const USER_OPEN_MS = 1500;
  const NEW_CONTENT_MS = 80; // judge new content this soon after it's added

  let settings = { ...DEFAULTS };
  // The focus is short text; cap it so a bad stored value can't slow every page down.
  const INTENT_MAX = 200;
  const cleanIntent = (v) => (typeof v === "string" ? v : "").slice(0, INTENT_MAX);
  let stats = { core: 0, related: 0, distraction: 0, ui: 0, sentences: 0, byYou: 0 };
  const painter = sentences.createPainter(document);
  const engine = layers.createLayers(document, {
    // Sentence words go from 20% to 50% on hover via two highlight strengths.
    onSentenceText: (block, bright) => painter.reveal(block, bright > (layers.BASE_TEXT + layers.HOVER_TEXT) / 2),
  });
  let hoveredBlock = null;
  let focusedBlock = null;
  let observer = null;
  let timer = null;
  let relayoutTimer = null;
  let applying = false;
  let lastScroll = 0;
  let lastInput = -1e9;
  const opened = new WeakSet();
  // Hand changes ("kept by you" / "dimmed by you"), cleared when the focus changes.
  const BY = "data-attention-by";
  const MARKS_ID = "attention-ext-marks";
  const NOTE_ID = "attention-ext-note";
  const overrides = new Map(); // Element -> "keep" | "dim"
  const undoStack = []; // [{el, prev}]
  let marks = null;
  const isOpened = (el) => opened.has(el);

  // Softened ("related") blocks keep a simple fade tied to the slider.
  const CSS = `
html.attention-on [${ATTR}="related"] {
  opacity: var(--attention-related, .7) !important;
  transition: opacity .25s ease !important;
}
/* New content waits at the dimmed strength until it has been judged (no flash). */
html.attention-on [${ATTR}="pending"] { opacity: .2 !important; transition: none !important; }
html.attention-on:not(.attention-locked) [${ATTR}="related"]:hover { opacity: 1 !important; }
html.attention-on.attention-peek [${ATTR}="related"], html.attention-on.attention-peek [${BY}="keep"] { opacity: 1 !important; }
html.attention-labels [${ATTR}="core"] { outline: 2px solid #1a9e5c !important; outline-offset: 2px; }
html.attention-labels [${ATTR}="related"] { outline: 2px dashed #c98a00 !important; outline-offset: 2px; }
html.attention-labels [${ATTR}="distraction"] { outline: 2px dotted #c0392b !important; outline-offset: 2px; }
html.attention-labels [${ATTR}="ui"] { outline: 2px solid #3b6fd8 !important; outline-offset: 2px; }
/* Parts you keep by hand come back at 78%, so they still read as "was off-topic". */
html.attention-on [${BY}="keep"] { opacity: .78 !important; }
html.attention-fading [${ATTR}="related"], html.attention-fading [${BY}="keep"] { opacity: 1 !important; transition: opacity .6s ease !important; }
html.attention-fading [${ATTR}="pending"] { opacity: 1 !important; transition: opacity .6s ease !important; }
html.attention-fading #${MARKS_ID} { opacity: 0; transition: opacity .4s ease; }
#${MARKS_ID} { position: absolute; top: 0; left: 0; width: 0; height: 0; z-index: 1; pointer-events: none; }
#${MARKS_ID} .attn-bar {
  position: absolute; width: 12px; margin-left: -5px; pointer-events: auto; cursor: pointer; background: none; border: 0; padding: 0;
}
#${MARKS_ID} .attn-bar::before { content: ""; position: absolute; left: 5px; top: 0; bottom: 0; width: 2px; border-radius: 1px; }
#${MARKS_ID} .attn-bar.keep::before { background: #111111; }
#${MARKS_ID} .attn-bar.dim::before { background: repeating-linear-gradient(#B0B0B5 0 4px, transparent 4px 7px); }
#${NOTE_ID} {
  position: fixed; left: 50%; bottom: 12px; transform: translateX(-50%); z-index: 2147483647;
  display: flex; gap: 12px; align-items: center; max-width: calc(100vw - 32px); white-space: nowrap;
  background: #111111; color: #fff; font: 12px/16px system-ui, -apple-system, sans-serif; padding: 6px 12px; border-radius: 99px;
  box-shadow: 0 2px 10px rgba(0,0,0,.18); transition: opacity .2s ease; pointer-events: auto;
}
#${NOTE_ID}.attn-hide { opacity: 0; pointer-events: none; }
#${NOTE_ID} button { all: unset; cursor: pointer; color: #c7c7cc; text-decoration: underline; }
#${NOTE_ID} button[hidden] { display: none; }
#${TIP_ID} {
  position: fixed; z-index: 2147483647; max-width: 320px; pointer-events: none;
  background: #111111; color: #F5F5F6; font: 12px/1.4 system-ui, sans-serif;
  padding: 6px 8px; border-radius: 8px; box-shadow: 0 2px 8px rgba(0,0,0,.25);
}`;

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  function level() {
    return Math.max(0, Math.min(100, Number(settings.intensity) || 0)) / 100;
  }

  function applyLevel(opts) {
    const t = level();
    document.documentElement.style.setProperty("--attention-related", (0.9 - 0.35 * t).toFixed(2));
    engine.setLevel(t, opts);
  }

  function clearLabels() {
    for (const el of document.querySelectorAll(`[${ATTR}]`)) {
      el.removeAttribute(ATTR);
      why.delete(el);
      el.removeAttribute(BY);
    }
  }

  function isOurs(el) {
    return el.id === STYLE_ID || el.id === TIP_ID || el.id === MARKS_ID || el.id === NOTE_ID || engine.isOurs(el);
  }

  // Strips are placed in page coordinates, so they can't follow pinned
  // (fixed/sticky) elements as you scroll; those get the other layers only.
  function isPinned(el) {
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      const pos = getComputedStyle(n).position;
      if (pos === "fixed" || pos === "sticky") return true;
    }
    return false;
  }

  // Turning off fades the page back over ~0.5 s instead of lighting everything up at once
  //: strips retract, blur and wipe ease out, faded words and sentences rise to full,
  // softened parts and margin bars fade. Then the real clean-up runs. Reduced motion: instant.
  const OFF_FADE_MS = 700;
  let offFade = null;
  function cancelOffFade() {
    if (!offFade) return;
    cancelAnimationFrame(offFade.raf);
    clearTimeout(offFade.timer);
    offFade = null;
    document.documentElement.classList.remove("attention-peek", "attention-fading");
    painter.setLift(0);
    engine.peek(false);
  }
  function fadeOff() {
    const html = document.documentElement;
    if (offFade) return;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced || !html.classList.contains("attention-on") || document.visibilityState !== "visible") return off();
    html.classList.add("attention-peek", "attention-fading");
    engine.peek(true, true);
    const bar = document.getElementById(NOTE_ID);
    if (bar) bar.classList.add("attn-hide");
    const t0 = performance.now();
    offFade = {};
    const step = (now) => {
      const k = Math.min(1, (now - t0) / OFF_FADE_MS);
      const e = 1 - Math.pow(1 - k, 3); // ease-out
      painter.setLift(e);
      if (k < 1) offFade.raf = requestAnimationFrame(step);
    };
    offFade.raf = requestAnimationFrame(step);
    offFade.timer = setTimeout(() => {
      offFade = null;
      html.classList.remove("attention-peek", "attention-fading");
      off();
    }, OFF_FADE_MS + 80);
  }

  function off() {
    const html = document.documentElement;
    painter.setLift(0);
    html.classList.remove("attention-on", "attention-labels");
    clearLabels();
    painter.clear();
    engine.clear();
    if (marks) marks.remove();
    marks = null;
    const bar = document.getElementById(NOTE_ID);
    if (bar) bar.remove();
    stats = { core: 0, related: 0, distraction: 0, ui: 0, sentences: 0, byYou: 0 };
  }

  function run() {
    if (!document.body) return;
    applying = true;
    try {
      const html = document.documentElement;
      if (!settings.enabled) return fadeOff();
      cancelOffFade();
      html.classList.toggle("attention-labels", !!settings.showLabels);
      ensureStyle();
      const terms = scorer.intentTerms(settings.intent);
      const analyzed = segmenter.analyze(document, { ignore: isOurs, opened: isOpened });
      const wasOn = html.classList.contains("attention-on");
      clearLabels();
      const next = { core: 0, related: 0, distraction: 0, ui: 0, sentences: 0, byYou: 0 };
      for (const el of [...overrides.keys()]) if (!el.isConnected) overrides.delete(el);
      // Pass 1: words this page keeps using next to the focus ("Doomsday" next to "Avengers").
      const topic = scorer.pageTopicTerms(
        analyzed.filter((b) => !b.features.boilerplate && !b.features.ui).map((b) => b.features.text), terms);
      const textBlocks = [];
      const offTopic = [];
      // Pass 2: label every block. Controls ("ui") are never dimmed or painted.
      for (const { el, features } of analyzed) {
        const r = scorer.scoreBlock(features, terms, topic);
        el.setAttribute(ATTR, r.label);
        why.set(el, `${r.label} (${r.score}): ${r.reasons.join("; ")}`);
        const by = r.label === "ui" ? null : overrides.get(el);
        if (by) {
          // Your choice wins: kept parts lose every effect, dimmed parts get all of them.
          el.setAttribute(BY, by);
          why.set(el, `${by === "keep" ? "kept" : "dimmed"} by you (was ${r.label}): ${r.reasons.join("; ")}`);
          next.byYou++;
          next[by === "keep" ? "core" : "distraction"]++;
          if (by === "dim") offTopic.push({ el, pinned: isPinned(el) });
          continue;
        }
        next[r.label]++;
        if (r.label === "distraction") offTopic.push({ el, pinned: isPinned(el) });
        else if (r.label !== "ui" && !features.boilerplate) textBlocks.push(el);
      }
      let sentenceRanges = new Map();
      if (settings.sentenceFocus) {
        next.sentences = painter.paint(textBlocks, terms, scorer, topic);
        sentenceRanges = painter.rangesByBlock();
      } else painter.clear();
      stats = next;
      html.classList.add("attention-on");
      html.style.setProperty("--attention-related", (0.9 - 0.35 * level()).toFixed(2));
      engine.setLayers(LAYERS);
      // Animate in when focus starts; later re-runs (page changes) settle without a show.
      engine.setTargets(offTopic, sentenceRanges, { instant: wasOn });
      engine.setLevel(level(), { instant: wasOn });
      drawMarks();
      if (!wasOn) {
        // Focus just started: say what was kept (parts only; controls aren't counted).
        const total = next.core + next.related + next.distraction;
        if (total) showNote(`Focusing · kept ${next.core} of ${total}`, { undo: false });
      }
    } finally {
      // Let our own attribute writes flush before listening again.
      setTimeout(() => { applying = false; }, 0);
    }
  }

  function schedule(delay, opts) {
    const now = !!(opts && opts.duringScroll);
    clearTimeout(timer);
    timer = setTimeout(function tryRun() {
      const idle = performance.now() - lastScroll;
      // New content is judged right away, even mid-scroll; other changes wait for scrolling to stop.
      if (!now && idle < SCROLL_IDLE_MS) {
        timer = setTimeout(tryRun, SCROLL_IDLE_MS - idle + 10);
        return;
      }
      run();
    }, delay == null ? 600 : delay);
  }

  function relayout() {
    clearTimeout(relayoutTimer);
    relayoutTimer = setTimeout(() => {
      if (settings.enabled) {
        engine.relayout();
        drawMarks();
      }
    }, 200);
  }

  /**
   * New content (endless scroll, "load more") is held at the dimmed strength the
   * moment it's added, then judged within ~80 ms, so it never shows at full
   * strength first. Only new areas: changes inside parts already judged, and
   * floating things (menus, tooltips, previews), are left alone.
   */
  function holdBack(n) {
    if (!n || n.nodeType !== 1 || !document.documentElement.classList.contains("attention-on")) return false;
    if (isOurs(n) || opened.has(n) || n.closest(`[${ATTR}]`)) return false;
    if (/^(SCRIPT|STYLE|LINK|META|TEMPLATE|NOSCRIPT)$/.test(n.tagName)) return false;
    if (!(n.textContent || "").trim() && !n.querySelector("img,video,picture,canvas")) return false;
    const pos = getComputedStyle(n).position;
    if (pos === "fixed" || pos === "absolute") return false;
    n.setAttribute(ATTR, "pending");
    return true;
  }

  // Mark what you just opened (menus, dropdowns, dialogs) and re-read the page
  // right away, so it is protected before it can be dimmed.
  // Only floating things count (menus, dropdowns, dialogs float over the page);
  // a new feed loaded by clicking a filter chip is content, not something you opened.
  function looksLikePopup(el) {
    if (el === document.body || el === document.documentElement) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    if (r.width * r.height > 0.6 * innerWidth * innerHeight) return false;
    for (let n = el, i = 0; n && n !== document.body && i < 4; n = n.parentElement, i++) {
      const pos = getComputedStyle(n).position;
      if (pos === "fixed" || pos === "absolute") return true;
    }
    const role = el.getAttribute("role");
    return el.tagName === "DIALOG" || el.hasAttribute("popover") || /^(dialog|alertdialog|menu|listbox)$/.test(role || "");
  }

  function markOpened(el) {
    if (!el || el.nodeType !== 1 || isOurs(el)) return false;
    if (opened.has(el) || !looksLikePopup(el)) return false;
    opened.add(el);
    // If an earlier pass dimmed it while it was hidden, lift that now.
    for (let n = el; n; n = n.parentElement) if (engine.has(n)) { engine.hover(n, true); break; }
    return true;
  }

  function watch() {
    if (observer || !document.body) return;
    observer = new MutationObserver((mutations) => {
      if (applying || !settings.enabled) return;
      const userOpened = performance.now() - lastInput < USER_OPEN_MS;
      let changed = false, urgent = false, held = false;
      for (const m of mutations) {
        if (m.type === "childList" && (m.addedNodes.length || m.removedNodes.length)) {
          changed = true;
          for (const n of m.addedNodes) {
            if (userOpened && markOpened(n)) urgent = true;
            else if (holdBack(n)) held = true;
          }
        } else if (m.type === "attributes" && userOpened) {
          // Sites often open a menu by un-hiding it rather than adding it.
          const el = m.target;
          if (el.hasAttribute("data-attention-layered") || el.hasAttribute(ATTR)) continue;
          if (m.attributeName === "aria-expanded") {
            const id = el.getAttribute("aria-controls");
            const target = id && document.getElementById(id);
            if (target) urgent = markOpened(target) || urgent;
            continue;
          }
          if (el.getClientRects().length) urgent = markOpened(el) || urgent;
        }
      }
      if (urgent) schedule(60);
      else if (held) schedule(NEW_CONTENT_MS, { duringScroll: true });
      else if (changed) schedule();
    });
    observer.observe(document.body, {
      childList: true, subtree: true,
      attributes: true, attributeFilter: ["hidden", "open", "aria-hidden", "aria-expanded", "style"],
    });
  }

  // ---- Click to keep / un-keep ----
  function labelOf(el) {
    return el.getAttribute(BY) === "keep" ? "kept" : el.getAttribute(BY) === "dim" ? "dimmed" : el.getAttribute(ATTR);
  }
  function isDimmed(el) {
    const l = labelOf(el);
    return l === "distraction" || l === "related" || l === "dimmed";
  }

  function ensureMarks() {
    if (!marks || !marks.isConnected) {
      marks = document.createElement("div");
      marks.id = MARKS_ID;
      marks.setAttribute("aria-hidden", "true");
      document.documentElement.appendChild(marks);
    }
    return marks;
  }

  // the margin mark sits 10px left of the part (inside it if there's no room).
  function marginX(r) {
    return Math.max(6, r.left - 10) + scrollX;
  }

  /** Quiet bars in the left margin for parts you changed by hand; click one to undo. */
  function drawMarks() {
    const layer = ensureMarks();
    for (const b of layer.querySelectorAll(".attn-bar")) b.remove();
    for (const [el, by] of overrides) {
      if (!el.isConnected || !el.hasAttribute(BY) || isPinned(el)) continue;
      const r = el.getBoundingClientRect();
      if (!r.height) continue;
      // The bar spans the part's visible text, not its box, so it never reaches into
      // the dimmed area above or below a kept list (GitHub).
      const tb = layers.textBounds(el, document);
      const top = tb ? Math.max(r.top, tb.top - 4) : r.top;
      const bottom = tb ? Math.min(r.bottom, tb.bottom + 4) : r.bottom;
      const bar = document.createElement("button");
      bar.className = `attn-bar ${by}`;
      bar.title = "Back to automatic";
      bar.style.cssText = `left:${marginX(r)}px;top:${top + scrollY}px;height:${bottom - top}px`;
      bar.__attnEl = el;
      layer.appendChild(bar);
    }
  }

  // One status line docked at the bottom of the window: it never sits on page text.
  // It shows what a click would do on the part under the pointer, and confirms
  // each change with Undo.
  let confirmUntil = 0;
  function statusBar() {
    let bar = document.getElementById(NOTE_ID);
    if (!bar) {
      bar = document.createElement("div");
      bar.id = NOTE_ID;
      bar.className = "attn-hide";
      bar.setAttribute("role", "status");
      bar.innerHTML = `<span></span><button type="button" hidden>Undo</button>`;
      bar.querySelector("button").addEventListener("click", (e) => { if (e.isTrusted) undo(); });
      document.documentElement.appendChild(bar);
    }
    return bar;
  }
  function showNote(text, opts) {
    const bar = statusBar();
    bar.firstChild.textContent = text;
    bar.querySelector("button").hidden = !!(opts && opts.undo === false);
    bar.classList.remove("attn-hide");
    confirmUntil = performance.now() + 3200;
    clearTimeout(bar.__t);
    bar.__t = setTimeout(() => { bar.classList.add("attn-hide"); }, 3200);
  }
  function showHint(text) {
    if (performance.now() < confirmUntil) return; // let the confirmation finish
    const bar = statusBar();
    clearTimeout(bar.__t);
    if (!text) return bar.classList.add("attn-hide");
    bar.firstChild.textContent = text;
    bar.querySelector("button").hidden = true;
    bar.classList.remove("attn-hide");
  }

  // Ctrl+click on Windows/Linux, ⌘+click on Mac (Ctrl+click there opens the context menu).
  const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
  const MOD = MAC ? "⌘" : "Ctrl";
  const toggleClick = (e) => e.button === 0 && !e.altKey && !e.shiftKey && (MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);
  function hintFor(block) {
    if (!block || labelOf(block) === "ui") return "";
    const by = block.getAttribute(BY);
    if (by === "keep") return `Kept by you · ${MOD}+click to dim`;
    if (by === "dim") return `Dimmed by you · ${MOD}+click to keep`;
    return isDimmed(block) ? `Off-topic · ${MOD}+click to keep` : `On-topic · ${MOD}+click to dim`;
  }

  function setOverride(el, by, text) {
    undoStack.push({ el, prev: overrides.has(el) ? overrides.get(el) : null });
    if (undoStack.length > 50) undoStack.shift();
    if (by) overrides.set(el, by);
    else overrides.delete(el);
    run();
    if (coverEl) { coverEl.removeAttribute(COVER); coverEl.style.removeProperty("opacity"); coverEl = null; }
    if (text) showNote(text);
  }

  function undo() {
    const last = undoStack.pop();
    if (!last) return;
    if (last.prev) overrides.set(last.el, last.prev);
    else overrides.delete(last.el);
    run();
    confirmUntil = 0;
    statusBar().classList.add("attn-hide");
  }

  /**
   * The part under the pointer. Sites like YouTube float a hover preview over
   * a card (outside the card in the page), so if the element hit isn't in a
   * part, look underneath it.
   */
  function blockAt(target, x, y) {
    const direct = target.closest && target.closest(`[${ATTR}]`);
    if (direct) return direct;
    if (typeof x !== "number" || !document.elementsFromPoint) return null;
    // Never look through menus, dialogs or things you just opened.
    if (target.closest && target.closest("[role=menu],[role=dialog],[role=listbox],dialog,[aria-modal=true]")) return null;
    for (const el of document.elementsFromPoint(x, y)) {
      if (isOurs(el) || el.closest(`#${MARKS_ID}`)) continue;
      const b = el.closest(`[${ATTR}]`);
      if (!b) continue;
      // Only a floater that sits mostly on top of this part (a preview of it) counts.
      let top = target;
      for (let n = target; n && n !== document.body && !n.contains(b); n = n.parentElement) top = n;
      if (isOpened(top)) return null;
      const r = top.getBoundingClientRect(), br = b.getBoundingClientRect();
      const ix = Math.max(0, Math.min(r.right, br.right) - Math.max(r.left, br.left));
      const iy = Math.max(0, Math.min(r.bottom, br.bottom) - Math.max(r.top, br.top));
      const area = Math.max(1, r.width * r.height);
      return ix * iy >= 0.6 * area ? b : null;
    }
    return null;
  }

  // A hover preview floating over a dimmed part is dimmed with it (YouTube's
  // inline player showed as a bright black box over a dimmed card).
  const COVER = "data-attention-cover";
  let coverEl = null;
  function syncCover(target, block) {
    const direct = target.closest && target.closest(`[${ATTR}]`);
    let cover = null;
    if (block && !direct && isDimmed(block)) {
      // The floating element: the outermost ancestor of the target that doesn't contain the part.
      for (let n = target; n && n !== document.body; n = n.parentElement) {
        if (n.contains(block)) break;
        cover = n;
      }
    }
    if (cover !== coverEl) {
      if (coverEl) { coverEl.removeAttribute(COVER); coverEl.style.removeProperty("opacity"); }
      coverEl = cover;
    }
    if (coverEl) {
      coverEl.setAttribute(COVER, "");
      coverEl.style.setProperty("opacity", getComputedStyle(block).opacity, "important");
    }
  }

  function onClick(e) {
    // Only real clicks: a page's own scripts can fake click events, and must
    // not be able to keep, dim or undo parts for you.
    if (!e.isTrusted) return;
    if (!settings.enabled || !document.documentElement.classList.contains("attention-on")) return;
    const t = e.target;
    if (!t.closest || t.closest(`#${NOTE_ID}`)) return;
    const bar = t.closest(`#${MARKS_ID} .attn-bar`);
    if (bar) {
      e.preventDefault();
      e.stopPropagation();
      setOverride(bar.__attnEl, null, "Back to automatic");
      return;
    }
    // Keep/dim needs Ctrl+click (⌘+click on Mac), so plain clicks always behave normally.
    // It takes over that click inside a part, so Ctrl/⌘+click there no longer opens a link in a new tab.
    if (!toggleClick(e)) return;
    const block = blockAt(t, e.clientX, e.clientY);
    if (!block || labelOf(block) === "ui") return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    if (e.detail > 1) return;
    // The press focused the link under it; drop that focus so no focus ring is left on the part.
    const f = document.activeElement;
    if (f && f !== document.body && block.contains(f) && f.matches("a[href],[role=link],[tabindex]")) f.blur();
    const auto = block.getAttribute(ATTR);
    const autoDimmed = auto === "distraction" || auto === "related";
    // One Ctrl+click toggles: dimmed becomes kept, readable becomes dimmed.
    if (isDimmed(block)) setOverride(block, autoDimmed ? "keep" : null, "Kept this part");
    else setOverride(block, autoDimmed ? null : "dim", "Dimmed this part");
    showHint(hintFor(block));
  }

  // Hover: peel a dimmed block's layers off; the tooltip explains labels.
  function onHover(e) {
    if (e.target.closest && e.target.closest(`#${MARKS_ID} .attn-bar`)) {
      if (settings.enabled) showHint("Click the bar to go back to automatic");
      return;
    }
    if (e.target.closest && e.target.closest(`#${NOTE_ID}`)) return;
    const block = blockAt(e.target, e.clientX, e.clientY);
    if (settings.enabled) syncCover(e.target, block);
    if (settings.enabled && block !== hoveredBlock) showHint(hintFor(block));
    if (block !== hoveredBlock) {
      if (hoveredBlock && !isLocked()) engine.hover(hoveredBlock, false);
      hoveredBlock = block;
      if (block && !isLocked()) engine.hover(block, true);
    }
    if (!settings.enabled || !settings.showLabels) return hideTip();
    const el = block && why.has(block) ? block : null;
    if (!el) return hideTip();
    let tip = document.getElementById(TIP_ID);
    if (!tip) {
      tip = document.createElement("div");
      tip.id = TIP_ID;
      document.documentElement.appendChild(tip);
    }
    tip.textContent = why.get(el);
    tip.style.left = Math.min(e.clientX + 12, window.innerWidth - 340) + "px";
    tip.style.top = Math.min(e.clientY + 12, window.innerHeight - 60) + "px";
  }
  function hideTip() {
    const tip = document.getElementById(TIP_ID);
    if (tip) tip.remove();
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    for (const k of Object.keys(DEFAULTS)) if (changes[k]) settings[k] = changes[k].newValue;
    settings.intent = cleanIntent(settings.intent);
    const keys = Object.keys(changes);
    if (keys.every((k) => k === "scheme" || k === "focusToday" || k === "shortcut")) return;
    const wasLocked = document.documentElement.classList.contains("attention-locked");
    document.documentElement.classList.toggle("attention-locked", isLocked());
    if (wasLocked !== isLocked()) {
      // Into Blackout puts back anything being revealed; out of it reveals what's under the pointer.
      if (hoveredBlock) engine.hover(hoveredBlock, !isLocked());
      if (focusedBlock && focusedBlock !== hoveredBlock) engine.hover(focusedBlock, !isLocked() && document.activeElement !== document.body);
    }
    // The strength step only restyles; anything else re-reads the page.
    if (keys.every((k) => k === "recentIntents" || k === "hoverLock")) return;
    if (settings.enabled && keys.every((k) => k === "intensity" || k === "recentIntents" || k === "hoverLock")) {
      applyLevel();
      return;
    }
    if (changes.intent) {
      // A new focus starts fresh: hand changes were about the old one.
      overrides.clear();
      undoStack.length = 0;
    }
    // Turning off keeps the page "on" so fadeOff can ease it back; anything else re-reads it fresh.
    if ((changes.enabled && settings.enabled) || changes.intent || changes.sentenceFocus) document.documentElement.classList.remove("attention-on");
    run();
  });

  // Focus time for the popup's "today" count: only while Attention is on and this tab is showing.
  // Counted from the top page, every 15 s, stored per local day.
  if (window === window.top) {
    let lastTick = performance.now();
    setInterval(() => {
      const now = performance.now(), dt = Math.min(20000, now - lastTick);
      lastTick = now;
      if (!settings.enabled || document.visibilityState !== "visible") return;
      const d = new Date(), day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      chrome.storage.local.get({ focusToday: null }, ({ focusToday }) => {
        const ms = (focusToday && focusToday.day === day ? focusToday.ms : 0) + dt;
        chrome.storage.local.set({ focusToday: { day, ms } });
      });
    }, 15000);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg && msg.type === "attention:stats") reply({ ...stats, enabled: settings.enabled });
    // Peek (held in the popup): show the page with no dimming until released.
    if (msg && msg.type === "attention:peek" && settings.enabled) {
      document.documentElement.classList.toggle("attention-peek", !!msg.on);
      engine.peek(!!msg.on);
      painter.setVisible(!msg.on);
      if (marks) marks.style.visibility = msg.on ? "hidden" : "";
      reply({ ok: true });
    }
  });

  document.addEventListener("mousemove", onHover, { passive: true });
  // Also when something new appears under a still pointer (a hover preview fading in).
  document.addEventListener("mouseover", onHover, { passive: true });
  // On window, capture phase: runs before any of the page's own click handlers.
  window.addEventListener("click", onClick, true);
  const noteInput = () => { lastInput = performance.now(); };
  document.addEventListener("pointerdown", noteInput, { capture: true, passive: true });
  // The person's own shortcut (picked in the popup; Chrome can't change chrome.commands keys from code).
  // It works on normal pages; Alt+Shift+A (the manifest command) keeps working everywhere.
  let shortcut = null;
  chrome.storage.local.get({ shortcut: null }, (r) => { shortcut = r.shortcut; });
  chrome.storage.onChanged.addListener((c, area) => { if (area === "local" && c.shortcut) shortcut = c.shortcut.newValue || null; });
  window.addEventListener("keydown", (e) => {
    const k = shortcut;
    // Only real key presses: a page can fake key events to switch Attention off.
    if (!k || !e.isTrusted || e.repeat || e.code !== k.code) return;
    if (e.ctrlKey !== !!k.ctrl || e.altKey !== !!k.alt || e.shiftKey !== !!k.shift || e.metaKey !== !!k.meta) return;
    e.preventDefault(); e.stopPropagation();
    chrome.storage.local.get({ enabled: false }, ({ enabled }) => chrome.storage.local.set({ enabled: !enabled }));
  }, { capture: true });
  document.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " " || e.key === "Escape") noteInput(); }, { capture: true, passive: true });
  // Keyboard users: whatever has focus is lifted like a hovered block.
  document.addEventListener("focusin", (e) => {
    const block = e.target.closest && e.target.closest(`[${ATTR}]`);
    if (focusedBlock && focusedBlock !== block && !isLocked()) engine.hover(focusedBlock, false);
    focusedBlock = block;
    if (block && !isLocked()) engine.hover(block, true);
  });
  window.addEventListener("scroll", () => { lastScroll = performance.now(); }, { passive: true });
  window.addEventListener("resize", relayout, { passive: true });
  window.addEventListener("load", relayout);
  if (document.fonts) {
    document.fonts.ready.then(relayout);
    document.fonts.addEventListener("loadingdone", relayout);
  }
  if (typeof ResizeObserver !== "undefined") {
    // Images loading or fonts swapping move text around; re-measure the lines.
    const ro = new ResizeObserver(relayout);
    const startRo = () => document.body && ro.observe(document.body);
    if (document.body) startRo(); else document.addEventListener("DOMContentLoaded", startRo);
  }

  // Tell the toolbar which theme the browser is in, so the icon stays visible.
  try {
    const scheme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    chrome.storage.local.get({ scheme: "" }, (s) => { if (s.scheme !== scheme) chrome.storage.local.set({ scheme }); });
  } catch (_) { /* not critical */ }

  chrome.storage.local.get(DEFAULTS, (stored) => {
    settings = { ...DEFAULTS, ...stored };
    settings.intent = cleanIntent(settings.intent);
    document.documentElement.classList.toggle("attention-locked", !!isLocked());
    run();
    watch();
  });
})();

/*
 * Attention sentence focus: inside paragraphs that stay visible, fade the
 * sentences that aren't about the focus.
 *
 * Uses the CSS Custom Highlight API, which paints text ranges without changing
 * the page's HTML at all. Links, layout, copy/paste and sites that re-render
 * their own text (React and friends) keep working untouched.
 *
 * Highlights can only change text colour (not opacity), so each faded piece of
 * text is painted in its own colour made see-through. One highlight per
 * distinct text colour on the page.
 */
(function (root) {
  "use strict";

  // Which blocks get sentence focus: running text, not code, tables or titles.
  const TEXT_BLOCK_TAGS = new Set(["P", "LI", "BLOCKQUOTE", "DD", "DIV", "SECTION", "ARTICLE", "UL", "OL", "TD", "FIGCAPTION"]);
  // Text in these is never read or painted. Inline code is read: it often holds the focus word.
  const SKIP_INSIDE = "script, style, textarea, input, select, button, [contenteditable=''], [contenteditable=true], svg";
  // shorter than this, a block is a line or two and isn't worth splitting.
  const MIN_CHARS = 80;
  const PREFIX = "attention-fade-";

  function supported(win) {
    return !!(win.CSS && win.CSS.highlights && win.Highlight);
  }

  /** Text nodes of `block` in reading order, with their offsets in the joined text. */
  function textNodes(block) {
    const doc = block.ownerDocument;
    const walker = doc.createTreeWalker(block, 4 /* NodeFilter.SHOW_TEXT */);
    const nodes = [];
    let text = "";
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const parent = n.parentElement;
      if (!parent || parent.closest(SKIP_INSIDE)) continue;
      nodes.push({ node: n, start: text.length, end: text.length + n.nodeValue.length });
      text += n.nodeValue;
    }
    return { nodes, text };
  }

  function eligible(block) {
    if (!TEXT_BLOCK_TAGS.has(block.tagName)) return false;
    if (block.matches(SKIP_INSIDE) || block.matches("pre, code") || block.querySelector("pre, table")) return false;
    return (block.textContent || "").trim().length >= MIN_CHARS;
  }

  /**
   * Work out which character ranges of `block` to fade.
   * @returns {{node: Text, start: number, end: number}[]} pieces of text nodes
   */
  function fadedPieces(block, terms, scorer, topicTerms) {
    if (!eligible(block)) return [];
    const { nodes, text } = textNodes(block);
    const ranges = scorer.splitSentences(text);
    if (ranges.length < 2) return [];
    const bright = scorer.scoreSentences(ranges.map((r) => text.slice(r.start, r.end)), terms, topicTerms);
    const pieces = [];
    ranges.forEach((r, i) => {
      if (bright[i]) return;
      for (const n of nodes) {
        const s = Math.max(r.start, n.start);
        const e = Math.min(r.end, n.end);
        if (e > s && n.node.nodeValue.slice(s - n.start, e - n.start).trim()) {
          pieces.push({ node: n.node, start: s - n.start, end: e - n.start, sentence: i });
        }
      }
    });
    return pieces;
  }

  /**
   * Paints faded sentences for a set of blocks. Keeps per-block ranges so
   * hovering a block can bring its sentences back.
   */
  function createPainter(doc) {
    const win = doc.defaultView;
    const byBlock = new Map(); // block -> [{range, name}]
    const colorNames = new Map(); // "rgb(...)" -> highlight name
    let alpha = 0.2; // off-topic sentences (brand: 20%)
    let hoverAlpha = 0.5; // while their paragraph is hovered (brand: 50%)
    let visible = true;
    let styleEl = null;

    function nameFor(color) {
      if (!colorNames.has(color)) colorNames.set(color, PREFIX + colorNames.size);
      return colorNames.get(color);
    }

    function fadeColor(color, k) {
      const m = color.match(/rgba?\(([^)]+)\)/);
      if (!m) return `rgba(128, 128, 128, ${k})`;
      const [r, g, b, a = "1"] = m[1].split(/[,\s/]+/).filter(Boolean);
      return `rgba(${r}, ${g}, ${b}, ${(parseFloat(a) * k).toFixed(2)})`;
    }

    function writeStyles() {
      if (!styleEl) {
        styleEl = doc.createElement("style");
        styleEl.id = "attention-ext-sentence-style";
        (doc.head || doc.documentElement).appendChild(styleEl);
      }
      let css = "";
      for (const [color, name] of colorNames) {
        css += `::highlight(${name}) { color: ${fadeColor(color, alpha)}; }\n`;
        css += `::highlight(${name}-h) { color: ${fadeColor(color, hoverAlpha)}; }\n`;
      }
      styleEl.textContent = css;
    }

    function rebuild() {
      const groups = new Map();
      if (!visible) {
        for (const name of colorNames.values()) {
          win.CSS.highlights.delete(name);
          win.CSS.highlights.delete(name + "-h");
        }
        return;
      }
      for (const entries of byBlock.values()) {
        for (const { range, name } of entries) {
          const key = entries.hidden ? name + "-h" : name;
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(range);
        }
      }
      for (const base of colorNames.values()) {
        for (const name of [base, base + "-h"]) {
          const ranges = groups.get(name);
          if (ranges && ranges.length) win.CSS.highlights.set(name, new win.Highlight(...ranges));
          else win.CSS.highlights.delete(name);
        }
      }
    }

    return {
      /** Fade off-focus sentences in `blocks`. Returns how many sentences were faded. */
      paint(blocks, terms, scorer, topicTerms) {
        this.clear();
        if (!supported(win)) return 0;
        let count = 0;
        for (const block of blocks) {
          const pieces = fadedPieces(block, terms, scorer, topicTerms);
          if (!pieces.length) continue;
          const entries = pieces.map((p) => {
            const range = doc.createRange();
            range.setStart(p.node, p.start);
            range.setEnd(p.node, p.end);
            return { range, name: nameFor(win.getComputedStyle(p.node.parentElement).color) };
          });
          byBlock.set(block, entries);
          count += new Set(pieces.map((p) => p.sentence)).size;
        }
        writeStyles();
        rebuild();
        return count;
      },
      /** Lift a block's faded sentences to the hover strength, or back to the base. */
      reveal(block, on) {
        const entries = byBlock.get(block);
        if (!entries || !!entries.hidden === !!on) return;
        entries.hidden = !!on;
        rebuild();
      },
      /** Hide the highlights but keep the ranges (redaction draws them instead). */
      setVisible(v) {
        visible = !!v;
        if (supported(win)) rebuild();
      },
      /** Off-topic sentence ranges per block, from the last paint. */
      rangesByBlock() {
        const out = new Map();
        for (const [block, entries] of byBlock) out.set(block, entries.map((e) => e.range));
        return out;
      },
      setStrength(a) {
        alpha = a;
        if (styleEl) writeStyles();
      },
      /** Lift faded sentences towards full colour (0 = brand 20%/50%, 1 = normal text), for the power-off fade. */
      setLift(k) {
        alpha = 0.2 + 0.8 * k;
        hoverAlpha = 0.5 + 0.5 * k;
        if (styleEl) writeStyles();
      },
      has(block) {
        return byBlock.has(block);
      },
      clear() {
        alpha = 0.2;
        hoverAlpha = 0.5;
        byBlock.clear();
        if (supported(win)) {
          for (const name of colorNames.values()) {
            win.CSS.highlights.delete(name);
            win.CSS.highlights.delete(name + "-h");
          }
        }
      },
    };
  }

  const api = { fadedPieces, createPainter, eligible, supported };
  root.Attention = Object.assign(root.Attention || {}, { sentences: api });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);

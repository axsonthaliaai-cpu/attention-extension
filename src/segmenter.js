/*
 * Attention segmenter: splits a page into non-overlapping "blocks" and
 * extracts the plain features the scorer needs.
 *
 * A block is the smallest unit we dim or keep as one piece: a paragraph, a
 * list item, a small card, an image, a nav bar. Blocks never nest, so dimming
 * one never dims another twice.
 */
(function (root) {
  "use strict";

  const SKIP_TAGS = new Set([
    "SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "LINK", "META", "HEAD", "BR", "HR", "SVG",
  ]);
  // Kept whole: splitting them up makes no sense to a reader.
  const ATOMIC_TAGS = new Set([
    "NAV", "FOOTER", "IFRAME", "INS", "EMBED", "OBJECT", "VIDEO", "AUDIO", "IMG", "PICTURE",
    "CANVAS", "FIGURE", "TABLE", "PRE", "BLOCKQUOTE", "FORM", "P", "H1", "H2", "H3", "H4",
    "H5", "H6", "DL",
  ]);
  const INLINE_TAGS = new Set([
    "A", "ABBR", "B", "BDI", "BDO", "CITE", "CODE", "DATA", "DFN", "EM", "I", "KBD", "LABEL",
    "MARK", "Q", "S", "SAMP", "SMALL", "SPAN", "STRONG", "SUB", "SUP", "TIME", "U", "VAR", "WBR",
  ]);
  // under this many characters, a container (card, short list item) is one block.
  const CARD_MAX_CHARS = 280;
  // a repeated media card (video tile, product tile) stays one block up to
  // this size, so its picture and its title always get the same treatment. Sites
  // pad cards with hidden tooltip text, so this is more than CARD_MAX_CHARS.
  const MEDIA_CARD_MAX_CHARS = 900;
  const MEDIA_CARD_MIN_PEERS = 3;
  const MEDIA_SEL = "img,video,picture,canvas,iframe";
  const MIN_CHARS = 2;

  // class/id/aria words that usually mean "not the content".
  const BOILERPLATE_ROLES = {
    navigation: "navigation", banner: "a site header", contentinfo: "a footer",
    complementary: "a sidebar", search: "a search box",
  };
  const BOILERPLATE_TAGS = { NAV: "navigation", ASIDE: "a sidebar", FOOTER: "a footer" };
  // Matched against whole words of class/id/aria-label, split on "-", "_",
  // spaces and camelCase, so "SharedMarkdownContent" is not "share buttons"
  // and "header" is not "ad".
  const BOILERPLATE_HINTS = [
    [/ (ad|ads|advert|adverts|advertisement|sponsor|sponsored|promo|promoted|dfp|taboola|outbrain)( |$)/, "an ad"],
    [/ (cookie|cookies|consent|gdpr)( |$)/, "a cookie banner"],
    [/ (newsletter|subscribe|signup|paywall)( |$)| sign up( |$)/, "a sign-up prompt"],
    [/ (related|recommended|recommendations|trending|popular|upsell)( |$)| most read( |$)| you may( |$)| also bought( |$)| more stories( |$)| hot network( |$)/, "recommendations"],
    [/ (comment|comments|disqus|discussion|replies)( |$)/, "comments"],
    [/ (sidebar|rail)( |$)| side bar( |$)/, "a sidebar"],
    [/ (share|sharing|social)( |$)/, "share buttons"],
    [/ (breadcrumb|breadcrumbs|menu|navbar|masthead)( |$)| site nav( |$)/, "navigation"],
  ];
  // an ancestor holding more than this share of the page's text is a
  // layout wrapper, so its class names say nothing about the block.
  const WRAPPER_TEXT_SHARE = 0.5;

  function hintWords(s) {
    return " " + s
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .split(/[^A-Za-z0-9]+/)
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
  }


  function isHidden(el) {
    if (!el.getClientRects || el.getClientRects().length === 0) {
      // display:contents elements have no box but their children do.
      const cs = el.ownerDocument.defaultView.getComputedStyle(el);
      return cs.display !== "contents";
    }
    const cs = el.ownerDocument.defaultView.getComputedStyle(el);
    return cs.visibility === "hidden";
  }

  function normText(s) {
    return (s || "").replace(/\s+/g, " ").trim();
  }

  function makeTextCache() {
    const cache = new Map();
    return function textOf(el) {
      if (cache.has(el)) return cache.get(el);
      let t;
      if (el.tagName === "IMG") t = el.getAttribute("alt") || "";
      else t = normText(el.textContent);
      cache.set(el, t);
      return t;
    };
  }

  function hasBlockChildren(el) {
    for (const c of el.children) {
      if (!INLINE_TAGS.has(c.tagName) && !SKIP_TAGS.has(c.tagName)) return true;
    }
    return false;
  }

  function headedChildren(el) {
    let n = 0;
    for (const c of el.children) {
      if (/^H[1-6]$/.test(c.tagName)) continue;
      if (c.querySelector("h1,h2,h3,h4,h5,h6")) n++;
    }
    return n;
  }

  function hasOwnText(el) {
    for (const n of el.childNodes) {
      if (n.nodeType === 3 && n.nodeValue.trim().length > MIN_CHARS) return true;
    }
    return false;
  }

  /**
   * Media cards: the elements that repeat side by side (at least 3 siblings of
   * the same tag, each with a picture), like video tiles in a feed. Each one is
   * found by walking up from its pictures to the first such repeating element.
   * Returns the cards and every element that contains one.
   */
  function findMediaCards(rootEl) {
    const cards = new Set();
    const holders = new Set();
    const peerCount = new Map();
    function peers(n) {
      const p = n.parentElement;
      if (!p) return 0;
      const key = p;
      let byTag = peerCount.get(key);
      if (!byTag) {
        byTag = new Map();
        for (const c of p.children) {
          if (c.matches(MEDIA_SEL) || c.querySelector(MEDIA_SEL)) byTag.set(c.tagName, (byTag.get(c.tagName) || 0) + 1);
        }
        peerCount.set(key, byTag);
      }
      return byTag.get(n.tagName) || 0;
    }
    for (const m of rootEl.querySelectorAll(MEDIA_SEL)) {
      for (let n = m.parentElement; n && n !== rootEl; n = n.parentElement) {
        if (cards.has(n)) break;
        if (peers(n) >= MEDIA_CARD_MIN_PEERS) {
          cards.add(n);
          break;
        }
      }
    }
    for (const c of cards) {
      for (let n = c.parentElement; n && !holders.has(n); n = n.parentElement) holders.add(n);
    }
    return { cards, holders };
  }

  /** Split the subtree under `rootEl` into blocks. */
  function segment(rootEl, opts) {
    const options = Object.assign({ ignore: null }, opts);
    const textOf = makeTextCache();
    const blocks = [];
    const { cards, holders } = findMediaCards(rootEl);

    function isMedia(el) {
      return /^(IMG|VIDEO|PICTURE|CANVAS|IFRAME|EMBED|OBJECT|AUDIO)$/.test(el.tagName);
    }

    function visit(el) {
      if (SKIP_TAGS.has(el.tagName)) return;
      if (options.ignore && options.ignore(el)) return;
      if (isHidden(el)) return;

      const text = textOf(el);
      const hasMedia = isMedia(el) || !!el.querySelector("img,video,picture,canvas,iframe");
      if (text.length < MIN_CHARS && !hasMedia) return;

      // A repeated media card is one block: its picture and title go together.
      if (cards.has(el) && text.length <= MEDIA_CARD_MAX_CHARS) {
        blocks.push(el);
        return;
      }
      const atomic = ATOMIC_TAGS.has(el.tagName) || el.getAttribute("role") === "navigation";
      const leaf = !hasBlockChildren(el);
      // A short container is one card, unless it holds several headed sections
      // (e.g. a sidebar with "Related" and "Trending" boxes) or a row of media
      // cards (a "Shorts" shelf), which are judged one by one.
      const small = text.length <= CARD_MAX_CHARS && el !== rootEl && headedChildren(el) < 2 && !holders.has(el);
      // Mixed loose text and block children: can't dim the text alone, keep whole.
      const mixed = !leaf && hasOwnText(el);

      if (atomic || leaf || small || mixed) {
        blocks.push(el);
        return;
      }
      for (const child of el.children) visit(child);
    }

    visit(rootEl);
    return { blocks, textOf, cards };
  }

  /**
   * Why `el` looks like page chrome, or null. Ancestors that contain the main
   * content, or most of the page's text, are layout wrappers and are skipped:
   * a wrapper's class name must not condemn everything inside it.
   */
  function boilerplateReason(el, stopAt, ctx) {
    const main = ctx && ctx.main;
    const bodyLen = (ctx && ctx.bodyLen) || 0;
    const textOf = ctx && ctx.textOf;
    for (let n = el; n && n !== stopAt && n.nodeType === 1; n = n.parentElement) {
      if (n !== el) {
        if (main && n.contains(main)) continue;
        if (textOf && bodyLen && textOf(n).length > WRAPPER_TEXT_SHARE * bodyLen) continue;
      }
      if (BOILERPLATE_TAGS[n.tagName]) return BOILERPLATE_TAGS[n.tagName];
      // <header> inside an article belongs to the article.
      if (n.tagName === "HEADER" && !n.closest("article,main,[role=main]")) return "a site header";
      if (n.tagName === "INS" || n.tagName === "IFRAME") return "an ad or embed";
      const role = n.getAttribute("role");
      if (role && BOILERPLATE_ROLES[role]) return BOILERPLATE_ROLES[role];
      const raw = `${n.id || ""} ${typeof n.className === "string" ? n.className : ""} ${n.getAttribute("aria-label") || ""}`;
      if (raw.trim()) {
        const words = hintWords(raw) + " ";
        for (const [re, why] of BOILERPLATE_HINTS) if (re.test(words)) return why;
      }
      const pos = n.ownerDocument.defaultView.getComputedStyle(n).position;
      if (pos === "fixed") return "a floating overlay";
    }
    return null;
  }

  // ---- UI protection: things you use, not things you read ----
  const UI_POPUP_ROLES = new Set(["dialog", "alertdialog", "menu", "menubar", "listbox", "tooltip"]);
  const UI_NAV_ROLES = new Set(["navigation", "tablist", "toolbar", "search", "banner"]);
  const CONTROL_SEL = "button,input,select,textarea,label,[role=button],[role=tab],[role=menuitem],[role=option],[role=switch],[role=checkbox],[role=radio],[role=combobox],[role=searchbox]";
  // a block this short that is mostly buttons and fields is a control strip.
  const CONTROL_MAX_CHARS = 160;
  const CONTROL_SHARE = 0.6;
  // a pinned bar this close to the top of the window, this wide, is the top bar.
  const TOP_BAR_MAX_TOP = 140;
  const TOP_BAR_MIN_WIDTH = 0.5;

  // A link styled as a button (its own fill or border, rounded): "Join the waitlist".
  function isButtonLink(el) {
    if (el.tagName !== "A") return false;
    const cs = el.ownerDocument.defaultView.getComputedStyle(el);
    const fill = cs.backgroundColor && !/rgba\(0, 0, 0, 0\)|transparent/.test(cs.backgroundColor);
    const border = parseFloat(cs.borderTopWidth) > 0;
    const padded = parseFloat(cs.paddingLeft) >= 6 && parseFloat(cs.paddingTop) >= 4;
    return (fill || border) && padded;
  }

  function isControl(el) {
    return el.matches(CONTROL_SEL) || isButtonLink(el);
  }

  /** Share of a block's text that sits in buttons, fields and tabs (0..1). */
  function controlShare(el, textOf) {
    const total = textOf(el).length;
    if (isControl(el)) return 1;
    let inControls = 0, n = 0;
    for (const c of el.querySelectorAll(CONTROL_SEL + ",a")) {
      if (c.tagName === "A" && !c.matches(CONTROL_SEL) && !isButtonLink(c)) continue;
      if (c.parentElement && c.parentElement.closest(CONTROL_SEL) && el.contains(c.parentElement.closest(CONTROL_SEL))) continue;
      n++;
      inControls += textOf(c).length;
    }
    if (!total) return n ? 1 : 0;
    return Math.min(1, inControls / total);
  }

  /**
   * Why `el` is part of the page's controls (menus, dialogs, search, the top
   * bar, navigation, buttons), or null. These are never dimmed: you need them
   * to use the page, whatever your focus.
   *   ctx.opened(el) -> true for things that appeared right after you clicked
   *   ctx.textOf, ctx.main, ctx.bodyLen as for boilerplateReason
   */
  function uiReason(el, stopAt, ctx) {
    const c = ctx || {};
    const doc = el.ownerDocument;
    const win = doc.defaultView;
    const vw = win.innerWidth || 1;
    function nodeReason(n, wrapper) {
      if (c.opened && c.opened(n)) return "something you opened";
      const role = n.getAttribute("role");
      if (n.tagName === "DIALOG" || n.getAttribute("aria-modal") === "true" || n.hasAttribute("popover") ||
          (role && UI_POPUP_ROLES.has(role))) return "a menu or dialog";
      if (n.id && doc.querySelector(`[aria-expanded="true"][aria-controls~="${CSS.escape(n.id)}"]`)) return "something you opened";
      if (wrapper) return null;
      if (role && UI_NAV_ROLES.has(role)) return role === "search" ? "search" : role === "banner" ? "the top bar" : "navigation";
      if (n.tagName === "NAV") return "navigation";
      if (n.tagName === "HEADER" && !n.closest("article,main,[role=main]")) return "the top bar";
      if (n.tagName === "FORM" && n.querySelector("input[type=search],input[name=q],input[name=search_query],[role=searchbox]")) return "search";
      const pos = win.getComputedStyle(n).position;
      if (pos === "fixed" || pos === "sticky") {
        const r = n.getBoundingClientRect();
        if (r.top <= TOP_BAR_MAX_TOP && r.width >= TOP_BAR_MIN_WIDTH * vw && r.height < 0.4 * (win.innerHeight || 1)) return "the top bar";
        // A pinned panel made of links and buttons (side menu, dropdown) is a menu;
        // one made of prose is a pop-up and stays dimmable.
        if (c.textOf && (linkRatio(n, c.textOf) > 0.6 || controlShare(n, c.textOf) > CONTROL_SHARE)) return "a menu";
      }
      return null;
    }
    for (let n = el; n && n !== stopAt && n.nodeType === 1; n = n.parentElement) {
      const wrapper = n !== el && ((c.main && n.contains(c.main)) ||
        (c.textOf && c.bodyLen && c.textOf(n).length > WRAPPER_TEXT_SHARE * c.bodyLen));
      const why = nodeReason(n, wrapper);
      if (why) return why;
    }
    // Wrappers with a single child (a popup container around its dropdown).
    for (let d = el.firstElementChild; d && d.parentElement.childElementCount === 1; d = d.firstElementChild) {
      const why = nodeReason(d, false);
      if (why) return why;
    }
    if (c.textOf) {
      const len = c.textOf(el).length;
      if (len <= CONTROL_MAX_CHARS && controlShare(el, c.textOf) >= CONTROL_SHARE) return "buttons";
    }
    const active = doc.activeElement;
    if (active && active !== doc.body && el.contains(active) && active.matches("input,textarea,select,[contenteditable]")) return "where you are typing";
    return null;
  }

  /**
   * The page's primary content region: <main>/<article>/[role=main], else the
   * element holding the most paragraph text (a tiny "reader mode").
   */
  function findMain(doc) {
    const explicit = doc.querySelector("main, [role=main]");
    if (explicit) return explicit;
    const articles = doc.querySelectorAll("article");
    if (articles.length === 1) return articles[0];
    const tally = new Map();
    for (const p of doc.querySelectorAll("p")) {
      const len = normText(p.textContent).length;
      if (len < 40) continue;
      const parent = p.parentElement;
      if (parent) tally.set(parent, (tally.get(parent) || 0) + len);
      const grand = parent && parent.parentElement;
      if (grand) tally.set(grand, (tally.get(grand) || 0) + len / 2);
    }
    let best = null, bestScore = 0;
    for (const [el, s] of tally) if (s > bestScore) { best = el; bestScore = s; }
    return best;
  }

  /** Text of the nearest heading that precedes `el` within its section. */
  function headingFor(el, textOf, stopAt, cards) {
    if (/^H[1-6]$/.test(el.tagName)) return "";
    for (let n = el; n && n !== stopAt; n = n.parentElement) {
      for (let s = n.previousElementSibling; s; s = s.previousElementSibling) {
        // The title of the card next door is not a heading for this one.
        if (cards && cards.has(s)) continue;
        // Same for a sibling built the same way (a feature card next to this one).
        if (s.tagName === n.tagName && s.className && s.className === n.className && !/^H[1-6]$/.test(s.tagName)) continue;
        if (/^H[1-6]$/.test(s.tagName)) return textOf(s);
        const inner = s.querySelectorAll ? s.querySelectorAll("h1,h2,h3,h4,h5,h6") : [];
        if (inner.length) return textOf(inner[inner.length - 1]);
      }
    }
    return "";
  }

  function linkRatio(el, textOf) {
    const total = textOf(el).length;
    if (!total) return 0;
    let linked = 0;
    const links = el.tagName === "A" ? [el] : el.querySelectorAll("a");
    for (const a of links) linked += textOf(a).length;
    return Math.min(1, linked / total);
  }

  /**
   * Segment the document and extract scorer features for every block.
   * @returns {{el: Element, features: object}[]}
   */
  function analyze(doc, opts) {
    const body = doc.body;
    const { blocks, textOf, cards } = segment(body, opts);
    const main = findMain(doc);
    const h1 = doc.querySelector("h1");
    const pageText = `${doc.title || ""} ${h1 ? textOf(h1) : ""}`;
    const ctx = { main, textOf, bodyLen: textOf(body).length, opened: opts && opts.opened };
    return blocks.map((el) => ({
      el,
      features: {
        text: textOf(el),
        headingText: headingFor(el, textOf, body, cards),
        pageText,
        inMain: !!(main && (main === el || main.contains(el))),
        boilerplate: boilerplateReason(el, body, ctx),
        linkRatio: linkRatio(el, textOf),
        ui: uiReason(el, body, ctx),
        card: cards.has(el),
        pageHeadline: !!(h1 && (el === h1 || (el.contains(h1) && textOf(el).length <= textOf(h1).length + 40))),
      },
    }));
  }

  const api = { segment, analyze, findMain, boilerplateReason, uiReason, findMediaCards, hintWords, CARD_MAX_CHARS };
  root.Attention = Object.assign(root.Attention || {}, { segmenter: api });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);

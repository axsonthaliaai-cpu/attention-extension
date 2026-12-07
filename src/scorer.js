/* Attention scorer: labels each part of the page as on-topic, related or off-topic. */
(function (root) {
  "use strict";

  const STOPWORDS = new Set((
    "a an the and or but of to in on for with without at by from into about as is are be been " +
    "was were it its this that these those i me my we our you your how what why when where which " +
    "who do does did doing can could should would will just get got using use vs versus " +
    "learn learning understand read reading research researching find finding look looking " +
    "fix fixing solve solving debug debugging buy buying shop shopping compare comparing best " +
    "good top new guide tutorial help work working on want need some more most " +
    "off every each one all any other same also only just like very much many then than there here " +
    "into out up not no yes so if else"
  ).split(/\s+/));

  const WEIGHTS = {
    own: 0.55,
    heading: 0.2,
    mainBase: 0.15,
    mainPage: 0.25,
    boilerplate: 0.35,
    linkDense: 0.15,
    topic: 0.2,
  };
  const THRESHOLDS = { core: 0.35, related: 0.18 };
  const PARTIAL_MATCH_EXPONENT = 1.5;
  const ALWAYS_DISTRACTION = new Set([
    "an ad", "an ad or embed", "a cookie banner", "a sign-up prompt", "a floating overlay", "share buttons",
  ]);
  const LINK_DENSE_RATIO = 0.6;
  const TOPIC_STOPWORDS = new Set((
    "second minute hour day week month year ago today yesterday view viewer watch watching like " +
    "comment reply share subscribe subscriber follow follower min read post posted updat video live " +
    "stream play episode part official channel"
  ).split(/\s+/));

    function stem(word) {
    let w = word;
    if (w.length > 5 && w.endsWith("ing")) w = w.slice(0, -3);
    else if (w.length > 4 && w.endsWith("ed")) w = w.slice(0, -2);
    else if (w.length > 4 && w.endsWith("ies")) w = w.slice(0, -3) + "y";
    else if (w.length > 3 && w.endsWith("es") && /(ss|sh|ch|x)es$/.test(w)) w = w.slice(0, -2);
    else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
    if (w.length > 4 && w.endsWith("ll")) w = w.slice(0, -1);
    return w;
  }

    function tokenize(text) {
    if (!text) return [];
    const out = [];
    const raw = String(text).match(/[A-Za-z][A-Za-z0-9]*|[0-9]+/g) || [];
    for (const word of raw) {
      const lower = word.toLowerCase();
      if (STOPWORDS.has(lower)) continue;
      out.push(stem(lower));
      const noDigits = lower.replace(/[0-9]+$/, "");
      if (noDigits !== lower && noDigits.length > 2) out.push(stem(noDigits));
      const parts = word.split(/(?<=[a-z0-9])(?=[A-Z])/);
      if (parts.length > 1) {
        for (const p of parts) if (!STOPWORDS.has(p.toLowerCase())) out.push(stem(p.toLowerCase()));
      }
    }
    return out.filter((t) => t.length > 1 && !STOPWORDS.has(t));
  }

    function intentTerms(intent) {
    return Array.from(new Set(tokenize(intent)));
  }

    function coverage(terms, text) {
    if (!terms.length || !text) return 0;
    const have = new Set(tokenize(text));
    let hit = 0;
    for (const t of terms) if (have.has(t)) hit++;
    return hit / terms.length;
  }

    function scoreBlock(f, terms, topicTerms) {
    const reasons = [];
    let score = 0;

    const own = coverage(terms, f.text);
    if (own > 0) {
      score += WEIGHTS.own * Math.pow(own, PARTIAL_MATCH_EXPONENT);
      reasons.push(`mentions ${Math.round(own * 100)}% of focus words`);
    } else if (topicTerms && topicTerms.length && !f.boilerplate) {
      const have = new Set(tokenize(f.text));
      const shared = topicTerms.filter((w) => have.has(w));
      if (shared.length) {
        score += WEIGHTS.topic;
        reasons.push(`uses words the page uses with the focus (${shared.slice(0, 3).join(", ")})`);
      }
    }

    const heading = f.card ? 0 : coverage(terms, f.headingText);
    if (heading > 0) {
      score += WEIGHTS.heading * heading;
      reasons.push("under a heading about the focus");
    }

    if (f.inMain) {
      const page = coverage(terms, f.pageText);
      const pageBoost = terms.length ? (f.card ? 0 : page) : 1;
      score += WEIGHTS.mainBase + WEIGHTS.mainPage * pageBoost;
      reasons.push(pageBoost > 0 ? "main content of a page about the focus" : "main content");
    }

    if (f.boilerplate) {
      score -= WEIGHTS.boilerplate;
      reasons.push(`looks like ${f.boilerplate}`);
    }

    if (f.linkRatio > LINK_DENSE_RATIO) {
      score -= WEIGHTS.linkDense;
      reasons.push("mostly links");
    }

    if (f.ui && (f.ui === "something you opened" || !f.boilerplate || !ALWAYS_DISTRACTION.has(f.boilerplate) || f.boilerplate === "a floating overlay")) {
      return { label: "ui", score: Math.round(score * 1000) / 1000, reasons: [`part of the page's controls (${f.ui}), never dimmed`] };
    }

    let label = "distraction";
    if (score >= THRESHOLDS.core) label = "core";
    else if (score >= THRESHOLDS.related) label = "related";
    if (f.boilerplate && ALWAYS_DISTRACTION.has(f.boilerplate)) {
      label = "distraction";
      reasons.push("never the focus");
    } else if (f.boilerplate && label === "core") {
      label = "related";
      reasons.push("page chrome is capped at related");
    }
    if (f.pageHeadline && label === "distraction" && !f.boilerplate) {
      label = "related";
      reasons.push("the page's headline is only softened");
    }
    if (!reasons.length) reasons.push("nothing ties it to the focus");

    return { label, score: Math.round(score * 1000) / 1000, reasons };
  }

    const ABBREVIATION_END = /\b(dr|mr|mrs|ms|prof|st|vs|etc|e\.g|i\.e|approx|no|fig)\.\s*$/i;
  function splitSentences(text) {
    const out = [];
    if (typeof Intl !== "undefined" && Intl.Segmenter) {
      const seg = new Intl.Segmenter("en", { granularity: "sentence" });
      for (const s of seg.segment(text)) {
        if (!s.segment.trim()) continue;
        const prev = out[out.length - 1];
        if (prev && ABBREVIATION_END.test(text.slice(prev.start, prev.end))) prev.end = s.index + s.segment.length;
        else out.push({ start: s.index, end: s.index + s.segment.length });
      }
      return out;
    }
    const re = /[^.!?]+(?:[.!?]+["')\]]*\s*|$)/g;
    let m;
    while ((m = re.exec(text)) && m[0]) {
      if (m[0].trim()) out.push({ start: m.index, end: m.index + m[0].length });
    }
    return out;
  }

    function pageTopicTerms(texts, terms, opts) {
    const o = Object.assign({ minBlocks: 2, max: 30 }, opts);
    if (!terms.length) return [];
    const focus = new Set(terms);
    const df = new Map();
    const offDf = new Map();
    let on = 0, off = 0;
    for (const t of texts) {
      const hit = coverage(terms, t) > 0;
      if (hit) on++;
      else off++;
      const into = hit ? df : offDf;
      for (const w of new Set(tokenize(t))) {
        if (focus.has(w) || w.length < 3 || /^[0-9]+$/.test(w) || TOPIC_STOPWORDS.has(w)) continue;
        into.set(w, (into.get(w) || 0) + 1);
      }
    }
    const specific = ([w, n]) => (offDf.get(w) || 0) < 2 || (offDf.get(w) || 0) / off < 0.5 * (n / on);
    return [...df.entries()]
      .filter(([, n]) => n >= o.minBlocks)
      .filter(specific)
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
      .slice(0, o.max)
      .map(([w]) => w);
  }

    function scoreSentences(sentences, terms, topicTerms) {
    const topic = topicTerms || [];
    const hits = sentences.map((s) => coverage(terms, s) > 0 || (topic.length > 0 && coverage(topic, s) > 0));
    if (!terms.length || !hits.some(Boolean) || sentences.length < 2) return sentences.map(() => true);
    const bright = [];
    hits.forEach((hit, i) => bright.push(hit || (i > 0 && bright[i - 1] && startsWithReference(sentences[i]))));
    return bright;
  }

  function startsWithReference(sentence) {
    return /^\s*["'(]?(it|its|this|that|these|those|they|their|them|he|she|such|here|then|so|also)\b/i.test(sentence);
  }

  const api = { splitSentences, scoreSentences, pageTopicTerms, tokenize, intentTerms, coverage, scoreBlock, WEIGHTS, THRESHOLDS, STOPWORDS, ALWAYS_DISTRACTION };
  root.Attention = Object.assign(root.Attention || {}, { scorer: api });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);

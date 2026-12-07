// Popup: sets what you're here for and how strongly. The page shows the rest.
const DEFAULTS = { enabled: false, intent: "", intensity: 70, showLabels: false, sentenceFocus: true, hoverLock: false, recentIntents: [] };
// Strength steps (brand): Soft 30, Focus 70, Blackout 100. Blackout also means no hover reveal.
const LEVELS = [
  { v: 30, help: "A gentle fade. Hover to read." },
  { v: 70, help: "Blurs the rest. Hover to peek." },
  { v: 100, help: "Just your thing. No peeking." },
];
const RECENT_MAX = 4;
const $ = (id) => document.getElementById(id);
let state = { ...DEFAULTS };

function stepFor(intensity) {
  let best = 0;
  LEVELS.forEach((l, i) => { if (Math.abs(l.v - intensity) < Math.abs(LEVELS[best].v - intensity)) best = i; });
  return best;
}

function showStep(i) {
  document.querySelectorAll("#seg button").forEach((b) => b.setAttribute("aria-pressed", String(+b.dataset.v === i)));
  $("thumb").style.transform = `translateX(${i * 100}%)`;
  const blackout = i === 2;
  const locked = blackout || !!state.hoverLock;
  const lk = $("lock");
  lk.setAttribute("aria-pressed", String(locked));
  lk.disabled = blackout;
  lk.querySelector("span").textContent = locked ? "Locked" : "Unlocked";
  lk.title = blackout ? "Blackout is always locked" : locked ? "Locked: hovering won't reveal dimmed parts. Click to unlock." : "Click to lock: hovering won't reveal dimmed parts";
  $("help").textContent = locked && !blackout ? LEVELS[i].help.replace(/ Hover to (read|peek)\./, " Locked, no peeking.") : LEVELS[i].help;
}

function showPill(on) {
  const pw = $("pw");
  pw.setAttribute("aria-pressed", String(on));
  pw.setAttribute("aria-label", on ? "Attention is on. Turn off" : "Attention is off. Turn on");
  pw.title = on ? "Turn off" : "Turn on";
}

function showPower(on, opts) {
  $("pop").classList.toggle("off", !on);
  if (!on) drawArt();
  if (!(opts && opts.keepPill)) showPill(on);
  if (!on) showSheet(false);
}

function showSheet(open) {
  $("gear").setAttribute("aria-pressed", String(open));
  $("sheet").classList.toggle("on", open);
  $("sheet").setAttribute("aria-hidden", String(!open));
}

function showRecent() {
  const box = $("recent");
  box.textContent = "";
  for (const r of state.recentIntents.filter((r) => r && r !== state.intent).slice(0, RECENT_MAX)) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = r;
    b.title = `Focus on “${r}”`;
    b.addEventListener("click", () => startFocus(r));
    box.appendChild(b);
  }
}

function showStats(s) {
  const t = $("fbt"), fb = t.parentElement;
  fb.classList.remove("paused");
  t.textContent = "";
  if (!s) {
    fb.classList.add("paused");
    t.textContent = "Reload this page to use Attention here.";
    return;
  }
  if (!state.enabled) {
    fb.classList.add("paused");
    t.textContent = "Paused for now.";
    return;
  }
  const total = (s.core || 0) + (s.related || 0) + (s.distraction || 0);
  const kept = s.core || 0;
  $("k-kept").textContent = kept;
  $("k-dim").textContent = total - kept;
  $("k-you").textContent = s.byYou || 0;
  showFocusTime();
  // Under 10% kept usually means the focus words don't match this page.
  if (total >= 5 && kept / total < 0.1) t.textContent = "Hiding almost everything. Try something broader?";
}

// Minutes focused today (counted by the page while Attention is on and the tab is showing).
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function showFocusTime() {
  chrome.storage.local.get({ focusToday: null }, ({ focusToday }) => {
    const ms = focusToday && focusToday.day === today() ? focusToday.ms : 0;
    const m = Math.floor(ms / 60000);
    $("k-time").textContent = m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
  });
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab && tab.id ? tab : null;
}

async function refreshStats() {
  const tab = await activeTab();
  if (!tab) return showStats(null);
  chrome.tabs.sendMessage(tab.id, { type: "attention:stats" }, (s) => {
    if (chrome.runtime.lastError || !s) return showStats(null);
    showStats(s);
  });
}

function startFocus(intent) {
  const text = String(intent).trim().slice(0, 200);
  // Newest first, no duplicates; one extra slot because the current focus isn't shown as a chip.
  const recentIntents = [text, ...state.recentIntents.filter((r) => r.toLowerCase() !== text.toLowerCase())].filter(Boolean).slice(0, RECENT_MAX + 1);
  state = { ...state, intent: text, enabled: !!text || state.enabled, recentIntents };
  $("intent").value = text;
  chrome.storage.local.set({ intent: text, enabled: state.enabled, recentIntents });
  showPower(state.enabled);
  showRecent();
}

chrome.storage.local.get(DEFAULTS, (s) => {
  state = { ...DEFAULTS, ...s, recentIntents: Array.isArray(s.recentIntents) ? s.recentIntents : [] };
  $("intent").value = state.intent;
  showStep(stepFor(state.intensity));
  $("sentenceFocus").setAttribute("aria-pressed", String(!!state.sentenceFocus));
  // First paint without animation.
  $("pop").classList.add("still");
  showPower(state.enabled);
  requestAnimationFrame(() => requestAnimationFrame(() => $("pop").classList.remove("still")));
  showRecent();
  refreshStats();
  if (state.enabled) $("intent").focus();
});

$("intent").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    startFocus(e.target.value);
  }
});
$("intent").addEventListener("change", (e) => { if (e.target.value.trim() !== state.intent) startFocus(e.target.value); });

// Power: a black curtain drops from the header to turn off, and rises back to turn on (spec section 2).
// Off artwork: a slowly rotating 3D plexus cluster. Pulses start at nodes in a fixed seeded order and
// spread hop by hop along the links, with sparks on the edges; the cluster breathes and ripples
// (brand/code/plexus.js). On power-on it distorts and collapses into the centre as it fades.
let face = null, faceSize = "", artScatter = 0, artTween = null, artLoop = 0;
function drawArt() {
  const cover = $("cover"), W = cover.clientWidth, H = cover.clientHeight;
  if (!W || !H) return;
  const art = $("art");
  if (faceSize !== `${W}x${H}`) {
    faceSize = `${W}x${H}`;
    art.width = W * 2;
    art.height = H * 2;
    art.style.width = `${W}px`;
    art.style.height = `${H}px`;
    face = makePlexus(W, H, 7);
  }
  if (!artLoop) artLoop = requestAnimationFrame(artFrame);
}
function artFrame(now) {
  artLoop = 0;
  const cover = $("cover"), W = cover.clientWidth, H = cover.clientHeight, ctx = $("art").getContext("2d");
  if (artTween) {
    const k = Math.min(1, (now - artTween.t0) / artTween.dur);
    artScatter = artTween.from + (artTween.to - artTween.from) * artTween.ease(k);
    if (k >= 1) artTween = null;
  }
  ctx.setTransform(2, 0, 0, 2, 0, 0);
  // grow (= scatter) twists, wobbles, blurs and collapses the network into the centre while it fades;
  // power-off plays it in reverse.
  drawPlexus(ctx, face, W, H, REDUCED ? 0 : now / 1000, artScatter);
  // Idle drift only while off; stop drawing once it's on.
  if ($("pop").classList.contains("off") || artTween) artLoop = requestAnimationFrame(artFrame);
}
function tweenArt(to, dur, ease) {
  artTween = { from: artScatter, to, dur, ease, t0: performance.now() };
  drawArt();
}
// The popup settles its size after first paint, so redraw at the real size.
new ResizeObserver(() => { if ($("pop").classList.contains("off")) drawArt(); }).observe($("cover"));

const ROWS = ".panel .q, .panel .field, .panel .recent button, .panel .lk, .panel .seg, .panel .help, .panel .fb";
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
let busy = false;
const easeInOut2 = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
const easeOut2 = (t) => 1 - (1 - t) * (1 - t);
const easeOut3 = (t) => 1 - (1 - t) ** 3;
const easeInOut3 = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

// The pill never shows an unreadable mid-state: its content fades out (70 ms), the background
// cross-fades (200 ms), and the new label fades in after 100 ms.
function swapPill(on) {
  const pw = $("pw");
  const draw = () => { pw.classList.remove("undraw", "draw"); void pw.offsetWidth; pw.classList.add("draw"); setTimeout(() => pw.classList.remove("draw"), 500); };
  if (on) { showPill(true); draw(); return; }
  pw.classList.remove("draw"); pw.classList.add("undraw");
  setTimeout(() => { showPill(false); draw(); }, 300);
}

// The curtain is the header itself growing: same 8px inset and 14px corners, only its height moves
// (52 = header, T = full). Its own shadow fades in as it leaves the header and out before the bottom,
// and rows grey continuously from their distance to the edge. onEdge(h, k, e, greyRows) runs each frame.
function greyRow(el, g) {
  if (g <= 0) { el.style.filter = ""; el.style.opacity = ""; return; }
  el.style.filter = `grayscale(${g}) contrast(${1 - 0.5 * g}) brightness(${1 + 0.12 * g})`;
  el.style.opacity = String(1 - 0.55 * g);
}
function runCurtain(from, to, dur, ease, delay, onEdge, done) {
  const pop = $("pop"), pour = document.createElement("div");
  pour.className = "pour";
  pop.append(pour);
  const T = pop.clientHeight - 16, top = pop.getBoundingClientRect().top + 8;
  const a = from === "top" ? 52 : T, b = to === "top" ? 52 : T;
  let rows = null;
  const greyRows = () => { rows = [...pop.querySelectorAll(ROWS)].map((el) => ({ el, y: el.getBoundingClientRect().top - top })); };
  const paint = (h) => {
    pour.style.height = `${h}px`;
    const k = Math.min(1, Math.max(0, Math.min((h - 52) / 40, (T - h) / 40)));
    pour.style.boxShadow = k > 0 ? `0 ${10 * k}px ${26 * k}px rgba(17,17,17,${0.28 * k})` : "none";
    if (rows) for (const r of rows) greyRow(r.el, Math.min(1, Math.max(0, (h + 56 - r.y) / 56)));
  };
  paint(a);
  const t0 = performance.now();
  const step = (now) => {
    const k = Math.min(1, Math.max(0, (now - t0 - delay) / dur)), e = ease(k), h = a + (b - a) * e;
    onEdge(h, k, e, greyRows);
    paint(h);
    if (k < 1) return requestAnimationFrame(step);
    done(() => {
      pour.remove();
      if (rows) for (const r of rows) greyRow(r.el, 0);
    });
  };
  requestAnimationFrame(step);
}

function setEnabled(on) {
  if (busy || state.enabled === on) return;
  state.enabled = on;
  const pop = $("pop"), pw = $("pw"), gear = $("gear");
  if (!on) {
    // The page comes back at once. In the popup the gear fades, the black curtain drops from the header
    // (rows greying as its edge nears), the pill swaps near the end, then the network unfolds from the centre.
    chrome.storage.local.set({ enabled: false });
    showSheet(false);
    if (REDUCED) { showPower(false); refreshStats(); return; }
    busy = true;
    pop.classList.add("draining");
    let swapped = false, rowsReady = false;
    runCurtain("top", "bottom", 600, easeInOut2, 60, (h, k, e, greyRows) => {
      if (!rowsReady) { rowsReady = true; greyRows(); }
      if (!swapped && k >= 0.85) { swapped = true; swapPill(false); }
    }, (cleanup) => {
      // Landed: snap to off under the curtain; the network unfolds back out of the centre.
      pop.classList.add("snap");
      artScatter = 1;
      showPower(false, { keepPill: true });
      pop.classList.remove("draining");
      cleanup();
      void pop.offsetWidth;
      tweenArt(0, 650, easeOut3);
      requestAnimationFrame(() => requestAnimationFrame(() => pop.classList.remove("snap")));
      refreshStats();
      busy = false;
    });
    return;
  }
  if (REDUCED) {
    chrome.storage.local.set({ enabled: true });
    showPower(true);
    refreshStats();
    $("intent").focus();
    return;
  }
  // On: the pill presses and the light swells to fill the page, then fades. Under a full black curtain everything switches on
  // (rows greyed), then the curtain shrinks back into the header; rows light up and the gear fades in.
  busy = true;
  pw.classList.add("press");
  setTimeout(() => pw.classList.remove("press"), 120);
  pop.classList.add("scattering");
  tweenArt(1, 420, easeInOut3);
  setTimeout(() => {
    pop.classList.add("snap");
    gear.style.opacity = "0";
    let ready = false;
    runCurtain("bottom", "top", 520, easeOut2, 0, (h, k, e, greyRows) => {
      if (!ready) {
        ready = true;
        showPower(true, { keepPill: true });
        pop.classList.remove("scattering");
        swapPill(true);
        greyRows();
        void pop.offsetWidth;
        requestAnimationFrame(() => requestAnimationFrame(() => pop.classList.remove("snap")));
      }
      gear.style.opacity = String(e);
    }, (cleanup) => {
      cleanup();
      gear.removeAttribute("style");
      chrome.storage.local.set({ enabled: true });
      refreshStats();
      busy = false;
      $("intent").focus();
    });
  }, 320);
}
$("pw").addEventListener("click", () => setEnabled(!state.enabled));
$("gear").addEventListener("click", () => showSheet($("gear").getAttribute("aria-pressed") !== "true"));
// No back arrow (mockup): the gear toggles the sheet, and Esc closes it.
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !e.defaultPrevented && $("gear").getAttribute("aria-pressed") === "true") showSheet(false); });
$("version").textContent = chrome.runtime.getManifest().version;
// Privacy, feedback and social links go live once their addresses are set in data-url.
// Only https (and mailto for feedback) addresses open; anything else is ignored.
const safeUrl = (u) => { try { return ["https:", "mailto:"].includes(new URL(u).protocol); } catch (_) { return false; } };
for (const id of ["privacy-link", "feedback-link", "linkedin-link", "youtube-link", "website-link"]) {
  const a = $(id);
  if (!a.dataset.url) a.title = (a.title ? a.title + ": " : "") + "Coming soon";
  a.addEventListener("click", (e) => { e.preventDefault(); if (safeUrl(a.dataset.url)) chrome.tabs.create({ url: a.dataset.url }); });
}

$("seg").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  const i = +b.dataset.v;
  showStep(i);
  state.intensity = LEVELS[i].v;
  chrome.storage.local.set({ intensity: LEVELS[i].v });
});

$("lock").addEventListener("click", () => {
  state.hoverLock = !state.hoverLock;
  chrome.storage.local.set({ hoverLock: state.hoverLock });
  showStep(stepFor(state.intensity));
});

for (const id of ["sentenceFocus"]) {
  $(id).addEventListener("click", () => {
    const on = $(id).getAttribute("aria-pressed") !== "true";
    $(id).setAttribute("aria-pressed", String(on));
    chrome.storage.local.set({ [id]: on });
  });
}

// Shortcut picker. Chrome won't let an extension change its own chrome.commands keys, so a picked combo
// is stored as `shortcut` and the content script listens for it; Alt+Shift+A (the manifest command) stays.
const MAC = /Mac/.test(navigator.platform);
const KEYNAMES = { Space: "Space", Period: ".", Comma: ",", Slash: "/", Semicolon: ";", Quote: "'", BracketLeft: "[", BracketRight: "]", Backslash: "\\", Minus: "-", Equal: "=", Backquote: "`", ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→" };
const keyName = (code) => KEYNAMES[code] || code.replace(/^Key|^Digit|^Numpad/, "");
const comboKeys = (k) => [k.ctrl && (MAC ? "⌃" : "Ctrl"), k.meta && (MAC ? "⌘" : "Win"), k.alt && (MAC ? "⌥" : "Alt"), k.shift && (MAC ? "⇧" : "Shift"), keyName(k.code)].filter(Boolean);
const DEFAULT_COMBO = { alt: true, shift: true, code: "KeyA" };
const sameCombo = (a, b) => a.code === b.code && !!a.ctrl === !!b.ctrl && !!a.alt === !!b.alt && !!a.shift === !!b.shift && !!a.meta === !!b.meta;
// Combos Chrome or the OS keeps for itself (pages never see them) or that people use all day.
const TAKEN = ["ctrl:KeyT", "ctrl:KeyW", "ctrl:KeyN", "ctrl:KeyC", "ctrl:KeyV", "ctrl:KeyX", "ctrl:KeyZ", "ctrl:KeyA", "ctrl:KeyF", "ctrl:KeyL", "ctrl:KeyR", "ctrl:KeyP", "ctrl:KeyS", "ctrl:KeyQ", "ctrl+shift:KeyT", "ctrl+shift:KeyN", "ctrl+shift:KeyW", "ctrl:Tab", "ctrl+shift:Tab"];
const takenKey = (k) => { const m = (k.ctrl || k.meta ? "ctrl" : "") + (k.shift ? "+shift" : "") + (k.alt ? "+alt" : ""); return TAKEN.includes(m.replace(/^\+/, "") + ":" + k.code); };
let combo = null, recording = false;
function showCombo(k, pop) {
  const box = $("caps"), btn = $("shortcut");
  box.textContent = "";
  if (!k) { box.textContent = "Not set"; btn.setAttribute("aria-label", "Change shortcut, now not set"); return; }
  const keys = comboKeys(k);
  for (const t of keys) { const kb = document.createElement("kbd"); kb.textContent = t; box.appendChild(kb); }
  btn.setAttribute("aria-label", "Change shortcut, now " + keys.join("+"));
  if (pop) { btn.classList.remove("set"); void btn.offsetWidth; btn.classList.add("set"); setTimeout(() => btn.classList.remove("set"), 600); }
}
function hint(html) { $("khint").innerHTML = html || ""; }
function stopRec() { recording = false; $("shortcut").classList.remove("rec"); }
// The manifest command's real keys, in case the person changed it on chrome://extensions/shortcuts.
function commandCombo(cb) {
  if (!(chrome.commands && chrome.commands.getAll)) return cb(DEFAULT_COMBO);
  chrome.commands.getAll((cmds) => {
    const c = (cmds || []).find((x) => x.name === "toggle-focus");
    if (!c || !c.shortcut) return cb(null);
    const parts = c.shortcut.includes("+") ? c.shortcut.split("+") : [...c.shortcut];
    const last = parts.pop();
    const k = { code: /^[A-Z]$/.test(last) ? "Key" + last : /^[0-9]$/.test(last) ? "Digit" + last : last };
    for (const p of parts) { if (/Ctrl|⌃|Command|⌘/.test(p)) k[/Command|⌘/.test(p) ? "meta" : "ctrl"] = true; if (/Alt|⌥|Option/.test(p)) k.alt = true; if (/Shift|⇧/.test(p)) k.shift = true; }
    cb(k);
  });
}
function loadCombo() {
  chrome.storage.local.get({ shortcut: null }, (r) => {
    if (r.shortcut) { combo = r.shortcut; showCombo(combo); }
    else commandCombo((k) => { combo = k; showCombo(k); });
  });
}
loadCombo();
$("shortcut").addEventListener("click", () => {
  if (recording) { stopRec(); hint(""); showCombo(combo); return; }
  recording = true; hint("Press your keys"); $("shortcut").classList.add("rec");
});
document.addEventListener("keydown", (e) => {
  if (!recording) return;
  e.preventDefault(); e.stopPropagation();
  if (e.key === "Escape") { stopRec(); hint(""); showCombo(combo); return; }
  if (/^(Shift|Control|Alt|Meta|OS|CapsLock|Tab|Enter|Backspace)$/.test(e.key) && !(e.key === "Tab" && (e.ctrlKey || e.altKey))) return;
  const k = { ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey, code: e.code };
  if (!k.ctrl && !k.alt && !k.shift && !k.meta) { hint("Add Alt, Ctrl or Shift"); return; }
  // Shift + a letter just types a capital, so it needs Alt, Ctrl or ⌘ too.
  if (!k.ctrl && !k.alt && !k.meta && /^(Key|Digit|Space|Period|Comma|Slash|Semicolon|Quote|Bracket|Backslash|Minus|Equal|Backquote)/.test(k.code)) { hint("Add Alt or Ctrl too"); return; }
  if (takenKey(k)) { hint('Taken by Chrome. Try another, or <a href="#" id="kchrome">set it in Chrome</a>'); const a = $("kchrome"); a.addEventListener("click", (ev) => { ev.preventDefault(); chrome.tabs.create({ url: "chrome://extensions/shortcuts" }); }); return; }
  stopRec(); hint("");
  combo = k;
  // Picking the built-in combo again means "use Chrome's own command"; storing it too would toggle twice.
  commandCombo((cmd) => chrome.storage.local.set({ shortcut: cmd && sameCombo(cmd, k) ? null : k }));
  showCombo(k, true);
}, { capture: true });

chrome.storage.onChanged.addListener((changes) => {
  if (changes.enabled && !busy) { state.enabled = changes.enabled.newValue; showPower(state.enabled); }
  setTimeout(refreshStats, 150);
});

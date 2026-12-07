/*
 * Attention service worker: keeps the toolbar icon in step with focus mode.
 * Both states use the solid redaction mark, so it never looks broken:
 * on = full contrast (black on light toolbars, paper on dark ones) plus a
 * small "live" dot beside the middle bar; off = the same mark in muted grey,
 * no dot.
 */
const SIZES = [16, 32, 48, 128];

function iconSet(name) {
  return Object.fromEntries(SIZES.map((s) => [s, `icons/${name}-${s}.png`]));
}

function refresh() {
  chrome.storage.local.get({ enabled: false, scheme: "light" }, ({ enabled, scheme }) => {
    const name = (enabled ? "on" : "off") + (scheme === "dark" ? "-dark" : "");
    chrome.action.setIcon({ path: iconSet(name) });
    chrome.action.setTitle({ title: enabled ? "Attention: focus is on" : "Attention: focus is off" });
  });
}

chrome.runtime.onInstalled.addListener(refresh);
chrome.runtime.onStartup.addListener(refresh);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.enabled || changes.scheme)) refresh();
});

// Keyboard shortcut (Alt+Shift+A by default): turn focus on and off.
chrome.commands.onCommand.addListener((command) => {
  if (command !== "toggle-focus") return;
  chrome.storage.local.get({ enabled: false }, ({ enabled }) => chrome.storage.local.set({ enabled: !enabled }));
});

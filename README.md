# Attention

**Tell Attention what you're here for. It fades everything else on the page.**

Attention is a Chrome extension for reading with focus. Type a topic, such as "climate policy", "learn React useEffect" or "restart a Kubernetes pod". Attention then dims the parts of the page that don't match: ads, sidebars, recommended stories and off-topic paragraphs. What you came for stays sharp, and it all happens live as you browse.

![A news homepage with Attention off and on: the climate stories stay sharp, everything else fades](docs/images/before-after.png)

## Features

- **One focus, any page.** Type what you're here for. Your last few topics show as chips, so you can switch with a tap.
- **Three strengths.** Soft gives a gentle fade. Focus blurs the rest. Blackout leaves only your topic readable.
- **Hover to peek.** Point at a dimmed part to read it, then move on and it fades back. Lock the strength if you don't want any peeking.
- **You have the final say.** Ctrl+click (⌘+click on a Mac) any part to keep it or dim it. Plain clicks work as usual.
- **Fade off-topic sentences (beta).** Even inside paragraphs you keep, sentences that wander off topic fade quietly.
- **Keyboard shortcut.** Alt+Shift+A turns it on or off. You can pick your own shortcut in Settings.
- **Private by design.** Everything happens in your browser. Nothing you read is sent anywhere.

<p align="center">
  <img src="docs/images/popup-off.png" width="280" alt="Attention popup when off">
  &nbsp;&nbsp;
  <img src="docs/images/popup-on.png" width="280" alt="Attention popup when on: topic, strength and today's stats">
  &nbsp;&nbsp;
  <img src="docs/images/popup-settings.png" width="280" alt="Attention settings">
</p>

## Install

Attention isn't on the Chrome Web Store yet. Until it is, you can load it yourself in about two minutes:

1. On this page, click the green **Code** button, then **Download ZIP**. Unzip it. (Or `git clone` this repository.)
2. In Chrome, go to `chrome://extensions`.
3. Turn on **Developer mode** (top-right corner).
4. Click **Load unpacked** and choose the unzipped folder, the one that contains `manifest.json`.
5. Click the puzzle-piece icon in Chrome's toolbar and pin **Attention**.

Pages that were already open need one reload. When you download a newer version, go back to `chrome://extensions` and click the reload arrow on the Attention card.

## How to use it

<img src="docs/images/power.gif" width="300" align="right" alt="Turning Attention on and off">

1. **Turn it on.** Click the Attention icon, then the power button. It starts off, so pages look normal until you ask.
2. **Say what you're here for.** Type a topic under "I'm here for" and press Enter.
3. **Pick a strength.**

   | Strength | What you see | Hover |
   | --- | --- | --- |
   | **Soft** | Off-topic parts fade a little | Reads normally |
   | **Focus** (default) | Off-topic parts blur and fade | Peeks through |
   | **Blackout** | Only your topic is readable | No peeking |

   The **Locked / Unlocked** button next to Strength turns off hover peeking at any strength.

4. **Fix anything it got wrong.** Ctrl+click (⌘+click on a Mac) a dimmed part to keep it, or a readable part to dim it. A small bar in the margin marks parts you changed. Click the bar to hand the part back to Attention. A status line at the bottom of the window confirms each change, with Undo.

<br clear="right">

![Soft, Focus and Blackout on the same page](docs/images/strengths.png)

The card at the bottom of the popup shows what happened on the current page: how many parts were kept, how many were dimmed, how many you changed yourself, and how long you've focused today.

![A part kept by hand, with its margin bar and the Undo line](docs/images/keep.png)

### Settings

Open Settings with the slider icon next to the power button.

- **Fade off-topic sentences** (beta, on by default): fades the sentences that drift off topic inside paragraphs you keep.
- **Shortcut:** click the keys, then press the combination you want. It needs Ctrl, Alt or ⌘. Chrome doesn't let extensions change their built-in shortcut, so a combination you pick works on normal web pages. Alt+Shift+A keeps working everywhere.

## How it works

When you turn Attention on, it reads the page in your browser and splits it into parts: headlines, paragraphs, cards, sidebars, ads and so on. It decides which parts belong to your topic, softly dims the rest, and keeps watching as the page changes, for example when you scroll an endless feed. Menus, search boxes and anything you just opened are never dimmed, so the page stays easy to use.

Attention only changes how the page looks, never what it says: links, layout and copy-paste work as before, and turning it off puts everything back instantly.

## Privacy

Attention runs entirely on your device.

- It doesn't send the pages you read, your topics or your settings anywhere. There are no servers, accounts, analytics or trackers.
- It asks Chrome for one permission, `storage`, to remember your settings, recent topics and today's focus time on your computer.
- It can't see Chrome's own pages (`chrome://…`) or the Chrome Web Store, because no extension can.

Full details: [docs/PRIVACY.md](docs/PRIVACY.md).

## Known limits

- Matching is by words, so a synonym may not count: "climate" won't always pick up a story that only says "emissions".
- It works in the main page, not inside embedded frames.
- Settings apply to every site. Per-site settings aren't available yet.

## Report a bug or suggest an idea

Please [open an issue](../../issues). Include:

- the page's address (if it's public),
- the topic you typed and the strength you picked,
- a screenshot of what looked wrong.

## Contributing

Bug reports and small fixes are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) first: outside contributions need a signed Contributor License Agreement before they can be merged.

There's no build step: edit the files, then click reload on the Attention card in `chrome://extensions`.

## Credits

Made with ♥ by Akash Sonthalia. The interface font is [Archivo](https://github.com/google/fonts/tree/main/ofl/archivo), bundled under the SIL Open Font License (`fonts/OFL.txt`).

## License

Copyright © 2026 Akash Sonthalia.

Attention is free software under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only). You can use, study, change and share it, but if you share a changed version, or run one for others over a network, you must release your source under the same license.

The license covers the code. It doesn't give permission to use the name "Attention" or its logo to brand another product. Any separate premium features are not part of this repository and are not open source.

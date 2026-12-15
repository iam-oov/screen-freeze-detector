# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project overview

Screen Freeze Detector (screensound) — an **Electron** desktop app (macOS + Linux) that
monitors screen zones and reacts when they freeze (consecutive captures are nearly
identical). Target use case: detecting paused/buffering videos. Beyond an audible alert it
acts as a Telegram remote control: it sends a zone image to your phone and types your text
reply back into the zone. Auto-press-Enter-on-freeze existed but was removed in 1.9.0:
Ubuntu 26.04 gates synthetic input behind a session-scoped portal permission, so an
unattended edge-triggered injection can never be trusted to deliver (see git history). An earlier
Python/tkinter version was removed once the Electron port reached parity (see git history).

The app lives entirely in `electron/`.

## Tech stack

- Electron 43, TypeScript, `pnpm` (Electron 43+ required on Linux: Electron 31's
  Chromium hit a fatal glibc 2.43 assertion when capturing certain monitors through the
  Wayland portal)
- **esbuild** bundles the renderer (`src/capture-spike.ts`, `src/overlay.ts`, `src/highlight.ts`) to IIFE
  `.js` next to the HTML. There is **no `tsc`**: types are stripped, never type-checked —
  type errors do NOT fail the build (or the tests).
- `@nut-tree-fork/nut-js` for OS-level synthetic input (click-to-focus, then type+Enter,
  Ctrl+C, or Arrow Up/Down) the main process owns; Chromium's `sendInputEvent` only reaches
  our own windows.
- Screen capture treats every monitor as one virtual desktop: `getDisplayMedia` → one
  hidden `<video>` per display → an offscreen canvas the compositor resizes to each
  requested bbox and fills by drawing the intersecting slice of every live display
  (the Electron equivalent of the old `scrot`, generalised past a single screen).
- Web Audio for the alert sound (oscillator beeps; no audio files).
- Telegram Bot API over `fetch` + `FormData`, directly from the renderer.
- `node --test` runs the assert-based `src/*.test.ts` checks (Node type-stripping).

## Run

```bash
cd electron
pnpm install
pnpm start        # builds the renderer, then launches Electron
pnpm test         # node --test over src/**/*.test.ts
pnpm build:renderer  # esbuild bundle only
pnpm dist         # electron-builder (macOS zip, ad-hoc signed) — run on the Mac
pnpm dist:linux   # electron-builder Linux .deb (version injected from ../VERSION)
```

Or `./build_deb.sh` (repo root) — a thin wrapper over `pnpm dist:linux` that prints the
install command. See `electron/README.md` for native-module build issues and permissions.

## Key files (all under `electron/`)

- `main.js` — main process: window, tray, global hotkeys, all IPC, nut.js input injection,
  and the `.env` (creds) + `settings.json` (preferences) files.
- `preload.js` — `contextBridge` exposing the `window.spike` API to the renderer.
- `capture.html` + `capture-spike.js` (bundled from `src/capture-spike.ts`) — the app
  window. `capture-spike.ts` is the renderer **and the composition root**.
- `overlay.html` + `src/overlay.ts` — the transparent overlay for zone selection / capture
  area / show, one window per display. A generic resizable-rectangle editor (one pointer
  pipeline).
- `src/domain.ts` — pure domain (see Architecture).
- `src/capture.ts` (`ScreenCapturer`), `src/sound.ts` (`WebAudioSound`),
  `src/telegram.ts` (`TelegramNotifier` + `TelegramPoller`), `src/prefs.ts`
  (`PreferencesStore` + `DiskPreferencesStore`).
- `src/update.ts` — self-update decisions (`isNewer`, `offerFrom`) and the
  `GithubUpdateFeed` adapter.
- `updater.js` — main-process side of the self-update: download, checksum and the
  per-platform install (Linux `.deb`, macOS `.app` swap).
- `scripts/adhoc-sign.js` — electron-builder `afterPack` hook that ad-hoc signs the macOS
  bundle; without it macOS treats the app as damaged and removes it.
- `../.github/workflows/release.yml` — on every `v*` tag builds the Linux `.deb` and the
  macOS `.zip` and attaches both to the GitHub release.
- `constants.js` — tunables (see Constants).
- `../VERSION` — plain-text version, read by `main.js` for the window title.

## Architecture

SOLID. A pure domain with adapters injected by the renderer composition root:

- **Domain** (`src/domain.ts`, no OS / Electron / I/O): `ZoneConfig`, `ZoneState`,
  `RMSComparator`, `FreezeMonitor`, and `stateKind` (traffic-light state vs the threshold).
- **Adapters**: `ScreenCapturer` (capture.ts) — an N-stream compositor, one `<video>` per
  monitor, that answers `grabRegion(bbox)` over the union of every display's bounds —
  `WebAudioSound` (sound.ts), `TelegramNotifier` / `TelegramPoller` (telegram.ts),
  `DiskPreferencesStore` (prefs.ts), and nut.js injection living in `main.js` (driven over
  the `run-injection` IPC).
- **Composition root**: `src/capture-spike.ts` wires the adapters, owns the zones table +
  settings UI, and drives the overlay via `main.js`. `main.js` owns the window, tray,
  hotkeys, OS input, and the config/preferences files.
- **Multi-monitor**: every `Bbox` lives in virtual-desktop DIP coordinates — the union of
  `screen.getAllDisplays().bounds`. `planDraws`/`drawnArea`/`unionBounds`/`bboxCenter`
  (capture.ts) are the pure math behind the compositor and nut.js click targeting; a
  single-monitor setup is just the degenerate case (union == the one display).

## Configuration & secrets

- Telegram credentials (`SCREENSOUND_TELEGRAM_TOKEN`, `SCREENSOUND_TELEGRAM_CHAT_ID`) are
  entered in the Settings UI and **auto-saved** to `~/.config/screensound/.env` (mode
  0600); `main.js` loads them at startup. Real env vars win over the `.env`. Never commit a
  token — `.env` is gitignored.
- User preferences (zones with their bboxes + per-zone toggles + capture zone, threshold,
  interval, consec, volume) **auto-save** (debounced) to
  `~/.config/screensound/settings.json` and restore on launch, via the `PreferencesStore`
  port. The disk adapter is meant to be swappable for a remote (per-user) one later.
- Telegram is opt-in per zone. The poller only obeys messages from the configured
  `chat_id`.

## Important constraints

- **The live renderer is `src/capture-spike.ts`** (bundled to `capture-spike.js`, loaded by
  `capture.html`). `src/capture.ts` is the `ScreenCapturer`, not the renderer.
- **No `tsc` gate** — esbuild strips types; `node --test` type-strips too. Type errors
  won't fail anything, so rely on runtime checks and the tests.
- **Freeze actions are edge-triggered.** `FreezeMonitor` fires the Telegram notify only on
  the not-frozen → frozen transition. The audible alarm is **decoupled**: a renderer timer
  (`updateAlarm`) beeps every `ALARM_REPEAT_MS` while any zone is frozen, independent of
  the capture interval (the monitor gets a no-op sound). Because actions are
  edge-triggered, enabling a toggle on an *already-frozen* zone would do nothing, so the
  app catches up once: `notifyAlreadyFrozen`.
- **nut.js injection** (in `main.js`, over `run-injection`) always clicks the zone center
  first to focus it, then does one of: paste text (via clipboard, so accented/Unicode
  survives) + Enter; Ctrl+C; Arrow Up/Down ×N; or click-only (just take focus). A 120ms
  settle after the focus click keeps the first key from being dropped; injections are
  serialized. Needs macOS Accessibility / Linux X11; the packaged Linux app runs `--no-sandbox`.
  On Ubuntu 26.04+ XWayland routes XTEST through the RemoteDesktop portal, so the first
  injection pops a "Remote Desktop — Allow Remote Interaction" dialog and every event
  before it is accepted is dropped silently. The grant lasts one app launch, and the
  injections that need it arrive over Telegram with nobody at the machine, so enabling a
  zone's Telegram toggle fires a no-op `warmup` injection to raise that dialog while the
  user is right there clicking. It is deliberately NOT tied to Start (1.8.1–1.9.0 did that
  and put the dialog in front of the user on every single Start).
- **Defocus = focus our own window.** Dropping input focus off a zone (after a typed reply
  or the `defocus` command, and after `up`/`down`) is `mainWin.focus()` over the `focus-app`
  IPC — there is no configured dead-point. Keep the app window off the watched zones, since
  focusing raises it to the front.
- **Telegram uses long-polling**, tracks an `offset`, and skips the backlog on start.
- **macOS permissions**: Screen Recording (for `getDisplayMedia`) and Accessibility (for
  nut.js). The first capture/injection prompts for them.
- **The app forces XWayland on Linux** (`--ozone-platform=x11`, in the `start` script and
  in electron-builder's `linux.executableArgs`). As a Wayland client every
  `getDisplayMedia()` goes through `xdg-desktop-portal`, which prompts on every launch and
  grants one arbitrary monitor per call, and global shortcuts never arrive. X11 keeps the
  F10 hotkey, window placement and nut.js working. The flag must be on the real command
  line: appending it via `app.commandLine.appendSwitch` in `main.js` is too late and
  crashes the GPU process (`exit_code=139`). It does NOT avoid the capture prompt any more:
  in August 2026 one X11 call returned the whole virtual desktop with no prompt, but as of
  December 2026 (GNOME 50, xdg-desktop-portal 1.21) `getDisplayMedia` and
  `desktopCapturer.getSources` go through the portal's "Share Screen" dialog even under
  X11, one 1920x1080 stream per monitor. Two bypasses were tested and discarded:
  `--disable-features=WebRTCPipeWireCapturer` still opens the dialog, and a pure X11
  environment (`XDG_SESSION_TYPE=x11`, no `WAYLAND_DISPLAY`) gives real per-display
  sources with no dialog but 100% black frames.
- **One portal pick per monitor per app session, in any order.** The `xdg-desktop-portal`
  (Wayland/GNOME) grants exactly one monitor per `getDisplayMedia()` call and never reports
  which one. When `get-displays`' `needsPicker` is true and there is more than one display,
  `acquireMissingDisplays` identifies each stream itself: after a pick, `main.js` shows a
  96px coloured marker window at the centre of every display (`show-display-markers`), the
  renderer samples the centre of the new stream and `identifyMarker` (capture.ts) maps the
  colour back to a display id. The user is never asked which monitor is which; a monitor
  picked twice is released and asked again (`EXTRA_PICKS` spare attempts), and a
  `window.confirm` only appears if the marker cannot be read within `MARKER_TIMEOUT_MS`.
  Start only acquires the displays its active zones touch. Cancelling the portal dialog
  degrades gracefully: already-captured displays keep working, zones on the rest read `—`
  (never a false "Frozen"); the `Screens` button (capture.html) drops every live stream and
  re-acquires.
- **A frozen zone blinks on screen, from OUTSIDE the zone.** While monitoring runs, every
  enabled frozen zone gets a small transparent, click-through window (`highlight.html` +
  `src/highlight.ts`, one per zone, opened by `set-zone-highlights` in `main.js`) that
  draws a blinking ring and the zone code around it. The capture stream sees that window,
  so a single highlight pixel inside a watched zone would change its frames and un-freeze
  it (an endless Frozen/OK flap). Staying outside the bbox is NOT enough: the video
  pipeline smears a saturated edge about 2px sideways (chroma subsampling), measured as a
  2px halo that un-froze a neighbour 6px away every 3s. So the ring is drawn
  `HIGHLIGHT_GUARD` (6px) outside its zone and every watched zone GROWN by that guard is
  punched out of the canvas (`highlightHoles`, capture.ts), neighbours included. A side
  with no room (screen edge, or a neighbour closer than twice the guard) is not drawn. One small window per zone, not a
  fullscreen one per display: a fullscreen window hides GNOME's top bar and holds back
  notifications. The ring waits `HIGHLIGHT_SETTLE_MS` after the window opens so an open
  animation cannot sweep it across the zone. Always on, no setting; cleared on Stop and
  while a selection overlay is open. A Telegram `ss` photo of a frozen zone shows the ring
  when the zone's capture area is larger than the zone.
- **DIP vs physical px.** `ScreenCapturer` scales each display's video pixels to its DIP
  bounds (`videoWidth / bounds.width`), so HiDPI just works from the live stream — except
  nut.js injection, which assumes `scaleFactor === 1` (true on this rig); an X11 setup with
  OS-level scaling would need physical-px conversion in `doInjection` (see the comment
  above `mouse.setPosition` in `main.js`).
- **One transparent overlay window per display, no screenshot.** Zones are drawn straight
  over the live desktop, so Select zones / Show zones / the Telegram capture area need no
  screen capture and raise no portal dialog. mutter clamps a single window to one monitor
  (a 3840x1080 window ends up 1920x1080), so `openOverlay` (main.js) opens one window per
  display. On Linux each is `fullscreen: true`: a plain display-sized transparent window is
  shrunk to the work area (1919x1048 here), leaving the top bar uncovered. Each overlay is
  sent its real content bounds as its frame, edits only the rectangles whose centre is
  inside it (`frameOwnsBbox`), clamps drawing to its own monitor, and reports its part over
  `overlay-state`; the renderer merges the parts (`mergeOverlayParts`). A zone on a display
  that is not connected is not shown and keeps its bbox untouched.
  In select mode every rectangle carries a trash button: it deletes a freshly drawn zone or
  an existing one (reported as `removed` indices), all still undone by Esc.
- **Pre-existing `settings.json` zones migrate coordinate-space-only, no schema change.**
  Zones selected on the primary/leftmost monitor keep identical bboxes; zones selected via
  the old single-monitor portal pick on a secondary display are off by that display's
  offset (e.g. +1920 on this rig) and need re-selecting. An out-of-union restored bbox
  throws in `grabRegion` (shows `—`), it does not crash.

## Constants

`electron/constants.js`: `HOTKEYS` (F10 toggle monitoring; zone selection is button-only),
`DEFAULTS` (threshold, intervalMs, consec), `ALARM_REPEAT_MS`, `ALARM_PEAK_GAIN`,
`ARROW_REPEAT_MAX` (cap for the `up`/`down` commands), and `TELEGRAM_COMMANDS` — one map of
command words (`status`, `start`, `stop`, `zones`, `defocus`, `help`, `enter`), matched with
or without a leading `/`. The zone-prefixed action commands (`z2 ctrlc`, `z2 up [n]`,
`z2 down [n]`, `z2 enter`) are parsed in `src/telegram.ts` (`parseCtrlc` / `parseArrow` /
`parseEnter`). Sound waveform params live in `src/sound.ts`; theme colors in `capture.html` CSS.

## Version management

`VERSION` (repo root, plain text) is the source of truth. `electron/main.js` reads it
(`path.join(__dirname, "..", "VERSION")`) for the window title, and the Linux `.deb` build
injects it (`electron-builder -c.extraMetadata.version=$(cat ../VERSION)`, in the
`dist:linux` script). `electron/package.json` has its own `version` field — keep it roughly
in sync by hand, but the `.deb` always takes `VERSION`. Bump by editing `VERSION`.

## Releases and self-update

- **Release = push an annotated `vX.Y.Z` tag** on the version-bump commit. The `release`
  workflow checks the tag against `VERSION`, creates the GitHub release if it does not
  exist yet (generated notes), then builds and attaches the Linux `.deb` (after running
  the tests) and the macOS arm64 `.zip`. Nothing is built or uploaded by hand. Running the
  workflow by hand (`workflow_dispatch`) builds both without publishing anything.
- **The running app only OFFERS an update.** The renderer asks
  `api.github.com/.../releases/latest` at launch and every `UPDATE_CHECK_MS` (6h) and,
  when the published tag is newer than its own version, shows an `Update to X.Y.Z` pill
  next to the version. Nothing is downloaded or installed until the user clicks it and
  confirms.
- **One click installs on a packaged app** (`install-update` in `updater.js`): download the
  installer of this platform from the release, check it against the asset's `sha256`
  digest, install, restart. `updater.js` refuses any address outside this repo's release
  downloads or with another platform's suffix.
  - Linux (`_amd64.deb`): `pkexec apt-get install` (the system asks for the password),
    then `app.relaunch()`.
  - macOS (`-arm64-mac.zip`): unzip, `codesign --verify` the new bundle, then a detached
    shell script waits for the app to exit, swaps the bundle in place (keeping the old one
    until the copy succeeds) and reopens it. A running bundle cannot replace itself.
- **macOS builds are ad-hoc signed, not Developer ID signed.** Every build is therefore a
  new identity for the privacy database: after each update macOS asks for Screen Recording
  and Accessibility again. Only a paid Apple Developer certificate would keep them. A
  download made by the app itself carries no quarantine flag, so Gatekeeper does not block
  the updated bundle; a `.zip` downloaded with a browser does get the flag, so the first
  manual install uses `curl` (or `xattr -dr com.apple.quarantine`).
- **A release that does not carry this platform's installer yet is ignored**, so the pill
  never appears during the minutes CI is still building. In a `pnpm start` run the pill
  opens the release page instead of installing (`canInstall` is `app.isPackaged` on Linux
  or macOS).
- `SCREENSOUND_UPDATE_FEED` overrides the feed address (used to test the notice against a
  local server).

## Style

- All UI text is in English. Light theme, pink/red accent (`#f5365c`).
- No comments by default — clean code (clear names, small functions) explains the WHAT.
  Reserve comments for the non-obvious WHY. Don't restate what the code already says.
- **Documentation lives in a file-header comment only, never on functions.** When a module
  deserves documentation, put one comment block at the top of the file describing its role
  and contract; do not add docstrings above (or inside) functions. Same bar as comments:
  the non-obvious WHY or contract, not a restatement of what the code says.

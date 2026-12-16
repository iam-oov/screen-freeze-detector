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
pnpm dist         # electron-builder (macOS dmg) — run on the Mac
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
  `GithubUpdateFeed` adapter; the download and install live in `main.js`.
- `../.github/workflows/release.yml` — builds the Linux `.deb` on every `v*` tag and
  attaches it to the GitHub release.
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
  survives) + Enter; Ctrl+C; Arrow Up/Down ×N; or click-only (just take focus). A `FOCUS_SETTLE_MS`
  (700ms) settle after the focus click keeps the first key from being dropped (measured: a
  Ghostty terminal got the focus event and then `\r` 0.7s later); after a paste, Enter
  waits `PASTE_SETTLE_MS` (800ms) because a terminal program pastes asynchronously: sent
  sooner, Enter submitted an empty line and the reply showed up afterwards, unsent. The
  user's previous clipboard is restored only after that Enter. Every key sequence then waits
  `KEYS_LAND_MS` (400ms) before the injection resolves: synthetic keys reach the target
  through several hops after nut.js reports them sent, and the renderer focuses our own
  window (`focusApp`) the moment a typed reply resolves, so the trailing Enter used to
  land on ourselves and the reply stayed typed but unsent (a bare `enter`, which does not
  defocus, always worked). The Linux paste chord is the terminal's own (Ctrl+Shift+V). Enter is nut.js
  `Key.Return`, never `Key.Enter`: `Key.Enter` is the KEYPAD Enter, which a terminal using
  the kitty keyboard protocol (Ghostty) reports as `CSI 57414 u` instead of `\r`, and
  Claude Code did not submit on it (measured with a raw-input logger in Ghostty). Ghostty
  also does not paste on Ctrl+V: it forwards the key and the program reads the clipboard
  itself, which is why the paste is asynchronous. Injections are
  serialized. Needs macOS Accessibility / Linux X11; the packaged Linux app runs `--no-sandbox`.
  On Ubuntu 26.04+ XWayland routes XTEST through the RemoteDesktop portal, so the first
  injection pops a "Remote Desktop — Allow Remote Interaction" dialog and every event
  before it is accepted is dropped silently. The grant lasts one app launch, and the
  injections that need it arrive over Telegram with nobody at the machine, so enabling a
  zone's Telegram toggle fires a no-op `warmup` injection to raise that dialog while the
  user is right there clicking. It is deliberately NOT tied to Start (1.8.1–1.9.0 did that
  and put the dialog in front of the user on every single Start).
- **On Linux the pointer is moved with an XTEST motion event, not by nut.js**
  (`pointer.js`). nut.js moves it with `XWarpPointer`, which under XWayland only changes
  the X server's idea of the pointer: the compositor's real pointer stays put, and the
  focus click (XTEST, which the compositor does honour) landed wherever the user had left
  the mouse, so the reply was typed into the wrong window. Measured: 9 clicks asked at
  (500,600) all landed on the resting pointer; an XTEST motion puts it on the exact pixel.
  libnut exports no XTEST motion call, so `pointer.js` sends that single event through
  libXtst from an inline `python3` helper. The X server cannot tell where the real pointer
  was, so on Linux the pointer is not put back after an injection (macOS still restores
  it). A single jump to another monitor can stop at the shared edge
  (seen with an auto-hidden dock there: the click then opened a dock app and the keys
  went to it), and the X server cannot say where the real pointer is. So before each
  click `main.js` opens a 24px transparent probe window on the target
  (`openArrivalProbe`, `probe.html`): only the compositor's real pointer can raise a mouse
  event in it. `pointer.js` repeats the motion (up to `MAX_HOPS`) until the probe reports
  the arrival, the probe is destroyed, and only then the click is sent. A pointer that
  never arrives fails the injection ("the pointer did not reach the zone") instead of
  clicking elsewhere. This bug looked like "the first Enter is ignored, the second works"
  and was first misread as a focus problem. While the RemoteDesktop grant is still being accepted, moves are dropped but queued
  clicks land on the resting pointer: one more reason the warmup must spend that first
  attempt.
- **Defocus = focus our own window.** Dropping input focus off a zone (after a typed reply
  or the `defocus` command, and after `up`/`down`) is `mainWin.focus()` over the `focus-app`
  IPC — there is no configured dead-point. Keep the app window off the watched zones, since
  focusing raises it to the front.
- **Synthetic-input permission is only requested on a click.** The app never raises the
  system "Remote Desktop" dialog on its own, not even at launch with Telegram zones
  restored: it is asked when a zone's Telegram icon is turned on or from the
  "Enable remote typing" button in the Telegram panel (`armInjection`). That first probe
  fails by design (the dialog is open), so the renderer rechecks every `ARM_RECHECK_MS`
  until the grant shows up; a recheck only presses Shift while our own window has focus.
  Until it is enabled, a remote injection is still attempted and reported as "sent, not
  verified".
- **Write buttons show where a reply will go.** Every alert and the `/zones` list carry,
  under the zone buttons, a row of `✏️ zN` buttons (`writeRows`, telegram.ts) that make
  Telegram prefill `@<bot> zN: ` in the chat input (`switch_inline_query_current_chat`, the
  only Bot API button that can write into the input). The poller strips that leading
  `@<bot>` (`stripBotMention`). They need the bot's inline mode (`/setinline` in
  @BotFather); without it Telegram rejects the message, so `postWithButtons` retries
  without that row and the status line says so. An alert is never lost to a missing row.
- **A forum group gets one topic per zone; the thread is the destination.** When
  `getChat` says the configured chat `is_forum` (`verify()` -> `forumMode`, badge
  "Connected · topics"), every Telegram-enabled zone owns a topic named
  `<code>-m<monitor>` (`zoneLabel`, code first; `monitorNumber` numbers displays left to
  right). Zones are kept in numeric code order everywhere (`compareZoneCodes`: table,
  `settings.json`, `/status`, buttons). Telegram itself lists topics by latest activity
  and the Bot API cannot reorder or pin them; topics are only created highest code first
  so a fresh list reads z1, z2, z3 from the top. The
  topic id and name live on the zone and in `settings.json` (`ZonePrefs.topic`). `topicFor`
  creates the topic on first use and renames it when the zone moves to another monitor;
  a topic exists only while the app runs and its zone is active with Telegram on
  (`ownsTopic`): removing the zone, switching it off, turning its Telegram icon off,
  "Reset to defaults" or closing the app DELETES the topic with its messages; the next
  launch creates it again. On close, `main.js` holds the window (`before-close` /
  `ready-to-close`, `CLOSE_GRACE_MS` at most) while the renderer deletes them; a topic that
  could not be deleted keeps its link and is reused on the next launch (`removeTopic`
  falls back to closing it when the bot lacks the "Delete messages" right). A zone's
  alert and `ss` photo go to its topic with no buttons at all, and after each one
  `sendToZone` clears the topic's pinned list (`unpinTopic`): a bot post in a freshly
  created topic shows up pinned although the app never pins, and the user wants none: inside the topic, `enter`
  or any text already goes to that zone. A message written inside a topic is rewritten by `scopeToZone` into the prefixed form the router already
  parses (`ctrlc` -> `z3 ctrlc`, free text -> `z3: text`), so a prefix typed there never
  redirects. A forum group never falls back to an implicit zone (`pickTarget`): a
  message in a topic that no zone owns, or in General without a prefix, is refused with a
  note. The flat chat's "last tapped, else last frozen zone" fallback once typed a reply
  written in a stale `z2` topic into `z3`. The Bot API cannot list topics, so a stale one
  can only be removed by hand; the zone-to-topic link is saved the moment the topic is
  created, so closing the app right after cannot orphan it. Confirmations go back to the thread the message came from (`replyThread`;
  the poller awaits each command so that context cannot interleave). A send that answers
  "message thread not found" recreates the topic once (`sendToZone`). The bot must be a
  group admin with Manage Topics, which also lets it read every message; in a group every
  member can command the app. A private chat keeps the flat flow unchanged.
- **An image sent to the chat is saved and its path is typed.** A photo, or an image sent
  as a file, cannot be typed into a zone: the poller hands it over with its caption
  (`imageOf`), the renderer downloads it (`downloadFile`, the Bot API serves up to 20 MB)
  and `main.js` saves it as `tg-<time>-<n>.<ext>` under `~/.cache/screensound/inbox`
  (`save-inbox-image`, which accepts only that name pattern). What gets typed is the
  caption followed by the file path (`withAttachment`), through the same routing as text,
  so a topic or a `zN:` prefix in the caption addresses the zone. Files older than
  `INBOX_KEEP_DAYS` are removed at launch. An album arrives as one message per image.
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
  with no room (screen edge, or a neighbour closer than twice the guard) is not drawn. The window itself has a hole over the zone (`win.setShape` with the four
  bands of `highlightShape`): `setIgnoreMouseEvents` alone is not enough, the compositor
  still delivered clicks over the zone to the transparent window (measured: 0 of 3
  synthetic clicks reached the terminal below). One small window per zone, not a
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
  workflow checks the tag against `VERSION`, runs the tests, builds the `.deb`, creates the
  GitHub release if it does not exist yet (generated notes) and attaches the installer.
  Nothing has to be built or uploaded by hand.
- **The running app only OFFERS an update.** The renderer asks
  `api.github.com/.../releases/latest` at launch and every `UPDATE_CHECK_MS` (6h) and,
  when the published tag is newer than its own version, shows an `Update to X.Y.Z` pill
  next to the version. Nothing is downloaded or installed until the user clicks it and
  confirms.
- **One click installs on the packaged Linux app** (`install-update` in `main.js`):
  download the `.deb` attached to the release, check it against the asset's `sha256`
  digest, `pkexec apt-get install` (the system asks for the password), then relaunch.
  `main.js` refuses any download address outside this repo's release downloads.
- **A release with no `.deb` yet is ignored by the packaged Linux app**, so the pill never
  appears during the minutes CI is still building. On macOS and in a `pnpm start` run the
  pill opens the release page instead of installing (`canInstall` is
  `linux && app.isPackaged`).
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

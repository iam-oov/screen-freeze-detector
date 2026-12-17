# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project overview

Screen Freeze Detector (screensound) is an **Electron** desktop app (Linux first, macOS
supported) that watches rectangular zones of the screen and reacts when one freezes, which
means that consecutive captures of it are nearly identical. It started as a detector for
paused or buffering videos; its main use today is watching terminal sessions (for example
Claude Code agents) that stopped and wait for input.

On a freeze the app beeps, blinks a frame around the zone on screen and sends the zone's
image to Telegram. Telegram is also the remote control: a reply written on the phone is
typed into the zone, and an image sent to the chat is handed to the zone as a file path.

Two features were removed on purpose and must not come back without a new reason:

- Auto-press-Enter-on-freeze (removed in 1.9.0): Ubuntu 26.04 gates synthetic input behind
  a permission dialog, so an unattended injection cannot be trusted to arrive.
- The Python/tkinter version, removed once the Electron port reached parity.

The app lives entirely in `electron/`.

## Tech stack

- Electron 43, TypeScript, `pnpm` 12. Electron 43 or newer is required on Linux: the
  Chromium of Electron 31 hit a fatal glibc 2.43 assertion when capturing certain monitors
  through the Wayland portal.
- **esbuild** bundles the renderer entry points (`src/capture-spike.ts`, `src/overlay.ts`,
  `src/highlight.ts`, `src/preview.ts`) to IIFE `.js` files next to the HTML. There is **no `tsc`**: types are
  stripped, never checked, so a type error fails neither the build nor the tests.
- `@nut-tree-fork/nut-js` for OS-level synthetic input (click, keys), owned by the main
  process. Chromium's `sendInputEvent` only reaches our own windows.
- Screen capture: `getDisplayMedia`, one hidden `<video>` per display, composed on an
  offscreen canvas.
- Web Audio for the alarm (oscillator beeps, no audio files).
- Telegram Bot API over `fetch` + `FormData`, directly from the renderer.
- `node --test` runs the assert-based `src/*.test.ts` files (Node strips the types).
- GitHub Actions builds the Linux installer on every version tag.

## Run

```bash
cd electron
pnpm install
pnpm start           # builds the renderer, then launches Electron
pnpm test            # node --test over src/**/*.test.ts
pnpm build:renderer  # esbuild bundle only
pnpm dist:linux      # Linux .deb, version taken from ../VERSION
pnpm dist            # macOS dmg, run on the Mac
```

`./build_deb.sh` (repo root) wraps `pnpm dist:linux` and prints the install command.

`pnpm install` needs `electron/pnpm-workspace.yaml` (`allowBuilds: esbuild`): pnpm 12
reads build permissions only from there. Electron downloads its binary the first time it
runs, not at install.

## Key files (all under `electron/` unless noted)

- `main.js`: main process. Window, tray, global hotkey, every IPC handler, synthetic
  input, the overlay / highlight / preview / marker / probe windows, the self-update install, and the
  config files.
- `preload.js`: `contextBridge` exposing the `window.spike` API to every renderer.
- `pointer.js`: moves the OS pointer for synthetic input (see "Synthetic input").
- `capture.html` + `src/capture-spike.ts`: the app window. `capture-spike.ts` is the
  renderer **and the composition root**.
- `overlay.html` + `src/overlay.ts`: the transparent zone editor, one window per display.
- `highlight.html` + `src/highlight.ts`: the blinking frame around a frozen zone.
- `preview.html` + `src/preview.ts` + `preview-geometry.js`: the interactive yellow floating
  frame toggled from a row's eye icon, allowing live resize and move of detection and capture
  zones while keeping the interior click-through.
- `probe.html`: a tiny window that tells whether the real pointer reached a point.
- `src/domain.ts`: pure domain (see Architecture).
- `src/capture.ts`: `ScreenCapturer` and the pure geometry helpers.
- `src/telegram.ts`: `TelegramNotifier`, `TelegramPoller` and the pure message parsing.
- `src/window-state.ts`: pure decisions of the app window (row state, status line, the
  remote typing chip).
- `src/sound.ts` (`WebAudioSound`), `src/prefs.ts` (`DiskPreferencesStore`),
  `src/update.ts` (self-update decisions and the GitHub feed).
- `constants.js`: tunables (see Constants).
- `../VERSION`: plain-text version, the source of truth.
- `../.github/workflows/release.yml`: builds and attaches the Linux `.deb` on `v*` tags.

## Architecture

SOLID. A pure domain with adapters injected by the renderer composition root.

- **Domain** (`src/domain.ts`, no OS, Electron or I/O): `ZoneConfig`, `ZoneState`,
  `RMSComparator`, `FreezeMonitor`, `stateKind` (traffic-light state against the
  threshold) and `compareZoneCodes`.
- **Adapters**: `ScreenCapturer` (an N-stream compositor that answers `grabRegion(bbox)`
  over the union of every display), `WebAudioSound`, `TelegramNotifier` /
  `TelegramPoller`, `DiskPreferencesStore`, `GithubUpdateFeed`, and the input injection in
  `main.js` (driven over the `run-injection` IPC).
- **Composition root**: `src/capture-spike.ts` wires the adapters, owns the zones table and
  the settings UI, and drives the other windows through `main.js`.
- **Coordinates**: every `Bbox` is in virtual-desktop DIP coordinates, the union of
  `screen.getAllDisplays().bounds`. A single monitor is the degenerate case.
- Pure helpers carry the logic that can be tested without a screen or a network:
  geometry in `capture.ts`, message routing in `telegram.ts`, version comparison in
  `update.ts`, what the window shows in `window-state.ts`.

## Configuration and files on disk

- Telegram credentials (`SCREENSOUND_TELEGRAM_TOKEN`, `SCREENSOUND_TELEGRAM_CHAT_ID`) are
  typed in the app and auto-saved to `~/.config/screensound/.env` (mode 0600). Real
  environment variables win over that file. Never commit a token.
- Preferences (zones with their bbox, toggles, capture area and Telegram topic, plus
  threshold, interval, consecutive frames and volume) auto-save, debounced, to
  `~/.config/screensound/settings.json` through the `PreferencesStore` port.
- Images received from Telegram are saved in `~/.cache/screensound/inbox` and removed after
  `INBOX_KEEP_DAYS`.
- `XDG_CONFIG_HOME` and `XDG_CACHE_HOME` are honoured, which is how tests isolate a run.

## Important constraints

### Build and code

- **The live renderer is `src/capture-spike.ts`**, bundled to `capture-spike.js`.
  `src/capture.ts` is the `ScreenCapturer`, not the renderer.
- **No `tsc` gate.** Rely on the tests and on running the app.

### Screen capture

- **The app forces XWayland on Linux** (`--ozone-platform=x11`, in the `start` script and
  in electron-builder's `linux.executableArgs`). It keeps the F10 hotkey, exact window
  placement and synthetic input working. The flag must be on the real command line:
  `app.commandLine.appendSwitch` in `main.js` is too late and crashes the GPU process.
- **Capture always goes through the system "Share Screen" dialog**, one stream per monitor,
  once per app launch, even under XWayland (GNOME 50, xdg-desktop-portal 1.21). In August
  2026 one X11 call returned the whole desktop with no dialog; that no longer happens. Two
  bypasses were tested and discarded: `--disable-features=WebRTCPipeWireCapturer` still
  opens the dialog, and a pure X11 environment gives per-display sources with 100% black
  frames.
- **The app identifies each stream itself.** The portal never says which monitor a stream
  shows. After each pick `main.js` shows a coloured marker window at the centre of every
  display (`show-display-markers`), the renderer samples the centre of the new stream and
  `identifyMarker` maps the colour to a display. The user shares monitors in any order and
  is never asked which is which. A monitor picked twice is released and asked again; a
  `window.confirm` appears only if the marker cannot be read. Start only acquires the
  displays its active zones touch. A cancelled dialog degrades gracefully: zones on a
  display with no stream read `—`, never a false "Frozen". The `Screens` button drops
  every stream and acquires again.
- **DIP against physical pixels.** `ScreenCapturer` scales each video to its display's DIP
  bounds, so HiDPI works for capture. Synthetic input assumes `scaleFactor === 1`.

### Zone selection

- **One transparent overlay window per display, no screenshot.** Zones are drawn over the
  live desktop, so selecting zones and setting a Telegram capture area need
  no capture and raise no dialog. mutter clamps a single window to one monitor, hence one
  window per display. On Linux each is `fullscreen: true`, because a display-sized
  transparent window is shrunk to the work area and leaves the top bar uncovered.
- Each overlay edits only the rectangles whose centre is inside its display
  (`frameOwnsBbox`), clamps drawing to that display and reports its part over
  `overlay-state`; the renderer merges the parts (`mergeOverlayParts`). In select mode
  every rectangle has a trash button. Enter on any display confirms all, Esc undoes all.
- Zones are kept in numeric code order everywhere (`compareZoneCodes`). The table shows the
  monitor of each zone (`monitorNumber`, displays numbered left to right).
- A zone can carry an optional name, typed by clicking its code in the table. The code
  stays the zone's identity: Telegram commands and routing use the code only, and the name
  appears next to it in the table, on the blinking frame and in the topic name.
- A zone on a display that is not connected is not shown and keeps its bbox untouched.

### Freeze detection and the on-screen frame

- **A row never claims a state it did not measure.** While stopped a row reads `Idle`, a
  switched-off zone `Off`, and a zone with no stream `No capture` (`rowKind`). `OK` means
  the zone was compared on the last check. Errors on the status line stay until dismissed
  or until the next Start, Stop or Screens.
- **Freeze actions are edge-triggered.** `FreezeMonitor` notifies Telegram only on the
  not-frozen to frozen transition. The alarm is decoupled: a renderer timer beeps every
  `ALARM_REPEAT_MS` while any zone is frozen. Turning Telegram on for an already frozen
  zone catches up once (`notifyAlreadyFrozen`).
- **A frozen zone blinks on screen, from outside the zone.** Each frozen zone gets a small
  transparent window (`set-zone-highlights`) that draws a blinking ring and the zone code.
  The capture sees that window, so the ring must never change a watched pixel:
  - It is drawn `HIGHLIGHT_GUARD` (6px) outside its zone, and every watched zone grown by
    that guard is cleared from the canvas (`highlightHoles`). Staying outside the bbox is
    not enough: the video pipeline smears a saturated edge about 2px sideways, which
    un-froze a neighbour 6px away every 3 seconds.
  - The window has a real hole over the zone (`win.setShape`, `highlightShape`).
    `setIgnoreMouseEvents` alone is not enough: the compositor still gave clicks over the
    zone to the transparent window.
  - It is one small window per zone, not a fullscreen one per display: a fullscreen window
    hides GNOME's top bar and holds back notifications.
- A side with no room (screen edge, or a neighbour closer than twice the guard) is not
  drawn. Highlights are cleared on Stop and while a selection overlay is open.
- **Per-row live zone preview and quick edit.** Each row's eye button toggles floating yellow
  frames (`set-zone-previews`) without hiding the main window or blocking the desktop: a solid
  yellow frame for the detection zone and, when Telegram is on with a custom capture area, a
  dashed yellow frame (`Z1 cap`) for the capture zone. Borders and corner handles resize the
  zone and dragging the tag moves it, auto-saving on release. Each preview window keeps a
  click-through hole (`win.setShape`, `previewShape`), punches `highlightHoles` over active
  watched zones while monitoring runs, and temporarily replaces the blinking red highlight for
  that same zone while active.

### Synthetic input

Every remote action clicks the centre of the zone to focus it, then sends keys. Each step
below exists because the simpler version failed on Ubuntu 26.04.

- **Permission is requested as part of Start.** The first synthetic event of an app launch
  raises the system "Remote Desktop" dialog, and events sent before it is accepted are
  dropped. The app asks for it (`armInjection`) when monitoring starts at the computer
  (button or hotkey) with an active zone that has Telegram on, right after the "Share
  Screen" dialogs, and when such a zone is turned on while monitoring runs. It never asks
  at launch, before Start, or on a `start` sent from Telegram: nobody is there to accept,
  so the chat gets a note instead. That first probe fails by design, so the renderer
  rechecks every `ARM_RECHECK_MS` while our own window has focus, and on the next focus
  otherwise, pressing Shift only into our own window. Until the grant shows up a remote
  action is still attempted and reported as "sent, not verified".
- **The request has no button of its own.** A chip next to the version shows it only when
  it applies (`armChip`): nothing while no active zone uses Telegram, "waiting" during the
  request, "on" once granted. Only a request that failed or was dismissed turns the chip
  into the retry control, and marks the Telegram icon of the zones that cannot be typed
  into.
- **The pointer is moved with an XTEST motion event** (`pointer.js`). nut.js uses
  `XWarpPointer`, which under XWayland changes only the X server's idea of the pointer:
  the click then landed wherever the user had left the mouse. libnut exports no XTEST
  motion call, so the event goes through libXtst from an inline `python3` helper.
- **The pointer's arrival is verified before the click.** A jump to another monitor can
  stop at the shared edge (seen with an auto-hidden dock there: the click opened a dock
  app). The X server cannot report the real pointer position, so `main.js` opens a 24px
  transparent probe window on the target (`openArrivalProbe`, `probe.html`): only the real
  pointer can raise a mouse event in it. The motion is repeated up to `MAX_HOPS` times
  until the probe reports the arrival, then the probe is destroyed and the click is sent.
  A pointer that never arrives fails the action instead of clicking elsewhere. For the
  same reason the pointer is not put back afterwards on Linux.
- **Keys wait for focus, for the paste and for their own landing.** `FOCUS_SETTLE_MS`
  after the click; `PASTE_SETTLE_MS` between the paste and Enter; `KEYS_LAND_MS` before
  the action resolves. The last one matters most: synthetic keys reach the target through
  several hops after nut.js reports them sent, and the renderer focuses our own window the
  moment a typed reply resolves, so the trailing Enter used to land on ourselves and the
  reply stayed typed but unsent.
- **Text goes through the clipboard**, because nut.js drops accented characters. On Linux
  the paste chord is the terminal's own, Ctrl+Shift+V: a terminal forwards a plain Ctrl+V
  to the program inside. The user's previous clipboard is restored after Enter.
- **Enter is nut.js `Key.Return`, never `Key.Enter`.** `Key.Enter` is the keypad Enter,
  which a terminal using the kitty keyboard protocol reports as a different key.
- **Defocus is focusing our own window** (`focus-app`), after a typed reply, `up` / `down`
  and the `defocus` command. Keep the app window off the watched zones.
- Injections are serialized. Needs macOS Accessibility or Linux X11; the packaged Linux
  app runs with `--no-sandbox`.

### Telegram

- **Long polling**, with an `offset`, skipping the backlog on start. Only messages from
  the configured chat are obeyed. The poller awaits each command before the next.
- **Two shapes of chat**, chosen automatically from `getChat` (`forumMode`):
  - A **private chat** is one flat stream. A reply is routed by a `zN:` prefix, else to
    the last zone tapped, else to the last frozen zone. Alerts and `/zones` carry a row of
    `✏️ zN` buttons that prefill `@<bot> zN: ` in the input
    (`switch_inline_query_current_chat`); they need the bot's inline mode, and without it
    the message is sent again without that row.
  - A **group with topics** gets one topic per zone, named `<code>-<name>` when the
    zone has a name and `<code>-m<monitor>` otherwise (`zoneTopicName`). The
    zone's alert and `ss` photo go to its topic; whatever is written in the topic goes to
    that zone (`scopeToZone`), so no prefix is needed and a prefix typed there does not
    redirect. Confirmations go back to the same topic. A forum never guesses the zone
    (`pickTarget`): a message in a topic no zone owns, or in General without a prefix, is
    refused with a note.
- **Topics live only while the app runs.** A topic exists while its zone is active and
  has Telegram on. Removing the zone, switching it off, turning its Telegram icon off,
  "Reset everything" or closing the app deletes the topic; the next launch creates it
  again. On close `main.js` holds the window (`before-close` / `ready-to-close`, at most
  `CLOSE_GRACE_MS`). A topic that could not be deleted keeps its link in `settings.json`
  and is reused. The Bot API cannot list topics, so an orphan can only be removed by hand.
- **Nothing stays pinned.** A bot post in a freshly created topic shows up pinned although
  the app never pins, so the topic's pinned list is cleared after each post (`unpinTopic`).
- **Images.** A photo, or an image sent as a file, is downloaded, saved in the inbox
  folder and typed as its caption followed by the file path (`withAttachment`), through
  the same routing as text. An album arrives as one message per image.
- The bot must be a group admin with "Manage topics", "Delete messages" and "Pin
  messages". In a group every member can command the app.

### Saved settings

- Bboxes are in virtual-desktop coordinates. A zone restored outside every connected
  display throws in `grabRegion` and shows `—`; it does not crash.

### macOS

- Needs Screen Recording and Accessibility; the first capture and the first injection
  prompt for them.
- The build is unsigned (`mac.identity: null`), which leaves a broken code seal: macOS
  treats the app as damaged and removes it. Until the build signs itself, the bundle has to
  be ad-hoc signed by hand after `pnpm dist`. The in-app update only opens the release page.

## Constants

`electron/constants.js` holds what is tuned by hand: the hotkey, detection defaults, alarm
cadence and gain, `ARROW_REPEAT_MAX`, the update check period, the input timings
(`FOCUS_SETTLE_MS`, `PASTE_SETTLE_MS`, `KEYS_LAND_MS`), `INBOX_KEEP_DAYS`, `CLOSE_GRACE_MS`
and `TELEGRAM_COMMANDS`, the map of chat-wide command words (matched with or without a
leading `/`). Zone actions (`z2 ctrlc`, `z2 up [n]`, `z2 down [n]`, `z2 enter`) are parsed
in `src/telegram.ts`. Constants used by one module only live in that module.

## Versions, releases and self-update

- `VERSION` (repo root) is the source of truth. `main.js` reads it for the window title and
  the `.deb` build injects it. Keep `electron/package.json` in step by hand.
- **A release is an annotated `vX.Y.Z` tag** on the version-bump commit. The `release`
  workflow checks the tag against `VERSION`, runs the tests, builds the `.deb`, creates the
  GitHub release if it does not exist and attaches the installer.
- **The running app only offers an update.** It asks the GitHub releases API at launch and
  every `UPDATE_CHECK_MS`, and shows an `Update to X.Y.Z` pill when a newer tag carries a
  `.deb`. Nothing is downloaded until the user clicks and confirms.
- **One click installs on the packaged Linux app**: download, check the asset's `sha256`
  digest, `pkexec apt-get install`, relaunch. `main.js` refuses any address outside this
  repo's release downloads. Elsewhere the pill opens the release page.
- `SCREENSOUND_UPDATE_FEED` overrides the feed address, for tests.

## Testing

- `pnpm test` covers the pure logic.
- The windows and the Telegram flow are checked by driving the real app with Playwright's
  `_electron`. The Bot API can be faked with
  `app.context().route('https://api.telegram.org/**', ...)` plus the two Telegram
  environment variables, and a run is isolated with `XDG_CONFIG_HOME` / `XDG_CACHE_HOME`.
- Synthetic input can only be judged against a Wayland-native target: a check at the X
  level does not prove what the compositor delivers. A fullscreen test window disables the
  dock and hides edge effects, so it does not stand in for a normal desktop.

## Style

- All UI text is in English. Light theme.
- **Red means "needs you".** It is reserved for a frozen zone and for errors. The accent
  pink (`#f5365c`) is the logo only; a control that is on is drawn in green, one that is
  off in grey.
- **Green is the running state, not a button.** While monitoring runs the header is tinted
  green and its badge reads "Watching N zones"; stopped, the header is plain. Start is a
  dark button and Stop a light one, so the colour never suggests the opposite state.
- Text keeps a contrast of at least 4.5:1 (`--muted` for secondary text); icons at least
  3:1.
- No comments by default: clear names and small functions explain the what. Reserve
  comments for a non-obvious why.
- **Documentation lives in a file-header comment only, never on functions.** One block at
  the top of the file for its role and contract, held to the same bar as comments.

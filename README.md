# Screen Freeze Detector

Watches rectangular zones of your screen and tells you when one stops changing. It was
made for paused or buffering videos; today it is mostly used to watch terminal sessions
(for example AI coding agents) that stopped and wait for an answer.

When a zone freezes, the app beeps, blinks a red frame around it on screen and sends its
image to Telegram. From Telegram you can answer: what you write is typed into that zone.

![Screen Freeze Detector](screenshots/app.png)

## Features

- Any number of zones, on any monitor. You draw them over the live desktop, one selector
  per monitor, and can move, resize or delete them.
- Each zone can have a name (click its code in the table), shown next to the code, on
  the blinking frame and in Telegram.
- Each zone shows its monitor, a live similarity value and a traffic-light state: green
  (`OK`) while it changes, yellow (`Still 2/4`) when it stops, red (`Frozen`) once it has
  been still long enough. A zone that is not being checked says so (`Idle`, `Off` or
  `No capture`).
- While monitoring runs, the top bar turns green and reads **Watching N zones**, so you
  can tell at a glance whether the app is watching.
- A blinking frame with the zone's code appears around every frozen zone.
- Per zone: active switch, sound, Telegram, and a separate capture area for the photo sent
  to Telegram.
- Detection controls: similarity threshold, capture interval, consecutive frames, volume,
  with the resulting delay shown above them ("Alerts after about 20 s without change").
  **Reset everything**, in the bottom bar, restores them and removes every zone.
- Telegram remote control: alerts with the zone's image, typed replies, images, and key
  actions (Enter, Ctrl+C, arrows).
- In-app updates: one click installs a new version.
- Settings and zones are saved automatically. **F10** starts and stops monitoring.

## Install (Linux)

Download the `.deb` of the [latest release](https://github.com/iam-oov/screen-freeze-detector/releases/latest)
and install it:

```bash
sudo apt install ./screensound-electron_<version>_amd64.deb
```

After that the app updates itself: when a newer version is published, an **Update to
X.Y.Z** button appears next to the version number. Nothing is installed until you press it.

## Run from source

```bash
cd electron
pnpm install
pnpm start
```

To build the installer yourself: `./build_deb.sh` from the repo root.

On macOS use `pnpm dist` on the Mac. The build is not signed, so macOS may refuse it; see
the macOS notes in [`CLAUDE.md`](CLAUDE.md).

## How to use it

1. Press **Select zones**. A selector opens over each monitor: drag to draw a zone, use the
   handles to resize it, the trash button to delete it, **Enter** to confirm and **Esc** to
   cancel.
2. Press **Start** (or F10). The system asks which screen to share, once per monitor that
   has zones. Share them in any order: the app works out which is which.
3. Leave it running: the top bar turns green and reads **Watching N zones**. A zone turns
   red and starts blinking after it has been still for the configured number of captures.
   Press **Stop** (or F10) to stop watching.

### System dialogs you will see on Linux

- **Share Screen**, once per monitor each time you open the app and press Start. The app
  needs to see the screen to compare captures.
- **Remote Desktop**, once per app launch, right after the Share Screen dialogs, when a
  zone you are watching has Telegram on. It lets the app click and type into the zones.
  Accept it with "Allow Remote Interaction" on. A small **Remote typing** label next to
  the version shows whether it was granted; if you dismissed the dialog, click that label
  to be asked again.

## Telegram remote control (optional)

### Set up

1. Create a bot: message **@BotFather**, send `/newbot` and copy the **token**.
2. Get the **chat id**: send a message to the bot (or to the group, see below), close the
   app and open `https://api.telegram.org/bot<TOKEN>/getUpdates`. The number is in
   `"chat":{"id": ...}`.
3. Type the token and the chat id in the app's Telegram panel. They are saved for you.
4. Turn on the Telegram icon of each zone you want alerts for. Pressing **Start** then
   asks for the permission to type your replies.

### A private chat, or a group with topics

**Private chat with the bot.** Good for a few zones. Every alert arrives in the same chat.
To answer a zone, start the message with its code: `z2: yes, continue`. The `✏️ z2` buttons
under each alert write that prefix for you (enable the bot's inline mode with `/setinline`
in @BotFather to get them).

**Group with topics.** Better with many zones. The app creates one topic per zone, named
like `z3-m2` (zone 3, monitor 2), or `z3-api` once you name the zone "api". The zone's
alerts arrive in its topic, and whatever you write in that topic goes to that zone, with
no prefix. To set it up:

1. Create a group and add your bot.
2. Turn on **Topics** in the group settings.
3. Make the bot an administrator with **Manage topics**, **Delete messages** and **Pin
   messages**.
4. Use the group's id as the chat id. It is negative and starts with `-100`. Take it after
   turning topics on, because that changes the id.

The panel shows **Connected · topics** when the group is recognised. Topics exist only
while the app is open: closing the app, or switching a zone off, deletes its topic.

Keep the group to yourself and the bot: every member of the group can command the app.

### What you can send

Zone actions need the zone's code in a private chat (`z2 ...` or `z2: ...`). Inside a
zone's topic you leave the code out.

| Message | What it does |
|---|---|
| `z2: some text` | Types the text into z2 and presses Enter |
| `z2 enter` | Presses Enter in z2 |
| `z2 ctrlc` | Sends Ctrl+C to z2 |
| `z2 up 3` / `z2 down 3` | Arrow key, up to 5 times |
| a photo, with or without a caption | Saves the image on the computer and types the caption and the file path into the zone |
| `ss z2` | Sends the current photo of z2 |
| `status` | State of every zone |
| `start` / `stop` | Starts or stops monitoring |
| `zones` | A button per zone |
| `defocus` | Takes the keyboard focus off the zones |
| `help` | The list of commands |

A leading `/` is optional. Images sent to a zone are kept in
`~/.cache/screensound/inbox` for 7 days.

The app answers each action with `✓` when it was sent, or with the reason when it was not
(for example, the pointer could not reach the zone, or monitoring is not running yet).

## Configuration

- Telegram credentials: `~/.config/screensound/.env` (written by the app, mode 0600).
- Zones and settings: `~/.config/screensound/settings.json`.
- Tunables (hotkey, defaults, timings, command words):
  [`electron/constants.js`](electron/constants.js).
- The version comes from the `VERSION` file at the repo root.

## Releasing

Change `VERSION` and `electron/package.json`, commit, and push an annotated tag `vX.Y.Z`.
GitHub Actions runs the tests, builds the `.deb` and attaches it to the release; installed
copies then offer the update.

## Limits worth knowing

- Linux with GNOME on Wayland is the tested setup (Ubuntu 26.04). The app runs under
  XWayland on purpose.
- The system dialogs above cannot be skipped: they come back on every app launch.
- Keep the app window off the watched zones. It comes to the front after each typed reply.
- Typed replies are pasted with Ctrl+Shift+V, the paste shortcut of terminals.
- macOS builds are unsigned and do not update themselves.

## License

MIT, see [LICENSE](LICENSE).

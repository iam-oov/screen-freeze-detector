// Electron main process for the screensound app (capture.html / capture-spike).
//
// The migration spikes (input injection, Telegram) proved their pieces and are
// now folded into one window: capture + compare + sound + nut.js injection +
// Telegram, with a tray and global start/stop hotkeys (constants.js). nut.js
// does the OS-level input
// injection Chromium can't (webContents.sendInputEvent only reaches our own
// windows); main owns it and the renderer drives it over the preload bridge.
// Zone selection happens in a separate fullscreen overlay window.

const path = require('path');
const fs = require('fs');
const os = require('os');
const {
  HOTKEYS,
  PASTE_SETTLE_MS,
  FOCUS_SETTLE_MS,
  KEYS_LAND_MS,
  INBOX_KEEP_DAYS,
  CLOSE_GRACE_MS,
} = require('./constants.js');
const { createPointer } = require('./pointer.js');
const {
  previewBounds,
  previewShape,
  unionDisplayBounds,
  applyPreviewDrag,
} = require('./preview-geometry.js');
const {
  app,
  BrowserWindow,
  ipcMain,
  desktopCapturer,
  session,
  globalShortcut,
  screen,
  clipboard,
  Tray,
  Menu,
  nativeImage,
  shell,
} = require('electron');
const { execFile } = require('child_process');
const { createHash } = require('crypto');

// Persisted creds live in the user's XDG config dir (mirrors the Python app).
const CONFIG_DIR = path.join(
  process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'),
  'screensound',
);
const INBOX_DIR = path.join(
  process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'),
  'screensound',
  'inbox',
);
const INBOX_NAME = /^tg-\d+-\d+\.(jpg|png|gif|webp)$/;
const ENV_FILE = path.join(CONFIG_DIR, '.env');
const SETTINGS_FILE = path.join(CONFIG_DIR, 'settings.json');

// Telegram creds — real env vars win over the .env files (first-set wins).
function loadEnvFile(p) {
  try {
    for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
      const t = line.trim();
      if (!t || t.startsWith('#') || !t.includes('=')) continue;
      const eq = t.indexOf('=');
      const k = t.slice(0, eq).trim();
      if (k in process.env) continue;
      process.env[k] = t
        .slice(eq + 1)
        .trim()
        .replace(/^["']|["']$/g, '');
    }
  } catch {
    /* no .env — fine, creds can be typed + saved in the UI */
  }
}
loadEnvFile(ENV_FILE); // saved creds win over leftover repo .env files
loadEnvFile(path.join(__dirname, '.env'));
loadEnvFile(path.join(__dirname, '..', '.env'));

let nut = null;
let nutError = null;
try {
  nut = require('@nut-tree-fork/nut-js');
} catch (err) {
  nutError = err.message;
}

// A system tray for the app. Toggle reuses the same "hotkey" IPC as the keys.
let tray = null;
let mainWin = null;
// Set by 'next-capture-display' right before a getDisplayMedia() call, so the
// display-media handler below knows which display's source to hand back.
let pendingCaptureDisplayId = null;

function createTray(win) {
  tray = new Tray(
    nativeImage.createFromPath(path.join(__dirname, 'tray-icon.png')),
  );
  tray.setToolTip('screensound');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Show', click: () => (win.show(), win.focus()) },
      { type: 'separator' },
      {
        label: `Toggle monitoring (${HOTKEYS.toggle})`,
        click: () => win.webContents.send('hotkey', 'toggle'),
      },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ]),
  );
  tray.on('click', () =>
    win.isVisible() ? win.hide() : (win.show(), win.focus()),
  );
}

function createWindow() {
  mainWin = new BrowserWindow({
    width: 760,
    height: 800,
    resizable: true,
    backgroundColor: '#ffffff',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      // Let the Web Audio alert play when monitoring starts via hotkey
      // (no click gesture to satisfy the autoplay policy).
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  mainWin.loadFile(path.join(__dirname, 'capture.html'));

  // Global hotkey (see constants.js).
  globalShortcut.register(HOTKEYS.toggle, () =>
    mainWin.webContents.send('hotkey', 'toggle'),
  );
  createTray(mainWin);
  // Closing the window quits the app (window-all-closed -> app.quit()). The tray
  // can still hide/show the window while it's open.
  // Closing first lets the renderer clean up what it owns outside this machine
  // (its Telegram topics). It answers 'ready-to-close'; a renderer that cannot
  // (offline, hung) must not keep the app open, hence the grace timer.
  let closing = false;
  const finishClose = () => {
    if (mainWin && !mainWin.isDestroyed()) mainWin.destroy();
  };
  mainWin.on('close', (event) => {
    if (closing) return;
    closing = true;
    event.preventDefault();
    mainWin.webContents.send('before-close');
    setTimeout(finishClose, CLOSE_GRACE_MS);
  });
  ipcMain.once('ready-to-close', finishClose);
  mainWin.on('closed', () => {
    clearHighlights();
    clearPreviews();
    hideDisplayMarkers();
  });
}

const OVERLAY_SETTLE_MS = 150;

function createOverlayWindow(bounds) {
  const linux = process.platform === 'linux';
  const overlay = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    fullscreen: linux,
    resizable: linux,
    movable: false,
    hasShadow: false,
    skipTaskbar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  overlay.setAlwaysOnTop(true, 'screen-saver');
  if (process.platform === 'darwin' && screen.getAllDisplays().length === 1) {
    overlay.setSimpleFullScreen(true);
  }
  return overlay;
}

function openOverlay(params) {
  return new Promise((resolve) => {
    const displays = screen
      .getAllDisplays()
      .slice()
      .sort((a, b) => a.bounds.x - b.bounds.x);
    const overlays = displays.map((d) => createOverlayWindow(d.bounds));
    const parts = new Map();
    const alive = () => overlays.filter((o) => !o.isDestroyed());
    const senderOf = (e) => alive().find((o) => o.webContents === e.sender);

    const sendPeers = () => {
      const removed = [...parts.values()].flatMap((p) => p.removed);
      let skip = 0;
      for (const o of overlays) {
        if (!o.isDestroyed()) o.webContents.send('overlay-peer', { skip, removed });
        skip += parts.get(o)?.added.length ?? 0;
      }
    };
    const onState = (e, part) => {
      const o = senderOf(e);
      if (!o) return;
      parts.set(o, part);
      sendPeers();
    };
    const onClaim = (e) => {
      for (const o of alive()) {
        if (o.webContents !== e.sender) o.webContents.send('overlay-peer', { release: true });
      }
    };

    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      ipcMain.removeListener('overlay-state', onState);
      ipcMain.removeListener('overlay-claim', onClaim);
      ipcMain.removeListener('overlay-done', onDone);
      resolve(result);
      for (const o of alive()) o.close();
    };
    const onDone = (e, confirmed) => {
      if (!senderOf(e)) return;
      finish(
        confirmed
          ? { parts: overlays.map((o) => parts.get(o)).filter(Boolean) }
          : null,
      );
    };
    ipcMain.on('overlay-state', onState);
    ipcMain.on('overlay-claim', onClaim);
    ipcMain.on('overlay-done', onDone);

    for (const o of overlays) {
      o.loadFile(path.join(__dirname, 'overlay.html'));
      o.webContents.once('did-finish-load', () => {
        setTimeout(() => {
          if (o.isDestroyed()) return;
          const b = o.getContentBounds();
          o.webContents.send('overlay-init', {
            ...params,
            frameX: b.x,
            frameY: b.y,
            frameW: b.width,
            frameH: b.height,
          });
        }, OVERLAY_SETTLE_MS);
      });
      o.on('closed', () => finish(null));
    }
    const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const focused = overlays[displays.findIndex((d) => d.id === cursorDisplay.id)];
    (focused ?? overlays[0]).focus();
  });
}

app.whenReady().then(() => {
  // Grants the source requested via 'next-capture-display' (matched by
  // display_id) so each getDisplayMedia() call picks up the right monitor's
  // stream. On Wayland every source reports display_id "" (the portal decides
  // instead), so the match always misses and this falls back to sources[0] —
  // the one stream the GNOME portal dialog just granted. Renderer serializes
  // acquisition, so there is no race on pendingCaptureDisplayId.
  session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
    desktopCapturer
      .getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
      .then((sources) => {
        if (!sources.length) return callback({});
        const want =
          pendingCaptureDisplayId != null ? String(pendingCaptureDisplayId) : null;
        pendingCaptureDisplayId = null;
        const match = want ? sources.find((s) => s.display_id === want) : null;
        callback({ video: match || sources[0] });
      });
  });
  pruneInbox();
  createWindow();
});

app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => app.quit());

// --- IPC ------------------------------------------------------------------

ipcMain.handle('get-telegram-config', () => ({
  token: process.env.SCREENSOUND_TELEGRAM_TOKEN || '',
  chatId: process.env.SCREENSOUND_TELEGRAM_CHAT_ID || '',
}));

// Persist creds to ~/.config/screensound/.env (0600), like the Python app.
ipcMain.handle('save-telegram-config', (_e, { token, chatId }) => {
  try {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
    const body =
      `SCREENSOUND_TELEGRAM_TOKEN=${token}\n` +
      `SCREENSOUND_TELEGRAM_CHAT_ID=${chatId}\n`;
    fs.writeFileSync(ENV_FILE, body, { mode: 0o600 });
    process.env.SCREENSOUND_TELEGRAM_TOKEN = token;
    process.env.SCREENSOUND_TELEGRAM_CHAT_ID = chatId;
    return { ok: true, path: ENV_FILE };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

ipcMain.handle('get-settings', () => {
  try {
    return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
  } catch {
    return null;
  }
});

ipcMain.handle('save-settings', (_e, data) => {
  try {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(data, null, 2));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

const UPDATE_REPO = 'iam-oov/screen-freeze-detector';
const UPDATE_FEED = `https://api.github.com/repos/${UPDATE_REPO}/releases/latest`;
const UPDATE_PAGE_PREFIX = `https://github.com/${UPDATE_REPO}/releases/`;
const UPDATE_ASSET_PREFIX = `${UPDATE_PAGE_PREFIX}download/`;
const PKEXEC_DISMISSED = 126;

async function downloadUpdate(assetUrl, sha256) {
  if (!assetUrl.startsWith(UPDATE_ASSET_PREFIX) || !assetUrl.endsWith('.deb')) {
    throw new Error('unexpected installer address');
  }
  const res = await fetch(assetUrl);
  if (!res.ok) throw new Error(`download answered ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  if (sha256 && createHash('sha256').update(data).digest('hex') !== sha256) {
    throw new Error('the downloaded installer does not match its checksum');
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'screensound-update-'));
  const file = path.join(dir, path.basename(new URL(assetUrl).pathname));
  fs.writeFileSync(file, data);
  return file;
}

function installDeb(file) {
  return new Promise((resolve, reject) => {
    execFile(
      'pkexec',
      ['env', 'DEBIAN_FRONTEND=noninteractive', 'apt-get', 'install', '-y', file],
      (err, _stdout, stderr) => {
        if (!err) return resolve();
        if (err.code === PKEXEC_DISMISSED) return reject(new Error('cancelled'));
        reject(new Error((stderr || err.message).trim().split('\n').pop()));
      },
    );
  });
}

ipcMain.handle('get-update-config', () => ({
  feedUrl: process.env.SCREENSOUND_UPDATE_FEED || UPDATE_FEED,
  canInstall: process.platform === 'linux' && app.isPackaged,
}));

ipcMain.handle('open-release-page', (_e, url) => {
  if (typeof url === 'string' && url.startsWith(UPDATE_PAGE_PREFIX)) shell.openExternal(url);
});

ipcMain.handle('install-update', async (_e, { assetUrl, sha256 }) => {
  try {
    await installDeb(await downloadUpdate(assetUrl, sha256));
  } catch (e) {
    return { ok: false, error: e.message };
  }
  app.relaunch();
  app.exit(0);
  return { ok: true };
});

function pruneInbox() {
  const cutoff = Date.now() - INBOX_KEEP_DAYS * 24 * 60 * 60 * 1000;
  let names = [];
  try {
    names = fs.readdirSync(INBOX_DIR);
  } catch {
    return;
  }
  for (const name of names.filter((n) => INBOX_NAME.test(n))) {
    const file = path.join(INBOX_DIR, name);
    try {
      if (fs.statSync(file).mtimeMs < cutoff) fs.unlinkSync(file);
    } catch {}
  }
}

ipcMain.handle('save-inbox-image', (_e, { name, bytes }) => {
  if (!INBOX_NAME.test(name)) return null;
  try {
    fs.mkdirSync(INBOX_DIR, { recursive: true });
    const file = path.join(INBOX_DIR, name);
    fs.writeFileSync(file, Buffer.from(bytes));
    return file;
  } catch {
    return null;
  }
});

ipcMain.handle('get-version', () => {
  try {
    return fs
      .readFileSync(path.join(__dirname, '..', 'VERSION'), 'utf8')
      .trim();
  } catch {
    return app.getVersion();
  }
});

ipcMain.handle('open-overlay', (_e, params) => openOverlay(params));

// Displays, left-to-right (prompt order — the only stream->display mapping
// Wayland allows). needsPicker: true unless every display already has a
// matching desktopCapturer source (real per-display sources, e.g. macOS/X11);
// on Wayland getSources() returns one placeholder with display_id "", so
// needsPicker is always true there and the renderer prompts before each pick.
ipcMain.handle('get-displays', async () => {
  const displays = screen.getAllDisplays().slice().sort((a, b) => a.bounds.x - b.bounds.x);
  const primaryId = screen.getPrimaryDisplay().id;
  // On Wayland every desktopCapturer.getSources call opens its own portal
  // dialog (since Electron 43; it was silent on 31), so never call it just to
  // probe display_id mapping — the portal implies the user picks anyway.
  const wayland = process.platform === 'linux' && !!process.env.WAYLAND_DISPLAY;
  const matched = wayland
    ? 0
    : (
        await desktopCapturer.getSources({
          types: ['screen'],
          thumbnailSize: { width: 0, height: 0 },
        })
      ).filter((s) => displays.some((d) => s.display_id === String(d.id))).length;
  return {
    displays: displays.map((d) => ({
      id: d.id,
      label: d.label,
      primary: d.id === primaryId,
      x: d.bounds.x,
      y: d.bounds.y,
      width: d.bounds.width,
      height: d.bounds.height,
    })),
    needsPicker: matched < displays.length,
  };
});

ipcMain.handle('next-capture-display', (_e, id) => {
  pendingCaptureDisplayId = id;
});

const MARKER_SIZE = 96;
const MARKER_COLORS = [
  [255, 0, 255],
  [0, 255, 255],
  [255, 255, 0],
  [0, 255, 0],
  [0, 0, 255],
  [255, 0, 0],
];
let markerWindows = [];

function hideDisplayMarkers() {
  for (const w of markerWindows) if (!w.isDestroyed()) w.destroy();
  markerWindows = [];
}

function createMarkerWindow(bounds, rgb) {
  const css = `rgb(${rgb.join(',')})`;
  const marker = new BrowserWindow({
    x: Math.round(bounds.x + (bounds.width - MARKER_SIZE) / 2),
    y: Math.round(bounds.y + (bounds.height - MARKER_SIZE) / 2),
    width: MARKER_SIZE,
    height: MARKER_SIZE,
    frame: false,
    alwaysOnTop: true,
    focusable: false,
    resizable: false,
    hasShadow: false,
    skipTaskbar: true,
    backgroundColor: css,
  });
  marker.setAlwaysOnTop(true, 'screen-saver');
  const page = `<body style="margin:0;background:${css}"></body>`;
  return { marker, loaded: marker.loadURL('data:text/html,' + encodeURIComponent(page)) };
}

ipcMain.handle('show-display-markers', async () => {
  hideDisplayMarkers();
  const displays = screen
    .getAllDisplays()
    .slice()
    .sort((a, b) => a.bounds.x - b.bounds.x)
    .slice(0, MARKER_COLORS.length);
  const created = displays.map((d, i) => createMarkerWindow(d.bounds, MARKER_COLORS[i]));
  markerWindows = created.map((c) => c.marker);
  await Promise.all(created.map((c) => c.loaded));
  return displays.map((d, i) => ({ id: d.id, rgb: MARKER_COLORS[i] }));
});

ipcMain.handle('hide-display-markers', hideDisplayMarkers);

const HIGHLIGHT_SETTLE_MS = 400;
const highlights = new Map();

function highlightKey(zone) {
  return `${zone.name}:${zone.bbox.join(',')}`;
}

function sendHighlight(entry) {
  if (!entry.ready || entry.win.isDestroyed()) return;
  const b = entry.win.getContentBounds();
  entry.win.webContents.send('highlight-init', {
    ...entry.state,
    frame: { x: b.x, y: b.y, width: b.width, height: b.height },
  });
}

function createHighlight(bounds, shape) {
  const win = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    focusable: false,
    resizable: false,
    movable: false,
    hasShadow: false,
    skipTaskbar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setIgnoreMouseEvents(true);
  win.setShape(shape);
  const entry = { win, ready: false, state: null };
  win.loadFile(path.join(__dirname, 'highlight.html'));
  win.webContents.once('did-finish-load', () => {
    setTimeout(() => {
      entry.ready = true;
      sendHighlight(entry);
    }, HIGHLIGHT_SETTLE_MS);
  });
  return entry;
}

function clearHighlights() {
  for (const entry of highlights.values()) {
    if (!entry.win.isDestroyed()) entry.win.destroy();
  }
  highlights.clear();
}

ipcMain.handle('set-zone-highlights', (_e, { frozen, zones }) => {
  const wanted = new Map(frozen.map((zone) => [highlightKey(zone), zone]));
  for (const [key, entry] of highlights) {
    if (wanted.has(key)) continue;
    if (!entry.win.isDestroyed()) entry.win.destroy();
    highlights.delete(key);
  }
  for (const [key, zone] of wanted) {
    const entry = highlights.get(key) ?? createHighlight(zone.bounds, zone.shape);
    highlights.set(key, entry);
    entry.state = { name: zone.name, bbox: zone.bbox, zones };
    sendHighlight(entry);
  }
});

const PREVIEW_SETTLE_MS = 150;
const previews = new Map();
let activePreviewDrag = null;

function framesEqual(a, b) {
  return Boolean(a && b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);
}

function bboxesEqual(a, b) {
  return Boolean(a && b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3]);
}

function sendPreview(entry, frame) {
  if (!entry.ready || !entry.state || entry.win.isDestroyed()) return;
  const b = frame || entry.win.getContentBounds();
  const resolved = { x: b.x, y: b.y, width: b.width, height: b.height };
  entry.lastFrame = resolved;
  entry.win.webContents.send('preview-init', {
    ...entry.state,
    frame: resolved,
  });
}

function applyPreviewBounds(entry) {
  if (entry.win.isDestroyed() || !entry.state) return;
  entry.win.setBounds(previewBounds(entry.state.bbox));
  const b = entry.win.getContentBounds();
  const frame = { x: b.x, y: b.y, width: b.width, height: b.height };
  entry.win.setShape(previewShape(frame, entry.state.bbox));
  sendPreview(entry, frame);
}

function createPreview(item) {
  const bounds = previewBounds(item.bbox);
  const win = new BrowserWindow({
    ...bounds,
    minWidth: 1,
    minHeight: 1,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    focusable: false,
    resizable: true,
    movable: true,
    hasShadow: false,
    skipTaskbar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setShape(previewShape(win.getContentBounds(), item.bbox));
  const entry = { win, ready: false, state: null, lastFrame: null };
  const syncMovedFrame = () => {
    if (!entry.ready || !entry.state || win.isDestroyed()) return;
    const b = win.getContentBounds();
    const frame = { x: b.x, y: b.y, width: b.width, height: b.height };
    if (framesEqual(frame, entry.lastFrame)) return;
    win.setShape(previewShape(frame, entry.state.bbox));
    sendPreview(entry, frame);
  };
  win.on('move', syncMovedFrame);
  win.on('resize', syncMovedFrame);
  win.on('closed', () => {
    if (activePreviewDrag && activePreviewDrag.id === item.id) activePreviewDrag = null;
    if (previews.get(item.id) === entry) previews.delete(item.id);
  });
  win.loadFile(path.join(__dirname, 'preview.html'));
  win.webContents.once('did-finish-load', () => {
    setTimeout(() => {
      if (win.isDestroyed() || !entry.state) return;
      entry.ready = true;
      const b = win.getContentBounds();
      const frame = { x: b.x, y: b.y, width: b.width, height: b.height };
      win.setShape(previewShape(frame, entry.state.bbox));
      sendPreview(entry, frame);
    }, PREVIEW_SETTLE_MS);
  });
  return entry;
}

function clearPreviews() {
  activePreviewDrag = null;
  for (const entry of previews.values()) {
    if (!entry.win.isDestroyed()) entry.win.destroy();
  }
  previews.clear();
}

ipcMain.handle('set-zone-previews', (_e, { items, zones }) => {
  const wanted = new Map(items.map((item) => [item.id, item]));
  for (const [id, entry] of previews) {
    if (wanted.has(id)) continue;
    if (activePreviewDrag && activePreviewDrag.id === id) activePreviewDrag = null;
    if (!entry.win.isDestroyed()) entry.win.destroy();
    previews.delete(id);
  }
  for (const [id, item] of wanted) {
    const existing = previews.get(id);
    const entry = existing ?? createPreview(item);
    previews.set(id, entry);
    const draggingThis = activePreviewDrag && activePreviewDrag.id === id;
    const prevBbox = entry.state ? entry.state.bbox : null;
    const bbox = draggingThis ? entry.state.bbox : item.bbox;
    entry.state = {
      id: item.id,
      zoneName: item.zoneName,
      target: item.target,
      label: item.label,
      bbox,
      dashed: item.dashed,
      zones,
    };
    if (existing && !draggingThis && !bboxesEqual(prevBbox, bbox)) {
      applyPreviewBounds(entry);
    } else {
      sendPreview(entry);
    }
  }
});

function stepPreviewDrag(id) {
  if (!activePreviewDrag || activePreviewDrag.id !== id) return null;
  const entry = previews.get(id);
  if (!entry || entry.win.isDestroyed() || !entry.state) {
    activePreviewDrag = null;
    return null;
  }
  const cursor = screen.getCursorScreenPoint();
  const nextBbox = applyPreviewDrag(
    activePreviewDrag.startBbox,
    activePreviewDrag.kind,
    activePreviewDrag.handle,
    cursor.x - activePreviewDrag.startCursor.x,
    cursor.y - activePreviewDrag.startCursor.y,
    activePreviewDrag.limits,
  );
  if (!bboxesEqual(nextBbox, activePreviewDrag.currentBbox)) {
    activePreviewDrag.currentBbox = nextBbox;
    entry.state.bbox = nextBbox;
    applyPreviewBounds(entry);
  }
  return entry;
}

ipcMain.on('preview-drag-start', (_e, { id, kind, handle }) => {
  const entry = previews.get(id);
  if (!entry || entry.win.isDestroyed() || !entry.state) return;
  activePreviewDrag = {
    id,
    kind,
    handle: handle || '',
    startCursor: screen.getCursorScreenPoint(),
    startBbox: [...entry.state.bbox],
    currentBbox: [...entry.state.bbox],
    limits: unionDisplayBounds(screen.getAllDisplays().map((d) => d.bounds)),
  };
});

ipcMain.on('preview-drag-move', (_e, { id }) => {
  stepPreviewDrag(id);
});

ipcMain.on('preview-drag-end', (_e, { id }) => {
  const drag = activePreviewDrag;
  if (!drag || drag.id !== id) return;
  const entry = stepPreviewDrag(id);
  const finalBbox = drag.currentBbox;
  const changed = !bboxesEqual(drag.startBbox, finalBbox);
  activePreviewDrag = null;
  if (changed && entry && entry.state && mainWin && !mainWin.isDestroyed()) {
    mainWin.webContents.send('preview-bbox-changed', {
      zoneName: entry.state.zoneName,
      target: entry.state.target,
      bbox: finalBbox,
    });
  }
});

ipcMain.handle('set-window-visible', (_e, visible) => {
  if (!mainWin) return;
  if (visible) {
    mainWin.show();
    mainWin.focus();
  } else {
    mainWin.hide();
  }
});

// Whether synthetic input reached our own window the last time we checked, so
// injections that land somewhere else can still say why nothing happened.
let injectionArmed = null;

function ownKeyLanded(timeoutMs = 900) {
  return new Promise((resolve) => {
    // Unfocused means the key went to someone else's window: that says
    // nothing about permission, so answer "unknown" rather than "blocked".
    if (!mainWin || mainWin.isDestroyed() || !mainWin.isFocused()) {
      return resolve(null);
    }
    const wc = mainWin.webContents;
    const done = (landed) => {
      clearTimeout(timer);
      wc.off('before-input-event', onInput);
      resolve(landed);
    };
    const onInput = (_e, input) => {
      if (input.key === 'Shift') done(true);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    wc.on('before-input-event', onInput);
  });
}

// Move to the target point -> click (steal focus) -> paste text -> Enter.
async function doInjection({ x, y, text, ctrlC, clickOnly, arrowKey, arrowCount, warmup, recheck }) {
  if (!nut) {
    return { ok: false, steps: [], error: nutError || 'nut.js not loaded' };
  }
  const { mouse, keyboard, Button, Key } = nut;
  const pointer = createPointer(nut, openArrivalProbe);
  const steps = [];
  if (warmup) {
    // Ubuntu 26.04+ gates XTEST behind a RemoteDesktop portal grant that the
    // first injection of each app launch triggers — and that injection is
    // dropped while the dialog waits, silently. Later injections arrive over
    // Telegram with nobody at the machine to accept, so the renderer fires
    // this no-op (the pointer stays put and Shift alone reaches no app logic)
    // to spend that first attempt on purpose. Our own window has focus when
    // it runs, so the Shift comes back to us and answers whether synthetic
    // input actually reaches anything. That first answer is "no" by design
    // (the dialog is still open), so the renderer asks again with `recheck`
    // until the grant shows up: a recheck only presses Shift while our own
    // window has focus, never into whatever the user is typing in, and an
    // inconclusive check never overwrites what is already known.
    const ownFocus = mainWin && !mainWin.isDestroyed() && mainWin.isFocused();
    if (recheck && !ownFocus) return { ok: true, armed: injectionArmed, checked: false, steps: [] };
    try {
      const p = await mouse.getPosition();
      await mouse.setPosition(p);
      const landed = ownKeyLanded();
      await keyboard.pressKey(Key.LeftShift);
      await keyboard.releaseKey(Key.LeftShift);
      const answer = await landed;
      if (answer !== null) injectionArmed = answer;
      return {
        ok: true,
        armed: injectionArmed,
        checked: answer !== null,
        steps: [injectionArmed ? 'synthetic input armed' : 'synthetic input NOT permitted'],
      };
    } catch (err) {
      return {
        ok: false,
        armed: false,
        steps,
        error: String(err && err.message ? err.message : err),
      };
    }
  }
  // Injection moves the pointer to the zone (possibly on another monitor);
  // keyboard events follow focus, not the pointer, so where the platform can
  // tell where the pointer was, it goes back there once the sequence ends.
  let pointerBefore = null;
  try {
    pointerBefore = await pointer.position();
    // x/y are virtual DIP coords (bboxCenter output); X11 with scaleFactor !=
    // 1 would need physical px here instead — not the case on this rig.
    await pointer.move(x, y);
    steps.push(`moved mouse to (${x}, ${y})`);
    await mouse.click(Button.LEFT);
    steps.push('clicked (focus stolen)');
    if (clickOnly) return { ok: true, steps }; // focus a zone: click only, no Enter
    // Let the focus change from the click settle, else the first key is dropped.
    await new Promise((r) => setTimeout(r, FOCUS_SETTLE_MS));
    // Synthetic keys reach the target through several hops (X server, the
    // compositor's input emulation, the client), after this function has
    // already been told they were sent. The renderer gives focus back to our
    // own window as soon as an injection resolves, so resolving too early
    // sent the trailing Enter to ourselves: the reply stayed typed, unsent.
    const keysLanded = async () => {
      await new Promise((r) => setTimeout(r, KEYS_LAND_MS));
      return { ok: true, steps };
    };
    if (ctrlC) {
      // Ctrl+C = SIGINT in a terminal on both Linux and macOS (not Cmd+C).
      await keyboard.pressKey(Key.LeftControl, Key.C);
      await keyboard.releaseKey(Key.LeftControl, Key.C);
      steps.push('sent Ctrl+C');
      return keysLanded();
    }
    if (arrowKey) {
      const key = arrowKey === 'down' ? Key.Down : Key.Up;
      for (let i = 0; i < arrowCount; i++) {
        if (i > 0) await new Promise((r) => setTimeout(r, 60));
        await keyboard.type(key);
      }
      steps.push(`Arrow ${arrowKey} x${arrowCount}`);
      return keysLanded();
    }
    if (text) {
      // Paste via the clipboard instead of keyboard.type: nut.js drops accented /
      // non-ASCII characters (they go through dead keys). Enter waits
      // PASTE_SETTLE_MS so it cannot overtake the paste, and the clipboard is
      // the paste's source until then, so the user's previous one comes back
      // only after.
      const prevClip = clipboard.readText();
      clipboard.writeText(text);
      // On Linux the chord is the terminal's own paste (Ctrl+Shift+V): a terminal
      // forwards a plain Ctrl+V to the program inside, which only pastes if
      // that program handles it (a shell does not).
      const pasteChord =
        process.platform === 'darwin'
          ? [Key.LeftCmd, Key.V]
          : [Key.LeftControl, Key.LeftShift, Key.V];
      try {
        await keyboard.pressKey(...pasteChord);
        await keyboard.releaseKey(...pasteChord);
        steps.push(`pasted: ${JSON.stringify(text)}`);
        await new Promise((r) => setTimeout(r, PASTE_SETTLE_MS));
        await keyboard.type(Key.Return);
        steps.push('pressed Enter');
        return await keysLanded();
      } finally {
        clipboard.writeText(prevClip);
      }
    }
    await keyboard.type(Key.Return);
    steps.push('pressed Enter');
    return keysLanded();
  } catch (err) {
    // On macOS the most likely cause is missing Accessibility permission.
    return {
      ok: false,
      steps,
      error: String(err && err.message ? err.message : err),
    };
  } finally {
    if (pointerBefore) {
      try {
        await pointer.move(pointerBefore.x, pointerBefore.y);
      } catch {}
    }
  }
}

// A small transparent window centred on the click target. Only the compositor's
// real pointer can raise a mouse event in it, so it tells whether the pointer
// actually got there (see pointer.js). It is gone before the click is sent.
const PROBE_SIZE = 24;
const PROBE_UNMAP_MS = 120;

function openArrivalProbe(x, y) {
  return new Promise((resolve) => {
    const probe = new BrowserWindow({
      x: Math.round(x - PROBE_SIZE / 2),
      y: Math.round(y - PROBE_SIZE / 2),
      width: PROBE_SIZE,
      height: PROBE_SIZE,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      focusable: false,
      resizable: false,
      hasShadow: false,
      skipTaskbar: true,
      webPreferences: { preload: path.join(__dirname, 'preload.js') },
    });
    probe.setAlwaysOnTop(true, 'screen-saver');
    let arrived = false;
    let waiting = null;
    const onArrived = (event) => {
      if (probe.isDestroyed() || event.sender !== probe.webContents) return;
      arrived = true;
      if (waiting) waiting(true);
    };
    ipcMain.on('probe-arrived', onArrived);
    probe.loadFile(path.join(__dirname, 'probe.html'));
    probe.webContents.once('did-finish-load', () =>
      resolve({
        reached(timeoutMs) {
          if (arrived) return Promise.resolve(true);
          return new Promise((done) => {
            const timer = setTimeout(() => {
              waiting = null;
              done(arrived);
            }, timeoutMs);
            waiting = (value) => {
              clearTimeout(timer);
              waiting = null;
              done(value);
            };
          });
        },
        async close() {
          ipcMain.removeListener('probe-arrived', onArrived);
          if (!probe.isDestroyed()) probe.destroy();
          await new Promise((r) => setTimeout(r, PROBE_UNMAP_MS));
        },
      }),
    );
  });
}

// Serialize injections: each request waits for the previous to finish, so a new
// one (e.g. tapping a 2nd zone before a long reply finishes) never interleaves on
// the shared keyboard/mouse/clipboard and splits a message.
let injectionChain = Promise.resolve();
ipcMain.handle('run-injection', (_evt, params) => {
  const run = injectionChain
    .then(() => doInjection(params))
    .then((result) => ({ armed: injectionArmed, ...result }));
  injectionChain = run.catch(() => {});
  return run;
});

// Defocus: bring our own window to the front so the watched zone loses input
// focus (its caret stops blinking and the zone can re-freeze).
ipcMain.handle('focus-app', () => {
  if (mainWin) {
    mainWin.show();
    mainWin.focus();
  }
});

// Renderer for the screensound app (capture.html). Runs the real FreezeMonitor
// over screen captures, drives the light-theme UI (header toggle, detection
// settings, Telegram, watched-zones table), and selects zones via a fullscreen
// overlay window (main process). Zones live in virtual-desktop DIP coordinates;
// ScreenCapturer holds one hidden <video> per monitor, created on demand.
import {
  FreezeMonitor,
  RMSComparator,
  ZoneConfig,
  ZoneState,
  stateKind,
  compareZoneCodes,
  type Bbox,
  type PixelFrame,
} from './domain.ts';
import {
  ScreenCapturer,
  captureDisplay,
  bboxCenter,
  bboxTouchesDisplay,
  unionBounds,
  isDisplayCovered,
  looksLikeWholeDesktop,
  twoDisplayDirection,
  mergeOverlayParts,
  identifyMarker,
  monitorNumber,
  releaseCaptured,
  highlightBounds,
  highlightShape,
  type DisplayInfo,
  type DisplayMarker,
  type OverlayPart,
  type Rgb,
} from './capture.ts';
import { WebAudioSound } from './sound.ts';
import {
  TelegramNotifier,
  TelegramPoller,
  parseZoneReply,
  parseCtrlc,
  parseUp,
  parseDown,
  parseEnter,
  scopeToZone,
  pickTarget,
  inboxFileName,
  withAttachment,
  zoneTopicName,
  type IncomingImage,
  type SendOutcome,
} from './telegram.ts';
import {
  HOTKEYS,
  DEFAULTS,
  ALARM_REPEAT_MS,
  TELEGRAM_COMMANDS,
  ARROW_REPEAT_MAX,
  UPDATE_CHECK_MS,
} from '../constants.js';
import { GithubUpdateFeed, offerFrom, type UpdateOffer } from './update.ts';
import {
  alertDelayText,
  armChip,
  cleanZoneLabel,
  configStartsCollapsed,
  runBadgeText,
  type TelegramSetup,
  ZONE_LABEL_MAX,
  zoneTag,
  captureTag,
  shouldShowCapturePreview,
  shouldShowFrozenHighlight,
  isLive,
  rowKind,
  rowLabel,
  shouldRequestRemoteTyping,
  statusLine,
  type ArmPhase,
} from './window-state.ts';
import {
  DiskPreferencesStore,
  type Prefs,
  type PreferencesStore,
  type ZonePrefs,
  type ZoneTopic,
} from './prefs.ts';

const KIND_COLOR = {
  ok: 'var(--ok)',
  warn: 'var(--warn)',
  frozen: 'var(--frozen)',
} as const;
const IS_MAC = navigator.userAgent.includes('Mac');

const DEFAULT_THRESHOLD = DEFAULTS.threshold;
const DEFAULT_CONSEC = DEFAULTS.consec;
const DEFAULT_INTERVAL_MS = DEFAULTS.intervalMs;

const $ = (id: string): HTMLElement => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el;
};

// --- static refs -----------------------------------------------------------
const verEl = $('ver');
const updateBtn = $('updateBtn') as HTMLButtonElement;
const toggleBtn = $('toggleBtn') as HTMLButtonElement;
const runBadge = $('runBadge');
const topbar = document.querySelector('.topbar') as HTMLElement;
const cfg = $('cfg');
const cfgHeader = $('cfgHeader');
const thresholdEl = $('threshold') as HTMLInputElement;
const thrNum = $('thrNum') as HTMLInputElement;
const thrMinus = $('thrMinus') as HTMLButtonElement;
const thrPlus = $('thrPlus') as HTMLButtonElement;
const intervalEl = $('interval') as HTMLInputElement;
const intNum = $('intNum') as HTMLInputElement;
const intMinus = $('intMinus') as HTMLButtonElement;
const intPlus = $('intPlus') as HTMLButtonElement;
const consecEl = $('consec') as HTMLInputElement;
const consecMinus = $('consecMinus') as HTMLButtonElement;
const consecPlus = $('consecPlus') as HTMLButtonElement;
const volumeEl = $('volume') as HTMLInputElement;
const volNum = $('volNum') as HTMLInputElement;
const volMinus = $('volMinus') as HTMLButtonElement;
const volPlus = $('volPlus') as HTMLButtonElement;
const tgBadge = $('tgBadge');
const tgToken = $('tgToken') as HTMLInputElement;
const tgChat = $('tgChat') as HTMLInputElement;
const resetBtn = $('resetBtn') as HTMLButtonElement;
const tgEl = $('tg');
const armChipEl = $('armChip') as HTMLButtonElement;
const alertHint = $('alertHint');
const zCount = $('zCount');
const selectBtn = $('selectBtn') as HTMLButtonElement;
const selectLbl = $('selectLbl');
const screensBtn = $('screensBtn') as HTMLButtonElement;
const zonesEl = $('zones');
const footStatus = $('footStatus');
const footDismiss = $('footDismiss') as HTMLButtonElement;
const footbar = footStatus.closest('.footbar') as HTMLElement;
const lastCheck = $('lastCheck');

const SVG_EYE =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7z"/></svg>';
const SVG_SOUND =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="M16 9a4 4 0 0 1 0 6"/></svg>';
const SVG_SOUND_OFF =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="m22 9-6 6M16 9l6 6"/></svg>';
const SVG_TRASH =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>';
const SVG_TG =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 2 11 13M22 2l-7 20-4-9-9-4 20-7z"/></svg>';
const SVG_CAPTURE =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>';
const SVG_PLAY =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>';
const SVG_STOP =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="1.5"/></svg>';

// --- state -----------------------------------------------------------------
interface Zone {
  config: ZoneConfig;
  state: ZoneState;
  topic: ZoneTopic | null;
  row: HTMLElement;
  simpct: HTMLElement;
  pill: HTMLElement;
  tgBtn: HTMLButtonElement;
  eyeBtn: HTMLButtonElement;
  label: string;
  previewOn: boolean;
}
const zones: Zone[] = [];

// The alarm cadence is driven by a renderer timer (updateAlarm), not the capture
// loop, so the beep can repeat faster than captures happen. The monitor is given
// a no-op sound to avoid a second beep at the capture rate.
const sound = new WebAudioSound();
const silentMonitorSound = { play(): void {} };

let alarmTimer: ReturnType<typeof setInterval> | null = null;
function anyAlarming(): boolean {
  return zones.some(
    (z) =>
      z.config.enabled &&
      z.config.soundEnabled &&
      z.state.isFrozen &&
      !z.state.captureFailed,
  );
}
function stopAlarm(): void {
  if (alarmTimer) {
    clearInterval(alarmTimer);
    alarmTimer = null;
  }
}
function updateAlarm(): void {
  if (!anyAlarming()) {
    stopAlarm();
    return;
  }
  if (!alarmTimer) {
    sound.play();
    alarmTimer = setInterval(
      () => (anyAlarming() ? sound.play() : stopAlarm()),
      ALARM_REPEAT_MS,
    );
  }
}
let lastHighlights = '';
function syncHighlights(): void {
  const frozen =
    running && !overlayBusy
      ? zones
          .filter((z) =>
            shouldShowFrozenHighlight(
              z.config.enabled,
              z.state.isFrozen,
              z.state.captureFailed,
              z.previewOn,
            ),
          )
          .map((z) => ({
            name: zoneTag(z.config.name, z.label),
            bbox: z.config.bbox,
            bounds: highlightBounds(z.config.bbox),
            shape: highlightShape(z.config.bbox),
          }))
      : [];
  const watched = frozen.length
    ? zones.filter((z) => z.config.enabled).map((z) => z.config.bbox)
    : [];
  const payload = { frozen, zones: watched };
  const signature = JSON.stringify(payload);
  if (signature === lastHighlights) return;
  lastHighlights = signature;
  void window.spike.setZoneHighlights(payload);
}

interface PreviewItem {
  id: string;
  zoneName: string;
  target: 'detection' | 'capture';
  label: string;
  bbox: Bbox;
  dashed: boolean;
}

let lastPreviews = '';
function syncPreviews(): void {
  const items: PreviewItem[] = [];
  if (!overlayBusy) {
    for (const z of zones) {
      if (!z.previewOn) continue;
      items.push({
        id: `${z.config.name}:detection`,
        zoneName: z.config.name,
        target: 'detection',
        label: zoneTag(z.config.name, z.label),
        bbox: z.config.bbox,
        dashed: false,
      });
      if (shouldShowCapturePreview(z.config.telegramEnabled, z.config.photoBbox)) {
        items.push({
          id: `${z.config.name}:capture`,
          zoneName: z.config.name,
          target: 'capture',
          label: captureTag(z.config.name),
          bbox: z.config.photoBbox!,
          dashed: true,
        });
      }
    }
  }
  const watched =
    items.length && running
      ? zones.filter((z) => z.config.enabled).map((z) => z.config.bbox)
      : [];
  const payload = { items, zones: watched };
  const signature = JSON.stringify(payload);
  if (signature === lastPreviews) return;
  lastPreviews = signature;
  void window.spike.setZonePreviews(payload);
}

let capturer: ScreenCapturer | null = null;
let monitor: FreezeMonitor | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let running = false;

let telegram: TelegramNotifier | null = null;
let poller: TelegramPoller | null = null;
let lastFrozenBbox: Bbox | null = null;
let selectedZoneName: string | null = null; // last zone tapped in Telegram

// --- live settings ---------------------------------------------------------
const num = (el: HTMLInputElement, fallback: number): number => {
  const v = parseFloat(el.value);
  return Number.isFinite(v) ? v : fallback;
};
const threshold = (): number => num(thresholdEl, DEFAULT_THRESHOLD);
const consec = (): number =>
  Math.max(1, Math.round(num(consecEl, DEFAULT_CONSEC)));
const intervalMs = (): number =>
  Math.max(100, Math.round(num(intervalEl, DEFAULT_INTERVAL_MS)));
const volume = (): number => num(volumeEl, 1);

function paintAlertHint(): void {
  alertHint.textContent = alertDelayText(consec(), intervalMs());
}

function paintRange(el: HTMLInputElement): void {
  const min = parseFloat(el.min);
  const max = parseFloat(el.max);
  const pct = ((parseFloat(el.value) - min) / (max - min)) * 100;
  el.style.background = `linear-gradient(to right, var(--dark) 0 ${pct}%, var(--line) ${pct}% 100%)`;
}

interface NumField {
  slider: HTMLInputElement;
  input: HTMLInputElement;
  minus: HTMLButtonElement;
  plus: HTMLButtonElement;
  toDisplay: (raw: number) => number;
  fromDisplay: (d: number) => number;
  step: number; // in display units
  decimals: number;
  apply: () => void; // side effects (no save)
}

// Wire a slider to a typeable −input+ stepper in display units, synced both ways.
// The slider uses step="any" so typed decimals aren't snapped. Returns a sync()
// that reflects the slider into the input (for defaults/restore).
function wireNumField(f: NumField): () => void {
  const dMin = f.toDisplay(parseFloat(f.slider.min));
  const dMax = f.toDisplay(parseFloat(f.slider.max));
  const clampD = (d: number): number => Math.min(dMax, Math.max(dMin, d));
  const fmt = (d: number): string => clampD(d).toFixed(f.decimals);
  const cur = (): number => f.toDisplay(parseFloat(f.slider.value));
  const commit = (d: number, reformat: boolean): void => {
    f.slider.value = String(f.fromDisplay(clampD(d)));
    paintRange(f.slider);
    if (reformat) f.input.value = fmt(d);
    f.apply();
    scheduleSave();
  };
  f.slider.addEventListener('input', () => commit(cur(), true));
  f.input.addEventListener('input', () => {
    const d = parseFloat(f.input.value);
    if (Number.isFinite(d)) commit(d, false);
  });
  f.input.addEventListener(
    'change',
    () => (f.input.value = fmt(parseFloat(f.input.value) || dMin)),
  );
  f.minus.addEventListener('click', () => commit(cur() - f.step, true));
  f.plus.addEventListener('click', () => commit(cur() + f.step, true));
  return () => {
    f.input.value = fmt(cur());
    paintRange(f.slider);
    f.apply();
  };
}

const numFieldSyncs = [
  wireNumField({
    slider: thresholdEl,
    input: thrNum,
    minus: thrMinus,
    plus: thrPlus,
    toDisplay: (r) => r * 100,
    fromDisplay: (d) => d / 100,
    step: 0.1,
    decimals: 2,
    apply: () => {},
  }),
  wireNumField({
    slider: intervalEl,
    input: intNum,
    minus: intMinus,
    plus: intPlus,
    toDisplay: (r) => r / 1000,
    fromDisplay: (d) => d * 1000,
    step: 0.1,
    decimals: 1,
    apply: () => {
      paintAlertHint();
      if (timer) {
        clearInterval(timer);
        timer = setInterval(tick, intervalMs());
      }
    },
  }),
  wireNumField({
    slider: volumeEl,
    input: volNum,
    minus: volMinus,
    plus: volPlus,
    toDisplay: (r) => r * 100,
    fromDisplay: (d) => d / 100,
    step: 5,
    decimals: 0,
    apply: () => sound.setVolume(volume()),
  }),
];
function syncNumFields(): void {
  for (const s of numFieldSyncs) s();
  paintAlertHint();
}

consecMinus.addEventListener('click', () => {
  consecEl.value = String(Math.max(1, consec() - 1));
  paintAlertHint();
  scheduleSave();
});
consecPlus.addEventListener('click', () => {
  consecEl.value = String(consec() + 1);
  paintAlertHint();
  scheduleSave();
});

function setConfigCollapsed(collapsed: boolean): void {
  cfg.classList.toggle('collapsed', collapsed);
  cfgHeader.setAttribute('aria-expanded', String(!collapsed));
}
let configDecided = false;
let telegramSetup: TelegramSetup = 'pending';
function decideConfigAtLaunch(): void {
  if (configDecided || !prefsLoaded) return;
  const collapsed = configStartsCollapsed(zones.length, telegramSetup);
  if (collapsed === null) return;
  configDecided = true;
  setConfigCollapsed(collapsed);
}
function noteTelegramSetup(state: TelegramSetup): void {
  telegramSetup = state;
  decideConfigAtLaunch();
}
cfgHeader.addEventListener('click', () => {
  configDecided = true;
  setConfigCollapsed(!cfg.classList.contains('collapsed'));
});

let statusIsError = false;
function showStatus(text: string): void {
  statusIsError = false;
  footStatus.textContent = text;
  footbar.classList.remove('is-error');
  footDismiss.hidden = true;
}
function showError(text: string): void {
  statusIsError = true;
  footStatus.textContent = text;
  footbar.classList.add('is-error');
  footDismiss.hidden = false;
}
function clearError(): void {
  if (!statusIsError) return;
  statusIsError = false;
  refreshCounts();
}
footDismiss.addEventListener('click', clearError);

// --- preferences persistence -----------------------------------------------
// Auto-saved (debounced) to disk via the store, restored on launch. Swap the
// store for a remote (OAuth + Postgres) adapter later; the rest stays the same.
const prefsStore: PreferencesStore = new DiskPreferencesStore();
let prefsLoaded = false; // gate saving until the initial load has been applied
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleSave(): void {
  if (!prefsLoaded) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void prefsStore.save(collectPrefs()), 400);
}

function collectPrefs(): Prefs {
  return {
    threshold: threshold(),
    intervalMs: intervalMs(),
    consec: consec(),
    volume: volume(),
    zones: zones.map((z) => ({
      name: z.config.name,
      bbox: z.config.bbox,
      enabled: z.config.enabled,
      soundEnabled: z.config.soundEnabled,
      telegramEnabled: z.config.telegramEnabled,
      photoBbox: z.config.photoBbox,
      topic: z.topic,
      label: z.label,
    })),
  };
}

function applyPrefs(p: Prefs): void {
  if (typeof p.threshold === 'number') thresholdEl.value = String(p.threshold);
  if (typeof p.intervalMs === 'number') intervalEl.value = String(p.intervalMs);
  if (typeof p.consec === 'number') consecEl.value = String(p.consec);
  if (typeof p.volume === 'number') volumeEl.value = String(p.volume);
  syncNumFields();
  if (Array.isArray(p.zones)) {
    for (const zp of p.zones) restoreZone(zp);
  }
  refreshEmpty();
  refreshCounts();
}

// --- capture ---------------------------------------------------------------
const MARKER_PROBE = 64;
const MARKER_POLL_MS = 100;
const MARKER_TIMEOUT_MS = 3000;
const EXTRA_PICKS = 2;

function sampleVideoCenter(video: HTMLVideoElement): Rgb[] {
  const canvas = document.createElement('canvas');
  canvas.width = MARKER_PROBE;
  canvas.height = MARKER_PROBE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(
    video,
    (video.videoWidth - MARKER_PROBE) / 2,
    (video.videoHeight - MARKER_PROBE) / 2,
    MARKER_PROBE,
    MARKER_PROBE,
    0,
    0,
    MARKER_PROBE,
    MARKER_PROBE,
  );
  const data = ctx.getImageData(0, 0, MARKER_PROBE, MARKER_PROBE).data;
  const at = (x: number, y: number): Rgb => {
    const i = (y * MARKER_PROBE + x) * 4;
    return [data[i], data[i + 1], data[i + 2]];
  };
  const near = 12;
  const far = MARKER_PROBE - near;
  const mid = MARKER_PROBE / 2;
  return [at(mid, mid), at(near, near), at(far, near), at(near, far), at(far, far)];
}

async function identifyDisplay(
  video: HTMLVideoElement,
  displays: DisplayInfo[],
): Promise<DisplayInfo | null> {
  const markers: DisplayMarker[] = await window.spike.showDisplayMarkers();
  try {
    const deadline = performance.now() + MARKER_TIMEOUT_MS;
    while (performance.now() < deadline) {
      const id = identifyMarker(sampleVideoCenter(video), markers);
      if (id != null) return displays.find((d) => d.id === id) ?? null;
      await new Promise((r) => setTimeout(r, MARKER_POLL_MS));
    }
    return null;
  } finally {
    await window.spike.hideDisplayMarkers();
  }
}

function unidentifiedPrompt(d: DisplayInfo, all: DisplayInfo[]): string {
  const other = all.length === 2 ? all.find((x) => x.id !== d.id) : undefined;
  const where = other ? twoDisplayDirection(d, other) : null;
  const name = where ? `the ${where} monitor` : 'the monitor';
  return (
    `Could not detect which monitor was shared. Was it ${name} ` +
    `(${d.width}x${d.height} at ${d.x},${d.y})?`
  );
}

// Single-flight lock: concurrent callers (double Start/F10, a Telegram poller
// firing mid-acquisition, Select zones while Start is still acquiring) all
// await the SAME acquisition instead of racing duplicate portal picks and
// clobbering main.js's pendingCaptureDisplayId.
let ensureCaptureInFlight: Promise<ScreenCapturer> | null = null;

// Acquires one live stream per missing display. The portal never says which
// monitor a stream shows, so after each pick the app flashes a coloured marker
// window on every display and reads it back from the stream (identifyDisplay):
// the user shares monitors in any order and is never asked which is which.
// Interactive callers (Start/F10, Screens) request new streams;
// non-interactive callers (Telegram-driven actions) only ever use whatever is
// already live, so an unattended desktop never pops a dialog. Start passes the
// active zones' bboxes as `needed`, so monitoring only acquires the displays
// those zones touch. Cancelling the portal dialog stops acquisition early and
// leaves the already-captured displays working (zones on the rest show "—",
// never a false "Frozen").
async function ensureCapture(
  interactive = true,
  needed?: Bbox[],
): Promise<ScreenCapturer> {
  if (!capturer) {
    capturer = new ScreenCapturer();
    screensBtn.disabled = false;
    screensBtn.title = 'Share the monitors again';
  }
  if (!interactive) return capturer;
  if (ensureCaptureInFlight) return ensureCaptureInFlight;
  ensureCaptureInFlight = acquireMissingDisplays(needed).finally(() => {
    ensureCaptureInFlight = null;
  });
  return ensureCaptureInFlight;
}

async function acquireMissingDisplays(needed?: Bbox[]): Promise<ScreenCapturer> {
  const cap = capturer!;
  const { displays, needsPicker } = (await window.spike.getDisplays()) as {
    displays: DisplayInfo[];
    needsPicker: boolean;
  };
  const liveGeoms = () =>
    cap.screens.map((s) => ({
      display: s.display,
      videoWidth: s.video.videoWidth,
      videoHeight: s.video.videoHeight,
    }));
  const union = unionBounds(displays);
  const missing = (): DisplayInfo[] =>
    displays.filter(
      (d) =>
        !isDisplayCovered(d, liveGeoms()) &&
        (!needed || needed.some((b) => bboxTouchesDisplay(b, d))),
    );
  const mustIdentify = needsPicker && displays.length > 1;
  let picksLeft = missing().length + EXTRA_PICKS;
  let hint = '';
  while (missing().length > 0 && picksLeft-- > 0) {
    const expected = missing()[0];
    if (mustIdentify) {
      showStatus(
        hint + `Share a monitor in the system dialog (${missing().length} left, any order).`,
      );
    }
    let captured;
    try {
      captured = await captureDisplay(expected);
    } catch {
      break;
    }
    const { videoWidth, videoHeight } = captured.video;
    if (displays.length > 1 && looksLikeWholeDesktop(videoWidth, videoHeight, union)) {
      cap.stopAll();
      cap.attach({ display: { ...expected, ...union }, video: captured.video });
      break;
    }
    let actual: DisplayInfo | null = expected;
    if (mustIdentify) {
      actual = await identifyDisplay(captured.video, displays);
      if (!actual && window.confirm(unidentifiedPrompt(expected, displays))) actual = expected;
    }
    if (!actual || isDisplayCovered(actual, liveGeoms())) {
      releaseCaptured(captured);
      hint = actual ? 'That monitor is already shared. ' : '';
      continue;
    }
    hint = '';
    cap.attach({ display: actual, video: captured.video });
  }
  if (mustIdentify) refreshCounts();
  if (cap.frameWidth === 0) await new Promise((r) => setTimeout(r, 200));
  return cap;
}

// --- zones table -----------------------------------------------------------
let emptyEl: HTMLElement | null = null;

function refreshEmpty(): void {
  if (zones.length === 0) {
    if (!emptyEl) {
      emptyEl = document.createElement('div');
      emptyEl.className = 'zempty';
      emptyEl.textContent = 'No zones yet — click “Select zones”.';
      zonesEl.appendChild(emptyEl);
    }
  } else if (emptyEl) {
    emptyEl.remove();
    emptyEl = null;
  }
}

const SVG_PENCIL =
  '<svg class="zedit" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>';

function setZoneLabel(z: Zone, label: string): void {
  if (label === z.label) return;
  z.label = label;
  syncTopics();
  syncHighlights();
  syncPreviews();
  scheduleSave();
}

function editZoneLabel(z: Zone, trigger: HTMLButtonElement, repaint: () => void): void {
  const input = document.createElement('input');
  input.className = 'zname-input';
  input.value = z.label;
  input.maxLength = ZONE_LABEL_MAX;
  input.placeholder = `Name for ${z.config.name.toUpperCase()}`;
  input.setAttribute('aria-label', `Name for ${z.config.name.toUpperCase()}`);
  trigger.hidden = true;
  trigger.after(input);
  input.focus();
  input.select();
  let finished = false;
  const finish = (save: boolean, refocus: boolean): void => {
    if (finished) return;
    finished = true;
    if (save) setZoneLabel(z, cleanZoneLabel(input.value));
    input.remove();
    trigger.hidden = false;
    repaint();
    if (refocus) trigger.focus();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== 'Escape') return;
    e.preventDefault();
    finish(e.key === 'Enter', true);
  });
  input.addEventListener('blur', () => finish(true, false));
}

function mountZone(config: ZoneConfig, topic: ZoneTopic | null = null, label = ''): void {
  const state = new ZoneState();
  const [x1, y1, x2, y2] = config.bbox;

  const row = document.createElement('div');
  row.className = 'zrow';
  row.innerHTML =
    `<div class="zname"><button class="zname-btn" type="button"><span class="nm"></span><span class="zlabel"></span>${SVG_PENCIL}</button></div>` +
    '<span class="zmonitor">—</span>' +
    '<div class="zsim"><span class="simpct">—</span></div>' +
    '<span class="zstate"><span class="pill pill-idle">Idle</span></span>' +
    '<span class="zactive"><label class="switch sm"><input type="checkbox" class="activeChk" /><span class="slider"></span></label></span>' +
    `<span class="zactions"><button class="ic eye" type="button">${SVG_EYE}</button><button class="ic snd" type="button">${SVG_SOUND}</button><button class="ic tg" type="button">${SVG_TG}</button><button class="ic cap" type="button">${SVG_CAPTURE}</button><button class="ic del" type="button">${SVG_TRASH}</button></span>`;

  const q = <T extends Element>(sel: string): T => row.querySelector(sel) as T;
  const zone: Zone = {
    config,
    state,
    topic,
    row,
    simpct: q<HTMLElement>('.simpct'),
    pill: q<HTMLElement>('.pill'),
    tgBtn: q<HTMLButtonElement>('.tg'),
    eyeBtn: q<HTMLButtonElement>('.eye'),
    label,
    previewOn: false,
  };
  q<HTMLElement>('.nm').textContent = config.name;
  paintMonitor(zone);
  const nameBtn = q<HTMLButtonElement>('.zname-btn');
  const labelEl = q<HTMLElement>('.zlabel');
  const paintName = (): void => {
    labelEl.textContent = zone.label;
    const code = config.name.toUpperCase();
    const hint = zone.label ? `Rename ${code} (${zone.label})` : `Name ${code}`;
    nameBtn.title = hint;
    nameBtn.setAttribute('aria-label', hint);
  };
  paintName();
  nameBtn.addEventListener('click', () => editZoneLabel(zone, nameBtn, paintName));

  const setControl = (el: HTMLElement, label: string, on?: boolean): void => {
    el.title = label;
    el.setAttribute('aria-label', label);
    if (on === undefined) return;
    el.classList.toggle('is-on', on);
    el.setAttribute('aria-pressed', String(on));
  };

  const activeChk = q<HTMLInputElement>('.activeChk');
  activeChk.checked = config.enabled;
  activeChk.setAttribute('aria-label', `Watch ${config.name}`);
  activeChk.addEventListener('change', () => {
    config.enabled = activeChk.checked;
    paintZone(zone);
    refreshCounts();
    syncHighlights();
    syncPreviews();
    if (config.enabled) {
      syncTopics();
      requestRemoteTypingIfNeeded();
    } else dropTopicOf(zone);
    scheduleSave();
  });
  const paintEye = (): void => {
    setControl(
      zone.eyeBtn,
      zone.previewOn
        ? `Hide ${config.name.toUpperCase()} preview`
        : `Show and adjust ${config.name.toUpperCase()} on screen`,
      zone.previewOn,
    );
  };
  paintEye();
  zone.eyeBtn.addEventListener('click', () => {
    zone.previewOn = !zone.previewOn;
    paintEye();
    syncPreviews();
    syncHighlights();
  });
  const snd = q<HTMLButtonElement>('.snd');
  const paintSound = (): void => {
    snd.innerHTML = config.soundEnabled ? SVG_SOUND : SVG_SOUND_OFF;
    setControl(
      snd,
      config.soundEnabled ? 'Sound alert is on. Click to mute.' : 'Sound alert is off. Click to turn on.',
      config.soundEnabled,
    );
  };
  paintSound();
  snd.addEventListener('click', () => {
    config.soundEnabled = !config.soundEnabled;
    paintSound();
    scheduleSave();
  });
  const tg = q<HTMLButtonElement>('.tg');
  const cap = q<HTMLButtonElement>('.cap');
  const paintCap = (): void => {
    setControl(
      cap,
      config.photoBbox
        ? 'Telegram photo uses its own area. Click to change it.'
        : 'Telegram photo shows the zone. Click to set another area.',
      config.photoBbox !== null,
    );
  };
  const paintTg = (): void => {
    cap.classList.toggle('is-absent', !config.telegramEnabled);
    paintArm();
  };
  paintCap();
  paintTg();
  tg.addEventListener('click', () => {
    config.telegramEnabled = !config.telegramEnabled;
    paintTg();
    refreshCounts();
    syncPreviews();
    if (config.telegramEnabled) {
      notifyAlreadyFrozen(zone);
      requestRemoteTypingIfNeeded();
      syncTopics();
    } else {
      dropTopicOf(zone);
    }
    scheduleSave();
  });
  cap.addEventListener('click', () =>
    openCaptureZone(zone, () => {
      paintCap();
      syncPreviews();
      scheduleSave();
    }),
  );
  const del = q<HTMLButtonElement>('.del');
  setControl(del, `Remove ${config.name}`);
  del.addEventListener('click', () => removeZone(zone));

  const next = zones.findIndex((z) => compareZoneCodes(z.config.name, config.name) > 0);
  if (next < 0) {
    zonesEl.appendChild(row);
    zones.push(zone);
  } else {
    zonesEl.insertBefore(row, zones[next].row);
    zones.splice(next, 0, zone);
  }
  paintZone(zone);
  refreshEmpty();
  refreshCounts();
}

function nextZoneCode(): string {
  const used = new Set(zones.map((z) => z.config.name));
  let n = 1;
  while (used.has(`z${n}`)) n++;
  return `z${n}`;
}

function addZone(bbox: Bbox): void {
  mountZone(new ZoneConfig(bbox, nextZoneCode()));
  scheduleSave();
}

function restoreZone(zp: ZonePrefs): void {
  mountZone(
    new ZoneConfig(
      zp.bbox,
      zp.name,
      zp.enabled,
      zp.soundEnabled,
      zp.telegramEnabled,
      zp.photoBbox,
    ),
    zp.topic ?? null,
    cleanZoneLabel(zp.label ?? ''),
  );
}

function removeZone(zone: Zone): void {
  dropTopicOf(zone);
  zone.row.remove();
  const i = zones.indexOf(zone);
  if (i >= 0) zones.splice(i, 1);
  refreshEmpty();
  refreshCounts();
  syncHighlights();
  syncPreviews();
  scheduleSave();
}

function activeCount(): number {
  return zones.filter((z) => z.config.enabled).length;
}

function refreshCounts(): void {
  zCount.textContent = `${activeCount()} active`;
  runBadge.innerHTML = `<span class="dot"></span> ${runBadgeText(running, activeCount())}`;
  toggleBtn.disabled = !running && activeCount() === 0;
  paintArm();
  if (statusIsError) return;
  showStatus(
    statusLine({
      running,
      active: activeCount(),
      total: zones.length,
      remoteTypingWanted: remoteTypingWanted(),
      phase: armPhase,
    }),
  );
}

// --- monitoring loop -------------------------------------------------------
function zoneScreenPoint(bbox: Bbox): { x: number; y: number } | null {
  if (!capturer || capturer.frameWidth === 0) return null;
  return bboxCenter(bbox);
}

// armed is null when the app could not tell (its window wasn't focused for the
// self-check), false only when synthetic input demonstrably reached nothing.
type InjectionResult = {
  ok: boolean;
  armed?: boolean | null;
  checked?: boolean;
  error?: string;
};

const noCapture: InjectionResult = { ok: false, error: 'no live capture' };

function injectInto(bbox: Bbox, text: string): Promise<InjectionResult> {
  const p = zoneScreenPoint(bbox);
  if (!p) return Promise.resolve(noCapture);
  return window.spike.runInjection({ x: p.x, y: p.y, text });
}

function interruptZone(bbox: Bbox): Promise<InjectionResult> {
  const p = zoneScreenPoint(bbox);
  if (!p) return Promise.resolve(noCapture);
  return window.spike.runInjection({ x: p.x, y: p.y, ctrlC: true });
}

// Click the zone's center to give the window under it input focus (no Enter).
function focusZone(bbox: Bbox): Promise<InjectionResult> {
  const p = zoneScreenPoint(bbox);
  if (!p) return Promise.resolve(noCapture);
  return window.spike.runInjection({ x: p.x, y: p.y, clickOnly: true });
}

function sendArrow(
  bbox: Bbox,
  key: 'up' | 'down',
  count: number,
): Promise<InjectionResult> {
  const p = zoneScreenPoint(bbox);
  if (!p) return Promise.resolve(noCapture);
  // Drop focus off the zone afterward (like a typed reply) so it can re-freeze.
  return window.spike
    .runInjection({ x: p.x, y: p.y, arrowKey: key, arrowCount: count })
    .then((r: InjectionResult) => {
      void window.spike.focusApp();
      return r;
    });
}

function reportInjection(r: InjectionResult, label: string): void {
  if (r.armed === true) setArmPhase('ready');
  const msg = !r.ok
    ? `✗ ${label} — ${r.error ?? 'injection failed'}`
    : r.armed === false
      ? `⚠ ${label} — blocked: accept the "Remote Desktop" dialog on the computer first`
      : r.armed === true
        ? `✓ ${label}`
        : `⚠ ${label} — sent, not verified: remote typing was not allowed on the computer`;
  tgEl.textContent = msg;
  tgNote(msg);
}

const ARM_RECHECK_MS = 2000;
const ARM_DENIALS_LIMIT = 30;
const ARM_CHIP: Record<'requesting' | 'ready' | 'off', { text: string; cls: string; hint: string }> = {
  requesting: {
    text: 'Remote typing · waiting',
    cls: 'badge-warn',
    hint: 'Accept the system "Remote Desktop" dialog so Telegram replies can be typed.',
  },
  ready: {
    text: 'Remote typing on',
    cls: 'badge-ok',
    hint: 'Replies sent from Telegram are typed into the zones.',
  },
  off: {
    text: 'Remote typing off · Allow',
    cls: 'badge-warn',
    hint: 'Alerts are sent, but replies from Telegram cannot be typed. Click to allow it.',
  },
};
let armPhase: ArmPhase = 'untried';
let arming = false;

function remoteTypingWanted(): boolean {
  return (
    telegram !== null && zones.some((z) => z.config.enabled && z.config.telegramEnabled)
  );
}

function paintArm(): void {
  const chip = armChip(remoteTypingWanted(), armPhase, running);
  armChipEl.hidden = chip === 'hidden';
  if (chip !== 'hidden') {
    const view = ARM_CHIP[chip];
    armChipEl.className = `badge arm-chip ${view.cls}${chip === 'off' ? ' is-action' : ''}`;
    armChipEl.innerHTML = `<span class="dot"></span> ${view.text}`;
    armChipEl.title = view.hint;
    armChipEl.disabled = chip !== 'off';
  }
  for (const z of zones) {
    const on = z.config.telegramEnabled;
    const cannotType = on && z.config.enabled && chip === 'off';
    const label = !on
      ? 'Telegram is off for this zone. Click to send alerts and accept replies.'
      : cannotType
        ? 'Alerts are sent. Replies cannot be typed: remote typing is off.'
        : 'Telegram is on: alerts are sent and replies are typed here. Click to turn off.';
    z.tgBtn.classList.toggle('is-on', on);
    z.tgBtn.classList.toggle('warn', cannotType);
    z.tgBtn.setAttribute('aria-pressed', String(on));
    z.tgBtn.setAttribute('aria-label', label);
    z.tgBtn.title = label;
  }
}

function setArmPhase(phase: ArmPhase): void {
  armPhase = phase;
  refreshCounts();
}

function nextArmCheck(): Promise<void> {
  if (document.hasFocus()) {
    return new Promise((resolve) => setTimeout(resolve, ARM_RECHECK_MS));
  }
  return new Promise((resolve) =>
    window.addEventListener('focus', () => resolve(), { once: true }),
  );
}

async function armInjection(): Promise<void> {
  if (arming || armPhase === 'ready') return;
  arming = true;
  setArmPhase('requesting');
  let armed = false;
  try {
    await window.spike.focusApp();
    let r: InjectionResult = await window.spike.runInjection({ warmup: true });
    let denials = 0;
    while (r?.ok && r.armed !== true && denials < ARM_DENIALS_LIMIT) {
      await nextArmCheck();
      r = await window.spike.runInjection({ warmup: true, recheck: true });
      if (r?.checked && r.armed === false) denials++;
    }
    armed = r?.armed === true;
  } finally {
    arming = false;
    setArmPhase(armed ? 'ready' : 'off');
  }
}

function requestRemoteTypingIfNeeded(): void {
  if (shouldRequestRemoteTyping(remoteTypingWanted(), armPhase, running)) {
    void armInjection();
  }
}

armChipEl.addEventListener('click', () => void armInjection());

// Run a zone-prefixed Telegram command: resolve the zone, ensure capture, do the
// action, and report to the UI + chat. Shared by ctrlc / up / enter.
async function runZoneAction(
  code: string,
  name: string,
  action: (bbox: Bbox) => Promise<InjectionResult>,
): Promise<void> {
  const z = zoneByName(code);
  if (!z) {
    tgNote(`Unknown zone: ${code}`);
    return;
  }
  try {
    await ensureCapture(false); // Telegram-driven: never prompt an unattended desktop
  } catch (e) {
    tgNote('Capture failed: ' + (e instanceof Error ? e.message : String(e)));
    return;
  }
  if (!capturer || capturer.frameWidth === 0) {
    tgNote('No capture yet — try again');
    return;
  }
  reportInjection(await action(z.config.bbox), `${name} → ${z.config.name}`);
}

let tgQueue: Promise<unknown> = Promise.resolve();
function tgEnqueue(fn: () => Promise<unknown>): void {
  tgQueue = tgQueue.then(fn).catch(() => {});
}
function tgNote(text: string, threadId: number | undefined = replyThread): void {
  const t = telegram;
  if (t) tgEnqueue(() => t.sendNote(text, threadId));
}

// In a forum group every active, Telegram-enabled zone owns a topic named after its
// code and monitor ("z3-m2", code first so a list reads in zone order). forumMode is false for a flat chat, and then no
// thread is ever used and everything below is a no-op.
let forumMode = false;
let replyThread: number | undefined;
let knownDisplays: DisplayInfo[] = [];

function paintMonitor(z: Zone): void {
  const cell = z.row.querySelector('.zmonitor');
  const monitor = monitorNumber(z.config.bbox, knownDisplays);
  if (cell) cell.textContent = monitor ? `m${monitor}` : '—';
}

function zoneLabel(z: Zone): string {
  return zoneTopicName(z.config.name, z.label, monitorNumber(z.config.bbox, knownDisplays));
}

function ownsTopic(z: Zone): boolean {
  return z.config.enabled && z.config.telegramEnabled;
}

async function topicFor(z: Zone): Promise<number | undefined> {
  const t = telegram;
  if (!t || !forumMode || !ownsTopic(z)) return undefined;
  const name = zoneLabel(z);
  if (!z.topic) {
    const id = await t.createTopic(name);
    if (id === null) return undefined;
    z.topic = { id, name };
    await prefsStore.save(collectPrefs());
  } else if (z.topic.name !== name && (await t.renameTopic(z.topic.id, name))) {
    z.topic = { id: z.topic.id, name };
    scheduleSave();
  }
  return z.topic.id;
}

async function sendToZone(
  z: Zone,
  send: (threadId?: number) => Promise<SendOutcome>,
): Promise<void> {
  const t = telegram;
  const post = async (threadId?: number): Promise<SendOutcome> => {
    const outcome = await send(threadId);
    if (t && threadId !== undefined && outcome === 'sent') await t.unpinTopic(threadId);
    return outcome;
  };
  const threadId = await topicFor(z);
  if ((await post(threadId)) !== 'no-topic') return;
  z.topic = null;
  const recreated = await topicFor(z);
  if (recreated !== undefined) await post(recreated);
}

function syncTopics(): void {
  if (!forumMode) return;
  tgEnqueue(async () => {
    knownDisplays = (await window.spike.getDisplays()).displays;
    zones.forEach(paintMonitor);
    for (const z of [...zones].reverse()) await topicFor(z);
  });
}

// Topics live only while the app runs: closing it deletes them and the next
// launch creates them again. A topic that could not be deleted (offline) keeps
// its link, so the next launch reuses it instead of leaving an orphan.
async function dropAllTopics(): Promise<void> {
  const t = telegram;
  if (!t || !forumMode) return;
  await new Promise<void>((done) => {
    tgEnqueue(async () => {
      for (const z of zones) {
        if (z.topic && (await t.removeTopic(z.topic.id))) z.topic = null;
      }
      await prefsStore.save(collectPrefs());
      done();
    });
  });
}

window.spike.onBeforeClose(() => {
  void dropAllTopics().finally(() => window.spike.readyToClose());
});

function dropTopicOf(z: Zone): void {
  const t = telegram;
  const topic = z.topic;
  if (!t || !forumMode || !topic) return;
  z.topic = null;
  tgEnqueue(() => t.removeTopic(topic.id));
}

let freezeBatch: { frame: PixelFrame; zone: Zone }[] | null = null;

function sendFrozenTelegram(z: Zone): void {
  const tg = telegram;
  if (!tg || !capturer || capturer.frameWidth === 0) return;
  let frame: PixelFrame;
  try {
    frame = capturer.grabRegion(z.config.photoBbox ?? z.config.bbox);
  } catch {
    return;
  }
  if (forumMode) {
    tgEnqueue(() =>
      sendToZone(z, (threadId) =>
        tg.sendFrozen(frame, zoneLabel(z), [], threadId),
      ),
    );
    return;
  }
  if (freezeBatch) {
    freezeBatch.push({ frame, zone: z });
    return;
  }
  // Microtask, not sync: lets checkZones' mid-loop notifyFrozen calls settle
  // every zone's state first, so all messages share one button set.
  freezeBatch = [{ frame, zone: z }];
  queueMicrotask(() => {
    const events = freezeBatch ?? [];
    freezeBatch = null;
    const codes = zones
      .filter((zz) => zz.state.isFrozen && zz.config.telegramEnabled)
      .map((zz) => zz.config.name);
    for (const ev of events)
      tgEnqueue(() => tg.sendFrozen(ev.frame, zoneLabel(ev.zone), codes));
  });
}

const notifier = {
  notifyFrozen(frame: PixelFrame, name: string): void {
    const z = zones.find((zz) => zz.config.name === name);
    if (z) lastFrozenBbox = [...z.config.bbox] as Bbox;
    if (z && z.config.telegramEnabled) sendFrozenTelegram(z);
  },
};

function notifyAlreadyFrozen(z: Zone): void {
  if (!telegram || !z.config.telegramEnabled || !z.state.isFrozen) return;
  lastFrozenBbox = [...z.config.bbox] as Bbox;
  sendFrozenTelegram(z);
}

function liveLabel(z: Zone): string {
  return rowLabel(stateKind(z.state, threshold()), z.state.frozenCount, consec());
}

function paintZone(z: Zone): void {
  const s = z.state;
  const noStream = !capturer || capturer.frameWidth === 0;
  const kind = rowKind(
    z.config.enabled,
    running,
    s.captureFailed || noStream,
    stateKind(s, threshold()),
  );
  const live = isLive(kind);
  z.row.classList.toggle('is-off', kind === 'off');
  z.simpct.textContent = live ? `${(s.similarity * 100).toFixed(1)}%` : '—';
  z.simpct.style.color = live ? KIND_COLOR[kind] : '';
  z.pill.textContent = rowLabel(kind, s.frozenCount, consec());
  z.pill.className = `pill pill-${kind}`;
}

function tick(): void {
  if (!monitor || !capturer || capturer.frameWidth === 0 || zones.length === 0)
    return;
  monitor.checkZones(
    zones.map((z) => z.config),
    zones.map((z) => z.state),
    threshold(),
    consec(),
  );
  for (const z of zones) paintZone(z);
  updateAlarm();
  syncHighlights();
  lastCheck.textContent = `Last check ${new Date().toLocaleTimeString()}`;
  refreshCounts();
}

function setRunning(on: boolean): void {
  running = on;
  toggleBtn.innerHTML = on
    ? `${SVG_STOP}<span>Stop · ${HOTKEYS.toggle}</span>`
    : `${SVG_PLAY}<span>Start · ${HOTKEYS.toggle}</span>`;
  toggleBtn.classList.toggle('is-running', on);
  topbar.classList.toggle('is-running', on);
  runBadge.className = `badge ${on ? 'badge-live' : 'badge-idle'}`;
  zones.forEach(paintZone);
  refreshCounts();
  syncPreviews();
}

async function startMonitoring(atTheComputer = true): Promise<void> {
  if (timer || activeCount() === 0) return;
  clearError();
  try {
    const cap = await ensureCapture(
      true,
      zones.filter((z) => z.config.enabled).map((z) => z.config.bbox),
    );
    if (!monitor)
      monitor = new FreezeMonitor(
        cap,
        new RMSComparator(),
        silentMonitorSound,
        notifier,
      );
    zones.forEach((z) => z.state.reset());
    timer = setInterval(tick, intervalMs());
    setRunning(true);
    if (cap.frameWidth === 0) {
      showError('No monitor is shared, so nothing is watched. Press Screens to share one.');
    }
    if (atTheComputer) requestRemoteTypingIfNeeded();
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    showError(
      IS_MAC
        ? `Capture failed. Allow Screen Recording for this app in System Settings: ${reason}`
        : `Capture failed. Press Start again and share a monitor: ${reason}`,
    );
  }
}

function stopMonitoring(): void {
  clearError();
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  stopAlarm();
  setRunning(false);
  syncHighlights();
}

toggleBtn.addEventListener('click', () =>
  running ? stopMonitoring() : void startMonitoring(),
);
window.spike.onHotkey((which: string) => {
  if (which === 'toggle') {
    if (running) stopMonitoring();
    else void startMonitoring();
  }
});

// --- overlay-driven zone selection ----------------------------------------
let overlayBusy = false; // guards against stacking overlays (e.g. rapid clicks)

async function withOverlay(use: () => Promise<void>): Promise<void> {
  if (overlayBusy) return;
  overlayBusy = true;
  syncHighlights();
  syncPreviews();
  try {
    await window.spike.setWindowVisible(false);
    await use();
  } finally {
    await window.spike.setWindowVisible(true);
    overlayBusy = false;
    syncHighlights();
    syncPreviews();
  }
}

async function editOverlay(params: object): Promise<OverlayPart | null> {
  const res = await window.spike.openOverlay(params);
  return res ? mergeOverlayParts(res.parts) : null;
}

function bboxEq(a: Bbox, b: Bbox): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
}

function updateZoneBbox(z: Zone, bbox: Bbox): void {
  z.config.bbox = bbox;
  z.state.reset();
  paintZone(z);
  paintMonitor(z);
  updateAlarm();
  syncTopics();
  syncPreviews();
  scheduleSave();
}

function selectZones(): void {
  void withOverlay(async () => {
    const res = await editOverlay({
      mode: 'select',
      zones: zones.map((z) => z.config.bbox),
      names: zones.map((z) => z.config.name),
    });
    if (!res) return;
    for (const [i, b] of res.moved) {
      const z = zones[i];
      if (z && !bboxEq(z.config.bbox, b)) updateZoneBbox(z, b);
    }
    const doomed = res.removed.map((i) => zones[i]).filter(Boolean);
    for (const z of doomed) removeZone(z);
    for (const b of res.added) addZone(b);
  });
}

function openCaptureZone(z: Zone, onSet: () => void): void {
  void withOverlay(async () => {
    const res = await editOverlay({
      mode: 'capture',
      detection: z.config.bbox,
      current: z.config.photoBbox,
    });
    if (res?.capture) {
      z.config.photoBbox = res.capture;
      onSet();
    }
  });
}

selectBtn.addEventListener('click', selectZones);

window.spike.onPreviewBboxChanged(
  ({
    zoneName,
    target,
    bbox,
  }: {
    zoneName: string;
    target: 'detection' | 'capture';
    bbox: Bbox;
  }) => {
    const z = zoneByName(zoneName);
    if (!z) return;
    if (target === 'detection') {
      if (!bboxEq(z.config.bbox, bbox)) {
        updateZoneBbox(z, bbox);
        syncHighlights();
      }
    } else if (target === 'capture') {
      if (!z.config.photoBbox || !bboxEq(z.config.photoBbox, bbox)) {
        z.config.photoBbox = bbox;
        syncPreviews();
        scheduleSave();
      }
    }
  },
);

// Escape hatch when the portal-pick order doesn't match the physical layout
// (undetectable in software with same-resolution monitors): drop every live
// stream and re-run acquisition, prompting again in the same left-to-right order.
screensBtn.addEventListener('click', () => {
  if (!capturer) return;
  capturer.stopAll();
  zones.forEach((z) => z.state.reset()); // stale prevImage/frozenCount would false-freeze
  clearError();
  void ensureCapture().catch((e) => {
    showError('Capture failed: ' + (e instanceof Error ? e.message : String(e)));
  });
});

// --- Telegram --------------------------------------------------------------
type TgBadgeState = 'idle' | 'checking' | 'ok' | 'error';
function setTgBadge(state: TgBadgeState, label: string): void {
  const cls =
    state === 'ok' ? 'badge-ok' : state === 'error' ? 'badge-err' : 'badge-idle';
  tgBadge.className = `badge ${cls}`;
  tgBadge.innerHTML = `<span class="dot"></span> ${label}`;
}

function zoneByName(name: string | null): Zone | null {
  if (!name) return null;
  const lower = name.toLowerCase();
  return zones.find((z) => z.config.name.toLowerCase() === lower) ?? null;
}

function sendStatus(): void {
  const t = telegram;
  if (!t) return;
  const header = running ? 'Monitoring' : 'Paused';
  const zoneLines = zones.length
    ? zones
        .map(
          (z) =>
            `${zoneLabel(z)}  ${z.config.enabled ? liveLabel(z) : 'OFF'}`,
        )
        .join('\n')
    : 'No zones';
  const threadId = replyThread;
  tgEnqueue(() => t.sendText(`${header}\n${zoneLines}`, threadId));
}

async function sendZoneState(code: string): Promise<void> {
  const t = telegram;
  if (!t) return;
  const z = zoneByName(code);
  if (!z) {
    tgNote(`Unknown zone: ${code}`);
    return;
  }
  // Uses whatever is already live — Telegram-driven, so never prompts.
  try {
    await ensureCapture(false);
  } catch (e) {
    tgNote('Capture failed: ' + (e instanceof Error ? e.message : String(e)));
    return;
  }
  if (!capturer || capturer.frameWidth === 0) {
    tgNote('No capture yet — try again');
    return;
  }
  let frame: PixelFrame;
  try {
    frame = capturer.grabRegion(z.config.photoBbox ?? z.config.bbox);
  } catch {
    tgNote(`Capture failed: ${code}`);
    return;
  }
  const state = z.config.enabled
    ? liveLabel(z)
    : 'OFF';
  tgEnqueue(() =>
    sendToZone(z, (threadId) => t.sendPhoto(frame, `${zoneLabel(z)} · ${state}`, threadId)),
  );
}

function sendHelp(): void {
  const t = telegram;
  if (!t) return;
  const lines = [
    'Commands (/ optional):',
    'status        zones + state',
    'start / stop  monitoring',
    'zones         buttons per zone',
    'ss <code>     zone state photo',
    'defocus       drop zone focus',
    'help          this list',
    '',
    'z1: text   type into a zone',
    'z1: enter  press Enter',
    'z1: ctrlc  send Ctrl+C',
    'z1: up [n] Arrow Up (n times)',
    'z1: down [n] Arrow Down (n times)',
    '',
    'In a group with topics, write inside a',
    'zone topic and drop the "z1:" prefix.',
    '',
    'A photo is saved on the computer and its',
    'file path is typed after the caption.',
  ];
  const threadId = replyThread;
  tgEnqueue(() => t.sendText(lines.join('\n'), threadId));
}

function sendZoneButtons(): void {
  const t = telegram;
  if (!t) return;
  const codes = zones.map((z) => z.config.name);
  if (!codes.length) {
    tgNote('No zones');
    return;
  }
  const threadId = replyThread;
  tgEnqueue(() => t.sendButtons('Tap a zone for its current state:', codes, 'ss:', threadId));
}

async function runDefocus(): Promise<void> {
  try {
    await window.spike.focusApp();
    tgNote('✓ Defocus');
  } catch (e) {
    tgNote('Defocus failed: ' + (e instanceof Error ? e.message : String(e)));
  }
}

const CHAT_COMMANDS = Object.keys(TELEGRAM_COMMANDS).filter((word) => word !== 'enter');

// A message written inside a zone's topic is addressed to that zone; replies
// and confirmations for it go back to the same topic.
let inboxSequence = 0;

// An image cannot be typed, so it is saved on this machine and what goes into
// the zone is its caption followed by the path of the file.
async function saveIncomingImage(image: IncomingImage): Promise<string | null> {
  const t = telegram;
  const bytes = t ? await t.downloadFile(image.fileId) : null;
  if (!bytes) return null;
  const name = inboxFileName(Date.now(), ++inboxSequence, image.extension);
  return window.spike.saveInboxImage({ name, bytes });
}

async function onTelegramMessage(
  text: string,
  threadId?: number,
  image?: IncomingImage,
): Promise<void> {
  const owner = threadId === undefined ? undefined : zones.find((z) => z.topic?.id === threadId);
  replyThread = threadId;
  try {
    let message = text;
    if (image) {
      const path = await saveIncomingImage(image);
      if (!path) {
        tgNote('Not sent: the image could not be downloaded.');
        return;
      }
      message = withAttachment(text, path);
    }
    await handleReply(owner ? scopeToZone(message, owner.config.name, CHAT_COMMANDS) : message);
  } finally {
    replyThread = undefined;
  }
}

async function handleReply(text: string): Promise<void> {
  // Commands work with or without a leading "/", normalized (trim + lowercase)
  // like the "enter" reply word.
  const norm = text.trim().replace(/^\//, '');
  const ss = /^ss\b\s*(\S*)/i.exec(norm);
  if (ss) {
    if (ss[1]) sendZoneState(ss[1]);
    else tgNote('Usage: ss <zone>');
    return;
  }
  // 'enter' is excluded here: it's a per-zone reply action handled below, not a
  // standalone command (a bare "enter" presses Enter on the selected zone).
  const cmd = TELEGRAM_COMMANDS[norm.toLowerCase()];
  if (cmd && cmd !== 'enter') {
    if (cmd === 'help') {
      sendHelp();
      return;
    }
    if (cmd === 'zones') {
      sendZoneButtons();
      return;
    }
    if (cmd === 'defocus') {
      runDefocus();
      return;
    }
    if (cmd === 'start') {
      await startMonitoring(false);
      if (running && remoteTypingWanted() && armPhase !== 'ready') {
        tgNote(
          'Remote typing is not allowed on the computer yet. Alerts will arrive, but replies cannot be typed until someone allows it there.',
        );
      }
    } else if (cmd === 'stop') stopMonitoring();
    sendStatus(); // reply with the (possibly updated) state
    return;
  }
  // Zone-prefixed action commands ("z2 up" / "z2: up") — require an explicit zone.
  // (A bare "enter" stays handled below as the selected/last-zone reply word.)
  const ctrlcZone = parseCtrlc(norm);
  if (ctrlcZone) {
    await runZoneAction(ctrlcZone, 'Ctrl+C', interruptZone);
    return;
  }
  const up = parseUp(norm);
  if (up) {
    const n = Math.min(Math.max(up.count, 1), ARROW_REPEAT_MAX);
    await runZoneAction(up.zone, `Up ×${n}`, (bbox) => sendArrow(bbox, 'up', n));
    return;
  }
  const down = parseDown(norm);
  if (down) {
    const n = Math.min(Math.max(down.count, 1), ARROW_REPEAT_MAX);
    await runZoneAction(down.zone, `Down ×${n}`, (bbox) => sendArrow(bbox, 'down', n));
    return;
  }
  const enterZone = parseEnter(norm);
  if (enterZone) {
    await runZoneAction(enterZone, 'Enter', (bbox) => injectInto(bbox, ''));
    return;
  }
  const { zone, message } = parseZoneReply(
    text,
    zones.map((z) => z.config.name),
  );
  const lastFrozen = lastFrozenBbox
    ? (zones.find((z) => bboxEq(z.config.bbox, lastFrozenBbox))?.config.name ?? null)
    : null;
  const targetZone = zoneByName(
    pickTarget(zone, [zoneByName(selectedZoneName)?.config.name ?? null, lastFrozen], forumMode),
  );
  const target = targetZone?.config.bbox ?? (forumMode ? null : lastFrozenBbox);
  const refusal = !target
    ? forumMode
      ? 'Not sent: this is not the topic of a zone. Write inside a zone topic, or use "z2: <text>".'
      : 'No target zone — tap a zone first, or reply "z2: <text>"'
    : !capturer || capturer.frameWidth === 0
      ? 'Not sent: the app is not capturing yet. Press Start on the computer first.'
      : null;
  if (!target || refusal) {
    tgEl.textContent = refusal ?? '';
    tgNote(refusal ?? '');
    return;
  }
  const tag = targetZone ? ` → ${targetZone.config.name}` : '';
  if (TELEGRAM_COMMANDS[message.trim().toLowerCase()] === 'enter') {
    reportInjection(await injectInto(target, ''), `Enter${tag}`);
  } else {
    const result = await injectInto(target, message);
    void window.spike.focusApp();
    reportInjection(result, `Typed${tag}: ${message}`);
  }
}

function onZoneCallback(data: string): string {
  // "ss:<code>" (the /zones buttons) sends the zone's state photo and clicks the
  // zone to focus it; a bare code (the freeze chooser) sends Enter + pre-selects.
  if (data.startsWith('ss:')) {
    const code = data.slice(3);
    const z = zoneByName(code);
    if (!z) return 'Unknown zone';
    selectedZoneName = code; // a following typed reply targets this zone
    void sendZoneState(code).then(() => focusZone(z.config.bbox));
    return `${code} · sent + focus`;
  }
  const z = zoneByName(data);
  if (!z || !capturer || capturer.frameWidth === 0) return 'Unknown zone';
  selectedZoneName = data;
  void injectInto(z.config.bbox, '').then(() => tgNote(`✓ Enter → ${data}`, z.topic?.id));
  return `Enter → ${data} · reply to type`;
}

function applyCreds(token: string, chatId: string): void {
  if (poller) poller.stop();
  if (token && chatId) {
    telegram = new TelegramNotifier(
      token,
      chatId,
      (s: string) => (tgEl.textContent = s),
    );
    poller = new TelegramPoller(token, chatId, onTelegramMessage, onZoneCallback);
    poller.start(); // remote control is on whenever creds are set
    setTgBadge('checking', 'Checking…');
    void verifyCreds(telegram);
  } else {
    telegram = null;
    poller = null;
    forumMode = false;
    setTgBadge('idle', 'Not set');
    noteTelegramSetup('missing');
  }
  refreshCounts();
}

async function verifyCreds(notifier: TelegramNotifier): Promise<void> {
  const r = await notifier.verify();
  if (notifier !== telegram) return; // creds changed during the check — ignore
  forumMode = r.status === 'ok' && r.forum;
  noteTelegramSetup(r.status === 'ok' ? 'connected' : 'failed');
  if (r.status === 'ok') {
    setTgBadge('ok', r.forum ? 'Connected · topics' : 'Connected');
    syncTopics();
  } else if (r.status === 'bad-token') setTgBadge('error', 'Bad token');
  else if (r.status === 'bad-chat') setTgBadge('error', 'Bad chat ID');
  else setTgBadge('error', 'Offline');
}

let credsTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleCredsSave(): void {
  if (credsTimer) clearTimeout(credsTimer);
  credsTimer = setTimeout(() => {
    const token = tgToken.value.trim();
    const chatId = tgChat.value.trim();
    void window.spike.saveTelegramConfig({ token, chatId });
    applyCreds(token, chatId);
  }, 400);
}
[tgToken, tgChat].forEach((el) =>
  el.addEventListener('input', scheduleCredsSave),
);

resetBtn.addEventListener('click', () => {
  if (
    !window.confirm(
      'Reset everything? The settings go back to their defaults and every zone is removed, with its Telegram topic. The Telegram credentials are kept.',
    )
  )
    return;
  stopMonitoring();
  for (const z of zones) {
    dropTopicOf(z);
    z.row.remove();
  }
  zones.length = 0;
  thresholdEl.value = String(DEFAULT_THRESHOLD);
  intervalEl.value = String(DEFAULT_INTERVAL_MS);
  consecEl.value = String(DEFAULT_CONSEC);
  volumeEl.value = '1';
  syncNumFields();
  refreshEmpty();
  refreshCounts();
  syncHighlights();
  syncPreviews();
  scheduleSave();
});

// --- init ------------------------------------------------------------------
window.spike.getVersion().then((v: string) => (verEl.textContent = v));
void window.spike
  .getDisplays()
  .then((r: { displays: DisplayInfo[] }) => {
    knownDisplays = r.displays;
    zones.forEach(paintMonitor);
  });

let updateOffer: UpdateOffer | null = null;
let updateInstallable = false;

function showUpdate(offer: UpdateOffer | null): void {
  updateOffer = offer;
  updateBtn.hidden = !offer;
  updateBtn.disabled = false;
  if (offer) updateBtn.textContent = `Update to ${offer.version}`;
}

async function checkForUpdate(): Promise<void> {
  if (updateBtn.disabled) return;
  try {
    const { feedUrl, canInstall } = await window.spike.getUpdateConfig();
    const current: string = await window.spike.getVersion();
    const offer = offerFrom(await new GithubUpdateFeed(feedUrl).latest(), current);
    updateInstallable = canInstall;
    showUpdate(offer && (!canInstall || offer.assetUrl) ? offer : null);
  } catch {
    showUpdate(null);
  }
}

updateBtn.addEventListener('click', async () => {
  const offer = updateOffer;
  if (!offer) return;
  if (!updateInstallable || !offer.assetUrl) {
    void window.spike.openReleasePage(offer.pageUrl);
    return;
  }
  const question =
    `Install version ${offer.version} now? The app restarts, monitoring stops ` +
    'and the system asks for your password.';
  if (!window.confirm(question)) return;
  updateBtn.disabled = true;
  updateBtn.textContent = 'Updating…';
  showStatus(`Downloading version ${offer.version}…`);
  const result = await window.spike.installUpdate({
    assetUrl: offer.assetUrl,
    sha256: offer.sha256,
  });
  if (result.ok) return;
  showUpdate(offer);
  if (result.error === 'cancelled') showStatus('Update cancelled.');
  else showError(`Update failed: ${result.error}`);
});

void checkForUpdate();
setInterval(() => void checkForUpdate(), UPDATE_CHECK_MS);
window.spike
  .getTelegramConfig()
  .then(({ token, chatId }: { token: string; chatId: string }) => {
    tgToken.value = token;
    tgChat.value = chatId;
    applyCreds(token, chatId);
  });
selectLbl.textContent = 'Select zones';
thresholdEl.value = String(DEFAULT_THRESHOLD);
intervalEl.value = String(DEFAULT_INTERVAL_MS);
consecEl.value = String(DEFAULT_CONSEC);
syncNumFields();
refreshEmpty();
setRunning(false);
void prefsStore.load().then((saved) => {
  if (saved) applyPrefs(saved);
  prefsLoaded = true; // only now do user changes start persisting
  decideConfigAtLaunch();
});
window.addEventListener(
  'error',
  (e) => showError('Unexpected error: ' + e.message),
);

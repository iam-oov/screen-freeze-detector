export type ArmPhase = 'untried' | 'requesting' | 'ready' | 'off';
export type ArmChip = 'hidden' | 'requesting' | 'ready' | 'off';

export function armChip(wanted: boolean, phase: ArmPhase, running: boolean): ArmChip {
  if (!wanted) return 'hidden';
  if (phase !== 'untried') return phase;
  return running ? 'off' : 'hidden';
}

export function shouldRequestRemoteTyping(
  wanted: boolean,
  phase: ArmPhase,
  running: boolean,
): boolean {
  return running && wanted && phase !== 'ready' && phase !== 'requesting';
}

export type LiveKind = 'ok' | 'warn' | 'frozen';
export type RowKind = 'off' | 'idle' | 'no-capture' | LiveKind;

export function rowKind(
  enabled: boolean,
  running: boolean,
  captureFailed: boolean,
  live: LiveKind,
): RowKind {
  if (!enabled) return 'off';
  if (!running) return 'idle';
  return captureFailed ? 'no-capture' : live;
}

export function isLive(kind: RowKind): kind is LiveKind {
  return kind === 'ok' || kind === 'warn' || kind === 'frozen';
}

const ROW_LABEL: Record<RowKind, string> = {
  off: 'Off',
  idle: 'Idle',
  'no-capture': 'No capture',
  ok: 'OK',
  warn: 'Still',
  frozen: 'Frozen',
};

export function rowLabel(kind: RowKind, stillCount: number, needed: number): string {
  if (kind !== 'warn') return ROW_LABEL[kind];
  return `${ROW_LABEL.warn} ${Math.min(stillCount, needed)}/${needed}`;
}

export function runBadgeText(running: boolean, active: number): string {
  if (!running) return 'Stopped';
  return `Watching ${active} ${active === 1 ? 'zone' : 'zones'}`;
}

export type TelegramSetup = 'pending' | 'missing' | 'connected' | 'failed';

export function configStartsCollapsed(zoneCount: number, telegram: TelegramSetup): boolean | null {
  if (telegram === 'pending') return null;
  return zoneCount > 0 && telegram === 'connected';
}

export const ZONE_LABEL_MAX = 24;

export function cleanZoneLabel(input: string): string {
  return input.replace(/\s+/g, ' ').trim().slice(0, ZONE_LABEL_MAX).trim();
}

export function zoneTag(code: string, label: string): string {
  return label ? `${code.toUpperCase()} ${label}` : code.toUpperCase();
}

export function captureTag(code: string): string {
  return `${code.toUpperCase()} cap`;
}

export function shouldShowCapturePreview(telegramEnabled: boolean, photoBbox: unknown): boolean {
  return telegramEnabled && photoBbox !== null;
}

export function shouldShowFrozenHighlight(
  enabled: boolean,
  isFrozen: boolean,
  captureFailed: boolean,
  previewOpen: boolean,
): boolean {
  return enabled && isFrozen && !captureFailed && !previewOpen;
}

function seconds(ms: number): string {
  return `${Number((ms / 1000).toFixed(1))} s`;
}

export function alertDelayText(consec: number, intervalMs: number): string {
  return `Alerts after about ${seconds(consec * intervalMs)} without change.`;
}

export interface StatusInput {
  running: boolean;
  active: number;
  total: number;
  remoteTypingWanted: boolean;
  phase: ArmPhase;
}

export const REMOTE_TYPING_REQUEST =
  'Allow “Remote Desktop” in the system dialog so Telegram replies can be typed.';

export function statusLine(s: StatusInput): string {
  if (s.remoteTypingWanted && s.phase === 'requesting') return REMOTE_TYPING_REQUEST;
  if (s.running) return `Watching ${s.active} of ${s.total} zones`;
  if (s.total === 0) return 'Idle — select zones to begin';
  const zones =
    s.active === s.total
      ? `${s.total} ${s.total === 1 ? 'zone' : 'zones'} ready`
      : `${s.active} of ${s.total} zones active`;
  const ask =
    s.active > 0 && s.remoteTypingWanted && s.phase !== 'ready'
      ? '. Start will also ask to allow remote typing.'
      : '';
  return `Idle — ${zones}${ask}`;
}

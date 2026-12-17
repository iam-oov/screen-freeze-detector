import test from 'node:test';
import assert from 'node:assert/strict';
import {
  alertDelayText,
  armChip,
  cleanZoneLabel,
  configStartsCollapsed,
  runBadgeText,
  zoneTag,
  captureTag,
  shouldShowCapturePreview,
  shouldShowFrozenHighlight,
  isLive,
  REMOTE_TYPING_REQUEST,
  rowKind,
  rowLabel,
  shouldRequestRemoteTyping,
  statusLine,
} from './window-state.ts';

test('the remote typing chip stays away while no zone uses Telegram', () => {
  for (const phase of ['untried', 'requesting', 'ready', 'off'] as const) {
    assert.equal(armChip(false, phase, true), 'hidden');
    assert.equal(armChip(false, phase, false), 'hidden');
  }
});

test('the chip is silent before the first Start and offers a retry while running', () => {
  assert.equal(armChip(true, 'untried', false), 'hidden');
  assert.equal(armChip(true, 'untried', true), 'off');
});

test('the chip follows the request once it was made, running or not', () => {
  assert.equal(armChip(true, 'requesting', true), 'requesting');
  assert.equal(armChip(true, 'ready', false), 'ready');
  assert.equal(armChip(true, 'off', false), 'off');
});

test('remote typing is requested only while running, wanted and not settled', () => {
  assert.equal(shouldRequestRemoteTyping(true, 'untried', true), true);
  assert.equal(shouldRequestRemoteTyping(true, 'off', true), true);
  assert.equal(shouldRequestRemoteTyping(true, 'untried', false), false);
  assert.equal(shouldRequestRemoteTyping(false, 'untried', true), false);
  assert.equal(shouldRequestRemoteTyping(true, 'ready', true), false);
  assert.equal(shouldRequestRemoteTyping(true, 'requesting', true), false);
});

test('a row reads Off, Idle or No capture before any live state', () => {
  assert.equal(rowKind(false, true, false, 'frozen'), 'off');
  assert.equal(rowKind(true, false, false, 'frozen'), 'idle');
  assert.equal(rowKind(true, true, true, 'frozen'), 'no-capture');
  assert.equal(rowKind(true, true, false, 'warn'), 'warn');
});

test('a zone that stopped changing shows how close it is to frozen', () => {
  assert.equal(rowLabel('warn', 2, 4), 'Still 2/4');
  assert.equal(rowLabel('warn', 9, 4), 'Still 4/4');
  assert.equal(rowLabel('ok', 0, 4), 'OK');
  assert.equal(rowLabel('frozen', 4, 4), 'Frozen');
  assert.equal(rowLabel('no-capture', 0, 4), 'No capture');
});

test('the run badge says what is being watched, or that nothing is', () => {
  assert.equal(runBadgeText(false, 3), 'Stopped');
  assert.equal(runBadgeText(true, 3), 'Watching 3 zones');
  assert.equal(runBadgeText(true, 1), 'Watching 1 zone');
});

test('the configuration starts collapsed only when zones and Telegram are ready', () => {
  assert.equal(configStartsCollapsed(3, 'connected'), true);
  assert.equal(configStartsCollapsed(0, 'connected'), false);
  assert.equal(configStartsCollapsed(3, 'missing'), false);
  assert.equal(configStartsCollapsed(3, 'failed'), false);
  assert.equal(configStartsCollapsed(3, 'pending'), null);
});

test('a zone name is trimmed, single-spaced and kept short', () => {
  assert.equal(cleanZoneLabel('  api   server  '), 'api server');
  assert.equal(cleanZoneLabel('   '), '');
  assert.equal(cleanZoneLabel('a'.repeat(40)).length, 24);
  assert.equal(cleanZoneLabel(`${'a'.repeat(23)} b`), 'a'.repeat(23));
});

test('the on-screen tag shows the code in capitals and the name as typed', () => {
  assert.equal(zoneTag('z3', ''), 'Z3');
  assert.equal(zoneTag('z3', 'api'), 'Z3 api');
  assert.equal(captureTag('z3'), 'Z3 cap');
});

test('the capture preview appears only when Telegram is on and a custom capture area exists', () => {
  assert.equal(shouldShowCapturePreview(true, [10, 20, 30, 40]), true);
  assert.equal(shouldShowCapturePreview(true, null), false);
  assert.equal(shouldShowCapturePreview(false, [10, 20, 30, 40]), false);
});

test('the yellow preview temporarily suppresses the blinking red highlight for that same zone', () => {
  assert.equal(shouldShowFrozenHighlight(true, true, false, false), true);
  assert.equal(shouldShowFrozenHighlight(true, true, false, true), false);
  assert.equal(shouldShowFrozenHighlight(false, true, false, false), false);
  assert.equal(shouldShowFrozenHighlight(true, false, false, false), false);
  assert.equal(shouldShowFrozenHighlight(true, true, true, false), false);
});

test('only live states carry a similarity value', () => {
  assert.deepEqual(
    (['off', 'idle', 'no-capture', 'ok', 'warn', 'frozen'] as const).map(isLive),
    [false, false, false, true, true, true],
  );
});

test('the alert delay is the frames multiplied by the interval', () => {
  assert.equal(alertDelayText(4, 5000), 'Alerts after about 20 s without change.');
  assert.equal(alertDelayText(3, 500), 'Alerts after about 1.5 s without change.');
  assert.equal(alertDelayText(1, 2000), 'Alerts after about 2 s without change.');
});

const idle = { running: false, active: 3, total: 4, remoteTypingWanted: false, phase: 'untried' } as const;

test('the idle status counts the active zones', () => {
  assert.equal(statusLine({ ...idle, total: 0, active: 0 }), 'Idle — select zones to begin');
  assert.equal(statusLine(idle), 'Idle — 3 of 4 zones active');
  assert.equal(statusLine({ ...idle, active: 4 }), 'Idle — 4 zones ready');
  assert.equal(statusLine({ ...idle, active: 1, total: 1 }), 'Idle — 1 zone ready');
});

test('the idle status announces the request that Start will make', () => {
  const wanted = { ...idle, remoteTypingWanted: true };
  assert.equal(
    statusLine(wanted),
    'Idle — 3 of 4 zones active. Start will also ask to allow remote typing.',
  );
  assert.equal(statusLine({ ...wanted, phase: 'ready' }), 'Idle — 3 of 4 zones active');
  assert.equal(statusLine({ ...wanted, active: 0 }), 'Idle — 0 of 4 zones active');
});

test('a pending request takes over the status line, then the watch count returns', () => {
  const running = { ...idle, running: true, remoteTypingWanted: true };
  assert.equal(statusLine({ ...running, phase: 'requesting' }), REMOTE_TYPING_REQUEST);
  assert.equal(statusLine({ ...running, phase: 'ready' }), 'Watching 3 of 4 zones');
  assert.equal(
    statusLine({ ...running, remoteTypingWanted: false, phase: 'requesting' }),
    'Watching 3 of 4 zones',
  );
});

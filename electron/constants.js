module.exports = {
  // Global hotkey: toggle monitoring (zone selection is button-only).
  HOTKEYS: { toggle: 'F10' },
  // Detection defaults; the sliders/stepper override these live.
  DEFAULTS: { threshold: 0.997, intervalMs: 5000, consec: 4 },
  // Freeze alarm: how often the beep repeats while a zone stays frozen (ms).
  // Decoupled from the capture interval so the alarm can be as urgent as wanted.
  ALARM_REPEAT_MS: 2000,
  // Alarm beep gain at 100% volume (0..1); the volume slider scales this down.
  ALARM_PEAK_GAIN: 0.9,
  // Max repeats for the Telegram arrow commands ("z2 up 4" / "z2 down 4"); clamps.
  ARROW_REPEAT_MAX: 5,
  UPDATE_CHECK_MS: 6 * 60 * 60 * 1000,
  PASTE_SETTLE_MS: 800,
  FOCUS_SETTLE_MS: 700,
  KEYS_LAND_MS: 400,
  INBOX_KEEP_DAYS: 7,
  CLOSE_GRACE_MS: 4000,
  // Telegram command words: a message equal to one of these (trim + lowercase,
  // leading "/" optional) runs the action. "enter" is a per-zone reply action
  // (injects Enter into the target zone); the rest are standalone app commands
  // (status summary, start/stop monitoring, zones buttons, defocus click, help).
  // "ss <code>" is handled separately (it takes an argument).
  TELEGRAM_COMMANDS: {
    enter: 'enter',
    status: 'status',
    start: 'start',
    stop: 'stop',
    zones: 'zones',
    defocus: 'defocus',
    help: 'help',
  },
};

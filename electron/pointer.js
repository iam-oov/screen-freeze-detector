// Moves the OS pointer for synthetic input.
//
// nut.js moves it with XWarpPointer. Under XWayland that only updates the X
// server's idea of the pointer: the compositor's real pointer stays put, and
// the click that follows (XTEST, which the compositor does honour) lands
// wherever the user left the mouse instead of on the zone. Measured on Ubuntu
// 26.04: 9 clicks asked at (500,600) all landed at the resting pointer, while
// an XTEST motion event moved the real pointer to the exact pixel. libnut
// exports no XTEST motion call, so Linux sends that one event through libXtst
// from a short python3 helper (both ship with the desktop).
//
// One motion is not always enough: a jump to another monitor can stop at the
// shared edge (seen with an auto-hidden dock on that edge: the pointer stuck
// there, the click opened a dock app and the keys went to it), and how many
// more it takes depends on the direction and on the dock. The X server cannot
// say where the real pointer is, so the caller supplies a probe that only the
// real pointer can trigger; the motion is repeated until the probe reports the
// arrival, and a pointer that never arrives fails the injection instead of
// clicking somewhere else. For the same reason nothing is restored afterwards.
const { execFile } = require('child_process');

const XTEST_MOVE = `
import ctypes, sys
x11 = ctypes.CDLL("libX11.so.6")
xtst = ctypes.CDLL("libXtst.so.6")
x11.XOpenDisplay.restype = ctypes.c_void_p
display = ctypes.c_void_p(x11.XOpenDisplay(None))
if not display.value:
    sys.exit("cannot open the X display")
xtst.XTestFakeMotionEvent(display, -1, int(sys.argv[1]), int(sys.argv[2]), 0)
x11.XSync(display, 0)
x11.XCloseDisplay(display)
`;
const HELPER_TIMEOUT_MS = 5000;
const MAX_HOPS = 8;
const HOP_WAIT_MS = 400;

function xtestMove(x, y) {
  return new Promise((resolve, reject) => {
    execFile(
      'python3',
      ['-c', XTEST_MOVE, String(x), String(y)],
      { timeout: HELPER_TIMEOUT_MS },
      (err, _stdout, stderr) => {
        if (!err) return resolve();
        reject(new Error(`could not move the pointer: ${(stderr || err.message).trim()}`));
      },
    );
  });
}

async function moveUntilArrived(x, y, openProbe) {
  const probe = await openProbe(x, y);
  try {
    for (let hop = 0; hop < MAX_HOPS; hop++) {
      await xtestMove(x, y);
      if (await probe.reached(HOP_WAIT_MS)) return;
    }
    throw new Error('the pointer did not reach the zone, nothing was clicked');
  } finally {
    await probe.close();
  }
}

function createPointer(nut, openProbe) {
  if (process.platform === 'linux') {
    return {
      move: (x, y) => moveUntilArrived(x, y, openProbe),
      position: async () => null,
    };
  }
  return {
    move: (x, y) => nut.mouse.setPosition(new nut.Point(x, y)),
    position: () => nut.mouse.getPosition(),
  };
}

module.exports = { createPointer };

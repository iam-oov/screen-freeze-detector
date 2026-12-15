// Moves the OS pointer for synthetic input.
//
// nut.js moves it with XWarpPointer. Under XWayland that only updates the X
// server's idea of the pointer: the compositor's real pointer stays put, and
// the click that follows (XTEST, which the compositor does honour) lands
// wherever the user left the mouse instead of on the zone. Measured on Ubuntu
// 26.04: 9 clicks asked at (500,600) all landed at the resting pointer, while
// an XTEST motion event moved the real pointer to the exact pixel. libnut
// exports no XTEST motion call, so Linux sends that one event through libXtst
// from a short python3 helper (both ship with the desktop). The X server also
// cannot report where the real pointer was, so on Linux there is nothing
// trustworthy to restore afterwards.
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

function createPointer(nut) {
  if (process.platform === 'linux') {
    return { move: xtestMove, position: async () => null };
  }
  return {
    move: (x, y) => nut.mouse.setPosition(new nut.Point(x, y)),
    position: () => nut.mouse.getPosition(),
  };
}

module.exports = { createPointer };

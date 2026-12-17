// Coordinate mapping for the zone selector (multi-monitor). Run: node --test.
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  cssRectToBbox,
  planDraws,
  drawnArea,
  unionBounds,
  bboxCenter,
  bboxTouchesDisplay,
  isDisplayCovered,
  looksLikeWholeDesktop,
  twoDisplayDirection,
  frameOwnsBbox,
  mergeOverlayParts,
  identifyMarker,
  highlightBounds,
  highlightHoles,
  highlightShape,
  previewBounds,
  previewShape,
  applyPreviewDrag,
  monitorNumber,
  HIGHLIGHT_PAD,
  HIGHLIGHT_GUARD,
  PREVIEW_MIN_SIZE,
  type DisplayMarker,
  type Rgb,
  type DisplayInfo,
  type ScreenGeometry,
} from "./capture.ts";

function display(x: number, y: number, width: number, height: number): DisplayInfo {
  return { id: x + y, label: "", primary: x === 0 && y === 0, x, y, width, height };
}

function geom(x: number, y: number, width: number, height: number, videoWidth = width, videoHeight = height): ScreenGeometry {
  return { display: display(x, y, width, height), videoWidth, videoHeight };
}

// Frame is 1000x800 physical px shown at 500x400 CSS px -> 2x downscale.
test("css rect maps to physical pixels via the display scale", () => {
  const bbox = cssRectToBbox({ left: 100, top: 80, width: 50, height: 40 }, 1000, 800, 500, 400);
  assert.deepEqual(bbox, [200, 160, 300, 240]);
});

test("1:1 display is identity", () => {
  const bbox = cssRectToBbox({ left: 10, top: 20, width: 30, height: 40 }, 800, 600, 800, 600);
  assert.deepEqual(bbox, [10, 20, 40, 60]);
});

test("out-of-frame selection clamps to bounds", () => {
  const bbox = cssRectToBbox({ left: 480, top: 380, width: 100, height: 100 }, 1000, 800, 500, 400);
  // right/bottom would map past 1000/800; clamped.
  assert.deepEqual(bbox, [960, 760, 1000, 800]);
});

test("cssRectToBbox with a frame origin shifts the result", () => {
  const bbox = cssRectToBbox({ left: 10, top: 20, width: 30, height: 40 }, 800, 600, 800, 600, -1920, 0);
  assert.deepEqual(bbox, [10 - 1920, 20, 40 - 1920, 60]);
});

// --- planDraws / drawnArea / unionBounds -----------------------------------
// Fixture: A{0,0,1920x1080}, B{1920,0,1920x1080}, both videoW/H == bounds (scale 1).
const A = geom(0, 0, 1920, 1080);
const B = geom(1920, 0, 1920, 1080);

test("planDraws: bbox fully on A -> 1 draw, source rect is bbox-local to A", () => {
  const draws = planDraws([100, 100, 300, 300], [A, B]);
  assert.equal(draws.length, 1);
  assert.equal(draws[0].i, 0);
  assert.equal(draws[0].sx, 100);
  assert.equal(draws[0].dx, 0);
});

test("planDraws: bbox fully on B -> 1 draw against display index 1, sx offset by B.x, dx at the bbox origin", () => {
  const draws = planDraws([2000, 100, 2200, 300], [A, B]);
  assert.equal(draws.length, 1);
  assert.equal(draws[0].i, 1);
  assert.equal(draws[0].sx, 2000 - 1920);
  assert.equal(draws[0].dx, 0);
});

test("planDraws: bbox straddling the seam tiles the output at dx 0 and the seam offset", () => {
  const bbox: [number, number, number, number] = [1800, 100, 2100, 300];
  const draws = planDraws(bbox, [A, B]);
  assert.equal(draws.length, 2);
  const byIndex = [...draws].sort((a, b) => a.i - b.i);
  assert.equal(byIndex[0].dx, 0); // A's slice starts at the bbox's own left edge
  assert.equal(byIndex[0].dw, 1920 - 1800); // 120px of A before the seam
  assert.equal(byIndex[1].dx, 1920 - 1800); // B's slice starts right after A's
  assert.equal(byIndex[1].dw, 2100 - 1920); // 180px of B after the seam
  const w = bbox[2] - bbox[0];
  const h = bbox[3] - bbox[1];
  assert.equal(drawnArea(draws), w * h);
});

test("planDraws: full union -> 2 draws stitched at dx 0 and 1920", () => {
  const draws = planDraws([0, 0, 3840, 1080], [A, B]);
  assert.equal(draws.length, 2);
  const byIndex = [...draws].sort((a, b) => a.i - b.i);
  assert.equal(byIndex[0].dx, 0);
  assert.equal(byIndex[1].dx, 1920);
});

test("planDraws: off-screen bbox has no intersecting display", () => {
  const draws = planDraws([5000, 5000, 5100, 5100], [A, B]);
  assert.deepEqual(draws, []);
});

test("planDraws: B missing + straddling bbox -> partial coverage (false-freeze guard)", () => {
  const bbox: [number, number, number, number] = [1800, 100, 2100, 300];
  const draws = planDraws(bbox, [A]); // B not live
  const w = bbox[2] - bbox[0];
  const h = bbox[3] - bbox[1];
  assert.ok(drawnArea(draws) < w * h);
});

test("planDraws: HiDPI stream doubles the source rect (origin and size) but not the destination", () => {
  const hidpiA = geom(0, 0, 1920, 1080, 3840, 2160); // videoW/H = 2x bounds
  const bbox: [number, number, number, number] = [100, 100, 300, 300];
  const draws = planDraws(bbox, [hidpiA]);
  assert.equal(draws.length, 1);
  assert.equal(draws[0].sx, 100 * 2);
  assert.equal(draws[0].sy, 100 * 2);
  assert.equal(draws[0].sw, (300 - 100) * 2);
  assert.equal(draws[0].dw, 300 - 100);
});

test("planDraws: negative-origin display (macOS-style secondary-left layout)", () => {
  const left = geom(-1920, 0, 1920, 1080); // secondary monitor to the left of origin
  const right = geom(0, 0, 1920, 1080);
  const bbox: [number, number, number, number] = [-1800, 100, -1600, 300];
  const draws = planDraws(bbox, [left, right]);
  assert.equal(draws.length, 1);
  assert.equal(draws[0].i, 0);
  assert.equal(draws[0].sx, -1800 - -1920); // 120: bbox-local to the display origin
  assert.equal(draws[0].dx, 0); // bbox-local to the bbox origin
});

test("unionBounds: side-by-side displays", () => {
  assert.deepEqual(unionBounds([A.display, B.display]), { x: 0, y: 0, width: 3840, height: 1080 });
});

test("unionBounds: negative-origin display included", () => {
  const left = display(-1920, 0, 1920, 1080);
  const right = display(0, 0, 1920, 1080);
  assert.deepEqual(unionBounds([left, right]), { x: -1920, y: 0, width: 3840, height: 1080 });
});

test("bboxCenter of a B-side zone lands past the seam", () => {
  const p = bboxCenter([2000, 100, 2200, 300]);
  assert.ok(p.x > 1920);
  assert.deepEqual(p, { x: 2100, y: 200 });
});

// --- isDisplayCovered -------------------------------------------------------

test("isDisplayCovered: a display with its own live stream is covered", () => {
  assert.equal(isDisplayCovered(A.display, [A, B]), true);
});

test("isDisplayCovered: a display with no live stream is not covered", () => {
  assert.equal(isDisplayCovered(B.display, [A]), false);
});

test("isDisplayCovered: a whole-desktop stream covers every individual display", () => {
  const wholeDesktop: ScreenGeometry = {
    display: { ...A.display, x: 0, y: 0, width: 3840, height: 1080 },
    videoWidth: 3840,
    videoHeight: 1080,
  };
  assert.equal(isDisplayCovered(A.display, [wholeDesktop]), true);
  assert.equal(isDisplayCovered(B.display, [wholeDesktop]), true);
});

test("isDisplayCovered: a gap between two disjoint live displays is not covered", () => {
  const left = geom(0, 0, 1920, 1080);
  const middle = display(1920, 0, 1920, 1080); // never gets its own stream
  const right = geom(3840, 0, 1920, 1080);
  assert.equal(isDisplayCovered(middle, [left, right]), false);
});

// --- looksLikeWholeDesktop ---------------------------------------------------

const union2 = { x: 0, y: 0, width: 3840, height: 1080 };

test("looksLikeWholeDesktop: stream matching the union's width and aspect is the whole desktop", () => {
  assert.equal(looksLikeWholeDesktop(3840, 1080, union2), true);
});

test("looksLikeWholeDesktop: a normal single-display stream is not the whole desktop", () => {
  assert.equal(looksLikeWholeDesktop(1920, 1080, union2), false);
});

test("looksLikeWholeDesktop: aspect-matching but half-width stream (2x2 grid) is rejected", () => {
  // A 2x2 grid of 1920x1080 displays has union 3840x2160 — same aspect ratio
  // as one display (16:9) — so aspect alone would false-positive here.
  const union2x2 = { x: 0, y: 0, width: 3840, height: 2160 };
  assert.equal(looksLikeWholeDesktop(1920, 1080, union2x2), false);
});

test("looksLikeWholeDesktop: zero-size stream never matches", () => {
  assert.equal(looksLikeWholeDesktop(0, 0, union2), false);
});

// --- twoDisplayDirection -----------------------------------------------------

test("twoDisplayDirection: side-by-side displays report LEFT/RIGHT", () => {
  assert.equal(twoDisplayDirection(A.display, B.display), "LEFT");
  assert.equal(twoDisplayDirection(B.display, A.display), "RIGHT");
});

test("twoDisplayDirection: vertically stacked displays (same x) report TOP/BOTTOM", () => {
  const top = display(0, 0, 1920, 1080);
  const bottom = display(0, 1080, 1920, 1080);
  assert.equal(twoDisplayDirection(top, bottom), "TOP");
  assert.equal(twoDisplayDirection(bottom, top), "BOTTOM");
});

test("twoDisplayDirection: identical origin (mirrored displays) is null", () => {
  const a = display(0, 0, 1920, 1080);
  const b = display(0, 0, 1920, 1080);
  assert.equal(twoDisplayDirection(a, b), null);
});

test("bboxTouchesDisplay: zone inside the left monitor touches only it", () => {
  const left = display(0, 0, 1920, 1080);
  const right = display(1920, 0, 1920, 1080);
  const bbox: [number, number, number, number] = [100, 100, 400, 300];
  assert.equal(bboxTouchesDisplay(bbox, left), true);
  assert.equal(bboxTouchesDisplay(bbox, right), false);
});

test("bboxTouchesDisplay: zone spanning the seam touches both", () => {
  const left = display(0, 0, 1920, 1080);
  const right = display(1920, 0, 1920, 1080);
  const bbox: [number, number, number, number] = [1800, 100, 2000, 300];
  assert.equal(bboxTouchesDisplay(bbox, left), true);
  assert.equal(bboxTouchesDisplay(bbox, right), true);
});

test("bboxTouchesDisplay: edge-adjacent bbox (zero overlap) does not touch", () => {
  const right = display(1920, 0, 1920, 1080);
  const bbox: [number, number, number, number] = [1500, 100, 1920, 300];
  assert.equal(bboxTouchesDisplay(bbox, right), false);
});

const LEFT_FRAME = { x: 0, y: 0, width: 1920, height: 1080 };
const RIGHT_FRAME = { x: 1920, y: 0, width: 1920, height: 1080 };

test("frameOwnsBbox: a zone belongs to the display holding its centre", () => {
  assert.equal(frameOwnsBbox(LEFT_FRAME, [100, 200, 400, 400]), true);
  assert.equal(frameOwnsBbox(RIGHT_FRAME, [100, 200, 400, 400]), false);
  assert.equal(frameOwnsBbox(RIGHT_FRAME, [2220, 300, 2520, 500]), true);
});

test("frameOwnsBbox: a zone straddling two displays has exactly one owner", () => {
  const mostlyRight: [number, number, number, number] = [1800, 100, 2200, 300];
  assert.equal(frameOwnsBbox(LEFT_FRAME, mostlyRight), false);
  assert.equal(frameOwnsBbox(RIGHT_FRAME, mostlyRight), true);
  // centre exactly on the seam (x=1920) goes to the right display only
  const onSeam: [number, number, number, number] = [1820, 100, 2020, 300];
  assert.equal(frameOwnsBbox(LEFT_FRAME, onSeam), false);
  assert.equal(frameOwnsBbox(RIGHT_FRAME, onSeam), true);
});

test("frameOwnsBbox: a zone on a disconnected display has no owner", () => {
  const gone: [number, number, number, number] = [4000, 100, 4300, 300];
  assert.equal(frameOwnsBbox(LEFT_FRAME, gone), false);
  assert.equal(frameOwnsBbox(RIGHT_FRAME, gone), false);
});

test("mergeOverlayParts: joins every display's edits, left display first", () => {
  const merged = mergeOverlayParts([
    { moved: [[0, [150, 250, 450, 450]]], removed: [2], added: [[800, 600, 1000, 750]], capture: null },
    { moved: [], removed: [5], added: [[2220, 300, 2520, 500]], capture: null },
  ]);
  assert.deepEqual(merged.moved, [[0, [150, 250, 450, 450]]]);
  assert.deepEqual(merged.added, [
    [800, 600, 1000, 750],
    [2220, 300, 2520, 500],
  ]);
  assert.deepEqual(merged.removed, [2, 5]);
  assert.equal(merged.capture, null);
});

test("mergeOverlayParts: the capture area comes from whichever display holds it", () => {
  const merged = mergeOverlayParts([
    { moved: [], removed: [], added: [], capture: null },
    { moved: [], removed: [], added: [], capture: [2000, 100, 2400, 400] },
  ]);
  assert.deepEqual(merged.capture, [2000, 100, 2400, 400]);
});

test("mergeOverlayParts: no overlays reporting yields an empty edit", () => {
  assert.deepEqual(mergeOverlayParts([]), { moved: [], removed: [], added: [], capture: null });
});

const MARKERS: DisplayMarker[] = [
  { id: 33, rgb: [255, 0, 255] },
  { id: 1, rgb: [0, 255, 255] },
];
const fill = (rgb: Rgb, n = 5): Rgb[] => Array.from({ length: n }, () => rgb);

test("identifyMarker: a stream showing a display's marker resolves to that display", () => {
  assert.equal(identifyMarker(fill([255, 0, 255]), MARKERS), 33);
  assert.equal(identifyMarker(fill([0, 255, 255]), MARKERS), 1);
});

test("identifyMarker: tolerates colour drift from the capture pipeline", () => {
  assert.equal(identifyMarker(fill([225, 30, 240]), MARKERS), 33);
});

test("identifyMarker: ordinary desktop content matches no display", () => {
  assert.equal(identifyMarker(fill([40, 44, 52]), MARKERS), null);
  assert.equal(identifyMarker(fill([255, 255, 255]), MARKERS), null);
});

test("identifyMarker: a cursor over one sample point does not break the vote", () => {
  const samples: Rgb[] = [...fill([0, 255, 255], 4), [0, 0, 0]];
  assert.equal(identifyMarker(samples, MARKERS), 1);
});

test("identifyMarker: needs a majority, not a single matching pixel", () => {
  const samples: Rgb[] = [[255, 0, 255], ...fill([30, 30, 30], 4)];
  assert.equal(identifyMarker(samples, MARKERS), null);
});

test("highlightBounds: the window is the zone grown by the pad on every side", () => {
  assert.deepEqual(highlightBounds([100, 200, 400, 400]), {
    x: 100 - HIGHLIGHT_PAD,
    y: 200 - HIGHLIGHT_PAD,
    width: 300 + 2 * HIGHLIGHT_PAD,
    height: 200 + 2 * HIGHLIGHT_PAD,
  });
});

test("highlightHoles: the zone is punched out of its own window, guard included", () => {
  const zone: [number, number, number, number] = [100, 200, 400, 400];
  assert.deepEqual(highlightHoles(highlightBounds(zone), [zone]), [
    {
      x: HIGHLIGHT_PAD - HIGHLIGHT_GUARD,
      y: HIGHLIGHT_PAD - HIGHLIGHT_GUARD,
      width: 300 + 2 * HIGHLIGHT_GUARD,
      height: 200 + 2 * HIGHLIGHT_GUARD,
    },
  ]);
});

test("highlightHoles: a neighbour is punched out with its guard, not just its bbox", () => {
  const zone: [number, number, number, number] = [100, 200, 400, 400];
  const neighbour: [number, number, number, number] = [420, 200, 700, 400];
  const hole = highlightHoles(highlightBounds(zone), [zone, neighbour])[1];
  assert.equal(hole.x, HIGHLIGHT_PAD + 320 - HIGHLIGHT_GUARD);
  assert.equal(hole.x + hole.width, 300 + 2 * HIGHLIGHT_PAD);
});

// The capture smears a saturated edge ~2px sideways: with zones 6px apart a ring
// that merely stayed outside the neighbour's bbox still un-froze it (measured).
test("highlightHoles: zones 6px apart leave no drawable pixel between them", () => {
  const left: [number, number, number, number] = [2, 725, 421, 1073];
  const right: [number, number, number, number] = [427, 724, 843, 1071];
  const frame = highlightBounds(left);
  const holes = highlightHoles(frame, [left, right]);
  const gapStart = left[2] - frame.x;
  const gapEnd = right[0] - frame.x;
  for (let x = gapStart; x < gapEnd; x++) {
    assert.ok(
      holes.some((h) => x >= h.x && x < h.x + h.width),
      `column ${x} between the zones is not cleared`,
    );
  }
});

test("highlightHoles: zones that do not reach the window leave no hole", () => {
  const zone: [number, number, number, number] = [100, 200, 400, 400];
  const far: [number, number, number, number] = [2220, 300, 2520, 500];
  assert.equal(highlightHoles(highlightBounds(zone), [zone, far]).length, 1);
});

test("highlightHoles: follows the real window when the WM moved it", () => {
  const zone: [number, number, number, number] = [0, 0, 300, 200];
  const nudged = { x: 0, y: 32, width: 300 + 2 * HIGHLIGHT_PAD, height: 200 + 2 * HIGHLIGHT_PAD };
  assert.deepEqual(highlightHoles(nudged, [zone]), [
    { x: 0, y: 0, width: 300 + HIGHLIGHT_GUARD, height: 168 + HIGHLIGHT_GUARD },
  ]);
});

// The compositor delivers a click to a transparent window even where nothing is
// drawn (measured: 0 of 3 clicks reached the window below), so the highlight
// window itself must not exist over the zone.
test("highlightShape: the window keeps only a frame around the zone, never the zone", () => {
  const zone: [number, number, number, number] = [100, 200, 400, 400];
  const frame = highlightBounds(zone);
  const covered = (x: number, y: number): boolean =>
    highlightShape(zone).some(
      (r) => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height,
    );
  const local = (x: number, y: number): [number, number] => [x - frame.x, y - frame.y];
  assert.equal(covered(...local(250, 300)), false);
  assert.equal(covered(...local(100, 200)), false);
  assert.equal(covered(...local(399, 399)), false);
  assert.equal(covered(...local(100 - HIGHLIGHT_GUARD, 200 - HIGHLIGHT_GUARD)), false);
  assert.equal(covered(...local(100 - HIGHLIGHT_GUARD - 1, 300)), true);
  assert.equal(covered(...local(400 + HIGHLIGHT_GUARD, 300)), true);
  assert.equal(covered(...local(250, 200 - HIGHLIGHT_GUARD - 1)), true);
  assert.equal(covered(...local(250, 400 + HIGHLIGHT_GUARD)), true);
});

test("highlightShape: the four bands tile the frame without overlapping", () => {
  const zone: [number, number, number, number] = [100, 200, 400, 400];
  const frame = highlightBounds(zone);
  const area = highlightShape(zone).reduce((sum, r) => sum + r.width * r.height, 0);
  const hole = (300 + 2 * HIGHLIGHT_GUARD) * (200 + 2 * HIGHLIGHT_GUARD);
  assert.equal(area, frame.width * frame.height - hole);
});

test("monitorNumber: monitors are numbered left to right, whatever order they are listed in", () => {
  const right = display(1920, 0, 1920, 1080);
  const left = display(0, 0, 1920, 1080);
  assert.equal(monitorNumber([100, 200, 400, 400], [right, left]), 1);
  assert.equal(monitorNumber([2220, 300, 2520, 500], [right, left]), 2);
});

test("monitorNumber: a zone on a display that is not connected has no monitor", () => {
  assert.equal(monitorNumber([4000, 100, 4300, 300], [display(0, 0, 1920, 1080)]), null);
});

test("previewShape: matches highlightShape when the window sits at previewBounds", () => {
  const zone: [number, number, number, number] = [100, 200, 400, 400];
  assert.deepEqual(previewShape(previewBounds(zone), zone), highlightShape(zone));
});

// When the WM nudges a window away from y=0, the click-through hole must still
// track the zone itself so clicks inside the zone never hit the preview frame.
test("previewShape: keeps the hole over the zone when the WM nudged the window", () => {
  const zone: [number, number, number, number] = [100, 0, 400, 200];
  const nudged = { x: 100 - HIGHLIGHT_PAD, y: 0, width: 300 + 2 * HIGHLIGHT_PAD, height: 200 + 2 * HIGHLIGHT_PAD };
  const bands = previewShape(nudged, zone);
  const covered = (x: number, y: number): boolean =>
    bands.some((r) => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height);
  const local = (x: number, y: number): [number, number] => [x - nudged.x, y - nudged.y];
  assert.equal(covered(...local(250, 0)), false);
  assert.equal(covered(...local(250, 199)), false);
  assert.equal(covered(...local(250, 200 + HIGHLIGHT_GUARD - 1)), false);
  assert.equal(covered(...local(250, 200 + HIGHLIGHT_GUARD)), true);
  assert.equal(covered(...local(100 - HIGHLIGHT_GUARD - 1, 100)), true);
  assert.equal(covered(...local(400 + HIGHLIGHT_GUARD, 100)), true);
});

test("applyPreviewDrag: move shifts the zone while keeping its size and clamping inside displays", () => {
  const limits = { x: 0, y: 0, width: 1920, height: 1080 };
  assert.deepEqual(applyPreviewDrag([100, 200, 400, 350], "move", "", 50, -30, limits), [150, 170, 450, 320]);
  assert.deepEqual(applyPreviewDrag([100, 200, 400, 350], "move", "", -500, -500, limits), [0, 0, 300, 150]);
  assert.deepEqual(applyPreviewDrag([100, 200, 400, 350], "move", "", 2000, 2000, limits), [1620, 930, 1920, 1080]);
});

test("applyPreviewDrag: resize adjusts the dragged edges and enforces minimum size and bounds", () => {
  const limits = { x: 0, y: 0, width: 1920, height: 1080 };
  assert.deepEqual(applyPreviewDrag([100, 200, 400, 350], "resize", "se", 40, 25, limits), [100, 200, 440, 375]);
  assert.deepEqual(applyPreviewDrag([100, 200, 400, 350], "resize", "nw", -20, -10, limits), [80, 190, 400, 350]);
  assert.deepEqual(applyPreviewDrag([100, 200, 400, 350], "resize", "w", 500, 0, limits), [400 - PREVIEW_MIN_SIZE, 200, 400, 350]);
  assert.deepEqual(applyPreviewDrag([100, 200, 400, 350], "resize", "n", 0, 500, limits), [100, 350 - PREVIEW_MIN_SIZE, 400, 350]);
  assert.deepEqual(applyPreviewDrag([100, 200, 400, 350], "resize", "e", 3000, 0, limits), [100, 200, 1920, 350]);
});

// Blinking frame around ONE frozen zone, in its own small transparent,
// click-through window (main.js opens one per frozen zone).
//
// The capture stream sees this window, so a highlight pixel inside a watched
// zone would change that zone's frames and un-freeze it. The video pipeline
// also smears a saturated edge about 2px sideways (chroma subsampling), so
// touching a zone's border is already too close: the ring is drawn
// HIGHLIGHT_GUARD px outside its zone, and every watched zone grown by that
// same guard is punched out of the canvas afterwards (highlightHoles),
// neighbours included. Between two zones closer than twice the guard there is
// no room left, and that side of the ring is simply missing.
import {
  highlightHoles,
  HIGHLIGHT_GUARD,
  HIGHLIGHT_RING,
  HIGHLIGHT_TAG,
  type Bbox,
  type OverlayFrame,
} from "./capture.ts";

const TAG_PAD_X = 6;
const ACCENT = "#f5365c";

const canvas = document.getElementById("ring") as HTMLCanvasElement;

function draw(frame: OverlayFrame, bbox: Bbox, name: string, zones: Bbox[]): void {
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(frame.width * scale);
  canvas.height = Math.round(frame.height * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, frame.width, frame.height);

  const left = bbox[0] - frame.x;
  const top = bbox[1] - frame.y;
  const width = bbox[2] - bbox[0];
  const height = bbox[3] - bbox[1];
  const offset = HIGHLIGHT_GUARD + HIGHLIGHT_RING / 2;
  const reach = HIGHLIGHT_GUARD + HIGHLIGHT_RING;
  ctx.strokeStyle = ACCENT;
  ctx.lineWidth = HIGHLIGHT_RING;
  ctx.strokeRect(left - offset, top - offset, width + 2 * offset, height + 2 * offset);

  ctx.font = "700 12px system-ui, sans-serif";
  ctx.textBaseline = "middle";
  const tagWidth = Math.ceil(ctx.measureText(name).width) + 2 * TAG_PAD_X;
  const tagLeft = left - reach;
  const tagTop = top - reach - HIGHLIGHT_TAG;
  ctx.fillStyle = ACCENT;
  ctx.fillRect(tagLeft, tagTop, tagWidth, HIGHLIGHT_TAG);
  ctx.fillStyle = "#fff";
  ctx.fillText(name, tagLeft + TAG_PAD_X, tagTop + HIGHLIGHT_TAG / 2);

  for (const hole of highlightHoles(frame, zones)) {
    ctx.clearRect(hole.x, hole.y, hole.width, hole.height);
  }
  canvas.classList.add("on");
}

window.spike.onHighlightInit(
  (data: { frame: OverlayFrame; bbox: Bbox; name: string; zones: Bbox[] }) =>
    draw(data.frame, data.bbox, data.name, data.zones),
);

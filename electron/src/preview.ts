import {
  highlightHoles,
  HIGHLIGHT_GUARD,
  HIGHLIGHT_RING,
  HIGHLIGHT_TAG,
  type Bbox,
  type OverlayFrame,
} from "./capture.ts";

interface PreviewInitData {
  id: string;
  label: string;
  bbox: Bbox;
  dashed: boolean;
  zones: Bbox[];
  frame: OverlayFrame;
}

const YELLOW = "#f5c518";
const OUTLINE = "rgba(10, 10, 14, 0.8)";
const CORNER_SIZE = 10;
const EDGE_HANDLE = 8;
const EDGE_HIT = 12;
const CORNER_HIT = 14;
const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;

const canvas = document.getElementById("ring") as HTMLCanvasElement;
const tagEl = document.getElementById("tag") as HTMLElement;
const hits = new Map<string, HTMLElement>();

for (const pos of HANDLES) {
  const el = document.createElement("div");
  el.className = "hit";
  el.dataset.pos = pos;
  document.body.appendChild(el);
  hits.set(pos, el);
}

let previewId = "";
let dragging = false;
let moveRaf = 0;

function setBox(el: HTMLElement, x: number, y: number, w: number, h: number): void {
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  el.style.width = `${Math.max(0, w)}px`;
  el.style.height = `${Math.max(0, h)}px`;
}

function drawHandleSquare(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
): void {
  ctx.fillStyle = YELLOW;
  ctx.fillRect(x, y, size, size);
  ctx.strokeStyle = OUTLINE;
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.strokeRect(x + 0.5, y + 0.5, size - 1, size - 1);
}

function render(data: PreviewInitData): void {
  previewId = data.id;
  const { frame, bbox, dashed, zones, label } = data;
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
  const right = left + width;
  const bottom = top + height;
  const offset = HIGHLIGHT_GUARD + HIGHLIGHT_RING / 2;
  const reach = HIGHLIGHT_GUARD + HIGHLIGHT_RING;

  const dash = dashed ? [8, 6] : [];
  ctx.setLineDash(dash);
  ctx.strokeStyle = OUTLINE;
  ctx.lineWidth = HIGHLIGHT_RING + 2;
  ctx.strokeRect(left - offset, top - offset, width + 2 * offset, height + 2 * offset);

  ctx.strokeStyle = YELLOW;
  ctx.lineWidth = HIGHLIGHT_RING;
  ctx.strokeRect(left - offset, top - offset, width + 2 * offset, height + 2 * offset);

  drawHandleSquare(ctx, left - HIGHLIGHT_GUARD - CORNER_SIZE, top - HIGHLIGHT_GUARD - CORNER_SIZE, CORNER_SIZE);
  drawHandleSquare(ctx, right + HIGHLIGHT_GUARD, top - HIGHLIGHT_GUARD - CORNER_SIZE, CORNER_SIZE);
  drawHandleSquare(ctx, left - HIGHLIGHT_GUARD - CORNER_SIZE, bottom + HIGHLIGHT_GUARD, CORNER_SIZE);
  drawHandleSquare(ctx, right + HIGHLIGHT_GUARD, bottom + HIGHLIGHT_GUARD, CORNER_SIZE);

  const midX = left + width / 2 - EDGE_HANDLE / 2;
  const midY = top + height / 2 - EDGE_HANDLE / 2;
  drawHandleSquare(ctx, midX, top - HIGHLIGHT_GUARD - EDGE_HANDLE, EDGE_HANDLE);
  drawHandleSquare(ctx, midX, bottom + HIGHLIGHT_GUARD, EDGE_HANDLE);
  drawHandleSquare(ctx, left - HIGHLIGHT_GUARD - EDGE_HANDLE, midY, EDGE_HANDLE);
  drawHandleSquare(ctx, right + HIGHLIGHT_GUARD, midY, EDGE_HANDLE);

  for (const hole of highlightHoles(frame, zones)) {
    ctx.clearRect(hole.x, hole.y, hole.width, hole.height);
  }

  setBox(hits.get("nw")!, left - HIGHLIGHT_GUARD - CORNER_HIT, top - HIGHLIGHT_GUARD - CORNER_HIT, CORNER_HIT, CORNER_HIT);
  setBox(hits.get("ne")!, right + HIGHLIGHT_GUARD, top - HIGHLIGHT_GUARD - CORNER_HIT, CORNER_HIT, CORNER_HIT);
  setBox(hits.get("sw")!, left - HIGHLIGHT_GUARD - CORNER_HIT, bottom + HIGHLIGHT_GUARD, CORNER_HIT, CORNER_HIT);
  setBox(hits.get("se")!, right + HIGHLIGHT_GUARD, bottom + HIGHLIGHT_GUARD, CORNER_HIT, CORNER_HIT);

  setBox(hits.get("n")!, left - HIGHLIGHT_GUARD, top - HIGHLIGHT_GUARD - EDGE_HIT, width + 2 * HIGHLIGHT_GUARD, EDGE_HIT);
  setBox(hits.get("s")!, left - HIGHLIGHT_GUARD, bottom + HIGHLIGHT_GUARD, width + 2 * HIGHLIGHT_GUARD, EDGE_HIT);
  setBox(hits.get("w")!, left - HIGHLIGHT_GUARD - EDGE_HIT, top - HIGHLIGHT_GUARD, EDGE_HIT, height + 2 * HIGHLIGHT_GUARD);
  setBox(hits.get("e")!, right + HIGHLIGHT_GUARD, top - HIGHLIGHT_GUARD, EDGE_HIT, height + 2 * HIGHLIGHT_GUARD);

  tagEl.textContent = label;
  const tagLeft = Math.max(0, left - reach);
  const tagTopAbove = top - reach - HIGHLIGHT_TAG;
  const tagTop =
    tagTopAbove >= 0
      ? tagTopAbove
      : Math.min(Math.max(0, frame.height - HIGHLIGHT_TAG), bottom + reach);
  tagEl.style.left = `${tagLeft}px`;
  tagEl.style.top = `${tagTop}px`;
}

function beginDrag(e: PointerEvent, kind: "move" | "resize", handle: string): void {
  if (e.button !== 0 || !previewId) return;
  e.preventDefault();
  dragging = true;
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  window.spike.previewDragStart({ id: previewId, kind, handle });
}

function continueDrag(): void {
  if (!dragging || moveRaf) return;
  moveRaf = requestAnimationFrame(() => {
    moveRaf = 0;
    if (dragging && previewId) window.spike.previewDragMove({ id: previewId });
  });
}

function finishDrag(): void {
  if (!dragging) return;
  dragging = false;
  if (moveRaf) {
    cancelAnimationFrame(moveRaf);
    moveRaf = 0;
  }
  if (previewId) window.spike.previewDragEnd({ id: previewId });
}

tagEl.addEventListener("pointerdown", (e) => beginDrag(e, "move", ""));
tagEl.addEventListener("pointermove", continueDrag);
tagEl.addEventListener("pointerup", finishDrag);
tagEl.addEventListener("pointercancel", finishDrag);
tagEl.addEventListener("lostpointercapture", finishDrag);

for (const [pos, el] of hits) {
  el.addEventListener("pointerdown", (e) => beginDrag(e, "resize", pos));
  el.addEventListener("pointermove", continueDrag);
  el.addEventListener("pointerup", finishDrag);
  el.addEventListener("pointercancel", finishDrag);
  el.addEventListener("lostpointercapture", finishDrag);
}

window.spike.onPreviewInit((data: PreviewInitData) => render(data));

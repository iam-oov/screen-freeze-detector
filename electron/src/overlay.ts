// Overlay renderer for zone selection / capture-area / show.
//
// main.js opens ONE transparent overlay window per display, so rectangles are
// drawn straight over the live desktop: no screenshot, no screen-capture
// permission. Each overlay is told its own frame (the window's content bounds in
// virtual-desktop DIP), edits only the rectangles whose centre falls inside it,
// and reports its part to main.js after every change; the main window merges
// the parts of every display on confirm.
//
// Every rectangle (newly drawn OR pre-existing) is editable: drag a handle to
// resize, drag the body to move, drag empty space to draw a new one. ONE pointer
// pipeline drives all rect modes (select + capture); modes differ only in data.
import { cssRectToBbox, frameOwnsBbox, type Bbox, type OverlayPart } from "./capture.ts";

const $ = (id: string): HTMLElement => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el;
};
const bar = $("bar");

type CssRect = { left: number; top: number; width: number; height: number };
type Tag = number | "new" | "capture"; // existing-zone index | newly drawn | the capture rect
// dirty: has the user touched this rect (draw/move/resize)? Only dirty
// pre-existing rects are reported, so an untouched zone keeps its ORIGINAL
// bbox verbatim instead of round-tripping through toBbox.
type EditRect = { el: HTMLElement; tag: Tag; css: CssRect; dirty: boolean };

let mode = "select";
let frameX = 0;
let frameY = 0;
let frameW = 0;
let frameH = 0;
let zoneNames: string[] = []; // real codes of pre-existing zones (by index)
let originalCapture: Bbox | null = null;
let skipCodes = 0;
let peerRemoved: number[] = [];
const removed: number[] = [];
const edits: EditRect[] = []; // editable rects (with resize handles)

const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
const NEAR_TOP_PX = 28;
const TRASH_SVG =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>';
const INSTR: Record<string, string> = {
  select: "Drag to draw · drag a handle to resize, the body to move · trash icon: delete · Right-click: undo new · <b>Enter</b>: confirm · <b>Esc</b>: cancel",
  capture: "Drag the Telegram capture area · resize with handles · <b>Enter</b>: confirm · <b>Esc</b>: cancel",
  show: "Showing watched zones · click or <b>Esc</b> to close",
};

window.spike.onOverlayInit(
  (data: {
    mode: string;
    frameX: number;
    frameY: number;
    frameW: number;
    frameH: number;
    zones?: Bbox[];
    names?: string[];
    captures?: (Bbox | null)[];
    detection?: Bbox;
    current?: Bbox | null;
  }) => {
    mode = data.mode;
    frameX = data.frameX;
    frameY = data.frameY;
    frameW = data.frameW;
    frameH = data.frameH;
    zoneNames = data.names ?? [];
    bar.innerHTML = INSTR[mode] ?? INSTR.select;
    if (mode === "select" && Array.isArray(data.zones)) {
      data.zones.forEach((b, i) => {
        if (owns(b)) edits.push(makeRect(bboxToCss(b), i));
      });
      renumber();
    } else if (mode === "capture") {
      if (data.detection && owns(data.detection)) {
        drawStatic(bboxToCss(data.detection), "detection", "ref");
      }
      if (data.current && owns(data.current)) {
        originalCapture = data.current;
        edits.push(makeRect(bboxToCss(data.current), "capture"));
      }
    } else if (mode === "show" && Array.isArray(data.zones)) {
      data.zones.forEach((b, i) => {
        if (owns(b)) drawStatic(bboxToCss(b), nameAt(i), "");
      });
      (data.captures ?? []).forEach((b, i) => {
        if (b && owns(b)) drawStatic(bboxToCss(b), `${nameAt(i)} cap`, "cap");
      });
    }
    report();
  },
);

window.spike.onOverlayPeer((msg: { skip?: number; removed?: number[]; release?: boolean }) => {
  if (typeof msg.skip === "number") {
    skipCodes = msg.skip;
    peerRemoved = msg.removed ?? [];
    renumber();
  }
  if (msg.release) {
    clearEdits();
    report();
  }
});

function owns(b: Bbox): boolean {
  return frameOwnsBbox({ x: frameX, y: frameY, width: frameW, height: frameH }, b);
}

function disp(): { w: number; h: number } {
  return { w: window.innerWidth, h: window.innerHeight };
}

function report(): void {
  const moved = edits
    .filter((r) => typeof r.tag === "number" && r.dirty)
    .map((r): [number, Bbox] => [r.tag as number, toBbox(r.css)]);
  const added = edits.filter((r) => r.tag === "new").map((r) => toBbox(r.css));
  const cap = edits.find((r) => r.tag === "capture");
  const capture = cap ? (cap.dirty ? toBbox(cap.css) : originalCapture) : null;
  const part: OverlayPart = { moved, removed, added, capture };
  window.spike.overlayState(part);
}

function bboxToCss(b: Bbox): CssRect {
  const d = disp();
  const sx = d.w / frameW;
  const sy = d.h / frameH;
  return {
    left: (b[0] - frameX) * sx,
    top: (b[1] - frameY) * sy,
    width: (b[2] - b[0]) * sx,
    height: (b[3] - b[1]) * sy,
  };
}

function toBbox(c: CssRect): Bbox {
  const d = disp();
  return cssRectToBbox(c, frameW, frameH, d.w, d.h, frameX, frameY);
}

// A non-interactive rect: "" = green detection, "cap" = blue capture (show mode),
// "ref" = dashed accent (the detection reference in capture mode).
function drawStatic(c: CssRect, label: string, cls: string): void {
  const el = document.createElement("div");
  el.className = cls ? `rect ${cls}` : "rect";
  el.style.cssText = `left:${c.left}px;top:${c.top}px;width:${c.width}px;height:${c.height}px`;
  el.innerHTML = `<span class="tag">${label}</span>`;
  document.body.appendChild(el);
}

// An editable rect: 8 resize handles + a label, positioned by layout().
function makeRect(c: CssRect, tag: Tag): EditRect {
  const el = document.createElement("div");
  el.className = "rect edit";
  for (const pos of HANDLES) {
    const h = document.createElement("div");
    h.className = "handle";
    h.dataset.pos = pos;
    el.appendChild(h);
  }
  const tagEl = document.createElement("span");
  tagEl.className = "tag";
  el.appendChild(tagEl);
  if (mode === "select") {
    const del = document.createElement("button");
    del.className = "del";
    del.title = "Delete zone";
    del.innerHTML = TRASH_SVG;
    el.appendChild(del);
  }
  document.body.appendChild(el);
  const r: EditRect = { el, tag, css: c, dirty: false };
  layout(r);
  return r;
}

function layout(r: EditRect): void {
  r.el.style.left = `${r.css.left}px`;
  r.el.style.top = `${r.css.top}px`;
  r.el.style.width = `${r.css.width}px`;
  r.el.style.height = `${r.css.height}px`;
  r.el.classList.toggle("near-top", r.css.top < NEAR_TOP_PX);
}

function nameAt(i: number): string {
  return zoneNames[i] ?? `z${i + 1}`;
}

// Existing rects keep their real code; new rects preview the smallest free
// `z<n>`, consumed in draw order — matching how addZone assigns on confirm.
function renumber(): void {
  if (mode !== "select") return;
  const gone = new Set([...removed, ...peerRemoved]);
  const used = new Set(zoneNames.filter((_, i) => !gone.has(i)));
  let next = 1;
  const freeCode = (): string => {
    while (used.has(`z${next}`)) next++;
    const code = `z${next}`;
    used.add(code);
    return code;
  };
  for (let i = 0; i < skipCodes; i++) freeCode();
  edits.forEach((r) => {
    const t = r.el.querySelector(".tag");
    if (t) t.textContent = typeof r.tag === "number" ? nameAt(r.tag) : freeCode();
  });
}

function deleteRect(idx: number): void {
  const r = edits[idx];
  if (typeof r.tag === "number") removed.push(r.tag);
  r.el.remove();
  edits.splice(idx, 1);
  renumber();
  report();
}

function clearEdits(): void {
  for (const r of edits) r.el.remove();
  edits.length = 0;
}

// --- drag pipeline: draw / move / resize -----------------------------------
const MIN = 8; // CSS px; ignore stray clicks and enforce a minimum size
let action: "none" | "draw" | "move" | "resize" = "none";
let activeIdx = -1;
let resizeHandle = "se";
let startCss: CssRect = { left: 0, top: 0, width: 0, height: 0 };
let startX = 0;
let startY = 0;

function pt(e: PointerEvent): { x: number; y: number } {
  return {
    x: Math.max(0, Math.min(e.clientX, window.innerWidth)),
    y: Math.max(0, Math.min(e.clientY, window.innerHeight)),
  };
}

function startAction(a: "draw" | "move" | "resize", idx: number, p: { x: number; y: number }): void {
  action = a;
  activeIdx = idx;
  startCss = { ...edits[idx].css };
  startX = p.x;
  startY = p.y;
}

function applyMove(s: CssRect, dx: number, dy: number): CssRect {
  const left = Math.max(0, Math.min(s.left + dx, window.innerWidth - s.width));
  const top = Math.max(0, Math.min(s.top + dy, window.innerHeight - s.height));
  return { left, top, width: s.width, height: s.height };
}

function applyResize(s: CssRect, pos: string, dx: number, dy: number): CssRect {
  let left = s.left;
  let top = s.top;
  let right = s.left + s.width;
  let bottom = s.top + s.height;
  if (pos.includes("w")) left = Math.min(left + dx, right - MIN);
  if (pos.includes("e")) right = Math.max(right + dx, left + MIN);
  if (pos.includes("n")) top = Math.min(top + dy, bottom - MIN);
  if (pos.includes("s")) bottom = Math.max(bottom + dy, top + MIN);
  left = Math.max(0, left);
  top = Math.max(0, top);
  right = Math.min(window.innerWidth, right);
  bottom = Math.min(window.innerHeight, bottom);
  return { left, top, width: right - left, height: bottom - top };
}

document.addEventListener("pointerdown", (e) => {
  const p = pt(e as PointerEvent);
  if (mode !== "select" && mode !== "capture") return;
  const tgt = e.target as HTMLElement;
  const delBtn = tgt.closest(".del");
  if (delBtn) {
    const idx = edits.findIndex((r) => r.el === delBtn.parentElement);
    if (idx >= 0) deleteRect(idx);
    return;
  }
  if (tgt.classList.contains("handle")) {
    const idx = edits.findIndex((r) => r.el === tgt.parentElement);
    if (idx >= 0) {
      resizeHandle = tgt.dataset.pos ?? "se";
      startAction("resize", idx, p);
      return;
    }
  }
  const host = tgt.closest(".rect.edit");
  if (host) {
    const idx = edits.findIndex((r) => r.el === host);
    if (idx >= 0) {
      startAction("move", idx, p);
      return;
    }
  }
  // Empty space: draw a new rect. Capture mode keeps a single rect, so replace it.
  if (mode === "capture") {
    clearEdits();
    window.spike.overlayClaim();
  }
  edits.push(makeRect({ left: p.x, top: p.y, width: 0, height: 0 }, mode === "capture" ? "capture" : "new"));
  edits[edits.length - 1].dirty = true; // freshly drawn — no original to fall back to
  renumber();
  startAction("draw", edits.length - 1, p);
});

document.addEventListener("pointermove", (e) => {
  if (action === "none" || activeIdx < 0) return;
  const p = pt(e as PointerEvent);
  const r = edits[activeIdx];
  r.dirty = true;
  if (action === "draw") {
    r.css = {
      left: Math.min(startX, p.x),
      top: Math.min(startY, p.y),
      width: Math.abs(p.x - startX),
      height: Math.abs(p.y - startY),
    };
  } else if (action === "move") {
    r.css = applyMove(startCss, p.x - startX, p.y - startY);
  } else {
    r.css = applyResize(startCss, resizeHandle, p.x - startX, p.y - startY);
  }
  layout(r);
});

document.addEventListener("pointerup", () => {
  if (action === "none") return;
  if (action === "draw") {
    const r = edits[activeIdx];
    if (r.css.width < MIN || r.css.height < MIN) {
      r.el.remove();
      edits.splice(activeIdx, 1);
      renumber();
    }
  }
  action = "none";
  activeIdx = -1;
  report();
});

document.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  if (mode !== "select") return;
  for (let i = edits.length - 1; i >= 0; i--) {
    if (edits[i].tag === "new") {
      edits[i].el.remove();
      edits.splice(i, 1);
      renumber();
      report();
      break; // only undo NEW rects, never the pre-existing zones
    }
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    window.spike.overlayDone(false);
  } else if (e.key === "Enter") {
    report();
    window.spike.overlayDone(mode !== "show");
  }
});

document.addEventListener("click", () => {
  if (mode === "show") window.spike.overlayDone(false);
});

const HIGHLIGHT_GUARD = 6;
const HIGHLIGHT_RING = 4;
const HIGHLIGHT_TAG = 18;
const HIGHLIGHT_PAD = HIGHLIGHT_GUARD + HIGHLIGHT_RING + HIGHLIGHT_TAG;
const PREVIEW_MIN_SIZE = 16;

function previewBounds(bbox) {
  return {
    x: Math.round(bbox[0] - HIGHLIGHT_PAD),
    y: Math.round(bbox[1] - HIGHLIGHT_PAD),
    width: Math.round(bbox[2] - bbox[0] + 2 * HIGHLIGHT_PAD),
    height: Math.round(bbox[3] - bbox[1] + 2 * HIGHLIGHT_PAD),
  };
}

function previewShape(frame, bbox) {
  const fw = Math.round(frame.width);
  const fh = Math.round(frame.height);
  const hx1 = Math.round(Math.max(0, Math.min(fw, bbox[0] - HIGHLIGHT_GUARD - frame.x)));
  const hy1 = Math.round(Math.max(0, Math.min(fh, bbox[1] - HIGHLIGHT_GUARD - frame.y)));
  const hx2 = Math.round(Math.max(0, Math.min(fw, bbox[2] + HIGHLIGHT_GUARD - frame.x)));
  const hy2 = Math.round(Math.max(0, Math.min(fh, bbox[3] + HIGHLIGHT_GUARD - frame.y)));
  const bands = [
    { x: 0, y: 0, width: fw, height: hy1 },
    { x: 0, y: hy2, width: fw, height: fh - hy2 },
    { x: 0, y: hy1, width: hx1, height: hy2 - hy1 },
    { x: hx2, y: hy1, width: fw - hx2, height: hy2 - hy1 },
  ];
  return bands.filter((b) => b.width > 0 && b.height > 0);
}

function unionDisplayBounds(boundsList) {
  if (!boundsList.length) return { x: 0, y: 0, width: 0, height: 0 };
  const x1 = Math.min(...boundsList.map((b) => b.x));
  const y1 = Math.min(...boundsList.map((b) => b.y));
  const x2 = Math.max(...boundsList.map((b) => b.x + b.width));
  const y2 = Math.max(...boundsList.map((b) => b.y + b.height));
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

function applyPreviewDrag(bbox, kind, handle, dx, dy, limits) {
  let [x1, y1, x2, y2] = bbox;
  if (kind === 'move') {
    const w = x2 - x1;
    const h = y2 - y1;
    const maxX = Math.max(limits.x, limits.x + limits.width - w);
    const maxY = Math.max(limits.y, limits.y + limits.height - h);
    const nx1 = Math.round(Math.max(limits.x, Math.min(x1 + dx, maxX)));
    const ny1 = Math.round(Math.max(limits.y, Math.min(y1 + dy, maxY)));
    return [nx1, ny1, nx1 + w, ny1 + h];
  }
  const maxX = limits.x + limits.width;
  const maxY = limits.y + limits.height;
  if (handle.includes('w')) x1 = Math.max(limits.x, Math.min(x1 + dx, x2 - PREVIEW_MIN_SIZE));
  if (handle.includes('e')) x2 = Math.min(maxX, Math.max(x2 + dx, x1 + PREVIEW_MIN_SIZE));
  if (handle.includes('n')) y1 = Math.max(limits.y, Math.min(y1 + dy, y2 - PREVIEW_MIN_SIZE));
  if (handle.includes('s')) y2 = Math.min(maxY, Math.max(y2 + dy, y1 + PREVIEW_MIN_SIZE));
  return [Math.round(x1), Math.round(y1), Math.round(x2), Math.round(y2)];
}

module.exports = {
  HIGHLIGHT_GUARD,
  HIGHLIGHT_RING,
  HIGHLIGHT_TAG,
  HIGHLIGHT_PAD,
  PREVIEW_MIN_SIZE,
  previewBounds,
  previewShape,
  unionDisplayBounds,
  applyPreviewDrag,
};

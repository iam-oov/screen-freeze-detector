// Safe bridge between the renderer and main. contextIsolation stays on.
// The main window uses the top group; the overlay window uses the bottom two.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("spike", {
  // --- main window ---------------------------------------------------------
  runInjection: (params) => ipcRenderer.invoke("run-injection", params),
  focusApp: () => ipcRenderer.invoke("focus-app"),
  // Global F11/F12 (registered in main) -> 'start'/'stop'.
  onHotkey: (callback) => ipcRenderer.on("hotkey", (_e, which) => callback(which)),
  getTelegramConfig: () => ipcRenderer.invoke("get-telegram-config"),
  saveTelegramConfig: (params) => ipcRenderer.invoke("save-telegram-config", params),
  getSettings: () => ipcRenderer.invoke("get-settings"),
  saveSettings: (data) => ipcRenderer.invoke("save-settings", data),
  getVersion: () => ipcRenderer.invoke("get-version"),
  saveInboxImage: (params) => ipcRenderer.invoke("save-inbox-image", params),
  getUpdateConfig: () => ipcRenderer.invoke("get-update-config"),
  openReleasePage: (url) => ipcRenderer.invoke("open-release-page", url),
  installUpdate: (params) => ipcRenderer.invoke("install-update", params),
  getDisplays: () => ipcRenderer.invoke("get-displays"),
  nextCaptureDisplay: (id) => ipcRenderer.invoke("next-capture-display", id),
  showDisplayMarkers: () => ipcRenderer.invoke("show-display-markers"),
  hideDisplayMarkers: () => ipcRenderer.invoke("hide-display-markers"),
  onBeforeClose: (callback) => ipcRenderer.on("before-close", () => callback()),
  readyToClose: () => ipcRenderer.send("ready-to-close"),
  probeArrived: () => ipcRenderer.send("probe-arrived"),
  setZoneHighlights: (payload) => ipcRenderer.invoke("set-zone-highlights", payload),
  setZonePreviews: (payload) => ipcRenderer.invoke("set-zone-previews", payload),
  onPreviewBboxChanged: (callback) => ipcRenderer.on("preview-bbox-changed", (_e, data) => callback(data)),
  openOverlay: (params) => ipcRenderer.invoke("open-overlay", params),
  setWindowVisible: (visible) => ipcRenderer.invoke("set-window-visible", visible),

  // --- overlay window ------------------------------------------------------
  onOverlayInit: (callback) => ipcRenderer.on("overlay-init", (_e, data) => callback(data)),
  onHighlightInit: (callback) => ipcRenderer.on("highlight-init", (_e, data) => callback(data)),
  onPreviewInit: (callback) => ipcRenderer.on("preview-init", (_e, data) => callback(data)),
  previewDragStart: (payload) => ipcRenderer.send("preview-drag-start", payload),
  previewDragMove: (payload) => ipcRenderer.send("preview-drag-move", payload),
  previewDragEnd: (payload) => ipcRenderer.send("preview-drag-end", payload),
  onOverlayPeer: (callback) => ipcRenderer.on("overlay-peer", (_e, msg) => callback(msg)),
  overlayState: (part) => ipcRenderer.send("overlay-state", part),
  overlayClaim: () => ipcRenderer.send("overlay-claim"),
  overlayDone: (confirmed) => ipcRenderer.send("overlay-done", confirmed),
});

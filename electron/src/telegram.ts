// Telegram adapters. fetch + FormData talk to the Bot API directly from the
// renderer (which can fetch api.telegram.org and has canvas to encode PNGs).
//
// Two shapes of chat are supported. A private chat is one flat stream: replies
// are routed by a "zN:" prefix. A forum group (a supergroup with Topics) gets
// one topic per zone: a zone's alerts go to its topic, and whatever is written
// in a topic goes to that zone, so the thread is the destination. Every send
// takes an optional threadId for that; without it the message lands in the
// chat itself (the group's General topic).
import type { PixelFrame } from "./domain.ts";

const API = "https://api.telegram.org";
const INLINE_HINT = " · no ✏️ buttons: send /setinline to @BotFather";
const POLL_RETRY_MS = 5000;

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Inline-keyboard rows, 4 buttons per row (Telegram allows up to 8). The prefix
// goes into callback_data so the tap handler can tell button kinds apart (e.g.
// "ss:z2" requests a state photo, bare "z2" sends Enter).
export function buttonRows(
  codes: string[],
  prefix = "",
): { text: string; callback_data: string }[][] {
  const PER_ROW = 4;
  const rows: { text: string; callback_data: string }[][] = [];
  for (let i = 0; i < codes.length; i += PER_ROW) {
    rows.push(codes.slice(i, i + PER_ROW).map((c) => ({ text: c, callback_data: prefix + c })));
  }
  return rows;
}

// One "write to this zone" button per code. Tapping it makes Telegram put
// "@<bot> <code>: " in the chat's input box, so the destination of a reply is
// visible before it is sent. This is the only Bot API button that can prefill
// the input, it always adds the bot's @username, and it needs the bot's inline
// mode (/setinline in @BotFather).
export function writeRows(
  codes: string[],
): { text: string; switch_inline_query_current_chat: string }[][] {
  const PER_ROW = 4;
  const rows: { text: string; switch_inline_query_current_chat: string }[][] = [];
  for (let i = 0; i < codes.length; i += PER_ROW) {
    rows.push(
      codes
        .slice(i, i + PER_ROW)
        .map((c) => ({ text: `✏️ ${c}`, switch_inline_query_current_chat: `${c}: ` })),
    );
  }
  return rows;
}

// Drops the "@<bot> " that a write button puts in front of the message. Bot
// usernames always end in "bot", so an ordinary "@someone ..." reply is kept.
export function zoneTopicName(code: string, label: string, monitor: number | null): string {
  if (label) return `${code}-${label}`;
  return monitor ? `${code}-m${monitor}` : code;
}

export function stripBotMention(text: string): string {
  return text.replace(/^\s*@\w*bot\s+/i, "").replace(/^(\s*\/\w+)@\w*bot\b/i, "$1");
}

// Rewrites a message written inside a zone's topic into the zone-prefixed form
// the router already understands, so the topic alone decides the destination:
// "ctrlc" -> "z3 ctrlc", "up 2" -> "z3 up 2", "ss" -> "ss z3", free text ->
// "z3: text". Chat-wide commands (status, start, ...) pass through untouched.
export function scopeToZone(text: string, zone: string, chatCommands: string[]): string {
  const trimmed = text.trim();
  const bare = trimmed.replace(/^\//, "").toLowerCase();
  if (chatCommands.includes(bare)) return trimmed;
  if (bare === "ss") return `ss ${zone}`;
  if (/^ss\s+\S+$/.test(bare)) return trimmed;
  if (bare === "enter" || bare === "ctrlc" || /^(up|down)(\s+\d+)?$/.test(bare)) {
    return `${zone} ${bare}`;
  }
  return `${zone}: ${text}`;
}

// Which zone a reply goes to. A flat chat may fall back to an implicit zone
// (the last one tapped, then the last one frozen). A forum group never does:
// there the topic or an explicit "zN:" prefix is the only way to address a
// zone, so a message in a topic no zone owns is refused instead of guessed.
export function pickTarget(
  explicit: string | null,
  implicit: (string | null)[],
  forum: boolean,
): string | null {
  if (explicit) return explicit;
  if (forum) return null;
  return implicit.find((code) => code !== null) ?? null;
}

// An image sent to the chat, as a photo or as an image file. Telegram lists a
// photo in several sizes, smallest first; the last one is the original.
export interface IncomingImage {
  fileId: string;
  extension: string;
}

const IMAGE_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
};

export function imageOf(message: any): IncomingImage | null {
  const sizes = Array.isArray(message?.photo) ? message.photo : [];
  if (sizes.length) return { fileId: sizes[sizes.length - 1].file_id, extension: "jpg" };
  const extension = IMAGE_EXTENSIONS[message?.document?.mime_type];
  return extension ? { fileId: message.document.file_id, extension } : null;
}

export function inboxFileName(now: number, sequence: number, extension: string): string {
  return `tg-${now}-${sequence}.${extension}`;
}

// What gets typed into the zone for an image: its caption, then the path of
// the saved file. A zone prefix at the start of the caption keeps routing it.
export function withAttachment(caption: string, path: string): string {
  const text = caption.trim();
  return text ? `${text} ${path}` : path;
}

export type SendOutcome = "sent" | "no-topic" | "failed";

// Resolve a chat reply to a target zone code. "z2: hi" -> { zone: "z2", message:
// "hi" } when "z2" is a known code (case-insensitive); otherwise { zone: null,
// message: text }. Only an exact code prefix routes, so a normal reply that just
// happens to contain a colon isn't misrouted.
export function parseZoneReply(
  text: string,
  codes: string[],
): { zone: string | null; message: string } {
  const m = text.match(/^([^:]+):([\s\S]*)$/);
  if (m) {
    const prefix = m[1].trim().toLowerCase();
    const hit = codes.find((c) => c.toLowerCase() === prefix);
    if (hit) return { zone: hit, message: m[2].trim() };
  }
  return { zone: null, message: text };
}

// "<code> ctrlc" or "<code>: ctrlc" -> the zone code (a bare "ctrlc" -> null).
// Ctrl+C is destructive, so it requires an explicit zone code.
export function parseCtrlc(text: string): string | null {
  const m = text.trim().match(/^([^\s:]+)[:\s]\s*ctrlc$/i);
  return m ? m[1] : null;
}

// "<code> up" / "<code>: up [n]" -> { zone, count } (count defaults to 1). Like
// parseCtrlc, an explicit zone is required (a bare "up" -> null).
function parseArrow(
  text: string,
  key: string,
): { zone: string; count: number } | null {
  const m = text
    .trim()
    .match(new RegExp(`^([^\\s:]+)[:\\s]\\s*${key}(?:\\s+(\\d+))?$`, "i"));
  if (!m) return null;
  return { zone: m[1], count: m[2] ? parseInt(m[2], 10) : 1 };
}

// "<code> up [n]" / "<code> down [n]" (also with ":") -> { zone, count } (count
// defaults to 1). Require an explicit zone; a bare "up"/"down" -> null.
export const parseUp = (text: string) => parseArrow(text, "up");
export const parseDown = (text: string) => parseArrow(text, "down");

// "<code> enter" / "<code>: enter" -> the zone code. A bare "enter" -> null; it
// stays handled as the selected/last-zone reply word (see TELEGRAM_COMMANDS).
export function parseEnter(text: string): string | null {
  const m = text.trim().match(/^([^\s:]+)[:\s]\s*enter$/i);
  return m ? m[1] : null;
}

// Encode a captured RGBA frame to a PNG Blob via canvas (Telegram sendPhoto
// wants a file upload).
export function pixelFrameToPngBlob(frame: PixelFrame): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = frame.width;
  canvas.height = frame.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no 2d context for PNG encode");
  const data =
    frame.data instanceof Uint8ClampedArray
      ? frame.data
      : new Uint8ClampedArray(frame.data);
  ctx.putImageData(new ImageData(data, frame.width, frame.height), 0, 0);
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob null"))), "image/png");
  });
}

export class TelegramNotifier {
  private token: string;
  private chatId: string;
  private onStatus: (s: string) => void;

  constructor(token: string, chatId: string, onStatus: (s: string) => void = () => {}) {
    this.token = token;
    this.chatId = chatId;
    this.onStatus = onStatus;
  }

  configured(): boolean {
    return Boolean(this.token && this.chatId);
  }

  // Validate the creds in one silent call (no message sent): getChat checks the
  // token AND that the chat_id is reachable by the bot, and tells whether the
  // chat is a forum group (one topic per zone) or a flat chat.
  async verify(): Promise<
    | { status: "ok"; forum: boolean }
    | { status: "bad-token" }
    | { status: "bad-chat" }
    | { status: "offline"; error: string }
  > {
    try {
      const res = await fetch(
        `${API}/bot${this.token}/getChat?chat_id=${encodeURIComponent(this.chatId)}`,
      );
      const data = await res.json();
      if (data.ok) return { status: "ok", forum: data.result?.is_forum === true };
      return { status: data.error_code === 401 ? "bad-token" : "bad-chat" };
    } catch (e) {
      return { status: "offline", error: e instanceof Error ? e.message : String(e) };
    }
  }

  private form(threadId?: number): FormData {
    const form = new FormData();
    form.append("chat_id", this.chatId);
    if (threadId !== undefined) form.append("message_thread_id", String(threadId));
    return form;
  }

  private post(method: string, form: FormData): Promise<Response> {
    return fetch(`${API}/bot${this.token}/${method}`, { method: "POST", body: form });
  }

  // A topic deleted in Telegram answers "message thread not found": that is
  // the one failure worth telling apart, because the caller can recreate it.
  private async outcome(res: Response, threadId?: number): Promise<SendOutcome> {
    if (res.ok) return "sent";
    if (threadId === undefined) return "failed";
    const data = await res.json().catch(() => null);
    return /thread/i.test(String(data?.description ?? "")) ? "no-topic" : "failed";
  }

  async sendPhoto(frame: PixelFrame, caption: string, threadId?: number): Promise<SendOutcome> {
    if (!this.configured()) return "failed";
    try {
      const blob = await pixelFrameToPngBlob(frame);
      const form = this.form(threadId);
      form.append("caption", caption);
      form.append("photo", blob, "zone.png");
      const res = await this.post("sendPhoto", form);
      this.onStatus(res.ok ? `sent (${caption})` : `sendPhoto failed: HTTP ${res.status}`);
      return this.outcome(res, threadId);
    } catch (e) {
      this.onStatus("send error: " + (e instanceof Error ? e.message : String(e)));
      return "failed";
    }
  }

  // Posts a message with the zone buttons. In a flat chat it also carries the
  // write buttons; Telegram rejects the whole message when the bot's inline
  // mode is off, and an alert must never be lost to that, so a refusal is
  // retried without the write row. Inside a topic the thread already says
  // where a reply goes, so no write row is sent.
  private async postWithButtons(
    method: string,
    fill: (form: FormData) => void,
    codes: string[],
    prefix: string,
    threadId?: number,
  ): Promise<{ res: Response; writeButtons: boolean }> {
    const send = (rows: object[][]): Promise<Response> => {
      const form = this.form(threadId);
      fill(form);
      if (rows.length) form.append("reply_markup", JSON.stringify({ inline_keyboard: rows }));
      return this.post(method, form);
    };
    const plain = buttonRows(codes, prefix);
    if (threadId !== undefined || !codes.length) return { res: await send(plain), writeButtons: true };
    const res = await send([...plain, ...writeRows(codes)]);
    if (res.ok) return { res, writeButtons: true };
    return { res: await send(plain), writeButtons: false };
  }

  // Freeze alert: zone photo + caption + a button per code (tapping one sends
  // Enter to that zone).
  async sendFrozen(
    frame: PixelFrame,
    label: string,
    codes: string[],
    threadId?: number,
  ): Promise<SendOutcome> {
    if (!this.configured()) return "failed";
    const caption = `Frozen: ${label}`;
    try {
      const blob = await pixelFrameToPngBlob(frame);
      const { res, writeButtons } = await this.postWithButtons(
        "sendPhoto",
        (form) => {
          form.append("caption", caption);
          form.append("photo", blob, "zone.png");
        },
        codes,
        "",
        threadId,
      );
      const hint = writeButtons ? "" : INLINE_HINT;
      this.onStatus(res.ok ? `sent (${caption})${hint}` : `sendPhoto failed: HTTP ${res.status}`);
      return this.outcome(res, threadId);
    } catch (e) {
      this.onStatus("send error: " + (e instanceof Error ? e.message : String(e)));
      return "failed";
    }
  }

  // A text message with one inline button per code (callback_data = prefix+code).
  async sendButtons(text: string, codes: string[], prefix = "", threadId?: number): Promise<void> {
    if (!this.configured() || !codes.length) return;
    try {
      const { res, writeButtons } = await this.postWithButtons(
        "sendMessage",
        (form) => form.append("text", text),
        codes,
        prefix,
        threadId,
      );
      if (res.ok && !writeButtons) this.onStatus(`sent${INLINE_HINT}`);
    } catch {
      /* best effort */
    }
  }

  // A short italic note back to the chat (e.g. action confirmations).
  sendNote(text: string, threadId?: number): Promise<void> {
    if (!this.configured()) return Promise.resolve();
    return this.sendMessageHtml(`<i>${escapeHtml(text)}</i>`, threadId);
  }

  // A monospaced block back to the chat (e.g. the zones summary) so columns align.
  sendText(text: string, threadId?: number): Promise<void> {
    if (!this.configured()) return Promise.resolve();
    return this.sendMessageHtml(`<pre>${escapeHtml(text)}</pre>`, threadId);
  }

  private async sendMessageHtml(html: string, threadId?: number): Promise<void> {
    try {
      const form = this.form(threadId);
      form.append("text", html);
      form.append("parse_mode", "HTML");
      await this.post("sendMessage", form);
    } catch {
      /* best effort */
    }
  }

  // Bytes of a file the chat sent to the bot (the Bot API serves up to 20 MB),
  // or null when Telegram refuses or the network fails.
  async downloadFile(fileId: string): Promise<ArrayBuffer | null> {
    try {
      const info = await (
        await fetch(`${API}/bot${this.token}/getFile?file_id=${encodeURIComponent(fileId)}`)
      ).json();
      if (!info.ok) return null;
      const res = await fetch(`${API}/file/bot${this.token}/${info.result.file_path}`);
      return res.ok ? await res.arrayBuffer() : null;
    } catch {
      return null;
    }
  }

  // Creating topics needs the bot to be an admin of the group with the
  // "Manage Topics" right; without it this answers null and says why.
  async createTopic(name: string): Promise<number | null> {
    try {
      const form = this.form();
      form.append("name", name);
      const data = await (await this.post("createForumTopic", form)).json();
      if (data.ok) return data.result.message_thread_id as number;
      this.onStatus(`cannot create topic "${name}": make the bot an admin with Manage Topics`);
      return null;
    } catch {
      return null;
    }
  }

  async renameTopic(threadId: number, name: string): Promise<boolean> {
    try {
      const form = this.form(threadId);
      form.append("name", name);
      return (await this.post("editForumTopic", form)).ok;
    } catch {
      return false;
    }
  }

  // Messages the bot posts in a freshly created topic end up pinned in it even
  // though nothing here pins them, so the pinned list is cleared after each
  // post. Needs the bot's "Pin messages" admin right; refused silently if not.
  async unpinTopic(threadId: number): Promise<void> {
    try {
      await this.post("unpinAllForumTopicMessages", this.form(threadId));
    } catch {
      /* best effort */
    }
  }

  // Deleting a topic removes its messages for good and needs the bot's "Delete
  // messages" admin right; without it the topic is closed instead, so it at
  // least stops looking like a live zone. Answers whether the topic is gone.
  async removeTopic(threadId: number): Promise<boolean> {
    try {
      if ((await this.post("deleteForumTopic", this.form(threadId))).ok) return true;
      this.onStatus('topic closed, not deleted: give the bot the "Delete messages" right');
      await this.post("closeForumTopic", this.form(threadId));
      return false;
    } catch {
      return false;
    }
  }
}

export interface CommandSource {
  start(): void;
  stop(): void;
}

export class TelegramPoller implements CommandSource {
  private token: string;
  private chatId: string;
  private onCommand: (
    text: string,
    threadId?: number,
    image?: IncomingImage,
  ) => void | Promise<void>;
  private onCallback: (code: string) => string | void;
  private retryMs: number;
  private running = false;
  private offset: number | null = null;

  constructor(
    token: string,
    chatId: string,
    onCommand: (text: string, threadId?: number, image?: IncomingImage) => void | Promise<void>,
    onCallback: (code: string) => string | void = () => {},
    retryMs = POLL_RETRY_MS,
  ) {
    this.token = token;
    this.chatId = chatId;
    this.onCommand = onCommand;
    this.onCallback = onCallback;
    this.retryMs = retryMs;
  }

  configured(): boolean {
    return Boolean(this.token && this.chatId);
  }

  start(): void {
    if (!this.configured() || this.running) return;
    this.running = true;
    void this.loop();
  }

  stop(): void {
    // The loop exits after the current long-poll returns (up to ~25s).
    this.running = false;
  }

  private async loop(): Promise<void> {
    if (!(await this.skipBacklog())) return; // never inject messages that predate start()
    while (this.running) {
      const updates = await this.getUpdates(25);
      if (updates === null) {
        await this.pause(); // a failed poll returns at once: offline, 401, 409, 429
        continue;
      }
      for (const u of updates) {
        this.offset = u.update_id + 1;
        const command = this.commandFrom(u);
        if (command !== null) {
          await Promise.resolve(
            this.onCommand(command.text, command.threadId, command.image),
          ).catch(() => {});
          continue;
        }
        const cb = this.callbackFrom(u);
        if (cb !== null) {
          const toast = this.onCallback(cb.data);
          void this.answerCallbackQuery(cb.id, toast || "");
        }
      }
    }
  }

  private async skipBacklog(): Promise<boolean> {
    while (this.running) {
      const updates = await this.getUpdates(0);
      if (updates !== null) {
        if (updates.length) this.offset = updates[updates.length - 1].update_id + 1;
        return true;
      }
      await this.pause(); // without an offset the next poll would hand over the backlog
    }
    return false;
  }

  private async getUpdates(timeout: number): Promise<any[] | null> {
    try {
      const params = new URLSearchParams({ timeout: String(timeout) });
      if (this.offset !== null) params.set("offset", String(this.offset));
      const res = await fetch(`${API}/bot${this.token}/getUpdates?${params.toString()}`);
      const data = await res.json();
      return data.ok ? data.result : null;
    } catch {
      return null;
    }
  }

  private pause(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, this.retryMs));
  }

  // Only obey messages from the configured chat — nobody else with the bot can
  // type on this screen. In a forum group that means every member of the group.
  // threadId is set only for a message written inside a topic. An image comes
  // with its caption as the text (empty when it has none).
  private commandFrom(
    update: any,
  ): { text: string; threadId?: number; image?: IncomingImage } | null {
    const msg = update.message ?? {};
    if (String(msg.chat?.id) !== this.chatId) return null;
    const image = imageOf(msg) ?? undefined;
    const text: string = msg.text ?? msg.caption ?? "";
    if (!text && !image) return null;
    const threadId = msg.is_topic_message ? (msg.message_thread_id as number) : undefined;
    return { text: stripBotMention(text), threadId, image };
  }

  // Inline-button tap from the configured chat -> { id, data }.
  private callbackFrom(update: any): { id: string; data: string } | null {
    const cq = update.callback_query;
    if (!cq) return null;
    const fromChat = String(cq.message?.chat?.id);
    return cq.data && fromChat === this.chatId ? { id: cq.id, data: cq.data } : null;
  }

  // Ack a button tap so it stops spinning; optional toast text.
  private async answerCallbackQuery(id: string, text: string): Promise<void> {
    try {
      const form = new FormData();
      form.append("callback_query_id", id);
      if (text) form.append("text", text);
      await fetch(`${API}/bot${this.token}/answerCallbackQuery`, { method: "POST", body: form });
    } catch {
      /* best effort */
    }
  }
}

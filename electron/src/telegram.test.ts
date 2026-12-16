// Tests for the Telegram reply parser. Run: node --test.
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  parseZoneReply,
  buttonRows,
  writeRows,
  stripBotMention,
  scopeToZone,
  pickTarget,
  imageOf,
  inboxFileName,
  withAttachment,
  zoneTopicName,
  parseCtrlc,
  parseUp,
  parseDown,
  parseEnter,
  TelegramNotifier,
  TelegramPoller,
} from "./telegram.ts";

const CODES = ["z1", "z2", "z3"];

test("exact code prefix routes to that zone", () => {
  assert.deepEqual(parseZoneReply("z2: hello", CODES), { zone: "z2", message: "hello" });
});

test("code match is case-insensitive", () => {
  assert.deepEqual(parseZoneReply("Z2: hi", CODES), { zone: "z2", message: "hi" });
});

test("colon with no space still splits", () => {
  assert.deepEqual(parseZoneReply("z1:go", CODES), { zone: "z1", message: "go" });
});

test("empty message after the code", () => {
  assert.deepEqual(parseZoneReply("z3:", CODES), { zone: "z3", message: "" });
});

test("non-code prefix with a colon is left intact", () => {
  assert.deepEqual(parseZoneReply("hello: world", CODES), { zone: null, message: "hello: world" });
});

test("plain text with no colon is untouched", () => {
  assert.deepEqual(parseZoneReply("just type this", CODES), { zone: null, message: "just type this" });
});

test("buttonRows: bare callback_data, single row under 4", () => {
  assert.deepEqual(buttonRows(["z1", "z2"]), [
    [
      { text: "z1", callback_data: "z1" },
      { text: "z2", callback_data: "z2" },
    ],
  ]);
});

test("buttonRows: prefix goes into callback_data only, not the label", () => {
  assert.deepEqual(buttonRows(["z1"], "ss:"), [[{ text: "z1", callback_data: "ss:z1" }]]);
});

test("buttonRows: chunks into rows of 4", () => {
  const rows = buttonRows(["z1", "z2", "z3", "z4", "z5"]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].length, 4);
  assert.deepEqual(rows[1], [{ text: "z5", callback_data: "z5" }]);
});

test("buttonRows: empty codes -> no rows", () => {
  assert.deepEqual(buttonRows([]), []);
});

test("parseCtrlc: space form returns the zone code", () => {
  assert.equal(parseCtrlc("z2 ctrlc"), "z2");
});

test("parseCtrlc: colon form returns the zone code", () => {
  assert.equal(parseCtrlc("z2: ctrlc"), "z2");
});

test("parseCtrlc: case-insensitive", () => {
  assert.equal(parseCtrlc("Z2 CTRLC"), "Z2");
});

test("parseCtrlc: bare ctrlc -> null (requires an explicit zone)", () => {
  assert.equal(parseCtrlc("ctrlc"), null);
});

test("parseCtrlc: trailing ctrlc inside a longer message -> null", () => {
  assert.equal(parseCtrlc("z2: type ctrlc please"), null);
});

test("parseUp: zone + count (space form)", () => {
  assert.deepEqual(parseUp("z2 up 4"), { zone: "z2", count: 4 });
});

test("parseUp: zone + count (colon form)", () => {
  assert.deepEqual(parseUp("z2: up 3"), { zone: "z2", count: 3 });
});

test("parseUp: no count defaults to 1", () => {
  assert.deepEqual(parseUp("z2 up"), { zone: "z2", count: 1 });
});

test("parseUp: bare up (no zone) -> null", () => {
  assert.equal(parseUp("up 4"), null);
});

test("parseUp: extra words -> null", () => {
  assert.equal(parseUp("z2 up now"), null);
});

test("parseDown: zone + count (space form)", () => {
  assert.deepEqual(parseDown("z2 down 3"), { zone: "z2", count: 3 });
});

test("parseDown: colon form, no count defaults to 1", () => {
  assert.deepEqual(parseDown("z2: down"), { zone: "z2", count: 1 });
});

test("parseDown: bare down (no zone) -> null", () => {
  assert.equal(parseDown("down 2"), null);
});

test("parseDown: 'up' is not matched by parseDown", () => {
  assert.equal(parseDown("z2 up"), null);
});

test("parseEnter: zone (space form)", () => {
  assert.equal(parseEnter("z2 enter"), "z2");
});

test("parseEnter: zone (colon form)", () => {
  assert.equal(parseEnter("z2: enter"), "z2");
});

test("parseEnter: bare enter -> null (stays the selected-zone reply word)", () => {
  assert.equal(parseEnter("enter"), null);
});

test("parseEnter: extra words -> null", () => {
  assert.equal(parseEnter("z2 enter now"), null);
});

test("writeRows: each button prefills the zone prefix in the chat input", () => {
  assert.deepEqual(writeRows(["z1", "z2"]), [
    [
      { text: "✏️ z1", switch_inline_query_current_chat: "z1: " },
      { text: "✏️ z2", switch_inline_query_current_chat: "z2: " },
    ],
  ]);
});

test("writeRows: chunks into rows of 4, empty codes -> no rows", () => {
  assert.deepEqual(writeRows(["z1", "z2", "z3", "z4", "z5"]).map((r) => r.length), [4, 1]);
  assert.deepEqual(writeRows([]), []);
});

test("stripBotMention: removes the @bot a write button puts in front", () => {
  assert.equal(stripBotMention("@VisorScoutBot z3: hola"), "z3: hola");
  assert.equal(stripBotMention("  @my_alerts_bot   z1: sí, continúa"), "z1: sí, continúa");
});

// What reaches the router after a write button: the prefix must still route.
test("stripBotMention + parseZoneReply: a write-button message goes to its zone", () => {
  const text = stripBotMention("@VisorScoutBot z3: hola");
  assert.deepEqual(parseZoneReply(text, ["z1", "z2", "z3"]), { zone: "z3", message: "hola" });
});

test("stripBotMention: leaves ordinary text and other mentions alone", () => {
  assert.equal(stripBotMention("z3: hola"), "z3: hola");
  assert.equal(stripBotMention("@valdo revisa esto"), "@valdo revisa esto");
  assert.equal(stripBotMention("avísale a @VisorScoutBot luego"), "avísale a @VisorScoutBot luego");
});

// Fake Bot API: records every reply_markup posted and answers with the queued
// statuses, so the inline-mode fallback can be exercised without a real bot.
async function withFakeApi(
  statuses: number[],
  run: (notifier: TelegramNotifier, status: string[]) => Promise<void>,
): Promise<{ keyboards: any[][]; status: string[] }> {
  const keyboards: any[][] = [];
  const status: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: { body: FormData }) => {
    keyboards.push(JSON.parse(String(init.body.get("reply_markup"))).inline_keyboard);
    const code = statuses.shift() ?? 200;
    return { ok: code === 200, status: code } as Response;
  }) as typeof fetch;
  try {
    await run(new TelegramNotifier("token", "42", (s) => status.push(s)), status);
  } finally {
    globalThis.fetch = realFetch;
  }
  return { keyboards, status };
}

test("sendButtons: zone buttons and write buttons travel in one message", async () => {
  const { keyboards } = await withFakeApi([200], (n) => n.sendButtons("Pick", ["z1", "z2"], "ss:"));
  assert.equal(keyboards.length, 1);
  assert.deepEqual(keyboards[0], [...buttonRows(["z1", "z2"], "ss:"), ...writeRows(["z1", "z2"])]);
});

test("sendButtons: a bot without inline mode still gets the message, minus the write row", async () => {
  const { keyboards, status } = await withFakeApi([400, 200], (n) =>
    n.sendButtons("Pick", ["z1", "z2"], "ss:"),
  );
  assert.equal(keyboards.length, 2);
  assert.deepEqual(keyboards[1], buttonRows(["z1", "z2"], "ss:"));
  assert.match(status.join(" "), /setinline/);
});

const CHAT = ["status", "start", "stop", "zones", "defocus", "help"];

test("scopeToZone: free text in a zone's topic is addressed to that zone", () => {
  assert.equal(scopeToZone("sí, continúa", "z3", CHAT), "z3: sí, continúa");
  assert.deepEqual(parseZoneReply(scopeToZone("hola: con dos puntos", "z3", CHAT), ["z1", "z3"]), {
    zone: "z3",
    message: "hola: con dos puntos",
  });
});

test("scopeToZone: zone actions need no code inside the topic", () => {
  assert.equal(parseCtrlc(scopeToZone("ctrlc", "z3", CHAT)), "z3");
  assert.equal(parseEnter(scopeToZone("/enter", "z3", CHAT)), "z3");
  assert.deepEqual(parseUp(scopeToZone("up 2", "z3", CHAT)), { zone: "z3", count: 2 });
  assert.deepEqual(parseDown(scopeToZone("Down", "z3", CHAT)), { zone: "z3", count: 1 });
});

test("scopeToZone: ss alone asks for this zone's photo, ss with a code is kept", () => {
  assert.equal(scopeToZone("ss", "z3", CHAT), "ss z3");
  assert.equal(scopeToZone("ss z1", "z3", CHAT), "ss z1");
});

test("scopeToZone: chat-wide commands still work from inside a topic", () => {
  assert.equal(scopeToZone("/status", "z3", CHAT), "/status");
  assert.equal(scopeToZone("stop", "z3", CHAT), "stop");
});

// The thread is the destination: a prefix typed inside another zone's topic is
// just text for that topic's zone, never a silent redirect.
test("scopeToZone: a zone prefix typed inside a topic does not redirect", () => {
  assert.deepEqual(parseZoneReply(scopeToZone("z1: hola", "z3", CHAT), ["z1", "z3"]), {
    zone: "z3",
    message: "z1: hola",
  });
});

test("stripBotMention: a group command addressed to the bot loses the suffix", () => {
  assert.equal(stripBotMention("/status@VisorScoutBot"), "/status");
  assert.equal(stripBotMention("/zones@my_alerts_bot extra"), "/zones extra");
});

// Fake Bot API that records each form and answers from a queue.
async function withRecordedForms(
  answers: { ok: boolean; body?: object }[],
  run: (notifier: TelegramNotifier) => Promise<unknown>,
): Promise<{ calls: { method: string; fields: Record<string, string> }[]; result: unknown }> {
  const calls: { method: string; fields: Record<string, string> }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: { body: FormData }) => {
    const fields: Record<string, string> = {};
    init.body.forEach((value, key) => (fields[key] = String(value)));
    calls.push({ method: String(url).split("/").pop()!, fields });
    const answer = answers.shift() ?? { ok: true };
    return { ok: answer.ok, status: answer.ok ? 200 : 400, json: async () => answer.body ?? {} } as Response;
  }) as typeof fetch;
  try {
    return { calls, result: await run(new TelegramNotifier("token", "-1001", () => {})) };
  } finally {
    globalThis.fetch = realFetch;
  }
}

test("createTopic: returns the new thread id of the zone's topic", async () => {
  const { calls, result } = await withRecordedForms(
    [{ ok: true, body: { ok: true, result: { message_thread_id: 77 } } }],
    (n) => n.createTopic("m2-z3"),
  );
  assert.equal(result, 77);
  assert.deepEqual(calls[0], { method: "createForumTopic", fields: { chat_id: "-1001", name: "m2-z3" } });
});

test("createTopic: a bot without the right answers null instead of throwing", async () => {
  const { result } = await withRecordedForms(
    [{ ok: false, body: { ok: false, description: "Bad Request: not enough rights" } }],
    (n) => n.createTopic("m2-z3"),
  );
  assert.equal(result, null);
});

test("sendButtons: inside a topic the message carries the thread and no write row", async () => {
  const { calls } = await withRecordedForms([{ ok: true }], (n) => n.sendButtons("Pick", ["z3"], "ss:", 77));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].fields.message_thread_id, "77");
  assert.deepEqual(JSON.parse(calls[0].fields.reply_markup).inline_keyboard, buttonRows(["z3"], "ss:"));
});

test("sendNote: lands in the chat itself when no topic is given", async () => {
  const { calls } = await withRecordedForms([{ ok: true }], (n) => n.sendNote("ok"));
  assert.equal("message_thread_id" in calls[0].fields, false);
});

test("renameTopic addresses the topic by its thread id", async () => {
  const { calls } = await withRecordedForms([{ ok: true }], (n) => n.renameTopic(77, "z3-m1"));
  assert.deepEqual(calls[0], {
    method: "editForumTopic",
    fields: { chat_id: "-1001", message_thread_id: "77", name: "z3-m1" },
  });
});

test("removeTopic: deletes the topic and says it is gone", async () => {
  const { calls, result } = await withRecordedForms([{ ok: true }], (n) => n.removeTopic(77));
  assert.deepEqual(calls.map((c) => [c.method, c.fields.message_thread_id]), [["deleteForumTopic", "77"]]);
  assert.equal(result, true);
});

test("removeTopic: a bot that may not delete closes the topic and says it still exists", async () => {
  const { calls, result } = await withRecordedForms([{ ok: false }, { ok: true }], (n) =>
    n.removeTopic(77),
  );
  assert.deepEqual(calls.map((c) => c.method), ["deleteForumTopic", "closeForumTopic"]);
  assert.equal(result, false);
});

test("postWithButtons: a message with no codes carries no keyboard at all", async () => {
  const { calls } = await withRecordedForms([{ ok: true }], (n) => n.sendButtons("Pick", [], "", 77));
  assert.equal(calls.length, 0);
});

test("pickTarget: an explicit zone always wins", () => {
  assert.equal(pickTarget("z2", ["z3", "z1"], false), "z2");
  assert.equal(pickTarget("z2", ["z3", "z1"], true), "z2");
});

test("pickTarget: a flat chat falls back to the last tapped, then the last frozen zone", () => {
  assert.equal(pickTarget(null, ["z3", "z1"], false), "z3");
  assert.equal(pickTarget(null, [null, "z1"], false), "z1");
  assert.equal(pickTarget(null, [null, null], false), null);
});

// Regression: a message written in a stale "z2" topic (no zone owned it any
// more) was typed into z3, the last frozen zone.
test("pickTarget: a forum group never guesses the zone", () => {
  assert.equal(pickTarget(null, ["z3", "z3"], true), null);
});

test("imageOf: a photo is taken at its largest size", () => {
  const message = { photo: [{ file_id: "small" }, { file_id: "medium" }, { file_id: "large" }] };
  assert.deepEqual(imageOf(message), { fileId: "large", extension: "jpg" });
});

test("imageOf: an image sent as a file keeps its own format", () => {
  assert.deepEqual(imageOf({ document: { file_id: "doc", mime_type: "image/png" } }), {
    fileId: "doc",
    extension: "png",
  });
});

test("imageOf: other files and plain text carry no image", () => {
  assert.equal(imageOf({ document: { file_id: "doc", mime_type: "application/pdf" } }), null);
  assert.equal(imageOf({ text: "hola" }), null);
  assert.equal(imageOf({ photo: [] }), null);
});

test("inboxFileName: the name is one main.js accepts", () => {
  const name = inboxFileName(1797362530245, 3, "png");
  assert.equal(name, "tg-1797362530245-3.png");
  assert.match(name, /^tg-\d+-\d+\.(jpg|png|gif|webp)$/);
});

test("withAttachment: the caption goes first, then the saved file", () => {
  assert.equal(withAttachment("mira este error", "/tmp/inbox/tg-1-1.jpg"), "mira este error /tmp/inbox/tg-1-1.jpg");
  assert.equal(withAttachment("   ", "/tmp/inbox/tg-1-1.jpg"), "/tmp/inbox/tg-1-1.jpg");
});

// In a flat chat the caption's zone prefix must still route the image.
test("withAttachment: a zone prefix in the caption keeps routing the message", () => {
  const typed = withAttachment("z2: mira esto", "/tmp/inbox/tg-1-1.jpg");
  assert.deepEqual(parseZoneReply(typed, ["z1", "z2"]), {
    zone: "z2",
    message: "mira esto /tmp/inbox/tg-1-1.jpg",
  });
});

// In a topic the caption needs no prefix: the thread addresses the zone.
test("withAttachment + scopeToZone: an image in a zone topic goes to that zone", () => {
  const typed = scopeToZone(withAttachment("", "/tmp/inbox/tg-1-1.jpg"), "z3", CHAT);
  assert.deepEqual(parseZoneReply(typed, ["z3"]), { zone: "z3", message: "/tmp/inbox/tg-1-1.jpg" });
});

test("unpinTopic: clears the pinned messages of that topic only", async () => {
  const { calls } = await withRecordedForms([{ ok: true }], (n) => n.unpinTopic(77));
  assert.deepEqual(calls[0], {
    method: "unpinAllForumTopicMessages",
    fields: { chat_id: "-1001", message_thread_id: "77" },
  });
});

test("a named zone's topic uses its name, an unnamed one its monitor", () => {
  assert.equal(zoneTopicName("z3", "api", 2), "z3-api");
  assert.equal(zoneTopicName("z3", "", 2), "z3-m2");
  assert.equal(zoneTopicName("z3", "", null), "z3");
});

// Fake getUpdates: each queued answer is a list of updates, or an Error for a
// failed call (offline, refused). Once the queue is empty the poller is stopped.
async function pollWith(answers: (any[] | Error)[]): Promise<{ urls: string[]; typed: string[] }> {
  const urls: string[] = [];
  const typed: string[] = [];
  const realFetch = globalThis.fetch;
  let poller: TelegramPoller;
  const done = new Promise<void>((resolve) => {
    globalThis.fetch = (async (url: string) => {
      urls.push(url);
      const answer = answers.shift();
      if (answer instanceof Error) throw answer;
      if (!answer) {
        poller.stop();
        resolve();
      }
      return { json: async () => ({ ok: true, result: answer ?? [] }) } as Response;
    }) as typeof fetch;
  });
  poller = new TelegramPoller("token", "42", (text) => void typed.push(text), () => {}, 1);
  try {
    poller.start();
    await done;
  } finally {
    globalThis.fetch = realFetch;
  }
  return { urls, typed };
}

const update = (id: number, text: string) => ({ update_id: id, message: { chat: { id: 42 }, text } });

test("TelegramPoller: a failed backlog skip is retried, so old messages are never typed", async () => {
  const { urls, typed } = await pollWith([
    new TypeError("fetch failed"),
    [update(7, "z1 ctrlc")],
    [update(8, "z1: hi")],
  ]);
  assert.deepEqual(typed, ["z1: hi"]);
  assert.match(urls[2], /offset=8/);
});

test("TelegramPoller: a failed poll waits before the next one instead of spinning", async () => {
  let calls = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    calls += 1;
    await new Promise((resolve) => setImmediate(resolve));
    throw new TypeError("fetch failed");
  }) as typeof fetch;
  const poller = new TelegramPoller("token", "42", () => {}, () => {}, 40);
  try {
    poller.start();
    await new Promise((resolve) => setTimeout(resolve, 100));
  } finally {
    poller.stop();
    globalThis.fetch = realFetch;
  }
  assert.ok(calls <= 3, `${calls} calls in 100 ms`);
});

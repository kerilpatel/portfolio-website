import assert from "node:assert/strict";
import { test } from "node:test";

import {
  askChat,
  mailtoHref,
  parseBlocks,
  parseInline,
  rateReply,
  toHistory,
} from "./chat.js";

const sse = (chunks, headers = {}) =>
  new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(
            typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk,
          );
        }
        controller.close();
      },
    }),
    { headers: { "Content-Type": "text/event-stream", ...headers } },
  );

const ask = (response, options = {}) =>
  askChat({
    apiUrl: "https://api.test",
    message: "Hi",
    history: [],
    fetchImpl: async () => {
      if (response instanceof Error) throw response;
      return response;
    },
    ...options,
  });

test("streams a reply and reports the allowance", async () => {
  const seen = [];
  const result = await ask(
    sse(
      ['data: {"delta":"Hel"}\n\n', 'data: {"delta":"lo"}\n\ndata: [DONE]\n\n'],
      {
        "X-RateLimit-Remaining": "3",
        "X-Request-Id": "abc",
      },
    ),
    { onText: (text) => seen.push(text) },
  );
  assert.deepEqual(seen, ["Hel", "Hello"]);
  assert.equal(result.text, "Hello");
  assert.equal(result.handoff, undefined);
  assert.equal(result.remaining, 3);
  assert.equal(result.requestId, "abc");
});

test("survives chunks split at every byte, multi-byte characters included", async () => {
  const bytes = new TextEncoder().encode(
    'data: {"delta":"I’m "}\n\ndata: {"delta":"₹5 🙂"}\n\ndata: [DONE]\n\n',
  );
  const result = await ask(sse([...bytes].map((byte) => Uint8Array.of(byte))));
  assert.equal(result.text, "I’m ₹5 🙂");
});

test("an error frame replaces the partial answer", async () => {
  const handoff = { reason: "declined", email: "a@b.c", subject: "s" };
  const result = await ask(
    sse([
      'data: {"delta":"partial"}\n\n',
      `data: ${JSON.stringify({ error: "Not that.", handoff })}\n\n`,
      "data: [DONE]\n\n",
    ]),
  );
  assert.equal(result.text, "Not that.");
  assert.deepEqual(result.handoff, handoff);
});

test("a support reply arrives without an email handoff", async () => {
  const result = await ask(sse(['data: {"error":"Please reach out."}\n\n']));
  assert.equal(result.text, "Please reach out.");
  assert.equal(result.handoff, undefined);
});

test("a 429 keeps the API's wording and its retry time", async () => {
  const result = await ask(
    Response.json(
      { reply: "Slow down!", handoff: { reason: "rate_limited" } },
      { status: 429, headers: { "Retry-After": "600" } },
    ),
  );
  assert.equal(result.text, "Slow down!");
  assert.equal(result.handoff.reason, "rate_limited");
  assert.equal(result.retryAfter, 600);
});

for (const [name, response] of [
  ["no network", new TypeError("Failed to fetch")],
  [
    "App Service's HTML 403",
    new Response("<html>Site disabled</html>", {
      status: 403,
      headers: { "Content-Type": "text/html" },
    }),
  ],
  ["a 400 with no reply", Response.json({ error: "bad" }, { status: 400 })],
  ["a stream cut off before [DONE]", sse(['data: {"delta":"I work"}\n\n'])],
  ["an empty stream", sse(["data: [DONE]\n\n"])],
  ["a malformed frame", sse(["data: {oops\n\n"])],
]) {
  test(`${name} ends in the email handoff`, async () => {
    const result = await ask(response);
    assert.equal(result.handoff.reason, "unreachable");
    assert.match(
      mailtoHref(result.handoff),
      /^mailto:kerilpatel@outlook\.com\?/,
    );
  });
}

const hangs = (_url, { signal }) =>
  new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
  });

test("a request that never answers times out into the handoff", async () => {
  const result = await ask(null, { fetchImpl: hangs, firstByteTimeoutMs: 5 });
  assert.equal(result.handoff.reason, "unreachable");
});

test("an abort by the caller is not a failure", async () => {
  const controller = new AbortController();
  const pending = ask(null, { fetchImpl: hangs, signal: controller.signal });
  controller.abort();
  assert.equal(await pending, null);
});

const exchange = (question, answer, handoff) => [
  { role: "user", text: question },
  { role: "assistant", text: answer, handoff },
];

test("history drops exchanges that ended in a handoff", () => {
  assert.deepEqual(
    toHistory([
      ...exchange("one", "1"),
      ...exchange("broken", "sorry", { reason: "unavailable" }),
    ]),
    [
      { role: "user", content: "one" },
      { role: "assistant", content: "1" },
    ],
  );
});

test("the longest conversation fits the API's 16 KB and keeps every question", () => {
  const long = "₹".repeat(1000);
  const history = toHistory(
    Array.from({ length: 8 }, () => exchange(long, long.repeat(2))).flat(),
  );
  const body = JSON.stringify({ message: long, history, stream: true });
  assert.ok(new TextEncoder().encode(body).length < 16 * 1024);
  assert.equal(history.filter(({ role }) => role === "user").length, 8);
  assert.ok(history.every(({ content }) => content.length > 0));
});

test("an ordinary conversation sends its last six messages whole", () => {
  const text = "word ".repeat(60).trim();
  const history = toHistory(
    Array.from({ length: 5 }, () => exchange(text, text)).flat(),
  );
  assert.ok(history.slice(-6).every(({ content }) => content === text));
  assert.ok(history.slice(0, -6).every(({ content }) => content.length <= 40));
});

test("inline Markdown covers what the bot writes", () => {
  assert.deepEqual(parseInline("At **Nexa** - a@b.com or https://x.dev/a."), [
    { type: "text", text: "At " },
    { type: "bold", parts: [{ type: "text", text: "Nexa" }] },
    { type: "text", text: " - " },
    { type: "link", text: "a@b.com", href: "mailto:a@b.com" },
    { type: "text", text: " or " },
    { type: "link", text: "https://x.dev/a", href: "https://x.dev/a" },
    { type: "text", text: "." },
  ]);
  assert.equal(parseInline("half **bo")[1].type, "bold");
});

test("a script link stays plain text", () => {
  const parts = parseInline("[click](javascript:alert(1)) <b>hi</b>");
  assert.ok(parts.every(({ type }) => type === "text"));
});

test("blocks separate paragraphs from lists", () => {
  assert.deepEqual(parseBlocks("Two things:\n- a\n\n- b\n\nBye\n1. x"), [
    { type: "paragraph", lines: ["Two things:"] },
    { type: "bullets", lines: ["a", "b"] },
    { type: "paragraph", lines: ["Bye"] },
    { type: "numbers", lines: ["x"] },
  ]);
});

test("a rating posts only the reply's id and the vote", async () => {
  let sent;
  const ok = await rateReply({
    apiUrl: "https://api.test",
    requestId: "abc",
    rating: "down",
    fetchImpl: async (url, init) => {
      sent = { url, body: JSON.parse(init.body) };
      return new Response(null, { status: 204 });
    },
  });
  assert.equal(ok, true);
  assert.deepEqual(sent, {
    url: "https://api.test/api/feedback",
    body: { requestId: "abc", rating: "down" },
  });
});

test("a rating that cannot be sent fails quietly", async () => {
  const ok = await rateReply({
    apiUrl: "https://api.test",
    requestId: "abc",
    rating: "up",
    fetchImpl: async () => {
      throw new TypeError("offline");
    },
  });
  assert.equal(ok, false);
});

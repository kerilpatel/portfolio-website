/**
 * Client for the chatbot API (kerilpatel/portfolio-ai-chatbot).
 *
 * Kept free of React and `import.meta.env` so `node --test` can run it as is.
 * `askChat` never throws for a failure: whatever goes wrong, the visitor gets
 * a reply and an email button, so every path returns the same shape.
 */

export const MAX_MESSAGE_LENGTH = 1000;

const CONTACT_EMAIL = "kerilpatel@outlook.com";
const EMAIL_SUBJECT = "Hello from your portfolio chatbot";

/** The API sleeps when idle, and waking it has taken over a minute. */
const FIRST_BYTE_TIMEOUT_MS = 120_000;
/** Once tokens are flowing, a gap this long means the stream is dead. */
const IDLE_TIMEOUT_MS = 30_000;

/** The API forwards only the last six messages to the model... */
const FULL_MESSAGES = 6;
/** ...and rejects bodies over 16 KB, so older turns are cut to a stub. They
 *  still have to be sent: the API counts them for its question cap. */
const HISTORY_BYTES = 9_000;
const STUB_CHARS = 40;

/** For failures that never reach the API's own handoff: no network, a
 *  timeout, or App Service's HTML 403 once the free tier's quota is gone. */
export const unreachable = () => ({
  text:
    "Looks like I'm having some trouble answering that right now, but I'd " +
    "still love to help - send me an email and I'll be happy to connect.",
  handoff: {
    reason: "unreachable",
    email: CONTACT_EMAIL,
    subject: EMAIL_SUBJECT,
  },
});

export const mailtoHref = ({ email, subject }) =>
  `mailto:${email}?subject=${encodeURIComponent(subject)}`;

/** Earlier turns in the API's format. An exchange that ended in a handoff is
 *  left out: it has no answer in it for the model to build on. */
export const toHistory = (messages) => {
  const turns = [];
  for (let i = 0; i + 1 < messages.length; i += 2) {
    const [question, answer] = [messages[i], messages[i + 1]];
    if (answer.handoff || !answer.text.trim()) continue;
    turns.push(
      { role: "user", content: question.text },
      { role: "assistant", content: answer.text },
    );
  }

  const encoder = new TextEncoder();
  let bytes = 0;
  let full = true;
  for (let i = turns.length - 1; i >= 0; i--) {
    bytes += encoder.encode(JSON.stringify(turns[i])).length;
    if (turns.length - i > FULL_MESSAGES || bytes > HISTORY_BYTES) full = false;
    if (!full) {
      turns[i].content = turns[i].content.trim().slice(0, STUB_CHARS);
    }
  }
  return turns;
};

/** Yields the payload of each `data:` event. A network chunk can end anywhere,
 *  including inside a multi-byte character, so both are buffered. */
export async function* readEvents(body, onChunk = () => {}) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      onChunk();
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop();
      for (const event of events) {
        if (event.startsWith("data:")) yield event.slice(5).trim();
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

const headerNumber = (res, name) => {
  const raw = res.headers.get(name);
  const value = Number(raw);
  return raw !== null && Number.isFinite(value) ? value : undefined;
};

/**
 * Sends one question. `onText` receives the reply so far, for rendering while
 * it streams. Resolves to `{ text, handoff?, remaining?, retryAfter?,
 * requestId? }`, or to
 * `null` if `signal` was aborted.
 */
export const askChat = async ({
  apiUrl,
  message,
  history,
  onText,
  signal,
  fetchImpl = fetch,
  firstByteTimeoutMs = FIRST_BYTE_TIMEOUT_MS,
  idleTimeoutMs = IDLE_TIMEOUT_MS,
}) => {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort);
  let timer = setTimeout(abort, firstByteTimeoutMs);
  const keepAlive = () => {
    clearTimeout(timer);
    timer = setTimeout(abort, idleTimeoutMs);
  };

  let limits = {};
  try {
    const res = await fetchImpl(`${apiUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, history, stream: true }),
      signal: controller.signal,
    });
    keepAlive();
    limits = {
      remaining: headerNumber(res, "X-RateLimit-Remaining"),
      retryAfter: headerNumber(res, "Retry-After"),
      // What a 👍/👎 on this reply points at.
      requestId: res.headers.get("X-Request-Id") ?? undefined,
    };

    // Refusals (rate limit, question cap, budget) are JSON even though a
    // stream was asked for. Anything without a `reply` is not from the bot.
    if (!res.headers.get("content-type")?.includes("text/event-stream")) {
      const { reply, handoff } = await res.json();
      if (typeof reply !== "string") return { ...unreachable(), ...limits };
      return { text: reply, handoff, ...limits };
    }

    let text = "";
    for await (const data of readEvents(res.body, keepAlive)) {
      if (data === "[DONE]") {
        return text.trim()
          ? { text, ...limits }
          : { ...unreachable(), ...limits };
      }
      const event = JSON.parse(data);
      // Replaces whatever has streamed: the API sends this when the partial
      // answer must not stand, e.g. the content filter stopped it.
      if (typeof event.error === "string") {
        return { text: event.error, handoff: event.handoff, ...limits };
      }
      if (typeof event.delta === "string") {
        text += event.delta;
        onText?.(text);
      }
    }
    // Closed without [DONE], so the answer was cut off.
    return { ...unreachable(), ...limits };
  } catch {
    return signal?.aborted ? null : { ...unreachable(), ...limits };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
};

/** Records a 👍/👎. Best effort: a lost rating is not worth an error. */
export const rateReply = ({ apiUrl, requestId, rating, fetchImpl = fetch }) =>
  fetchImpl(`${apiUrl}/api/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ requestId, rating }),
    keepalive: true,
  }).then(
    (res) => res.ok,
    () => false,
  );

/** Starts waking the API before the visitor has typed anything. */
export const wakeChat = (apiUrl) => {
  fetch(`${apiUrl}/api/health`, { mode: "no-cors" }).catch(() => {});
};

const INLINE =
  /\*\*(.+?)(?:\*\*|$)|`([^`]+)`|\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)|(https?:\/\/[^\s<>)*]+[^\s<>)*.,;:!?])|([\w.+-]+@[\w-]+(?:\.[\w-]+)+)/g;

/** The little Markdown the bot uses, as data rather than HTML, so a reply can
 *  never inject markup. Links are limited to http(s) and mailto. An unclosed
 *  `**` counts as bold, or it would flash as asterisks while streaming. */
export const parseInline = (text) => {
  const parts = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    const [whole, bold, code, label, href, url, email] = match;
    if (match.index > last) {
      parts.push({ type: "text", text: text.slice(last, match.index) });
    }
    if (bold) parts.push({ type: "bold", parts: parseInline(bold) });
    else if (code) parts.push({ type: "code", text: code });
    else if (href) parts.push({ type: "link", text: label, href });
    else if (url) parts.push({ type: "link", text: url, href: url });
    else parts.push({ type: "link", text: email, href: `mailto:${email}` });
    last = match.index + whole.length;
  }
  if (last < text.length) parts.push({ type: "text", text: text.slice(last) });
  return parts;
};

export const parseBlocks = (text) => {
  const blocks = [];
  let open = null;
  for (const line of text.split("\n")) {
    if (!line.trim()) {
      // A blank line ends a paragraph, but not a list whose items are spaced.
      if (open?.type === "paragraph") open = null;
      continue;
    }
    const item = line.match(/^\s*(?:([-*•])|\d+[.)])\s+(.*)$/);
    const type = item ? (item[1] ? "bullets" : "numbers") : "paragraph";
    const content = item ? item[2] : line.replace(/^#+\s+/, "").trim();
    if (open?.type !== type) {
      open = { type, lines: [] };
      blocks.push(open);
    }
    open.lines.push(content);
  }
  return blocks;
};

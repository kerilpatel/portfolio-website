import { useCallback, useEffect, useRef, useState } from "react";

import { MessageCircle, Send, X } from "lucide-react";

import { trackEvent } from "../../utils/analytics";
import {
  MAX_MESSAGE_LENGTH,
  askChat,
  rateReply,
  toHistory,
  wakeChat,
} from "../../utils/chat";
import ChatMessage from "./ChatMessage";

// `App` renders the widget only when this is set.
const API_URL = import.meta.env.VITE_CHAT_API_URL.replace(/\/+$/, "");

const STARTERS = [
  "What are you working on right now?",
  "What have you built with generative AI?",
  "What do your colleagues say about you?",
];

const TEASER_DELAY_MS = 4000;
const SLOW_AFTER_MS = 5000;
const LOW_ALLOWANCE = 3;

const MESSAGES_KEY = "chat:messages";
const TEASER_KEY = "chat:teaser-dismissed";

/** Per tab, so a reload keeps the conversation and closing the tab ends it.
 *  Storage can be blocked, and the chat should still work without it. */
const load = (key) => {
  try {
    return JSON.parse(sessionStorage.getItem(key));
  } catch {
    return null;
  }
};
const save = (key, value) => {
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Not remembered, which is fine.
  }
};

const minutes = (seconds) => {
  const n = Math.max(1, Math.ceil(seconds / 60));
  return `${n} minute${n === 1 ? "" : "s"}`;
};

const ChatWidget = () => {
  const [open, setOpen] = useState(false);
  const [teaser, setTeaser] = useState(false);
  const [messages, setMessages] = useState(() => load(MESSAGES_KEY) ?? []);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [slow, setSlow] = useState(false);
  const [notice, setNotice] = useState("");
  const [announcement, setAnnouncement] = useState("");

  const panelRef = useRef(null);
  const inputRef = useRef(null);
  const launcherRef = useRef(null);
  const logRef = useRef(null);
  const pinnedRef = useRef(true);
  const requestRef = useRef(null);

  const capped = messages.at(-1)?.handoff?.reason === "question_cap";

  useEffect(() => {
    wakeChat(API_URL);
    return () => requestRef.current?.abort();
  }, []);

  useEffect(() => {
    if (load(TEASER_KEY) || load(MESSAGES_KEY)) return;
    const timer = setTimeout(() => setTeaser(true), TEASER_DELAY_MS);
    return () => clearTimeout(timer);
  }, [open]);

  const dismissTeaser = useCallback(() => {
    setTeaser(false);
    save(TEASER_KEY, true);
  }, []);

  const openChat = (source) => {
    dismissTeaser();
    setOpen(true);
    pinnedRef.current = true;
    trackEvent("chat_open", { source });
  };

  const closeChat = useCallback(() => {
    setOpen(false);
    launcherRef.current?.focus();
  }, []);

  useEffect(() => {
    if (open) (inputRef.current ?? panelRef.current)?.focus();
  }, [open]);

  // On phones the panel covers the page: stop the page scrolling behind it,
  // and follow the visual viewport so the keyboard cannot hide the input.
  useEffect(() => {
    if (!open || !window.matchMedia("(max-width: 639px)").matches) return;
    const viewport = window.visualViewport;
    const panel = panelRef.current;
    const fit = () => {
      panel.style.height = `${viewport.height}px`;
      panel.style.top = `${viewport.offsetTop}px`;
    };
    const { overflow } = document.body.style;
    document.body.style.overflow = "hidden";
    if (viewport) {
      fit();
      viewport.addEventListener("resize", fit);
      viewport.addEventListener("scroll", fit);
    }
    return () => {
      document.body.style.overflow = overflow;
      viewport?.removeEventListener("resize", fit);
      viewport?.removeEventListener("scroll", fit);
    };
  }, [open]);

  // Follow the reply as it streams, unless the visitor has scrolled up.
  useEffect(() => {
    const log = logRef.current;
    if (log && pinnedRef.current) {
      log.scrollTo({ top: log.scrollHeight, behavior: "instant" });
    }
  }, [messages, open, notice]);

  const onScroll = ({ currentTarget: log }) => {
    pinnedRef.current =
      log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  };

  const onKeyDown = (e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      closeChat();
      return;
    }
    // Keep Tab inside only where the panel hides the rest of the page.
    if (e.key !== "Tab" || !window.matchMedia("(max-width: 639px)").matches) {
      return;
    }
    const stops = panelRef.current.querySelectorAll(
      "a[href], button:not(:disabled), textarea:not(:disabled)",
    );
    const edge = e.shiftKey ? stops[0] : stops[stops.length - 1];
    if (document.activeElement === edge) {
      e.preventDefault();
      (e.shiftKey ? stops[stops.length - 1] : stops[0]).focus();
    }
  };

  const ask = async (question, source) => {
    const text = question.trim();
    if (!text || pending || capped) return;

    const earlier = messages;
    const show = (answer) =>
      setMessages([
        ...earlier,
        { role: "user", text },
        { role: "assistant", ...answer },
      ]);

    pinnedRef.current = true;
    setDraft("");
    setNotice("");
    setAnnouncement("");
    setPending(true);
    show({ text: "" });
    inputRef.current?.focus();
    trackEvent("chat_question", {
      source,
      question_number: earlier.length / 2 + 1,
    });

    const controller = new AbortController();
    requestRef.current = controller;
    const slowTimer = setTimeout(() => setSlow(true), SLOW_AFTER_MS);

    const result = await askChat({
      apiUrl: API_URL,
      message: text,
      history: toHistory(earlier),
      onText: (partial) => show({ text: partial }),
      signal: controller.signal,
    });
    clearTimeout(slowTimer);
    if (!result) return;

    const answer = {
      text: result.text,
      handoff: result.handoff,
      requestId: result.requestId,
    };
    show(answer);
    save(MESSAGES_KEY, [
      ...earlier,
      { role: "user", text },
      { role: "assistant", ...answer },
    ]);
    setPending(false);
    setSlow(false);
    setAnnouncement(result.text);

    if (result.handoff) {
      trackEvent("chat_handoff", { reason: result.handoff.reason });
    }
    if (result.retryAfter) {
      setNotice(`You can ask again in ${minutes(result.retryAfter)}.`);
    } else if (!result.handoff && result.remaining <= LOW_ALLOWANCE) {
      setNotice(
        result.remaining === 0
          ? "That was the last question for now - more in a few minutes."
          : `${result.remaining} more question${
              result.remaining === 1 ? "" : "s"
            } before a short break.`,
      );
    }
  };

  /** One vote per reply; a click on the other thumb changes it. The API
   *  keeps every vote, so the latest per reply is the one to count. */
  const rate = (index, rating) => {
    const message = messages[index];
    if (!message.requestId || message.rating === rating) return;
    const next = messages.map((m, i) => (i === index ? { ...m, rating } : m));
    setMessages(next);
    save(MESSAGES_KEY, next);
    rateReply({ apiUrl: API_URL, requestId: message.requestId, rating });
    trackEvent("chat_feedback", { rating });
  };

  const onSubmit = (e) => {
    e.preventDefault();
    ask(draft, "typed");
  };

  const onInputKeyDown = (e) => {
    // `isComposing`: Enter is confirming an IME suggestion, not sending.
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      onSubmit(e);
    }
  };

  return (
    <>
      {open && (
        <section
          ref={panelRef}
          role="dialog"
          aria-label="Chat with Keril's AI assistant"
          tabIndex={-1}
          onKeyDown={onKeyDown}
          className="chat-enter fixed inset-x-0 top-0 z-50 flex h-[100dvh] flex-col overflow-hidden bg-[#0d0a1f] text-white outline-none sm:inset-x-auto sm:bottom-24 sm:right-6 sm:top-auto sm:h-[min(600px,calc(100dvh-8rem))] sm:w-[390px] sm:rounded-2xl sm:border sm:border-white/15 sm:shadow-[0_24px_60px_-16px_rgba(0,0,0,0.9)]"
        >
          <header className="flex items-center justify-between gap-3 border-b border-white/10 py-3 pl-5 pr-3">
            <div>
              <h2 className="text-[17px] font-bold">Ask me anything</h2>
              <p className="text-[13px] text-secondary">
                AI assistant, answering as Keril
              </p>
            </div>
            <button
              type="button"
              aria-label="Close chat"
              onClick={closeChat}
              className="rounded-full p-2.5 text-secondary transition-colors hover:bg-white/10 hover:text-white"
            >
              <X size={20} aria-hidden="true" />
            </button>
          </header>

          <div
            ref={logRef}
            onScroll={onScroll}
            aria-busy={pending}
            className="flex flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-4"
          >
            <ChatMessage
              message={{
                role: "assistant",
                text: "Hi! Ask me about my work, my projects or the tools I use.",
              }}
            />
            {messages.length === 0 && (
              <div className="flex flex-col items-start gap-2 pt-1">
                {STARTERS.map((starter) => (
                  <button
                    key={starter}
                    type="button"
                    onClick={() => ask(starter, "starter")}
                    className="rounded-2xl border border-[#915eff]/60 px-4 py-2 text-left text-[14px] text-[#dfd9ff] transition-colors hover:bg-[#915eff]/20 hover:text-white"
                  >
                    {starter}
                  </button>
                ))}
              </div>
            )}
            {messages.map((message, i) => (
              <ChatMessage
                key={i}
                message={message}
                slow={slow}
                onEmail={(reason) => trackEvent("chat_email_click", { reason })}
                onRate={(rating) => rate(i, rating)}
              />
            ))}
            {notice && (
              <p className="text-center text-[13px] text-secondary">{notice}</p>
            )}
          </div>

          {/* The finished reply, once. Announcing the log itself would read
              out every token as it arrives. */}
          <p className="sr-only" role="status">
            {announcement}
          </p>

          {!capped && (
            <form
              onSubmit={onSubmit}
              className="border-t border-white/10 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
            >
              <div className="flex items-end gap-2 rounded-2xl border border-white/15 bg-tertiary p-1.5 pl-4 focus-within:border-[#915eff]">
                {/* 16px text: anything smaller makes iOS zoom the page. */}
                <textarea
                  ref={inputRef}
                  rows={1}
                  value={draft}
                  maxLength={MAX_MESSAGE_LENGTH}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={onInputKeyDown}
                  aria-label="Your question"
                  placeholder="Type a question"
                  className="max-h-28 min-h-[40px] flex-1 resize-none bg-transparent py-2 text-[16px] text-white outline-none [field-sizing:content] placeholder:text-secondary"
                />
                <button
                  type="submit"
                  aria-label="Send"
                  disabled={pending || !draft.trim()}
                  className="rounded-xl bg-[#7c4bea] p-2.5 text-white transition-colors hover:bg-[#915eff] disabled:bg-white/10 disabled:text-secondary"
                >
                  <Send size={20} aria-hidden="true" />
                </button>
              </div>
              <p className="pt-2 text-center text-[12px] text-secondary">
                AI can get things wrong. Please don&apos;t share private
                details.
              </p>
            </form>
          )}
        </section>
      )}

      <div
        className={`fixed bottom-5 right-5 z-40 items-end gap-3 sm:bottom-6 sm:right-6 ${
          open ? "hidden sm:flex" : "flex"
        }`}
      >
        {teaser && !open && (
          <div className="chat-enter flex items-start rounded-2xl rounded-br-md border border-white/15 bg-[#0d0a1f] shadow-[0_16px_40px_-16px_rgba(0,0,0,0.9)]">
            <button
              type="button"
              onClick={() => openChat("teaser")}
              className="max-w-[min(210px,calc(100vw-156px))] py-3 pl-4 text-left text-[14px] leading-snug text-white"
            >
              Curious about my work? Ask my AI assistant.
            </button>
            <button
              type="button"
              aria-label="Dismiss"
              onClick={dismissTeaser}
              className="p-3 text-secondary transition-colors hover:text-white"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        )}
        <button
          ref={launcherRef}
          type="button"
          aria-label={open ? "Close chat" : "Open chat"}
          aria-expanded={open}
          onClick={() => (open ? closeChat() : openChat("launcher"))}
          className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-[#7c4bea] text-white shadow-[0_12px_32px_-8px_rgba(0,0,0,0.9)] transition-colors hover:bg-[#915eff] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#915eff]"
        >
          {open ? (
            <X size={24} aria-hidden="true" />
          ) : (
            <MessageCircle size={24} aria-hidden="true" />
          )}
        </button>
      </div>
    </>
  );
};

export default ChatWidget;

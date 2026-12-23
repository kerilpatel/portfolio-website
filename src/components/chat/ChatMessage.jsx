/* eslint-disable react/prop-types */
import { ThumbsDown, ThumbsUp } from "lucide-react";

import { mailtoHref, parseBlocks, parseInline } from "../../utils/chat";

const Inline = ({ parts }) =>
  parts.map((part, i) => {
    if (part.type === "bold") {
      return (
        <strong key={i} className="font-semibold text-white">
          <Inline parts={part.parts} />
        </strong>
      );
    }
    if (part.type === "code") {
      return (
        <code key={i} className="rounded bg-white/10 px-1 text-[13px]">
          {part.text}
        </code>
      );
    }
    if (part.type === "link") {
      const external = part.href.startsWith("http");
      return (
        <a
          key={i}
          href={part.href}
          {...(external && { target: "_blank", rel: "noopener noreferrer" })}
          className="break-words text-[#bfa3ff] underline underline-offset-2 hover:text-white"
        >
          {part.text}
        </a>
      );
    }
    return part.text;
  });

const Block = ({ type, lines }) => {
  if (type === "paragraph") {
    return (
      <p>
        {lines.map((line, i) => (
          <span key={i}>
            {i > 0 && <br />}
            <Inline parts={parseInline(line)} />
          </span>
        ))}
      </p>
    );
  }
  const List = type === "bullets" ? "ul" : "ol";
  return (
    <List
      className={`flex flex-col gap-1 pl-5 ${
        type === "bullets" ? "list-disc" : "list-decimal"
      }`}
    >
      {lines.map((line, i) => (
        <li key={i}>
          <Inline parts={parseInline(line)} />
        </li>
      ))}
    </List>
  );
};

const Thinking = ({ slow }) => (
  <div className="flex items-center gap-3 py-1">
    <span className="flex gap-1" aria-hidden="true">
      {[0, 150, 300].map((delay) => (
        <span
          key={delay}
          style={{ animationDelay: `${delay}ms` }}
          className="h-2 w-2 rounded-full bg-secondary motion-safe:animate-bounce"
        />
      ))}
    </span>
    {slow && (
      <span className="text-[13px] text-secondary">
        Waking up - the first answer can take a minute.
      </span>
    )}
  </div>
);

const RATINGS = [
  { rating: "up", label: "Helpful", Icon: ThumbsUp },
  { rating: "down", label: "Not helpful", Icon: ThumbsDown },
];

/** Only on a finished answer: a handoff is not an answer to rate, and
 *  without a request id there is nothing for the vote to point at. */
const Rating = ({ current, onRate }) => (
  <div className="-mb-1 -ml-1.5 flex items-center gap-0.5">
    {RATINGS.map(({ rating, label, Icon }) => (
      <button
        key={rating}
        type="button"
        aria-label={label}
        aria-pressed={current === rating}
        onClick={() => onRate(rating)}
        className={`rounded-full p-1.5 transition-colors hover:bg-white/10 hover:text-white ${
          current === rating ? "text-[#bfa3ff]" : "text-secondary"
        }`}
      >
        <Icon
          size={15}
          aria-hidden="true"
          fill={current === rating ? "currentColor" : "none"}
        />
      </button>
    ))}
    {current && (
      <span className="pl-1 text-[12px] text-secondary">
        Thanks for the feedback
      </span>
    )}
  </div>
);

const ChatMessage = ({ message, slow, onEmail, onRate }) => {
  const { role, text, handoff, requestId, rating } = message;
  const fromVisitor = role === "user";
  return (
    <div className={`flex ${fromVisitor ? "justify-end" : "justify-start"}`}>
      <div
        className={`flex max-w-[88%] flex-col gap-3 break-words rounded-2xl px-4 py-2.5 text-[15px] leading-relaxed ${
          fromVisitor
            ? "whitespace-pre-wrap rounded-br-md bg-[#6d3fe0] text-white"
            : "rounded-bl-md bg-tertiary text-white-100"
        }`}
      >
        <span className="sr-only">{fromVisitor ? "You:" : "Assistant:"}</span>
        {fromVisitor && text}
        {!fromVisitor && !text && <Thinking slow={slow} />}
        {!fromVisitor &&
          parseBlocks(text).map((block, i) => <Block key={i} {...block} />)}
        {!fromVisitor && requestId && !handoff && onRate && (
          <Rating current={rating} onRate={onRate} />
        )}
        {handoff && (
          <a
            href={mailtoHref(handoff)}
            onClick={() => onEmail(handoff.reason)}
            className="self-start rounded-full bg-white px-5 py-2 text-[14px] font-semibold text-primary transition-colors hover:bg-[#dfd9ff]"
          >
            Email Keril
          </a>
        )}
      </div>
    </div>
  );
};

export default ChatMessage;

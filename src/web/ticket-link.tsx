import { useId, useRef, useState, type ReactNode } from "react";
import { Check, Link as LinkIcon } from "lucide-react";
import { itemLink } from "../shared/links.js";

/** Canonical work-item navigation: title opens a separate tab; copy never navigates. */
export function TicketLink({
  id,
  children,
  className = "",
  fragment = "",
}: {
  id: string;
  children: ReactNode;
  className?: string;
  fragment?: string;
}) {
  const [feedback, setFeedback] = useState("");
  const request = useRef(0);
  const href = itemLink(id) + fragment;
  const linkId = useId();
  async function copy() {
    const attempt = ++request.current;
    let message = "Ticket link copied.";
    try {
      await navigator.clipboard.writeText(
        new URL(href, window.location.origin).href,
      );
    } catch {
      message =
        "Could not copy ticket link. Open the link and copy its address.";
    }
    if (request.current === attempt) setFeedback(message);
  }
  return (
    <span className={`ticket-link ${className}`}>
      <a
        id={linkId}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        draggable={false}
      >
        {children}
      </a>
      <button
        className="icon ticket-copy"
        type="button"
        aria-label="Copy ticket link"
        aria-describedby={linkId}
        title={feedback || `Copy link to ${id}`}
        onClick={copy}
        draggable={false}
      >
        {feedback === "Ticket link copied." ? (
          <Check size={14} aria-hidden="true" />
        ) : (
          <LinkIcon size={14} aria-hidden="true" />
        )}
      </button>
      <span role="status" className="sr-only">
        {feedback}
      </span>
      {feedback.startsWith("Could not") && (
        <span className="ticket-copy-error">{feedback}</span>
      )}
    </span>
  );
}

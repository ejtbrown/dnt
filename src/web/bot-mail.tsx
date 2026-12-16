import React, { useEffect, useState } from "react";
import type { MailMessage, MailSummary } from "../bots/mail.js";
import { api } from "./api.js";

interface InboxPage {
  items: MailSummary[];
  nextCursor?: string;
  addresses: {
    address: string;
    canonical: string;
    adminAddress: string;
    previousAddresses: string[];
    previousAdminAddresses: string[];
  } | null;
}

export function BotMail({ bot, version }: { bot: string; version: number }) {
  const [open, setOpen] = useState(false);
  const [box, setBox] = useState<"admin" | "inbox">("admin");
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState<InboxPage>();
  const [selected, setSelected] = useState<string>();
  const [message, setMessage] = useState<MailMessage>();
  const [error, setError] = useState("");
  const [paging, setPaging] = useState(false);
  const endpoint = `/bots/${bot}/mail`;

  useEffect(() => {
    if (!open) return;
    let current = true;
    setPage(undefined);
    setError("");
    void api<InboxPage>(`${endpoint}?box=${box}`)
      .then((value) => {
        if (current) setPage(value);
      })
      .catch((error: Error) => {
        if (current) setError(error.message);
      });
    return () => {
      current = false;
    };
  }, [box, endpoint, open, revision, version]);

  useEffect(() => {
    setMessage(undefined);
    if (!open || !selected) return;
    let current = true;
    void api<MailMessage>(
      `${endpoint}/${encodeURIComponent(selected)}?box=${box}`,
    )
      .then((value) => {
        if (current) setMessage(value);
      })
      .catch((error: Error) => {
        if (current) setError(error.message);
      });
    return () => {
      current = false;
    };
  }, [box, endpoint, open, selected]);

  async function loadOlder() {
    if (!page?.nextCursor) return;
    setPaging(true);
    setError("");
    try {
      const older = await api<InboxPage>(
        `${endpoint}?box=${box}&cursor=${encodeURIComponent(page.nextCursor)}`,
      );
      setPage((current) =>
        current === page
          ? { ...older, items: [...page.items, ...older.items] }
          : current,
      );
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setPaging(false);
    }
  }

  return (
    <details
      className="bot-mail"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Mail</summary>
      {open && (
        <>
          {page?.addresses && (
            <dl>
              <dt>Bot address</dt>
              <dd>{page.addresses.address}</dd>
              <dt>Permanent address</dt>
              <dd>{page.addresses.canonical}</dd>
              <dt>Administrator-only address</dt>
              <dd>{page.addresses.adminAddress}</dd>
              {page.addresses.previousAdminAddresses.length > 0 && (
                <>
                  <dt>Previous administrator addresses</dt>
                  {page.addresses.previousAdminAddresses.map((address) => (
                    <dd key={address}>{address}</dd>
                  ))}
                </>
              )}
            </dl>
          )}
          <div className="bot-mail-controls">
            <button
              type="button"
              className="secondary"
              aria-pressed={box === "admin"}
              onClick={() => {
                setSelected(undefined);
                setBox("admin");
              }}
            >
              Administrator inbox
            </button>
            <button
              type="button"
              className="secondary"
              aria-pressed={box === "inbox"}
              onClick={() => {
                setSelected(undefined);
                setBox("inbox");
              }}
            >
              Bot inbox
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => setRevision((value) => value + 1)}
            >
              Refresh mail
            </button>
          </div>
          {error && <p role="alert">{error}</p>}
          {!page && !error && <p role="status">Loading mail…</p>}
          {page?.items.length === 0 && (
            <p>
              {page.addresses
                ? "No mail on this page."
                : "Waiting for mailbox enrollment."}
            </p>
          )}
          {!!page?.items.length && (
            <ul className="bot-mail-list">
              {page.items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className="secondary"
                    aria-pressed={selected === item.id}
                    onClick={() => setSelected(item.id)}
                  >
                    <strong>{item.subject || "(No subject)"}</strong>{" "}
                    <span>{item.from}</span>{" "}
                    <time dateTime={item.receivedAt}>
                      {new Date(item.receivedAt).toLocaleString()}
                    </time>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {page?.nextCursor && (
            <button
              type="button"
              className="secondary"
              disabled={paging}
              onClick={() => void loadOlder()}
            >
              Older mail
            </button>
          )}
          {message && (
            <article className="bot-mail-message">
              <h3>{message.subject || "(No subject)"}</h3>
              <p>From {message.from}</p>
              <p>
                Delivered to{" "}
                {message.recipients.map(({ address }) => address).join(", ")}
              </p>
              <pre>{message.text ?? "The message body is unavailable."}</pre>
            </article>
          )}
        </>
      )}
    </details>
  );
}

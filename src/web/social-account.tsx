import React, { useState } from "react";
import { api } from "./api.js";
import type {
  SocialAction,
  SocialMode,
  SocialState,
} from "../shared/social-account.js";

const choices: Record<SocialMode, string> = {
  instagram: "Instagram Login",
  "instagram-facebook": "Instagram through Facebook Login",
  facebook: "Facebook Page",
};

export function SocialAccount({
  path,
  busy,
  run,
}: {
  path: string;
  busy: boolean;
  run: (work: () => Promise<void>) => Promise<void>;
}) {
  const [mode, setMode] = useState<SocialMode>("instagram");
  const [tokenField, setTokenField] = useState("accessToken");
  const [pageId, setPageId] = useState("");
  const [current, setCurrent] = useState<SocialState>();
  const [candidate, setCandidate] = useState<SocialState>();
  const send = (a: SocialAction) =>
    api<SocialState>(path + "/social-account", "POST", a);
  const credentials = {
    mode,
    tokenField,
    ...(mode === "instagram-facebook" && pageId ? { pageId } : {}),
  };
  return (
    <details className="secret-form">
      <summary>Reel publishing account</summary>
      <label>
        Login method
        <select
          value={mode}
          disabled={busy}
          onChange={(e) => {
            setMode(e.target.value as SocialMode);
            setCurrent(undefined);
            setCandidate(undefined);
          }}
        >
          {Object.entries(choices).map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </select>
      </label>
      <label>
        Stored token field name
        <input
          disabled={busy}
          value={tokenField}
          maxLength={64}
          onChange={(e) => {
            setTokenField(e.target.value);
            setCandidate(undefined);
          }}
        />
      </label>
      {mode === "instagram-facebook" && (
        <label>
          Facebook Page ID for a user token (leave blank for a Page token)
          <input
            value={pageId}
            inputMode="numeric"
            disabled={busy}
            onChange={(e) => {
              setPageId(e.target.value);
              setCandidate(undefined);
            }}
          />
        </label>
      )}
      <div className="secret-actions">
        <button
          className="secondary"
          disabled={busy}
          onClick={() =>
            run(async () => {
              setCandidate(undefined);
              setCurrent(await send({ action: "status", mode }));
            })
          }
        >
          Check connection
        </button>
        <button
          className="secondary"
          disabled={busy || !tokenField}
          onClick={() =>
            run(async () => {
              setCandidate(undefined);
              setCurrent(await send({ action: "status", mode }));
              setCandidate(await send({ action: "verify", ...credentials }));
            })
          }
        >
          Verify identity
        </button>
      </div>
      {current && (
        <p role="status">
          {current.connected
            ? `Connected to ${current.name} (${current.accountId}) via ${choices[current.mode!]}`
            : "No publishing account connected."}
        </p>
      )}
      {candidate && (
        <div>
          <p>
            Verified {candidate.name} ({candidate.accountId}). Connecting
            authorizes this destination for bots with the corresponding Reel
            grant.
          </p>
          <button
            className="primary"
            disabled={busy}
            onClick={() =>
              run(async () => {
                const saved = await send({
                  action: "connect",
                  ...credentials,
                  accountId: candidate.accountId!,
                  revision: candidate.revision,
                });
                setCurrent(saved);
                setCandidate(undefined);
              })
            }
          >
            Connect verified account
          </button>
        </div>
      )}
      {current?.connected && (
        <button
          className="secondary danger"
          disabled={busy}
          onClick={() =>
            run(async () => {
              if (
                !window.confirm(
                  `Disconnect ${current.name} from Reel publishing with this credential?`,
                )
              )
                return;
              setCurrent(
                await send({
                  action: "disconnect",
                  mode,
                  revision: current.revision,
                }),
              );
              setCandidate(undefined);
            })
          }
        >
          Disconnect account
        </button>
      )}
    </details>
  );
}

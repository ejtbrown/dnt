import React, { useState, useEffect, useRef } from "react";
import { api } from "./api.js";
import type { ProjectRepo } from "../shared/repos.js";
import {
  emptyRepoGrant,
  repoGrantSchema,
  type RepoAuthView,
  type RepoGrant,
} from "../shared/repo-authorization.js";
type Start = { state: string; manifest: unknown; url: string; version: number };
type OAuthStart = {
  state: string;
  codeVerifier: string;
  url: string;
  version: number;
};
type Bot = { id: string; name: string };
/** Callback runs before normal authentication bootstrap. No code in storage,
 * draft, history or rendered page. Original tab retains DNT session. */
export function relayGitHubCallback(): boolean {
  const params = new URLSearchParams(location.search);
  const kind = params.get("dnt_github");
  if (kind !== "manifest" && kind !== "install" && kind !== "oauth")
    return false;
  const state = params.get("state"),
    code = params.get("code"),
    repoId = params.get("repoId"),
    installationId = params.get("installation_id");
  history.replaceState({}, "", "/");
  if (
    (kind === "manifest" || kind === "oauth") &&
    state &&
    /^[a-f0-9]{64}$/.test(state) &&
    code &&
    /^[A-Za-z0-9_-]{8,256}$/.test(code)
  ) {
    const channel = new BroadcastChannel("dnt-github-" + kind + "-" + state);
    channel.postMessage({ state, code });
    setTimeout(() => channel.close(), 1000);
  } else if (
    kind === "install" &&
    repoId &&
    /^[a-f0-9-]{36}$/.test(repoId) &&
    installationId &&
    /^[1-9]\d{0,39}$/.test(installationId)
  ) {
    const channel = new BroadcastChannel("dnt-github-install-" + repoId);
    channel.postMessage({ installationId });
    setTimeout(() => channel.close(), 1000);
  }
  const root = document.getElementById("root");
  if (root) {
    const h = document.createElement("h1");
    h.textContent = "Return to your DNT tab";
    const p = document.createElement("p");
    p.textContent =
      "The authorization result was sent to the original repository authorization panel. You may close this tab.";
    root.replaceChildren(h, p);
  }
  return true;
}
export function RepoAuthorizationPanel({
  project,
  repo,
  onChanged,
}: {
  project: string;
  repo: ProjectRepo;
  onChanged: () => void;
}) {
  const base = `/projects/${project}/repos/${repo.id}/authorization`;
  const [view, setView] = useState<RepoAuthView>();
  const [bots, setBots] = useState<Bot[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [accountType, setAccountType] = useState<"personal" | "organization">(
    "personal",
  );
  const [installationId, setInstallationId] = useState("");
  const [botId, setBotId] = useState("");
  const [grant, setGrant] = useState<RepoGrant>(emptyRepoGrant);
  const [mergeBasesText, setMergeBasesText] = useState("");
  const manifestChannel = useRef<BroadcastChannel | undefined>(undefined);
  const [pending, setPending] = useState<Start>();
  const [oauthPending, setOAuthPending] = useState(false);
  const oauthChannel = useRef<BroadcastChannel | undefined>(undefined);
  async function load() {
    setView(await api(base));
    setBots((await api<{ items: Bot[] }>(base + "/bots")).items);
  }
  useEffect(() => {
    void load().catch((e) => setError((e as Error).message));
    const channel = new BroadcastChannel("dnt-github-install-" + repo.id);
    channel.onmessage = (e) => {
      if (
        typeof e.data?.installationId === "string" &&
        /^[1-9]\d{0,39}$/.test(e.data.installationId)
      )
        setInstallationId(e.data.installationId);
    };
    return () => {
      channel.close();
      manifestChannel.current?.close();
      oauthChannel.current?.close();
    };
  }, [base]);
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
      try {
        await load();
      } catch {
        /* preserve initial error */
      }
    } finally {
      setBusy(false);
    }
  }
  async function complete(start: Start, code: string) {
    manifestChannel.current?.close();
    setPending(undefined);
    const next = await api<RepoAuthView>(
      base + "/complete",
      "POST",
      { state: start.state, code },
      start.version,
    );
    setView(next);
  }
  function begin() {
    if (!view) return;
    const popup = view.synthetic
      ? undefined
      : window.open("about:blank", `dnt-github-${crypto.randomUUID()}`);
    if (!view.synthetic && !popup) {
      setError("Allow the GitHub authorization tab to open and retry.");
      return;
    }
    void run(async () => {
      try {
        const start = await api<Start>(
          base + "/begin",
          "POST",
          { accountType },
          view.version,
        );
        setPending(start);
        setView({ ...view, version: start.version });
        const channel = new BroadcastChannel(
          "dnt-github-manifest-" + start.state,
        );
        manifestChannel.current?.close();
        manifestChannel.current = channel;
        channel.onmessage = (e) => {
          if (
            e.data?.state === start.state &&
            typeof e.data.code === "string"
          ) {
            void run(() => complete(start, e.data.code));
          }
        };
        if (view.synthetic) return;
        const action = new URL(start.url);
        if (action.origin !== "https://github.com")
          throw new Error("Invalid GitHub authorization destination");
        const form = document.createElement("form");
        form.action = action.href;
        form.method = "POST";
        form.target = popup!.name;
        for (const [name, value] of [
          ["manifest", JSON.stringify(start.manifest)],
          ["state", start.state],
        ]) {
          const field = document.createElement("input");
          field.type = "hidden";
          field.name = name;
          field.value = value;
          form.append(field);
        }
        document.body.append(form);
        form.submit();
        form.remove();
      } catch (e) {
        popup?.close();
        throw e;
      }
    });
  }
  function authorizeUser() {
    if (!view) return;
    const popup = view.synthetic
      ? undefined
      : window.open("about:blank", `dnt-github-oauth-${crypto.randomUUID()}`);
    if (!view.synthetic && !popup) {
      setError("Allow the GitHub authorization tab to open and retry.");
      return;
    }
    void run(async () => {
      try {
        const start = await api<OAuthStart>(
          base + "/oauth_begin",
          "POST",
          { installationId },
          view.version,
        );
        setOAuthPending(true);
        setView({ ...view, version: start.version });
        const channel = new BroadcastChannel("dnt-github-oauth-" + start.state);
        oauthChannel.current?.close();
        oauthChannel.current = channel;
        channel.onmessage = (e) => {
          if (e.data?.state !== start.state || typeof e.data.code !== "string")
            return;
          channel.close();
          setOAuthPending(false);
          void run(async () => {
            setView(
              await api<RepoAuthView>(
                base + "/verify",
                "POST",
                {
                  state: start.state,
                  code: e.data.code,
                  codeVerifier: start.codeVerifier,
                },
                start.version,
              ),
            );
            setInstallationId("");
            onChanged();
          });
        };
        if (view.synthetic) return;
        const url = new URL(start.url);
        if (
          url.origin !== "https://github.com" ||
          url.pathname !== "/login/oauth/authorize"
        )
          throw new Error("Invalid GitHub user authorization destination");
        popup!.location.href = url.href;
      } catch (e) {
        popup?.close();
        setOAuthPending(false);
        throw e;
      }
    });
  }
  const selectBot = (id: string) => {
    setBotId(id);
    const existing = view?.grants.find((g) => g.botId === id && g.active);
    setMergeBasesText((existing?.mergeBases ?? []).join("\n"));
    setGrant(
      existing
        ? {
            read: existing.read,
            publish: existing.publish,
            merge: existing.merge,
            mergeBases: existing.mergeBases ?? [],
          }
        : emptyRepoGrant(),
    );
  };
  return (
    <article
      className="secret-editor"
      aria-label={`GitHub authorization for ${repo.repository}`}
    >
      <h3>GitHub App authorization</h3>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {!view && (
        <button
          className="secondary"
          disabled={busy}
          onClick={() => void run(load)}
        >
          Retry broker connection
        </button>
      )}
      {view && (
        <>
          {view.synthetic && (
            <p role="status" className="secret-warning">
              Synthetic GitHub fixture: no real GitHub App or installation is
              created.
            </p>
          )}
          <p>
            Status: <strong>{view.status.replaceAll("_", " ")}</strong>
          </p>
          <p className="muted">
            Use a dedicated GitHub App and select only this repository.
            Credentials remain in Vault; bot actions are brokered. GitHub branch
            protections still apply.
          </p>
          {view.status === "unconfigured" && (
            <>
              <label>
                GitHub App owner
                <select
                  value={accountType}
                  onChange={(e) =>
                    setAccountType(
                      e.target.value as "personal" | "organization",
                    )
                  }
                >
                  <option value="personal">Personal account</option>
                  <option value="organization">Repository organization</option>
                </select>
              </label>
              <button
                type="button"
                className="primary"
                disabled={busy || !!pending}
                onClick={begin}
              >
                Register GitHub App
              </button>
              {pending && (
                <p role="status">
                  Complete app creation in GitHub. Keep this tab open.
                </p>
              )}
              {view.synthetic && pending && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() =>
                    void run(() => complete(pending, "synthetic-manifest-code"))
                  }
                >
                  Complete synthetic registration
                </button>
              )}
              {view.version > 0 && (
                <button
                  className="secondary"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      manifestChannel.current?.close();
                      setPending(undefined);
                      setView(
                        await api(
                          base + "/cancel",
                          "DELETE",
                          undefined,
                          view.version,
                        ),
                      );
                    })
                  }
                >
                  Cancel registration
                </button>
              )}
            </>
          )}
          {view.status === "recovery_required" && (
            <p role="alert">
              App or installation authorization may have taken effect. An
              operator must reconcile the GitHub App and Vault record before
              retrying. No bot access is enabled.
            </p>
          )}
          {view.status === "awaiting_installation" && (
            <>
              {!view.synthetic && (
                <a
                  className="secondary"
                  target="_blank"
                  rel="noreferrer"
                  href={`https://github.com/apps/${encodeURIComponent(view.appSlug!)}/installations/new`}
                >
                  Install GitHub App
                </a>
              )}
              <p>
                Install the app on the intended account and select only{" "}
                {repo.repository}. Enter the installation ID shown in the GitHub
                setup URL if it did not appear automatically.
              </p>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  authorizeUser();
                }}
              >
                <label>
                  GitHub installation ID
                  <input
                    required
                    inputMode="numeric"
                    pattern="[1-9][0-9]*"
                    value={installationId}
                    onChange={(e) => setInstallationId(e.target.value)}
                  />
                </label>
                <button className="primary" disabled={busy}>
                  Verify as GitHub administrator
                </button>
                {oauthPending && (
                  <p role="status">
                    Complete GitHub user authorization. Keep this tab open. Only
                    a repository administrator can authorize access.
                  </p>
                )}
              </form>
            </>
          )}
          {view.status === "authorized" && (
            <>
              <p>
                Verified repository ID {view.repositoryId}; GitHub administrator
                user ID {view.authorizedGithubUserId}; App ID {view.appId};
                installation ID {view.installationId}.
              </p>
              <p>
                Contents {view.permissions?.contents}; pull requests{" "}
                {view.permissions?.pullRequests}. No branch-protection bypass.
              </p>
              <h4>Bot repository permissions</h4>
              <ul>
                {view.grants.map((g) => (
                  <li key={g.botId}>
                    {bots.find((b) => b.id === g.botId)?.name ?? g.botId}:{" "}
                    {g.active
                      ? [
                          g.read && "read",
                          g.publish && "publish",
                          g.merge &&
                            (g.mergeBases.length
                              ? `merge into ${g.mergeBases.join(", ")}`
                              : "merge blocked (no target branches)"),
                        ]
                          .filter(Boolean)
                          .join(", ")
                      : "inactive membership"}{" "}
                    <button
                      className="secondary"
                      onClick={() => selectBot(g.botId)}
                      disabled={busy}
                    >
                      Edit grant
                    </button>
                  </li>
                ))}
              </ul>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const parsed = repoGrantSchema.safeParse({
                    ...grant,
                    mergeBases: grant.merge
                      ? mergeBasesText
                          .split(/\r?\n/)
                          .map((v) => v.trim())
                          .filter(Boolean)
                      : [],
                  });
                  if (!parsed.success) {
                    setError(
                      "Enter at most 20 unique exact branch names (maximum 200 characters each; no wildcards or invalid Git refs).",
                    );
                    return;
                  }
                  void run(async () => {
                    setView(
                      await api(
                        base + "/grants/" + botId,
                        "PUT",
                        parsed.data,
                        view.version,
                      ),
                    );
                    selectBot("");
                  });
                }}
              >
                <label>
                  Bot
                  <select
                    required
                    value={botId}
                    onChange={(e) => selectBot(e.target.value)}
                  >
                    <option value="">Choose enrolled project bot</option>
                    {bots.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                    {botId && !bots.some((b) => b.id === botId) && (
                      <option value={botId}>{botId} (inactive)</option>
                    )}
                  </select>
                </label>
                {(["read", "publish", "merge"] as const).map((key) => (
                  <label key={key}>
                    <input
                      type="checkbox"
                      checked={grant[key]}
                      onChange={(e) => {
                        if (key === "merge" && !e.target.checked)
                          setMergeBasesText("");
                        setGrant((g) => ({
                          ...g,
                          [key]: e.target.checked,
                          ...(key === "merge" && !e.target.checked
                            ? { mergeBases: [] }
                            : {}),
                        }));
                      }}
                    />
                    {key === "read"
                      ? "Read repository"
                      : key === "publish"
                        ? "Publish pull requests"
                        : "Merge pull requests"}
                  </label>
                ))}
                <label>
                  Allowed merge target branches (one exact branch per line)
                  <textarea
                    disabled={!grant.merge || busy}
                    value={mergeBasesText}
                    onChange={(e) => setMergeBasesText(e.target.value)}
                    rows={4}
                    placeholder="Enter target branches explicitly"
                    maxLength={4020}
                  />
                </label>
                <p className="muted">
                  Leave this list empty to block all merges, even when Merge is
                  checked. Do not add production promotion branches unless the
                  bot is explicitly authorized to promote them. GitHub branch
                  protections and owner-controlled rulesets must still enforce
                  your production policy.
                </p>
                <button className="primary" disabled={busy || !botId}>
                  Save repository grant
                </button>
                <p className="muted">
                  Uncheck all three to revoke. Membership removal invalidates
                  grants.
                </p>
              </form>
            </>
          )}
        </>
      )}
    </article>
  );
}

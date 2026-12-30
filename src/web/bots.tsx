import React, { useEffect, useRef, useState } from "react";
import { Bot as BotIcon, LoaderCircle, Plus } from "lucide-react";
import type {
  AvatarImage,
  AvatarPreview,
  IntegrationStatus,
} from "../bots/integrations.js";
import {
  agentBossInput,
  agentBossKey,
  codexHosts,
  type AgentBoss,
  type Bot,
  type BotInput,
} from "../bots/model.js";
import type { Membership, Project, Role } from "../shared/model.js";
import { all, api, ApiError } from "./api.js";
import { UserPicker } from "./groups.js";
import { useDraftState } from "./session-drafts.js";
import { EmptyState } from "./empty-state.js";
import { Dialog } from "./dialog.js";
import { BotMail } from "./bot-mail.js";

const statusLabels = {
  provisioning: "Provisioning IAM role",
  ready: "IAM role ready",
  deleting: "Removing IAM role",
  deleted: "Deleted",
};
type ListedBot = Bot & { avatarVersion?: string };

export function BotsPage({
  admin,
  principal,
  projects,
}: {
  admin: boolean;
  principal: string;
  projects: (Project & { role: Role })[];
}) {
  const [bots, setBots] = useState<ListedBot[]>();
  const [avatars, setAvatars] = useState<Record<string, string>>({});
  const loadedAvatars = useRef(new Map<string, string>());
  const [showDeleted, setShowDeleted] = useState(false);
  const [selected, setSelected] = useDraftState("bots:selected", "");
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const visibleBots = bots?.filter(
    (bot) => showDeleted || bot.status !== "deleted",
  );
  const active = visibleBots?.find((bot) => bot.id === selected);
  function showAvatar(id: string, avatar: AvatarImage) {
    loadedAvatars.current.set(id, avatar.avatarVersion);
    setAvatars((images) => ({ ...images, [id]: avatar.image }));
  }
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const list = await all<ListedBot>("/bots");
        if (cancelled) return;
        setBots(list);
        for (const bot of list) {
          const loaded = loadedAvatars.current.get(bot.id);
          if (!bot.avatarVersion || bot.avatarVersion === loaded) continue;
          void api<AvatarImage>(`/bots/${bot.id}/avatar`)
            .then((avatar) => {
              if (!cancelled && loadedAvatars.current.get(bot.id) === loaded)
                showAvatar(bot.id, avatar);
            })
            .catch(() => {
              // An unavailable image uses the icon until the next list refresh.
            });
        }
        if (list.length)
          timer = setTimeout(
            load,
            list.some((bot) =>
              ["provisioning", "deleting"].includes(bot.status),
            )
              ? 2500
              : 30_000,
          );
      } catch (error) {
        if (!cancelled) setError((error as Error).message);
      }
    }
    void load();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [refresh]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
      setRefresh((value) => value + 1);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Bots">
      <div className="page-heading">
        <h1>Bots</h1>
        {admin && (
          <div className="bot-heading-actions">
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={showDeleted}
                onChange={(event) => setShowDeleted(event.target.checked)}
              />
              Show deleted bots
            </label>
            <button
              className="primary"
              disabled={busy}
              onClick={() => setSelected("new")}
            >
              <Plus size={17} aria-hidden="true" /> New bot
            </button>
          </div>
        )}
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {!bots && !error && <p role="status">Loading bots…</p>}
      {visibleBots?.length === 0 && selected !== "new" && (
        <EmptyState
          icon={BotIcon}
          title="No bots to display"
          description={
            admin
              ? "Create a bot to grant it access to project work."
              : "Bots you can manage will appear here."
          }
        />
      )}
      <div className="bot-layout">
        {!!visibleBots?.length && (
          <nav className="admin-panel bot-navigation" aria-label="Bot list">
            <h2>Workspace bots</h2>
            {visibleBots.map((bot) => (
              <button
                type="button"
                key={bot.id}
                disabled={busy}
                className={selected === bot.id ? "nav-item active" : "nav-item"}
                aria-current={selected === bot.id ? "true" : undefined}
                onClick={() => setSelected(bot.id)}
              >
                <BotAvatar
                  image={bot.avatarVersion ? avatars[bot.id] : undefined}
                  small
                />
                <span className="bot-nav-label">
                  <strong>{bot.name}</strong>
                  <small>{statusLabels[bot.status]}</small>
                </span>
              </button>
            ))}
          </nav>
        )}
        {selected === "new" && admin && (
          <BotForm
            key="new"
            admin={admin}
            principal={principal}
            busy={busy}
            onSave={(input, key) =>
              run(async () => {
                const bot = await api<Bot>(
                  "/bots",
                  "POST",
                  input,
                  undefined,
                  key,
                );
                setSelected(bot.id);
              })
            }
          />
        )}
        {!!visibleBots?.length && !active && selected !== "new" && (
          <EmptyState
            icon={BotIcon}
            title="Choose a bot to view its settings"
          />
        )}
        {active && (
          <div className="admin-panel bot-detail">
            <BotIntegrations
              key={active.id}
              bot={active}
              image={active.avatarVersion ? avatars[active.id] : undefined}
              onAvatar={(avatar) => {
                showAvatar(active.id, avatar);
                setBots((list) =>
                  list?.map((bot) =>
                    bot.id === active.id
                      ? { ...bot, avatarVersion: avatar.avatarVersion }
                      : bot,
                  ),
                );
                setRefresh((value) => value + 1);
              }}
            />
            <p className={`bot-status ${active.status}`} role="status">
              {statusLabels[active.status]}
            </p>
            {active.error && <p role="alert">{active.error}</p>}
            <details className="bot-role">
              <summary>IAM enrollment details</summary>
              <dl>
                <dt>Role ARN</dt>
                <dd>
                  <code>{active.roleArn}</code>
                </dd>
                {active.profileArn && (
                  <>
                    <dt>Roles Anywhere profile ARN</dt>
                    <dd>
                      <code>{active.profileArn}</code>
                    </dd>
                  </>
                )}
              </dl>
            </details>
            {admin && active.status === "ready" && (
              <BotMail
                key={`mail:${active.id}`}
                bot={active.id}
                version={active.version}
              />
            )}
            {active.status === "ready" && (
              <>
                <BotForm
                  key={`${active.id}:${active.version}`}
                  bot={active}
                  principal={principal}
                  admin={admin}
                  busy={busy}
                  onSave={(input) =>
                    run(async () => {
                      const patch = admin
                        ? input
                        : { name: input.name, soul: input.soul };
                      await api(
                        `/bots/${active.id}`,
                        "PATCH",
                        patch,
                        active.version,
                      );
                    })
                  }
                />
                <BotProjects
                  bot={active}
                  projects={
                    admin
                      ? projects.filter(({ role }) => role === "Administrator")
                      : []
                  }
                  run={run}
                  busy={busy}
                  revision={refresh}
                />
              </>
            )}
            {admin && !["ready", "deleted"].includes(active.status) && (
              <button
                className="secondary"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await api(`/bots/${active.id}/reconcile`, "POST");
                  })
                }
              >
                Retry IAM synchronization
              </button>
            )}
            {admin && ["ready", "provisioning"].includes(active.status) && (
              <div className="project-delete">
                <button
                  className="secondary danger"
                  disabled={busy}
                  onClick={() => {
                    if (
                      window.confirm(
                        `Delete ${active.name} and remove its IAM role and Slack app?`,
                      )
                    )
                      void run(async () => {
                        await api(
                          `/bots/${active.id}`,
                          "DELETE",
                          undefined,
                          active.version,
                        );
                      });
                  }}
                >
                  Delete bot
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function BotAvatar({ image, small }: { image?: string; small?: boolean }) {
  const sizeClass = small ? " bot-avatar-small" : "";
  return image ? (
    <img
      className={`bot-avatar${sizeClass}`}
      src={`data:image/png;base64,${image}`}
      alt=""
    />
  ) : (
    <span className={`bot-avatar-placeholder${sizeClass}`}>
      <BotIcon size={small ? 17 : 23} aria-hidden="true" />
    </span>
  );
}

function BotIntegrations({
  bot,
  image,
  onAvatar,
}: {
  bot: Bot;
  image?: string;
  onAvatar: (avatar: AvatarImage) => void;
}) {
  const [status, setStatus] = useState<IntegrationStatus>();
  const [failure, setFailure] = useState("");
  const [showPreview, setShowPreview] = useState(false);
  const inactive = bot.status === "deleting" || bot.status === "deleted";
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const result = await api<IntegrationStatus>(
          `/bots/${bot.id}/integrations`,
        );
        if (cancelled) return;
        setStatus(result);
        setFailure("");
      } catch (error) {
        if (!cancelled) setFailure((error as Error).message);
      } finally {
        if (!cancelled) timer = setTimeout(load, 10_000);
      }
    }
    void load();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [bot.id]);

  return (
    <>
      <div className="bot-heading">
        <BotAvatar image={!inactive ? image : undefined} />
        <h2>{bot.name}</h2>
        {bot.status === "ready" && (
          <button
            type="button"
            className="secondary"
            onClick={() => setShowPreview(true)}
          >
            Regenerate Avatar
          </button>
        )}
      </div>
      {showPreview && (
        <AvatarPreviewDialog
          bot={bot.id}
          close={() => setShowPreview(false)}
          onAvatar={onAvatar}
        />
      )}
      {!inactive && status?.avatar === "pending" && (
        <p className="muted">Generating avatar…</p>
      )}
      {!inactive && status?.avatarError && (
        <p role="alert">{status.avatarError}</p>
      )}
      {status && (
        <p className="muted">
          {status.slack === "ready"
            ? `Slack connected · ${status.slackChannels.length} project channels`
            : status.slack === "removed"
              ? "Slack access removed"
              : (status.slackError ?? "Slack enrollment pending")}
        </p>
      )}
      {failure && <p role="alert">{failure}</p>}
    </>
  );
}

function AvatarPreviewDialog({
  bot,
  close,
  onAvatar,
}: {
  bot: string;
  close: () => void;
  onAvatar: (avatar: AvatarImage) => void;
}) {
  const endpoint = `/bots/${bot}/avatar-drafts`;
  const request = useRef<Promise<{ id: string }>>(undefined);
  const [preview, setPreview] = useState<AvatarPreview>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    request.current ??= api<{ id: string }>(endpoint, "POST");
    async function poll(id: string) {
      const result = await api<AvatarPreview>(`${endpoint}/${id}`);
      if (cancelled) return;
      setPreview(result);
      if (result.status === "queued" || result.status === "generating")
        timer = setTimeout(() => void poll(id).catch(report), 2000);
    }
    function report(error: Error) {
      if (!cancelled) setError(error.message);
    }
    void request.current
      .then(({ id }) => {
        if (!cancelled) return poll(id);
      })
      .catch(report);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [endpoint]);

  async function cancel() {
    if (busy) return;
    setBusy(true);
    try {
      const job = await request.current?.catch(() => undefined);
      if (job) await api(`${endpoint}/${job.id}`, "DELETE");
      close();
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) close();
      else setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function applyAvatar() {
    if (!preview?.image || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await api<{ avatarVersion: string }>(
        `${endpoint}/${preview.id}`,
        "PATCH",
      );
      onAvatar({ ...result, image: preview.image });
      close();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title="Regenerate Avatar"
      className="avatar-dialog"
      close={() => void cancel()}
    >
      {preview?.image ? (
        <img
          className="avatar-preview"
          src={`data:image/png;base64,${preview.image}`}
          alt="New avatar preview"
        />
      ) : !error && preview?.status !== "error" ? (
        <div className="avatar-progress" role="status">
          <LoaderCircle size={30} aria-hidden="true" />
          {preview?.status === "generating"
            ? "Generating avatar…"
            : "Waiting to generate avatar…"}
        </div>
      ) : null}
      {(error || preview?.error) && (
        <p className="error" role="alert">
          {error || preview?.error}
        </p>
      )}
      <div className="avatar-dialog-actions">
        <button
          type="button"
          className="secondary"
          onClick={cancel}
          disabled={busy}
        >
          Cancel
        </button>
        <button
          type="button"
          className="primary"
          onClick={applyAvatar}
          disabled={!preview?.image || busy}
        >
          Use
        </button>
      </div>
    </Dialog>
  );
}

export function ProjectSlackChannels({ project }: { project: string }) {
  const [version, setVersion] = useState<number>();
  const [channels, setChannels] = useState("");
  const [saved, setSaved] = useState("");
  const [generalConversation, setGeneralConversation] = useState(false);
  const [savedGeneralConversation, setSavedGeneralConversation] =
    useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const path = `/projects/${project}/slack-channels`;
  type Settings = {
    channels: string[];
    generalConversation: boolean;
    version: number;
  };
  useEffect(() => {
    let cancelled = false;
    void api<Settings>(path)
      .then((result) => {
        if (cancelled) return;
        setChannels(result.channels.join("\n"));
        setSaved(result.channels.join("\n"));
        setGeneralConversation(result.generalConversation);
        setSavedGeneralConversation(result.generalConversation);
        setVersion(result.version);
        setError("");
      })
      .catch((error: Error) => {
        if (!cancelled) setError(error.message);
      });
    return () => {
      cancelled = true;
    };
  }, [path, revision]);
  return (
    <form
      className="admin-panel bot-form project-slack-channels"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        try {
          const result = await api<Settings>(
            path,
            "PATCH",
            {
              channels: channels
                .trim()
                .split(/[\s,]+/)
                .filter(Boolean),
              generalConversation,
            },
            version,
          );
          setVersion(result.version);
          setChannels(result.channels.join("\n"));
          setSaved(result.channels.join("\n"));
          setGeneralConversation(result.generalConversation);
          setSavedGeneralConversation(result.generalConversation);
        } catch (error) {
          setError((error as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <h2>Slack project channels</h2>
      <label>
        Channel IDs
        <textarea
          rows={3}
          value={channels}
          onChange={(event) => setChannels(event.target.value)}
          placeholder="One Slack channel ID per line"
          disabled={busy || version === undefined}
        />
      </label>
      <label className="checkbox-label">
        <input
          type="checkbox"
          checked={generalConversation}
          onChange={(event) => setGeneralConversation(event.target.checked)}
          disabled={busy || version === undefined}
        />
        Let bots reply to general conversation in these channels
      </label>
      {error && <p role="alert">{error}</p>}
      <div className="form-actions">
        {error && (
          <button
            className="quiet"
            type="button"
            onClick={() => setRevision(revision + 1)}
          >
            Reload Slack channels
          </button>
        )}
        <button
          className="secondary"
          disabled={
            busy ||
            version === undefined ||
            (channels === saved &&
              generalConversation === savedGeneralConversation)
          }
        >
          Save Slack channels
        </button>
      </div>
    </form>
  );
}

function BotForm({
  bot,
  admin,
  principal,
  busy,
  onSave,
}: {
  bot?: Bot;
  admin: boolean;
  principal: string;
  busy: boolean;
  onSave: (input: BotInput, key: string) => Promise<void>;
}) {
  const suffix = bot ? `${bot.id}:${bot.version}` : "new";
  const [name, setName] = useDraftState(`bot:name:${suffix}`, bot?.name ?? "");
  const [soul, setSoul] = useDraftState(`bot:soul:${suffix}`, bot?.soul ?? "");
  const [bosses, setBosses] = useDraftState(
    `bot:bosses:${suffix}`,
    bot?.bosses ?? [principal],
  );
  const [agentBosses, setAgentBosses] = useDraftState<AgentBoss[]>(
    `bot:agent-bosses:${suffix}`,
    bot?.agentBosses ?? [],
  );
  const [agentLabel, setAgentLabel] = useState("");
  const [agentTeam, setAgentTeam] = useState("");
  const [agentApp, setAgentApp] = useState("");
  const [agentUser, setAgentUser] = useState("");
  const [agentKind, setAgentKind] = useState<"user" | "bot">("user");
  const [agentBot, setAgentBot] = useState("");
  const [agentError, setAgentError] = useState("");
  function addAgentBoss() {
    setAgentError("");
    const parsed = agentBossInput.safeParse({
      label: agentLabel,
      teamId: agentTeam.trim(),
      appId: agentApp.trim(),
      userId: agentUser.trim(),
      botId: agentKind === "bot" ? agentBot.trim() : null,
    });
    if (!parsed.success) {
      setAgentError(
        "Enter a label and valid Slack workspace, app, user, and (for bots) bot IDs.",
      );
      return;
    }
    if (
      agentBosses.some(
        (boss) => agentBossKey(boss) === agentBossKey(parsed.data),
      )
    ) {
      setAgentError("This exact agent identity is already allowed.");
      return;
    }
    if (agentBosses.length >= 20) {
      setAgentError("You can add up to 20 agent bosses.");
      return;
    }
    setAgentBosses([...agentBosses, parsed.data]);
    setAgentLabel("");
    setAgentTeam("");
    setAgentApp("");
    setAgentUser("");
    setAgentBot("");
  }
  const [hosts, setHosts] = useDraftState<NonNullable<BotInput["codexHosts"]>>(
    `bot:hosts:${suffix}`,
    bot?.codexHosts ?? [],
  );
  const [labels, setLabels] = useState<Record<string, string>>({
    [principal]: "You",
  });
  const submission = useRef<{ body: string; key: string } | undefined>(
    undefined,
  );
  return (
    <form
      className={bot ? "bot-form" : "admin-panel bot-form"}
      onSubmit={(event) => {
        event.preventDefault();
        const input = { name, soul, bosses, agentBosses, codexHosts: hosts };
        const body = JSON.stringify(input);
        if (submission.current?.body !== body)
          submission.current = { body, key: crypto.randomUUID() };
        void onSave(input, submission.current.key);
      }}
    >
      {!bot && <h2>New bot</h2>}
      <label>
        Name
        <input
          required
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label>
        SOUL.md
        <textarea
          rows={10}
          maxLength={32_000}
          value={soul}
          onChange={(e) => setSoul(e.target.value)}
        />
      </label>
      <fieldset>
        <legend>Human bosses</legend>
        <ul>
          {bosses.map((boss) => (
            <li key={boss}>
              {labels[boss] ?? boss}
              {admin && (
                <button
                  type="button"
                  className="quiet"
                  onClick={() =>
                    setBosses(bosses.filter((value) => value !== boss))
                  }
                >
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
        {admin && (
          <UserPicker
            select={(user) => {
              if (
                !user.enabled ||
                bosses.includes(user.principal) ||
                bosses.length >= 20
              )
                return;
              setBosses([...bosses, user.principal]);
              setLabels((prior) => ({ ...prior, [user.principal]: user.name }));
            }}
          />
        )}
      </fieldset>
      <fieldset>
        <legend>Agent bosses (Slack)</legend>
        <p>
          Allow specific authenticated Slack sender identities to request work.
          This does not grant DNT account access, bot configuration access, or
          new project/channel permissions. Use IDs verified from Slack event
          metadata, not a display name or mention. ChatGPT's connected Slack
          account may send through your user ID and an app ID; choose
          “App-mediated user” only if the Slack event has no bot ID. For a bot
          such as self-Jarvis, use its exact app, user and bot IDs from a
          verified Slack event.
        </p>
        {!agentBosses.length && <p>No agent bosses configured.</p>}
        <ul>
          {agentBosses.map((boss) => (
            <li key={agentBossKey(boss)}>
              {admin ? (
                <label>
                  Agent boss label
                  <input
                    required
                    maxLength={100}
                    value={boss.label}
                    onChange={(e) =>
                      setAgentBosses(
                        agentBosses.map((value) =>
                          agentBossKey(value) === agentBossKey(boss)
                            ? { ...value, label: e.target.value }
                            : value,
                        ),
                      )
                    }
                  />
                </label>
              ) : (
                <strong>{boss.label}</strong>
              )}
              {" — "}
              <code>
                {boss.teamId} / {boss.appId} / {boss.userId} /{" "}
                {boss.botId ?? "app-mediated user"}
              </code>
              {admin && (
                <button
                  type="button"
                  className="quiet"
                  aria-label={`Remove agent boss ${boss.label}`}
                  onClick={() =>
                    setAgentBosses(
                      agentBosses.filter(
                        (value) => agentBossKey(value) !== agentBossKey(boss),
                      ),
                    )
                  }
                >
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
        {admin && (
          <>
            <label>
              Agent label
              <input
                maxLength={100}
                value={agentLabel}
                onChange={(e) => setAgentLabel(e.target.value)}
              />
            </label>
            <label>
              Slack workspace ID
              <input
                maxLength={32}
                placeholder="T…"
                value={agentTeam}
                onChange={(e) => setAgentTeam(e.target.value)}
              />
            </label>
            <label>
              Slack app ID
              <input
                maxLength={32}
                placeholder="A…"
                value={agentApp}
                onChange={(e) => setAgentApp(e.target.value)}
              />
            </label>
            <label>
              Slack sender user ID
              <input
                maxLength={32}
                placeholder="U…"
                value={agentUser}
                onChange={(e) => setAgentUser(e.target.value)}
              />
            </label>
            <label>
              Agent sender type
              <select
                value={agentKind}
                onChange={(e) =>
                  setAgentKind(e.target.value === "bot" ? "bot" : "user")
                }
              >
                <option value="user">App-mediated user (no bot ID)</option>
                <option value="bot">Slack bot (requires bot ID)</option>
              </select>
            </label>
            {agentKind === "bot" && (
              <label>
                Slack bot ID
                <input
                  maxLength={32}
                  placeholder="B…"
                  value={agentBot}
                  onChange={(e) => setAgentBot(e.target.value)}
                />
              </label>
            )}
            {agentError && (
              <p role="alert" className="error">
                {agentError}
              </p>
            )}
            <button
              type="button"
              className="secondary"
              disabled={busy || agentBosses.length >= 20}
              onClick={addAgentBoss}
            >
              Add agent boss
            </button>
          </>
        )}
      </fieldset>
      <fieldset>
        <legend>Codex hosts</legend>
        {codexHosts.map((host) => (
          <div key={host}>
            <label className="checkbox-label">
              <input
                type="checkbox"
                disabled={!admin}
                checked={hosts.includes(host)}
                onChange={(event) =>
                  setHosts(
                    event.target.checked
                      ? [...hosts, host]
                      : hosts.filter((h) => h !== host),
                  )
                }
              />
              {host}
            </label>
          </div>
        ))}
      </fieldset>
      <div className="form-actions">
        <button
          className="primary"
          disabled={busy || !name.trim() || bosses.length === 0}
        >
          {bot ? "Save bot" : "Create bot"}
        </button>
      </div>
    </form>
  );
}

function BotProjects({
  bot,
  projects,
  busy,
  revision,
  run,
}: {
  bot: Bot;
  projects: Project[];
  busy: boolean;
  revision: number;
  run: (action: () => Promise<void>) => Promise<void>;
}) {
  const [grants, setGrants] = useState<Membership[]>([]);
  const [slug, setSlug] = useState("");
  const [role, setRole] = useState("User");
  const [error, setError] = useState("");
  const path = `/bots/${bot.id}/projects`;
  useEffect(() => {
    let cancelled = false;
    void all<Membership>(path)
      .then((result) => {
        if (!cancelled) {
          setGrants(result);
          setError("");
        }
      })
      .catch((error: Error) => {
        if (!cancelled) setError(error.message);
      });
    return () => {
      cancelled = true;
    };
  }, [path, revision]);
  const canManage = (slug: string) =>
    projects.some((project) => project.slug === slug);
  return (
    <section className="bot-projects">
      <h3>Project access</h3>
      {error && <p role="alert">{error}</p>}
      {grants.length === 0 && !error && (
        <p className="muted">No project grants.</p>
      )}
      <ul>
        {grants.map((grant) => (
          <li key={grant.project}>
            <strong>{grant.project}</strong> · {grant.role}
            {canManage(grant.project) && (
              <button
                type="button"
                className="quiet"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await api(
                      `${path}/${grant.project}`,
                      "DELETE",
                      undefined,
                      grant.version,
                    );
                  })
                }
              >
                Revoke {grant.project}
              </button>
            )}
          </li>
        ))}
      </ul>
      {!!projects.length && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const prior = grants.find((grant) => grant.project === slug);
            void run(async () => {
              await api(`${path}/${slug}`, "POST", { role }, prior?.version);
            });
          }}
        >
          <div className="form-row">
            <label>
              Project
              <select
                required
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
              >
                <option value="">Choose a project</option>
                {projects.map((p) => (
                  <option key={p.slug} value={p.slug}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Project role
              <select value={role} onChange={(e) => setRole(e.target.value)}>
                <option>User</option>
                <option>Maintainer</option>
              </select>
            </label>
          </div>
          <button className="secondary" disabled={busy || !slug}>
            Save project grant
          </button>
        </form>
      )}
    </section>
  );
}

import React, { useEffect, useRef, useState } from "react";
import { Bot as BotIcon, Plus } from "lucide-react";
import type { IntegrationStatus } from "../bots/integrations.js";
import { codexHosts, type Bot, type BotInput } from "../bots/model.js";
import type { Membership, Project, Role } from "../shared/model.js";
import { all, api } from "./api.js";
import { UserPicker } from "./groups.js";
import { useDraftState } from "./session-drafts.js";
import { EmptyState } from "./empty-state.js";

const statusLabels = {
  provisioning: "Provisioning IAM role",
  ready: "IAM role ready",
  deleting: "Removing IAM role",
  deleted: "Deleted",
};

export function BotsPage({
  admin,
  principal,
  projects,
}: {
  admin: boolean;
  principal: string;
  projects: (Project & { role: Role })[];
}) {
  const [bots, setBots] = useState<Bot[]>();
  const [showDeleted, setShowDeleted] = useState(false);
  const [selected, setSelected] = useDraftState("bots:selected", "");
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const visibleBots = bots?.filter(
    (bot) => showDeleted || bot.status !== "deleted",
  );
  const active = visibleBots?.find((bot) => bot.id === selected);
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const list = await all<Bot>("/bots");
        if (cancelled) return;
        setBots(list);
        if (
          list.some((bot) => ["provisioning", "deleting"].includes(bot.status))
        )
          timer = setTimeout(load, 2500);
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
                <BotIcon size={17} aria-hidden="true" />
                <span>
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
            <BotIntegrations key={active.id} bot={active} />
            <p className={`bot-status ${active.status}`} role="status">
              {statusLabels[active.status]}
            </p>
            {active.error && <p role="alert">{active.error}</p>}
            <p className="bot-role">
              <code>{active.roleArn}</code>
            </p>
            {active.profileArn && (
              <p className="bot-role">
                <code>{active.profileArn}</code>
              </p>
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

function BotIntegrations({ bot }: { bot: Bot }) {
  const [status, setStatus] = useState<IntegrationStatus>();
  const [image, setImage] = useState<string>();
  const [failure, setFailure] = useState("");
  const inactive = bot.status === "deleting" || bot.status === "deleted";
  useEffect(() => {
    let cancelled = false;
    let loaded = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const result = await api<IntegrationStatus>(
          `/bots/${bot.id}/integrations`,
        );
        if (cancelled) return;
        setStatus(result);
        if (!inactive && result.avatar === "ready" && !loaded) {
          const data = await api<{ image: string }>(`/bots/${bot.id}/avatar`);
          if (cancelled) return;
          setImage(data.image);
          loaded = true;
        }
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
  }, [bot.id, inactive]);

  return (
    <>
      <div className="bot-heading">
        {image && !inactive ? (
          <img
            className="bot-avatar"
            src={`data:image/png;base64,${image}`}
            alt=""
          />
        ) : (
          <span className="bot-avatar-placeholder">
            <BotIcon size={23} aria-hidden="true" />
          </span>
        )}
        <h2>{bot.name}</h2>
      </div>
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
        const input = { name, soul, bosses, codexHosts: hosts };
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
        <legend>Bosses</legend>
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

import React, { useEffect, useRef, useState } from "react";
import { KeyRound, Plus, Trash2, Eye, EyeOff } from "lucide-react";
import { SocialAccount } from "./social-account.js";
import { Dialog } from "./dialog.js";
import { api } from "./api.js";
import {
  allowedSecretOperations,
  noSecretGrant,
  type SecretBot,
  type SecretCatalog,
  type SecretGrant,
  type SecretVaultMetadata,
} from "../shared/secrets.js";

type SecretDetail = SecretCatalog & { vault: SecretVaultMetadata };
const emptyField = () => ({ id: crypto.randomUUID(), key: "", value: "" });

/** No session draft hooks. Secret fields and revealed values live in local
 * component memory only; they are cleared on submit / hide / navigation. */
export function ProjectSecrets({ project }: { project: string }) {
  const base = `/projects/${encodeURIComponent(project)}/secrets`;
  const [rows, setRows] = useState<SecretCatalog[]>([]);
  const [bots, setBots] = useState<SecretBot[]>([]);
  const [synthetic, setSynthetic] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [create, setCreate] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [detail, setDetail] = useState<SecretDetail>();
  const [deleting, setDeleting] = useState<SecretDetail>();
  const requestGeneration = useRef(0);
  async function load() {
    const generation = ++requestGeneration.current;
    const first = await api<{
      items: SecretCatalog[];
      nextCursor?: string;
      synthetic?: boolean;
    }>(base);
    const items = [...first.items];
    let cursor = first.nextCursor;
    while (cursor) {
      const next: { items: SecretCatalog[]; nextCursor?: string } = await api(
        `${base}?cursor=${encodeURIComponent(cursor)}`,
      );
      items.push(...next.items);
      cursor = next.nextCursor;
    }
    const eligible = await api<{ items: SecretBot[] }>(`${base}/bots`);
    if (generation !== requestGeneration.current) return;
    setRows(items);
    setBots(eligible.items);
    setSynthetic(!!first.synthetic);
    setReady(true);
  }
  useEffect(() => {
    void load().catch((e) => {
      setError((e as Error).message);
      setReady(false);
    });
    return () => {
      requestGeneration.current++;
    };
  }, [project]);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await work();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function deleteValue(row: SecretCatalog) {
    setDeleting(await api<SecretDetail>(`${base}/${row.id}`));
  }
  async function confirmDelete(current: SecretDetail, hard: boolean) {
    const path = `${base}/${current.id}`;
    if (hard) {
      await api(path, "DELETE", undefined, current.version);
      setRows((items) => items.filter((item) => item.id !== current.id));
      setDetail((selected) =>
        selected?.id === current.id ? undefined : selected,
      );
      setNotice(`Permanently deleted “${current.name}”.`);
    } else {
      const vault = await api<SecretVaultMetadata>(
        `${path}/value`,
        "DELETE",
        undefined,
        current.vault.version,
      );
      setDetail((selected) =>
        selected?.id === current.id ? { ...selected, vault } : selected,
      );
      setNotice(`Deleted Vault version ${vault.version} of “${current.name}”.`);
    }
  }
  async function select(id: string) {
    // Unmount the old detail before loading a different record, clearing values.
    setDetail(undefined);
    const result = await api<SecretDetail>(`${base}/${id}`);
    setDetail(result);
  }
  return (
    <section
      className="admin-panel project-secrets"
      aria-label="Project secrets"
    >
      <p className="muted">
        Values are held in the project Vault, not DNT. Only grant necessary
        access. Tool-only Use does not expose the credential.
      </p>
      {synthetic && (
        <p role="status" className="secret-warning">
          <strong>Synthetic test Vault:</strong> data is ephemeral. Never enter
          real credentials.
        </p>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {!ready && (
        <button className="secondary" disabled={busy} onClick={() => run(load)}>
          Retry connection
        </button>
      )}
      {ready && (
        <>
          <div className="secret-actions">
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await api(`${base}/provision`, "POST", {});
                  await load();
                })
              }
            >
              Verify project Vault
            </button>
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => {
                setCreate(!create);
                setName("");
                setDescription("");
              }}
            >
              <Plus size={16} /> New secret
            </button>
          </div>
          {create && (
            <form
              className="secret-form"
              autoComplete="off"
              onSubmit={(e) => {
                e.preventDefault();
                void run(async () => {
                  const item = await api<SecretCatalog>(base, "POST", {
                    id: crypto.randomUUID(),
                    name,
                    description,
                  });
                  setCreate(false);
                  setName("");
                  setDescription("");
                  await load();
                  await select(item.id);
                });
              }}
            >
              <h2>Register secret</h2>
              <p className="muted">
                Use non-sensitive names and descriptions. Values are entered
                separately.
              </p>
              <label>
                Secret name
                <input
                  required
                  maxLength={120}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <label>
                Description
                <textarea
                  maxLength={500}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </label>
              <div className="secret-actions">
                <button className="primary" disabled={busy}>
                  Register
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setCreate(false)}
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
          {rows.length ? (
            <ul className="secret-catalog">
              {rows.map((row) => (
                <li key={row.id}>
                  <button
                    className="secondary"
                    type="button"
                    disabled={busy}
                    aria-current={detail?.id === row.id ? "true" : undefined}
                    onClick={() => run(() => select(row.id))}
                  >
                    <KeyRound size={15} /> {row.name}
                  </button>
                  <button
                    className="secondary danger"
                    type="button"
                    disabled={busy}
                    aria-label={`Delete stored value for ${row.name}`}
                    onClick={() => run(() => deleteValue(row))}
                  >
                    <Trash2 size={15} /> Delete value
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p>No secrets registered.</p>
          )}
          {deleting && (
            <DeleteDialog
              current={deleting}
              path={`${base}/${deleting.id}`}
              close={() => setDeleting(undefined)}
              confirm={(hard) => confirmDelete(deleting, hard)}
            />
          )}
          {detail && (
            <SecretEditor
              key={`${detail.id}/${detail.vault.deleted}`}
              base={base}
              detail={detail}
              bots={bots}
              busy={busy}
              run={run}
              onDelete={() => run(() => deleteValue(detail))}
              updated={(next) => {
                setDetail(next);
                setRows((previous) =>
                  previous.map((row) => (row.id === next.id ? next : row)),
                );
              }}
            />
          )}
        </>
      )}
    </section>
  );
}

function DeleteDialog({
  current,
  path,
  close,
  confirm,
}: {
  current: SecretDetail;
  path: string;
  close: () => void;
  confirm: (hard: boolean) => Promise<void>;
}) {
  const canSoftDelete =
    !!current.vault.version &&
    !current.vault.deleted &&
    !current.deletionPending;
  const [mode, setMode] = useState<"soft" | "hard" | undefined>(
    canSoftDelete ? "soft" : undefined,
  );
  const [ready, setReady] = useState<boolean>();
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState("");
  useEffect(() => {
    let active = true;
    void api<{ hardDelete: boolean }>(`${path}/deletion-options`).then(
      (result) => {
        if (active) setReady(result.hardDelete);
      },
      () => {
        if (active) setReady(false);
      },
    );
    return () => {
      active = false;
    };
  }, [path]);
  return (
    <Dialog
      title={`Delete “${current.name}”?`}
      close={() => {
        if (!saving) close();
      }}
    >
      <form
        className="secret-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (saving || failure || !mode || (mode === "hard" && !ready)) return;
          setSaving(true);
          try {
            await confirm(mode === "hard");
            close();
          } catch (error) {
            setFailure((error as Error).message);
            setSaving(false);
          }
        }}
      >
        <fieldset disabled={saving || !!failure}>
          <legend>Deletion method</legend>
          <label>
            <input
              type="radio"
              name="delete-mode"
              checked={mode === "soft"}
              disabled={!canSoftDelete}
              onChange={() => setMode("soft")}
            />{" "}
            Soft delete current version
          </label>
          <p>
            {canSoftDelete
              ? `Remove Vault version ${current.vault.version} from use. Keep the secret, its version history, and bot permissions.`
              : "There is no active version available for soft deletion."}
          </p>
          <label>
            <input
              type="radio"
              name="delete-mode"
              checked={mode === "hard"}
              disabled={!ready}
              onChange={() => setMode("hard")}
            />{" "}
            Hard delete entire secret
          </label>
          <p>
            Permanently erase every Vault version, including soft-deleted
            versions, and remove the catalog entry and all bot permissions. This
            cannot be undone.
          </p>
          {ready === undefined && (
            <p role="status">Checking Vault permissions…</p>
          )}
          {ready === false && (
            <p role="status">
              Permanent deletion is unavailable for this project.
            </p>
          )}
          {current.deletionPending && (
            <p role="status">
              Permanent deletion is pending. Confirm again to finish.
            </p>
          )}
        </fieldset>
        {failure && (
          <p role="alert">
            {failure} Close and reopen this dialog to check the current state.
          </p>
        )}
        <div className="secret-actions">
          <button
            type="button"
            className="secondary"
            disabled={saving}
            onClick={close}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="secondary danger"
            disabled={
              saving || !!failure || !mode || (mode === "hard" && !ready)
            }
          >
            {mode === "hard"
              ? "Permanently delete secret"
              : mode === "soft"
                ? "Delete current version"
                : "Confirm deletion"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function SecretEditor({
  base,
  detail,
  bots,
  busy,
  run,
  updated,
  onDelete,
}: {
  base: string;
  detail: SecretDetail;
  bots: SecretBot[];
  busy: boolean;
  run: (work: () => Promise<void>) => Promise<void>;
  updated: (detail: SecretDetail) => void;
  onDelete: () => void;
}) {
  const path = `${base}/${detail.id}`;
  const [fields, setFields] = useState([emptyField()]);
  const [revealed, setRevealed] = useState<Record<string, string>>();
  const [botId, setBotId] = useState("");
  const [perms, setPerms] = useState<SecretGrant>(noSecretGrant);
  const [name, setName] = useState(detail.name);
  const [description, setDescription] = useState(detail.description);
  const timer = useRef<number | undefined>(undefined);
  const revealGeneration = useRef(0);
  function clearReveal() {
    revealGeneration.current++;
    window.clearTimeout(timer.current);
    setRevealed(undefined);
  }
  useEffect(
    () => () => {
      revealGeneration.current++;
      window.clearTimeout(timer.current);
    },
    [],
  );
  async function refresh() {
    clearReveal();
    const next = await api<SecretDetail>(path);
    updated(next);
  }
  function setBot(id: string) {
    setBotId(id);
    const grant = detail.grants.find((g) => g.botId === id && g.active);
    setPerms(
      grant
        ? {
            read: grant.read,
            write: grant.write,
            use: grant.use,
            modelReadable: grant.modelReadable,
            allowedOperations: grant.allowedOperations,
          }
        : noSecretGrant(),
    );
  }
  return (
    <article className="secret-editor" aria-label={`Secret ${detail.name}`}>
      <h2>{detail.name}</h2>
      <p className="muted">
        Catalog version {detail.version} · Vault{" "}
        {detail.vault.version
          ? `version ${detail.vault.version}${detail.vault.deleted ? " (soft-deleted)" : ""}`
          : "no value stored"}
      </p>
      <div className="secret-actions">
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => run(refresh)}
        >
          Refresh metadata
        </button>
        <button
          type="button"
          className="secondary danger"
          disabled={busy}
          onClick={onDelete}
        >
          <Trash2 size={15} /> Delete stored value
        </button>
      </div>
      <form
        className="secret-form"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            const result = await api<SecretCatalog>(
              path,
              "PATCH",
              { name, description },
              detail.version,
            );
            updated({ ...result, vault: detail.vault });
          });
        }}
      >
        <h3>Catalog metadata</h3>
        <label>
          Name
          <input
            required
            maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          Notes
          <textarea
            maxLength={500}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        <button className="secondary" disabled={busy}>
          Save metadata
        </button>
      </form>
      <form
        className="secret-form"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          clearReveal();
          void run(async () => {
            try {
              const unique = new Set(fields.map((field) => field.key));
              if (unique.size !== fields.length)
                throw new Error("Field names must be unique");
              const metadata = await api<SecretVaultMetadata>(
                `${path}/value`,
                "PUT",
                {
                  fields: Object.fromEntries(
                    fields.map((field) => [field.key, field.value]),
                  ),
                },
                detail.vault.version,
              );
              updated({ ...detail, vault: metadata });
            } finally {
              setFields([emptyField()]);
            }
          });
        }}
      >
        <h3>Store or rotate values</h3>
        <p className="muted">
          This replaces the entire field map as a new Vault version. Supply all
          fields; a stale version is rejected. Values are never saved as browser
          drafts.
        </p>
        {fields.map((field, i) => (
          <div className="secret-field" key={field.id}>
            <label>
              Field {i + 1} name
              <input
                required
                pattern={"[A-Za-z][A-Za-z0-9_.\\-]{0,63}"}
                maxLength={64}
                value={field.key}
                onChange={(e) =>
                  setFields((previous) =>
                    previous.map((row) =>
                      row.id === field.id
                        ? { ...row, key: e.target.value }
                        : row,
                    ),
                  )
                }
              />
            </label>
            <label>
              Field {i + 1} value
              <input
                required
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                maxLength={8192}
                value={field.value}
                onChange={(e) =>
                  setFields((previous) =>
                    previous.map((row) =>
                      row.id === field.id
                        ? { ...row, value: e.target.value }
                        : row,
                    ),
                  )
                }
              />
            </label>
            {fields.length > 1 && (
              <button
                type="button"
                aria-label={`Remove field ${i + 1}`}
                className="icon"
                onClick={() =>
                  setFields((previous) =>
                    previous.filter((row) => row.id !== field.id),
                  )
                }
              >
                <Trash2 size={16} />
              </button>
            )}
          </div>
        ))}
        <div className="secret-actions">
          <button
            type="button"
            disabled={busy || fields.length >= 32}
            className="secondary"
            onClick={() => setFields((previous) => [...previous, emptyField()])}
          >
            Add field
          </button>
          <button className="primary" disabled={busy}>
            Save new Vault version
          </button>
        </div>
      </form>
      <SocialAccount key={path + ":" + detail.vault.version} path={path} busy={busy} run={run} />
      {detail.vault.version > 0 && !detail.vault.deleted && (
        <div className="secret-form">
          <h3>Explicit access</h3>
          <div className="secret-actions">
            {revealed ? (
              <button type="button" className="secondary" onClick={clearReveal}>
                <EyeOff size={16} /> Hide values
              </button>
            ) : (
              <button
                className="secondary"
                type="button"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    if (
                      !window.confirm(
                        "Reveal credential values on this screen for 30 seconds?",
                      )
                    )
                      return;
                    const generation = ++revealGeneration.current;
                    const result = await api<{
                      version: number;
                      fields: Record<string, string>;
                    }>(`${path}/value/reveal`, "POST", {});
                    if (generation !== revealGeneration.current) return;
                    setRevealed(result.fields);
                    window.clearTimeout(timer.current);
                    timer.current = window.setTimeout(clearReveal, 30_000);
                  })
                }
              >
                <Eye size={16} /> Reveal values
              </button>
            )}
          </div>
          {revealed && (
            <dl
              className="secret-reveal"
              aria-label="Revealed credential values"
            >
              {Object.entries(revealed).map(([key, value]) => (
                <React.Fragment key={key}>
                  <dt>{key}</dt>
                  <dd>
                    <code>{value}</code>
                  </dd>
                </React.Fragment>
              ))}
            </dl>
          )}
        </div>
      )}
      <form
        className="secret-form"
        onSubmit={(e) => {
          e.preventDefault();
          clearReveal();
          void run(async () => {
            const next = await api<SecretCatalog>(
              `${path}/grants/${encodeURIComponent(botId)}`,
              "PUT",
              perms,
              detail.version,
            );
            updated({ ...next, vault: detail.vault });
            setBotId("");
            setPerms(noSecretGrant());
          });
        }}
      >
        <h3>Bot permissions and OAuth agents</h3>
        <p className="muted">
          Default deny. Verify the OAuth fingerprint against the enrolling device. Labels are self-reported. Raw access allows arbitrary processes to read the entire secret. Raw/model
          access is separately explicit; Use only permits the selected typed
          actions. Turn every permission off to revoke.
        </p>
        {detail.grants.length > 0 && (
          <ul>
            {detail.grants.map((g) => (
              <li key={g.botId}>
                {bots.find((bot) => bot.id === g.botId)?.name ?? g.botId} —{" "}
                {g.active
                  ? [
                      g.read &&
                        (g.modelReadable
                          ? "Read (raw)"
                          : "Read (raw disabled)"),
                      g.write && "Write",
                      g.use && "Use",
                    ]
                      .filter(Boolean)
                      .join(", ")
                  : "Inactive membership; no access"}
                <button
                  className="secondary"
                  type="button"
                  disabled={busy}
                  onClick={() => setBot(g.botId)}
                >
                  Edit grant
                </button>
              </li>
            ))}
          </ul>
        )}
        <label>
          Bot or OAuth login
          <select
            required
            value={botId}
            onChange={(e) => setBot(e.target.value)}
          >
            <option value="">Select project bot or OAuth login</option>
            {bots.map((bot) => (
              <option key={bot.id} value={bot.id}>
                {bot.name}
              </option>
            ))}
            {botId && !bots.some((bot) => bot.id === botId) && (
              <option value={botId}>{botId} (inactive)</option>
            )}
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={perms.read}
            onChange={(e) =>
              setPerms((previous) => ({
                ...previous,
                read: e.target.checked,
                modelReadable: e.target.checked && previous.modelReadable,
              }))
            }
          />{" "}
          Read
        </label>
        <label>
          <input
            type="checkbox"
            disabled={!perms.read}
            checked={perms.modelReadable}
            onChange={(e) => {
              if (
                e.target.checked &&
                !window.confirm(
                  "Allow this bot to receive the actual credential in its model context?",
                )
              )
                return;
              setPerms((previous) => ({
                ...previous,
                modelReadable: e.target.checked,
              }));
            }}
          />{" "}
          Allow raw/model-visible credential
        </label>
        <label>
          <input
            type="checkbox"
            checked={perms.write}
            onChange={(e) =>
              setPerms((previous) => ({ ...previous, write: e.target.checked }))
            }
          />{" "}
          Write (does not imply read)
        </label>
        <label>
          <input
            type="checkbox"
            checked={perms.use}
            onChange={(e) =>
              setPerms((previous) => ({
                ...previous,
                use: e.target.checked,
                allowedOperations: e.target.checked
                  ? previous.allowedOperations
                  : [],
              }))
            }
          />{" "}
          Tool-only Use
        </label>
        <fieldset disabled={!perms.use || busy}>
          <legend>Allowed operations</legend>
          <p className="muted">
            Instagram publishing includes starting an authorized publication and
            resuming its pending publication ID. A bot must keep the same ID,
            wait at least one minute between polls, and stop on an uncertain
            result instead of creating a duplicate post. The broker only accepts
            an enrolled account and approved media origin.
          </p>
          {allowedSecretOperations.map((operation) => (
            <label key={operation}>
              <input
                type="checkbox"
                checked={perms.allowedOperations.includes(operation)}
                onChange={(e) =>
                  setPerms((previous) => ({
                    ...previous,
                    allowedOperations: e.target.checked
                      ? [...previous.allowedOperations, operation]
                      : previous.allowedOperations.filter(
                          (op) => op !== operation,
                        ),
                  }))
                }
              />{" "}
              {operation}
            </label>
          ))}
        </fieldset>
        <button className="primary" disabled={busy || !botId}>
          Save bot grant
        </button>
      </form>
    </article>
  );
}

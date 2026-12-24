import { RepoAuthorizationPanel } from "./repo-authorization.js";
import React, { useEffect, useRef, useState } from "react";
import { ArrowUpRight, GitBranch, GitFork, Plus } from "lucide-react";
import type { ProjectRepo } from "../shared/repos.js";
import { all, api } from "./api.js";
import { EmptyState } from "./empty-state.js";

export function ProjectRepos({
  project,
  canManage,
  canAuthorize = false,
}: {
  project: string;
  canManage: boolean;
  canAuthorize?: boolean;
}) {
  const path = `/projects/${project}/repos`;
  const [repos, setRepos] = useState<ProjectRepo[]>();
  const [authorizedRepo, setAuthorizedRepo] = useState<string>();
  const [editing, setEditing] = useState<ProjectRepo | "new">();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let cancelled = false;
    void all<ProjectRepo>(path).then(
      (rows) => {
        if (!cancelled) setRepos(rows);
      },
      (error: Error) => {
        if (!cancelled) setError(error.message);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [path, refresh]);

  async function save(draft: RepoDraft, key: string) {
    const current = editing === "new" ? undefined : editing;
    setBusy(true);
    setError("");
    try {
      const repo = await api<ProjectRepo>(
        current ? `${path}/${current.id}` : path,
        current ? "PATCH" : "POST",
        draft,
        current?.version,
        key,
      );
      setRepos((rows) => [
        ...(rows ?? []).filter((item) => item.id !== repo.id),
        repo,
      ]);
      setEditing(undefined);
      setRefresh((value) => value + 1);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(repo: ProjectRepo) {
    if (
      !window.confirm(`Remove ${repo.repository} from this project's registry?`)
    )
      return;
    setBusy(true);
    setError("");
    try {
      await api(`${path}/${repo.id}`, "DELETE", undefined, repo.version);
      setRepos((rows) => rows?.filter((item) => item.id !== repo.id));
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className="admin-panel repository-registry"
      aria-label="Project repositories"
    >
      <div className="admin-panel-heading">
        <h2>Registered repositories</h2>
        {canManage && !editing && (
          <button
            className="secondary"
            onClick={() => {
              setEditing("new");
              setError("");
            }}
            disabled={busy}
          >
            <Plus size={16} /> Add repository
          </button>
        )}
      </div>
      {canManage && editing && (
        <RepoForm
          key={editing === "new" ? "new" : editing.id}
          repo={editing === "new" ? undefined : editing}
          busy={busy}
          save={save}
          cancel={() => {
            setEditing(undefined);
            setError("");
            setRefresh((value) => value + 1);
          }}
        />
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!repos && !error && <p role="status">Loading repositories…</p>}
      {repos?.length === 0 && !editing && (
        <EmptyState
          icon={GitFork}
          title="No repositories registered"
          heading="h3"
          description={
            canManage
              ? "Add a repository to record its link and default branch."
              : "Registered repositories will appear here."
          }
          inset
        />
      )}
      {!!repos?.length && (
        <ul className="repository-list" aria-label="Registered repositories">
          {[...repos]
            .sort((a, b) => a.repository.localeCompare(b.repository))
            .map((repo) => (
              <li key={repo.id}>
                <div className="repository-entry">
                  <span className="repository-icon">
                    <GitFork size={17} aria-hidden="true" />
                  </span>
                  <div className="repository-label">
                    <a
                      className="repository-link"
                      href={repo.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {repo.repository}{" "}
                      <ArrowUpRight size={15} aria-hidden="true" />
                    </a>
                    <span className="repository-branch">
                      <GitBranch size={14} aria-hidden="true" />
                      <span className="sr-only">Default branch </span>
                      <code>{repo.defaultBranch}</code>
                    </span>
                  </div>
                </div>
                {canAuthorize && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy || !!editing}
                    onClick={() =>
                      setAuthorizedRepo(
                        authorizedRepo === repo.id ? undefined : repo.id,
                      )
                    }
                    aria-label={`GitHub authorization ${repo.repository}`}
                  >
                    GitHub authorization
                  </button>
                )}
                {canManage && (
                  <div className="repository-actions">
                    <button
                      className="secondary"
                      disabled={busy || !!editing}
                      aria-label={`Edit ${repo.repository}`}
                      onClick={() => {
                        setEditing(repo);
                        setError("");
                      }}
                    >
                      Edit
                    </button>
                    <button
                      className="secondary danger"
                      disabled={busy || !!editing}
                      aria-label={`Remove ${repo.repository}`}
                      onClick={() => void remove(repo)}
                    >
                      Remove
                    </button>
                  </div>
                )}
                {canAuthorize && authorizedRepo === repo.id && (
                  <RepoAuthorizationPanel
                    project={project}
                    repo={repo}
                    onChanged={() => setRefresh((v) => v + 1)}
                  />
                )}
              </li>
            ))}
        </ul>
      )}
    </section>
  );
}

type RepoDraft = {
  repository: string;
  defaultBranch: string;
  githubRepositoryId: number | null;
};

function RepoForm({
  repo,
  busy,
  save,
  cancel,
}: {
  repo?: ProjectRepo;
  busy: boolean;
  save: (draft: RepoDraft, key: string) => Promise<void>;
  cancel: () => void;
}) {
  const [repository, setRepository] = useState(repo?.repository ?? "");
  const [branch, setBranch] = useState(repo?.defaultBranch ?? "main");
  const [githubId, setGithubId] = useState(
    repo?.githubRepositoryId?.toString() ?? "",
  );
  const submission = useRef<{ body: string; key: string } | undefined>(
    undefined,
  );
  return (
    <form
      className="repository-form"
      onSubmit={(event) => {
        event.preventDefault();
        const draft = {
          repository,
          defaultBranch: branch,
          githubRepositoryId: githubId.trim() ? Number(githubId.trim()) : null,
        };
        const body = JSON.stringify(draft);
        if (submission.current?.body !== body)
          submission.current = { body, key: crypto.randomUUID() };
        void save(draft, submission.current.key);
      }}
    >
      <h2>{repo ? "Edit repository" : "Add a repository"}</h2>
      <div className="form-row">
        <label>
          GitHub repository
          <input
            value={repository}
            onChange={(e) => setRepository(e.target.value)}
            required
            maxLength={190}
            placeholder="owner/name or GitHub URL"
          />
        </label>
        <label>
          Default branch
          <input
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
            required
            maxLength={255}
          />
        </label>
      </div>
      <label>
        GitHub repository ID (optional)
        <input
          value={githubId}
          onChange={(e) => setGithubId(e.target.value)}
          pattern="[1-9][0-9]*"
          inputMode="numeric"
          maxLength={16}
        />
      </label>
      <div className="form-actions">
        <button
          className="secondary"
          type="button"
          disabled={busy}
          onClick={cancel}
        >
          Cancel
        </button>
        <button className="primary" disabled={busy}>
          {repo ? "Save repository" : "Register repository"}
        </button>
      </div>
    </form>
  );
}

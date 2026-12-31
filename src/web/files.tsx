import React, { useEffect, useState } from "react";
import { all, api } from "./api.js";
import { roles, rank, type Role } from "../shared/model.js";
import {
  fileLink,
  type FileUpload,
  type ProjectFile,
  type FileDownload,
  type FileVersion,
} from "../shared/files.js";
import { parseDirectLink } from "../shared/links.js";

const formatBytes = (n: number) =>
  n < 1024
    ? `${n} B`
    : n < 1024 ** 2
      ? `${(n / 1024).toFixed(1)} KB`
      : `${(n / 1024 ** 2).toFixed(1)} MB`;
export function ProjectFilesPage({
  project,
  role,
  direct,
}: {
  project: string;
  role: Role;
  direct?: string;
}) {
  const base = `/projects/${project}/files`;
  const [files, setFiles] = useState<ProjectFile[]>([]);
  const [trash, setTrash] = useState<ProjectFile[]>([]);
  const [purging, setPurging] = useState<ProjectFile>();
  const [tier, setTier] = useState<Role>("User");
  const [path, setPath] = useState("");
  const [selected, setSelected] = useState<File>();
  const [replace, setReplace] = useState<ProjectFile>();
  // Start disabled until initial listing has settled; avoid losing selections during mount.
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [versions, setVersions] = useState<FileVersion[]>([]);
  const [history, setHistory] = useState<ProjectFile>();
  const [editing, setEditing] = useState<ProjectFile>();
  const [rename, setRename] = useState("");
  const [deleting, setDeleting] = useState<ProjectFile>();
  const [pinned, setPinned] = useState<FileVersion>();
  const [max, setMax] = useState(512 * 1024 ** 2);
  const refresh = async () => {
    const first = await api<{
      items: ProjectFile[];
      nextCursor?: string;
      maxFileSize: number;
    }>(base);
    setMax(first.maxFileSize);
    const items = [...first.items];
    let cursor = first.nextCursor;
    while (cursor) {
      const next = await api<{ items: ProjectFile[]; nextCursor?: string }>(
        base + `?cursor=${encodeURIComponent(cursor)}`,
      );
      items.push(...next.items);
      cursor = next.nextCursor;
    }
    setFiles(items);
    setTrash(await all<ProjectFile>(base + "/trash"));
  };
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void run(refresh);
  }, [project]);
  useEffect(() => {
    setPinned(undefined);
    const link = direct && parseDirectLink(direct);
    if (link && link.kind === "file")
      void run(async () =>
        setPinned(
          await api<FileVersion>(
            `${base}/${link.fileId}/versions/${link.versionId}`,
          ),
        ),
      );
  }, [project, direct]);
  const upload = async () => {
    if (!selected) return;
    if (selected.size > max || selected.size === 0)
      throw new Error("Choose a nonempty file within the size limit");
    const sha256 = Array.from(
      new Uint8Array(
        await crypto.subtle.digest("SHA-256", await selected.arrayBuffer()),
      ),
      (b) => b.toString(16).padStart(2, "0"),
    ).join("");
    const transfer = await api<FileUpload>(base + "/uploads", "POST", {
      tier,
      path,
      size: selected.size,
      sha256,
      contentType: selected.type || "application/octet-stream",
      ...(replace ? { fileId: replace.fileId } : {}),
    });
    const result = await fetch(transfer.uploadUrl, {
      method: "PUT",
      headers: transfer.headers,
      body: selected,
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    if (!result.ok)
      throw new Error(`Upload failed (${result.status}); try again`);
    await api(
      `${base}/${transfer.fileId}/versions/${transfer.versionId}/complete`,
      "POST",
    );
    setSelected(undefined);
    setReplace(undefined);
    setPath("");
    setNotice("File uploaded and verified");
    await refresh();
  };
  const download = async (fileId: string, versionId: string) => {
    const result = await api<FileDownload>(
      `${base}/${fileId}/versions/${versionId}/download`,
      "POST",
    );
    const a = document.createElement("a");
    a.href = result.downloadUrl;
    a.rel = "noreferrer noopener";
    a.download = result.filename;
    a.click();
  };
  const copy = async (fileId: string, versionId: string) => {
    await navigator.clipboard.writeText(
      location.origin + fileLink(project, fileId, versionId),
    );
    setNotice("File link copied");
  };
  return (
    <div className="admin-stack">
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {pinned && (
        <section className="admin-panel">
          <h2>Linked file version</h2>
          <p>
            {pinned.filename} · {formatBytes(pinned.size)}
          </p>
          <button
            disabled={busy}
            onClick={() => run(() => download(pinned.fileId, pinned.versionId))}
          >
            Download linked version
          </button>
        </section>
      )}
      <section className="admin-panel">
        <h2>{replace ? "Upload new version" : "Upload file"}</h2>
        <p>
          Project files are private; higher roles can access lower tiers.
          Maximum file size: {formatBytes(max)}.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(upload);
          }}
        >
          <label>
            File tier
            <select
              value={tier}
              disabled={busy || !!replace}
              onChange={(e) => setTier(e.target.value as Role)}
            >
              {roles
                .filter((t) => rank(t) <= rank(role))
                .map((t) => (
                  <option key={t}>{t}</option>
                ))}
            </select>
          </label>
          <label>
            Relative file path
            <input
              required
              value={path}
              disabled={busy || !!replace}
              placeholder="reels/video.mp4"
              onChange={(e) => setPath(e.target.value)}
            />
          </label>
          <label>
            Choose file
            <input
              type="file"
              required
              disabled={busy}
              onChange={(e) => {
                const f = e.target.files?.[0];
                setSelected(f);
                if (f && !replace && !path) setPath(f.name);
              }}
            />
          </label>
          <button className="primary" disabled={busy || !selected || !path}>
            Upload
          </button>
          {replace && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setReplace(undefined);
                setPath("");
                setSelected(undefined);
              }}
            >
              Cancel replacement
            </button>
          )}
        </form>
      </section>
      {roles
        .filter((t) => rank(t) <= rank(role))
        .map((t) => (
          <section key={t} className="admin-panel">
            <h2>{t} files</h2>
            {files.filter((f) => f.tier === t).length === 0 ? (
              <p>No files.</p>
            ) : (
              files
                .filter((f) => f.tier === t)
                .sort((a, b) => a.path.localeCompare(b.path))
                .map((f) => (
                  <div key={f.fileId} className="registered-repo-row">
                    <p>
                      <a
                        href={fileLink(project, f.fileId, f.latestVersionId!)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {f.path}
                      </a>{" "}
                      · {formatBytes(f.size ?? 0)}
                    </p>
                    <div className="file-actions">
                      <button
                        disabled={busy}
                        onClick={() =>
                          run(() => download(f.fileId, f.latestVersionId!))
                        }
                      >
                        Download
                      </button>
                      <button
                        disabled={busy}
                        onClick={() =>
                          run(() => copy(f.fileId, f.latestVersionId!))
                        }
                      >
                        Copy link
                      </button>
                      <button
                        disabled={busy}
                        onClick={() =>
                          run(async () => {
                            setHistory(f);
                            setVersions(
                              await all<FileVersion>(
                                `${base}/${f.fileId}/versions`,
                              ),
                            );
                          })
                        }
                      >
                        Versions
                      </button>
                      <button
                        disabled={busy}
                        onClick={() => {
                          setTier(f.tier);
                          setPath(f.path);
                          setReplace(f);
                          setSelected(undefined);
                        }}
                      >
                        Replace
                      </button>
                      <button
                        disabled={busy}
                        onClick={() => {
                          setEditing(f);
                          setRename(f.path);
                        }}
                      >
                        Rename
                      </button>
                      <button disabled={busy} onClick={() => setDeleting(f)}>
                        Delete
                      </button>
                    </div>
                    {editing?.fileId === f.fileId && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void run(async () => {
                            await api(
                              `${base}/${f.fileId}`,
                              "PATCH",
                              { path: rename },
                              f.version,
                            );
                            setEditing(undefined);
                            await refresh();
                          });
                        }}
                      >
                        <label>
                          New file path
                          <input
                            value={rename}
                            onChange={(e) => setRename(e.target.value)}
                          />
                        </label>
                        <button disabled={busy}>Save rename</button>
                        <button
                          type="button"
                          onClick={() => setEditing(undefined)}
                        >
                          Cancel
                        </button>
                      </form>
                    )}
                    {deleting?.fileId === f.fileId && (
                      <div role="group" aria-label="Confirm file deletion">
                        <p>
                          Delete {f.path}? All links to its versions will stop
                          working. You can restore the file or permanently
                          delete it from Trash.
                        </p>
                        <button
                          disabled={busy}
                          onClick={() =>
                            run(async () => {
                              await api(
                                `${base}/${f.fileId}`,
                                "DELETE",
                                undefined,
                                f.version,
                              );
                              setDeleting(undefined);
                              await refresh();
                            })
                          }
                        >
                          Confirm delete
                        </button>
                        <button onClick={() => setDeleting(undefined)}>
                          Cancel
                        </button>
                      </div>
                    )}
                    {history?.fileId === f.fileId && (
                      <ul>
                        {versions.map((v) => (
                          <li key={v.versionId}>
                            {v.filename} ·{" "}
                            {new Date(v.createdAt).toLocaleString()}{" "}
                            <button
                              disabled={busy}
                              onClick={() =>
                                run(() => download(v.fileId, v.versionId))
                              }
                            >
                              Download version
                            </button>{" "}
                            <button
                              disabled={busy}
                              onClick={() =>
                                run(() => copy(v.fileId, v.versionId))
                              }
                            >
                              Copy version link
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))
            )}
          </section>
        ))}
      <section className="admin-panel">
        <h2>Trash</h2>
        <p>
          Deleted files remain private and count toward the project quota until
          permanently deleted.
        </p>
        {trash.length === 0 ? (
          <p>No deleted files.</p>
        ) : (
          trash.map((f) => (
            <div key={f.fileId}>
              <p>
                {f.path} · {f.tier}
              </p>
              {!f.purging && (
                <button
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      await api(
                        base + "/" + f.fileId + "/restore",
                        "POST",
                        undefined,
                        f.version,
                      );
                      await refresh();
                    })
                  }
                >
                  Restore
                </button>
              )}
              <button disabled={busy} onClick={() => setPurging(f)}>
                {f.purging
                  ? "Continue permanent deletion"
                  : "Permanently delete"}
              </button>
              {purging?.fileId === f.fileId && (
                <div role="group" aria-label="Confirm permanent deletion">
                  <p>
                    This permanently removes every stored version and cannot be
                    undone.
                  </p>
                  <button
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        let version = f.version;
                        for (let attempt = 0; attempt < 100; attempt++) {
                          const result = await api<{
                            purged: boolean;
                            version?: number;
                          }>(
                            base + "/" + f.fileId + "/purge",
                            "POST",
                            undefined,
                            version,
                          );
                          if (result.purged) {
                            setPurging(undefined);
                            await refresh();
                            return;
                          }
                          version = result.version!;
                        }
                        await refresh();
                        setPurging(undefined);
                        setNotice(
                          "Permanent deletion in progress; continue in Trash.",
                        );
                      })
                    }
                  >
                    Confirm permanent deletion
                  </button>
                  <button disabled={busy} onClick={() => setPurging(undefined)}>
                    Cancel
                  </button>
                </div>
              )}
            </div>
          ))
        )}
      </section>
    </div>
  );
}

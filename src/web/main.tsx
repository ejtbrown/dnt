import { ProjectFilesPage } from "./files.js";
import {relayGitHubCallback} from "./repo-authorization.js";
import { ProjectSecrets } from "./secrets.js";
import { ProjectRepos } from "./repos.js";
import { BotsPage, ProjectSlackChannels } from "./bots.js";
import {
  DocumentVersions,
  currentDocumentTree,
  archiveParent,
  type DocumentView,
} from "./document-versions.js";
import { useDraftState, hasRestoredDrafts } from "./session-drafts.js";
import { DependencyView } from "./dependency-view.js";
import {
  LabelEditor,
  projectLabels,
  withPendingLabel,
} from "./item-labels.js";
import { PlanningHierarchy } from "./planning.js";
import { BoardHierarchy } from "./board-hierarchy.js";
import { TicketLink } from "./ticket-link.js";
import { EmptyState } from "./empty-state.js";
import { Dialog } from "./dialog.js";
import { ProjectPicker, type ProjectSignals } from "./project-picker.js";
import { AssigneePicker } from "./assignee-picker.js";
import { botIdentity } from "./bot-identity.js";
import { ProjectGroups, UserPicker } from "./groups.js";
import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import {
  BookOpen,
  Copy,
  LayoutGrid,
  ListTree,
  Users,
  Plus,
  ChevronDown,
  ChevronRight,
  ArrowUpRight,
  Search,
  X,
  Check,
  LogOut,
  LogIn,
  Globe,
  FolderOpen,
  FileText,
  History,
  Circle,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleX,
  ClipboardCheck,
  Pencil,
  Menu,
  UserRound,
  AlertCircle,
  Code2,
  GitBranch,
  KeyRound,
  ArrowLeft,
  Link as LinkIcon,
  Trash2,
} from "lucide-react";
import { Content, MarkdownField } from "./markdown.js";
import { DocumentHistory } from "./document-history.js";
import { WorkItemComments } from "./comments.js";
import { ItemHistory } from "./item-history.js";
import {
  states,
  attributionLabel,
  type Attribution,
  type AuditEvent,
  roles,
  kinds,
  rank,
  type Project,
  type Membership,
  type WorkItem,
  type Document,
  type Role,
  type State,
  type Kind,
  type Me,
  type PublicDocument,
} from "../shared/model.js";
import { itemLink, documentLink, parseDirectLink } from "../shared/links.js";
import {
  api,
  ApiError,
  all,
  initialize,
  login,
  logout,
  renewSession,
} from "./api.js";
import "./style.css";

type Tab =
  | "Board"
  | "Planning"
  | "Documentation"
  | "Repos"
  | "Files"
  | "Members"
  | "Activity"
  | "Secrets";
const stateClass = (state: string) => state.toLowerCase().replaceAll(" ", "-");
const shortDate = (date: string) =>
  new Date(date).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
const stateIcons = {
  Concept: CircleDashed,
  Implement: CircleDot,
  "Needs Attention": AlertCircle,
  Review: ClipboardCheck,
  Done: CircleCheck,
  Cancelled: CircleX,
} satisfies Record<State, typeof Circle>;
function Byline({
  attribution,
  principal,
}: {
  attribution: Attribution;
  principal: string;
}) {
  const bot = botIdentity(
    principal,
    attribution.displayName ?? attribution.userName,
  );
  return (
    <span className="attribution" title={bot ? undefined : principal}>
      <bdi>{attributionLabel(attribution)}</bdi>
      <span className="muted"> · {attribution.source ?? "unknown source"}</span>
    </span>
  );
}

function ProjectSessionLock({ sessionLock }: { sessionLock: string | null }) {
  const [feedback, setFeedback] = useState("");
  async function copy() {
    if (!sessionLock) return;
    try {
      await navigator.clipboard.writeText(sessionLock);
      setFeedback("Copied");
    } catch {
      setFeedback("Copy failed. Select the UUID to copy it manually.");
    }
  }
  return (
    <section className="session-lock" aria-label="Session Lock">
      <div className="session-lock-label">Session Lock</div>
      <div className="session-lock-value">
        {sessionLock ? (
          <>
            <code>{sessionLock}</code>
            <button
              type="button"
              aria-label="Copy session UUID"
              title="Copy session UUID"
              onClick={copy}
            >
              <Copy size={15} />
            </button>
          </>
        ) : (
          "Unlocked"
        )}
      </div>
      <span aria-live="polite" aria-atomic="true">
        {feedback}
      </span>
    </section>
  );
}

function DocumentCopyActions({
  href,
  markdown,
  title,
}: {
  href: string;
  markdown?: string;
  title?: string;
}) {
  const [status, setStatus] = useState("");
  const request = useRef(0);

  async function copy(text: string, success: string, failure: string) {
    const attempt = ++request.current;
    setStatus("");
    let message = success;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      message = failure;
    }
    if (attempt === request.current) setStatus(message);
  }

  return (
    <>
      <button
        className="secondary"
        type="button"
        onClick={() =>
          copy(
            new URL(href, window.location.origin).href,
            "Page link copied.",
            "Could not copy the page link.",
          )
        }
      >
        Copy page link
      </button>
      {typeof markdown === "string" && (
        <button
          className="secondary"
          type="button"
          onClick={() =>
            copy(markdown, "Markdown copied.", "Could not copy Markdown.")
          }
        >
          Copy Markdown
        </button>
      )}
      {typeof title === "string" && (
        <button
          className="secondary"
          type="button"
          onClick={() =>
            copy(title, "Title copied.", "Could not copy the title.")
          }
        >
          Copy title
        </button>
      )}
      <span role="status">{status}</span>
    </>
  );
}

function Brand({
  onHome,
}: {
  onHome?: React.MouseEventHandler<HTMLAnchorElement>;
}) {
  return (
    <a href="/" className="brand" aria-label="dnt home" onClick={onHome}>
      <span className="brand-tile">
        <img src="/brand/dnt-logo.png" alt="" width={601} height={411} />
      </span>
      <span className="brand-name">Docs ’n Tasks</span>
    </a>
  );
}
function VisitorPage({
  onHome,
  onClick,
  action,
  centered,
  children,
}: {
  onHome?: React.MouseEventHandler<HTMLAnchorElement>;
  onClick?: React.MouseEventHandler<HTMLDivElement>;
  action?: React.ReactNode;
  centered?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="visitor-page" onClick={onClick}>
      <header className="visitor-header">
        <div className="visitor-header-content">
          <Brand onHome={onHome} />
          {action}
        </div>
      </header>
      <main
        className={centered ? "visitor-main visitor-centered" : "visitor-main"}
      >
        {children}
      </main>
    </div>
  );
}
function App({
  boot,
}: {
  boot: {
    config?: { local?: boolean };
    authenticated: boolean;
    error?: string;
  };
}) {
  const resuming = useRef(hasRestoredDrafts());
  const restoreLink = useRef(resuming.current);
  const restoreProject = useRef(resuming.current);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [renewing, setRenewing] = useState(false);
  useEffect(() => {
    const expired = () => setSessionExpired(true);
    window.addEventListener("dnt-session-expired", expired);
    return () => {
      window.removeEventListener("dnt-session-expired", expired);
    };
  }, []);
  const [ready, setReady] = useState(false);
  const [authed, setAuthed] = useState(false);
  const [local, setLocal] = useState(false);
  const [path, setPath] = useState(location.pathname);
  const [linkLoading, setLinkLoading] = useState(
    !!parseDirectLink(location.pathname),
  );
  const [publicDoc, setPublicDoc] = useState<PublicDocument>();
  const [linkUnavailable, setLinkUnavailable] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [navigationOpen, setNavigationOpen] = useState(false);
  const navigationToggle = useRef<HTMLButtonElement>(null);
  const [me, setMe] = useState<Me>();
  const [projects, setProjects] = useState<(Project & { role: Role })[]>([]);
  const [slug, setSlug] = useDraftState("app:slug", "");
  const [showDependencies, setShowDependencies] = useDraftState(
    "app:showDependencies",
    false,
  );
  const [projectSignals, setProjectSignals] = useState<
    Record<string, ProjectSignals | undefined>
  >({});
  const [tab, setTab] = useDraftState<Tab>("app:tab", "Board");
  const [showBots, setShowBots] = useDraftState("app:showBots", false);
  const [items, setItems] = useState<WorkItem[]>([]);
  const [search, setSearch] = useDraftState("app:search", "");
  const searchInput = useRef<HTMLInputElement>(null);
  const [tree, setTree] = useDraftState<Role>("app:tree", "User");
  const [docs, setDocs] = useState<Document[]>([]);
  const [docPagesOpen, setDocPagesOpen] = useState(false);
  const [docSharingOpen, setDocSharingOpen] = useState(false);
  const [selectedDoc, setSelectedDoc] = useDraftState<
    (Document & { content: string }) | undefined
  >("app:selectedDoc", undefined);
  const [deletedProjects, setDeletedProjects] = useState<Membership[]>([]);
  const [deletedProject, setDeletedProject] = useDraftState(
    "app:deletedProject",
    "",
  );
  const [members, setMembers] = useState<Membership[]>([]);
  const memberIdentities = members.map((member) => {
    const bot = botIdentity(member.principal, member.name, members);
    return {
      member,
      label: bot?.label ?? member.principal,
      detail: bot ? bot.detail : member.principal,
    };
  });
  const [modal, setModal] = useDraftState<
    "project" | "item" | "doc" | "member" | "history" | null
  >("app:modal", null);
  const [itemHeader, setItemHeader] = useState<HTMLDivElement | null>(null);
  const [editItem, setEditItem] = useDraftState<WorkItem | undefined>(
    "app:editItem",
    undefined,
  );
  const [editDoc, setEditDoc] = useDraftState("app:editDoc", false);
  const [revisions, setRevisions] = useState<Document[]>([]);
  const [documentView, setDocumentView] = useState<DocumentView>();
  const [documentReadGeneration, setDocumentReadGeneration] = useState(0);
  const activeDocumentView =
    documentView?.documentId === selectedDoc?.id ? documentView : undefined;
  const displayedDoc = activeDocumentView?.historical
    ? activeDocumentView.page
    : selectedDoc;
  const project = projects.find((p) => p.slug === slug);
  const role = project?.role ?? "User";
  const canWrite = rank(role) >= 1;
  const loadGeneration = useRef(0);
  const [loading, setLoading] = useState(false);
  async function run(work: () => Promise<void>) {
    setError("");
    setBusy(true);
    try {
      await work();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const lockRefresh = useRef(0);
  async function refreshSessionLocks() {
    if (document.visibilityState === "hidden") return;
    const generation = ++lockRefresh.current;
    try {
      const memberships = await all<Membership>("/projects");
      if (generation !== lockRefresh.current) return;
      const locks = new Map(memberships.map((m) => [m.project, m.sessionLock]));
      setProjects((current) =>
        current.map((p) =>
          locks.has(p.slug) ? { ...p, sessionLock: locks.get(p.slug) } : p,
        ),
      );
    } catch {
      // Keep the last successful observation and retry on the next refresh.
    }
  }
  useEffect(() => {
    if (!ready || !authed) return;
    const timer = window.setInterval(refreshSessionLocks, 30_000);
    window.addEventListener("focus", refreshSessionLocks);
    return () => {
      ++lockRefresh.current;
      clearInterval(timer);
      window.removeEventListener("focus", refreshSessionLocks);
    };
  }, [ready, authed]);
  async function loadProjects(preferred?: string) {
    const [identity, memberships] = await Promise.all([
      api<Me>("/me"),
      all<Membership>("/projects?includeDeleted=true"),
    ]);
    setMe(identity);
    setDeletedProjects(memberships.filter((m) => m.deletedAt));
    const results = await Promise.all(
      memberships
        .filter((m) => !m.deletedAt)
        .map(async (m) => ({
          ...(await api<Project>(`/projects/${m.project}`)),
          role: m.role,
        })),
    );
    setProjects(results);
    const summaries = await Promise.all(
      results.map(async (p) => {
        try {
          const work = await all<WorkItem>(`/projects/${p.slug}/items`);
          return [
            p.slug,
            {
              attention: work.some((i) => i.state === "Needs Attention"),
              concept: work.some((i) => i.state === "Concept"),
            },
          ] as const;
        } catch {
          return [p.slug, undefined] as const;
        }
      }),
    );
    setProjectSignals(Object.fromEntries(summaries));
    setSlug(
      (current) =>
        preferred ??
        (results.some((p) => p.slug === current)
          ? current
          : (results[0]?.slug ?? "")),
    );
  }
  useEffect(() => {
    setPath(location.pathname);
    setLocal(!!boot.config?.local);
    setAuthed(boot.authenticated);
    if (boot.error) setError(boot.error);
    (boot.authenticated ? loadProjects() : Promise.resolve())
      .catch((e) => setError(e.message))
      .finally(() => setReady(true));
  }, []);
  useEffect(() => {
    const pop = () => setPath(location.pathname);
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []);
  function navigate(next: string) {
    if (next !== location.pathname + location.hash)
      history.pushState({}, "", next);
    setPath(new URL(next, location.origin).pathname);
    window.dispatchEvent(new Event("hashchange"));
  }
  function followInternalLink(event: React.MouseEvent) {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    const anchor = (event.target as Element).closest("a");
    if (!anchor || anchor.target || anchor.hasAttribute("download")) return;
    const url = new URL(anchor.href);
    if (url.origin !== location.origin || !parseDirectLink(url.pathname))
      return;
    event.preventDefault();
    if (busy || (editDoc && !confirm("Discard unsaved page changes?"))) return;
    navigate(url.pathname + url.hash);
  }
  function closeItem() {
    setModal(null);
    if (path.startsWith("/t/")) navigate("/");
  }
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    if (!boot.error || authed) setError("");
    setPublicDoc(undefined);
    setLinkUnavailable(false);
    const restoredLink = restoreLink.current;
    restoreLink.current = false;
    if (!restoredLink) {
      setModal(null);
      setEditDoc(false);
      setSelectedDoc(undefined);
    }
    const link = parseDirectLink(path);
    if (!link) {
      setLinkLoading(false);
      if (path !== "/") setError("This link is not valid.");
      return;
    }
    if (!authed && (link.kind === "item" || link.kind === "file")) {
      setLinkLoading(false);
      return;
    }
    setLinkLoading(true);
    (async () => {
      if (link.kind === "file") {
        await api(`/projects/${link.project}/files/${link.fileId}/versions/${link.versionId}`);
        if (!cancelled) {setSlug(link.project);setTab("Files");setShowBots(false);}
      } else if (link.kind === "item") {
        const item = await api<WorkItem>(
          `/projects/${link.project}/items/${link.id}`,
        );
        if (cancelled) return;
        setSlug(item.project);
        // Keep the current work view when opening a card within the project.
        setTab((current) => (current === "Planning" ? current : "Board"));
        setEditItem((current) =>
          restoredLink && current?.id === item.id ? current : item,
        );
        setModal("item");
      } else {
        if (authed) {
          try {
            const doc = await api<Document & { content: string }>(
              `/documents/${link.reference}`,
            );
            if (cancelled) return;
            setSlug(doc.project);
            setTree(doc.tree);
            setTab("Documentation");
            setSelectedDoc((current) =>
              restoredLink && current?.id === doc.id ? current : doc,
            );
            return;
          } catch (e) {
            if (!(e instanceof ApiError) || ![403, 404].includes(e.status))
              throw e;
          }
        }
        const doc = await api<PublicDocument>(
          `/public/documents/${link.reference}`,
        );
        if (!cancelled) setPublicDoc(doc);
      }
    })()
      .catch((e) => {
        if (cancelled) return;
        setLinkUnavailable(true);
        setError(
          e instanceof ApiError && [403, 404].includes(e.status)
            ? "This page is unavailable or you do not have access."
            : e.message,
        );
      })
      .finally(() => {
        if (!cancelled) setLinkLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [ready, authed, path]);
  async function refresh() {
    const generation = ++loadGeneration.current;
    if (!slug) return;
    setLoading(true);
    try {
      const work = await all<WorkItem>(`/projects/${slug}/items`);
      const pages =
        tab === "Documentation"
          ? await all<Document>(`/projects/${slug}/docs/${tree}`)
          : [];
      const people =
        tab === "Members"
          ? await all<Membership>(`/projects/${slug}/members`)
          : [];
      if (generation !== loadGeneration.current) return;
      setItems(work);
      setProjectSignals((previous) => ({
        ...previous,
        [slug]: {
          attention: work.some((i) => i.state === "Needs Attention"),
          concept: work.some((i) => i.state === "Concept"),
        },
      }));
      setDocs(pages);
      setMembers(people);
    } finally {
      if (generation === loadGeneration.current) setLoading(false);
    }
  }
  useEffect(() => {
    if (!ready || !authed) return;
    const restoredProject = restoreProject.current;
    restoreProject.current = false;
    setSelectedDoc((current) =>
      current?.project === slug &&
      current.tree === tree &&
      tab === "Documentation"
        ? current
        : undefined,
    );
    if (!restoredProject) setEditDoc(false);
    setItems([]);
    setDocs([]);
    setMembers([]);
    refresh().catch((e) => setError(e.message));
    return () => {
      loadGeneration.current++;
    };
  }, [slug, tab, tree, ready, authed]);
  async function move(item: WorkItem, state: State) {
    await run(async () => {
      await api(
        `/projects/${slug}/items/${item.id}`,
        "PATCH",
        { state },
        item.version,
      );
      await refresh();
    });
  }
  function goHome(event: React.MouseEvent<HTMLAnchorElement>) {
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    if (
      busy ||
      (editDoc && !confirm("Discard unsaved page changes and return home?"))
    )
      return;
    setTab("Board");
    setShowBots(false);
    setSearch("");
    setSelectedDoc(undefined);
    setEditDoc(false);
    setModal(null);
    navigate("/");
  }
  function newItem() {
    setEditItem(undefined);
    setModal("item");
  }
  function clearWorkSearch() {
    setSearch("");
    searchInput.current?.focus();
  }
  function closeNavigation() {
    setNavigationOpen(false);
    if (navigationToggle.current?.getClientRects().length)
      navigationToggle.current.focus();
  }
  const query = search.trim().toLowerCase();
  const exactLabel = query.startsWith("label:")
    ? query.slice(6).trim()
    : undefined;
  const filtered = items.filter((item) =>
    exactLabel === undefined
      ? `${item.id} ${item.title}`.toLowerCase().includes(query) ||
        item.labels?.some((label) => label.toLowerCase().includes(query))
      : item.labels?.some((label) => label.toLowerCase() === exactLabel),
  );
  const labelOptions = React.useMemo(() => projectLabels(items), [items]);
  const matchedIds = new Set(filtered.map((item) => item.id));
  const itemsById = new Map(items.map((item) => [item.id, item]));
  const tasks = items.filter((item) => {
    if (item.kind !== "Task") return false;
    if (exactLabel !== undefined) return matchedIds.has(item.id);
    const epic = item.parentId ? itemsById.get(item.parentId) : undefined;
    return (
      matchedIds.has(item.id) ||
      (!!epic &&
        (matchedIds.has(epic.id) ||
          (!!epic.parentId && matchedIds.has(epic.parentId))))
    );
  });
  const matchCount = tab === "Board" ? tasks.length : filtered.length;
  const projectTasks = items.filter((i) => i.kind === "Task");
  const done = projectTasks.filter((i) => i.state === "Done").length;
  const total = projectTasks.length;
  const completion = total ? Math.round((done / total) * 100) : 0;
  const emptyWork =
    !query &&
    ((tab === "Board" && total === 0) ||
      (tab === "Planning" && items.length === 0));
  const emptyGuide =
    tab === "Documentation" && docs.length === 0 && !selectedDoc;
  const pageClass = showBots
    ? "admin-page"
    : tab === "Documentation"
      ? "docs-page"
      : tab === "Board"
        ? "board-page"
        : tab === "Planning"
          ? "planning-page"
          : "admin-page";
  const message = (
    <>
      {sessionExpired && (
        <div className="error" role="alert">
          <span>
            Continue your session to keep working. Your unsaved changes are
            still here.
          </span>
          <button
            disabled={renewing}
            onClick={async () => {
              setRenewing(true);
              try {
                await renewSession(true);
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setRenewing(false);
              }
            }}
          >
            {renewing ? "Signing in…" : "Continue session"}
          </button>
        </div>
      )}
      {error && (
        <div className="error" role="alert">
          <AlertCircle size={18} />
          <span>{error}</span>
          <button
            className="icon"
            aria-label="Dismiss error"
            onClick={() => setError("")}
          >
            <X size={16} />
          </button>
        </div>
      )}
    </>
  );
  if (!ready)
    return (
      <VisitorPage centered>
        <div className="sign-in-card">
          <p className="loading-message" role="status">
            Opening your workspace…
          </p>
          {message}
        </div>
      </VisitorPage>
    );
  const openingItem = authed && linkLoading && path.startsWith("/t/");
  if (
    (linkLoading && !openingItem) ||
    publicDoc ||
    (linkUnavailable && (path.startsWith("/d/") || path.startsWith("/f/")))
  )
    return (
      <VisitorPage
        onClick={followInternalLink}
        onHome={goHome}
        action={
          !authed && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => run(login)}
            >
              {busy ? "Signing in…" : "Sign in"}
            </button>
          )
        }
      >
        {linkLoading ? (
          <p className="loading-message" role="status">
            Opening page…
          </p>
        ) : publicDoc ? (
          <article className="document public-document">
            {message}
            <header className="public-document-heading">
              <p className="public-document-label">
                <Globe size={15} aria-hidden="true" /> Public page
              </p>
              <h1>{publicDoc.title}</h1>
              <p className="byline">
                Updated{" "}
                <time dateTime={publicDoc.updatedAt}>
                  {shortDate(publicDoc.updatedAt)}
                </time>
              </p>
            </header>
            <div className="document-reading">
              <Content>{publicDoc.content}</Content>
            </div>
          </article>
        ) : (
          <EmptyState icon={FileText} title="Page unavailable" heading="h1">
            {message}
          </EmptyState>
        )}
      </VisitorPage>
    );
  if (!authed)
    return (
      <VisitorPage centered>
        <section className="sign-in-card" aria-labelledby="sign-in-title">
          <span className="empty-state-icon">
            <LogIn size={22} aria-hidden="true" />
          </span>
          <h1 id="sign-in-title">Sign in to DNT</h1>
          <p>Open your projects, tasks, and documentation.</p>
          {message}
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => run(login)}
          >
            {busy ? "Signing in…" : "Sign in with ejtbrown.com"}
            <ArrowUpRight size={17} aria-hidden="true" />
          </button>
        </section>
      </VisitorPage>
    );
  return (
    <div className="shell" onClick={followInternalLink}>
      <aside className="sidebar">
        <div className="sidebar-header">
          <Brand onHome={goHome} />
          <button
            ref={navigationToggle}
            type="button"
            className="sidebar-toggle"
            aria-label="Workspace navigation"
            aria-expanded={navigationOpen}
            aria-controls="workspace-navigation"
            onClick={() => setNavigationOpen(!navigationOpen)}
          >
            {navigationOpen ? <X size={21} /> : <Menu size={21} />}
          </button>
        </div>
        <div className="workspace-label">Current project</div>
        <ProjectPicker
          projects={projects}
          value={slug}
          disabled={busy || editDoc}
          signals={projectSignals}
          onOpen={refreshSessionLocks}
          onChange={(value) => {
            navigate("/");
            setShowBots(false);
            setSlug(value);
            // Administrative sections are only available to project administrators.
            if (
              (tab === "Members" || tab === "Activity" || tab === "Secrets") &&
              projects.find((p) => p.slug === value)?.role !== "Administrator"
            )
              setTab("Board");
            setSearch("");
            setShowDependencies(false);
          }}
        />
        <div
          id="workspace-navigation"
          className={
            navigationOpen
              ? "sidebar-navigation expanded"
              : "sidebar-navigation"
          }
          onKeyDown={(e) => {
            if (e.key === "Escape" && navigationOpen) closeNavigation();
          }}
        >
          {project && (
            <ProjectSessionLock
              key={`${slug}/${project.sessionLock ?? ""}`}
              sessionLock={project.sessionLock ?? null}
            />
          )}
          <nav aria-label="Project sections">
            {(
              [
                "Board",
                "Planning",
                "Documentation",
                "Files",
                "Repos",
                ...(role === "Administrator"
                  ? [
                      "Members",
                      "Activity",
                      ...(me?.principal.startsWith("cognito:")
                        ? ["Secrets"]
                        : []),
                    ]
                  : []),
              ] as Tab[]
            ).map((t) => {
              const Icon = {
                Board: LayoutGrid,
                Planning: ListTree,
                Documentation: BookOpen,
                Files: FolderOpen,
                Repos: GitBranch,
                Members: Users,
                Activity: History,
                Secrets: KeyRound,
              }[t];
              return (
                <button
                  disabled={!slug || busy || editDoc}
                  className={
                    !showBots && tab === t ? "nav-item active" : "nav-item"
                  }
                  key={t}
                  aria-current={!showBots && tab === t ? "page" : undefined}
                  onClick={() => {
                    closeNavigation();
                    navigate("/");
                    setShowBots(false);
                    setTab(t);
                    setSearch("");
                  }}
                >
                  <Icon size={18} />
                  {t}
                  {t === "Board" && <span>{total}</span>}
                </button>
              );
            })}
            <button
              className="nav-item dependency-view-button"
              disabled={!slug || busy || editDoc || loading}
              onClick={() => {
                closeNavigation();
                setShowDependencies(true);
              }}
            >
              <ListTree size={17} /> Dependency View
            </button>
          </nav>
          <div className="nav-label" id="system-navigation-label">
            System
          </div>
          <div role="group" aria-labelledby="system-navigation-label">
            <button
              className={showBots ? "nav-item active" : "nav-item"}
              disabled={busy || editDoc}
              aria-current={showBots ? "page" : undefined}
              onClick={() => {
                closeNavigation();
                navigate("/");
                setShowBots(true);
              }}
            >
              <Users size={17} /> Bots
            </button>
            {me?.canCreateProject && (
              <button
                className="nav-item new-project"
                onClick={() => {
                  closeNavigation();
                  setModal("project");
                }}
              >
                <Plus size={17} /> New project
              </button>
            )}
            {!!deletedProjects.length && (
              <details className="deleted-projects">
                <summary>Deleted projects</summary>
                {deletedProjects.map((p) => (
                  <button
                    className="quiet"
                    key={p.project}
                    onClick={() => setDeletedProject(p.project)}
                  >
                    Check {p.project} deletion
                  </button>
                ))}
              </details>
            )}
          </div>
          <div className="sidebar-bottom">
            <div className="connection">
              <span className="tiny-dot" />
              {local ? "Local development" : "Connected to your workspace"}
            </div>
            <div className="identity">
              <div className="avatar">{role[0]}</div>
              <div>
                <strong>{role}</strong>
                <small>{slug || "No project selected"}</small>
              </div>
              <button
                className="icon"
                title="Sign out"
                aria-label="Sign out"
                onClick={logout}
              >
                <LogOut size={17} />
              </button>
            </div>
          </div>
        </div>
      </aside>
      <main>
        <header className="topbar">
          <div>
            <span className="muted">Projects</span>
            <ChevronRight size={14} />
            <span>{project?.name ?? "Your workspace"}</span>
            <ChevronRight size={14} />
            <strong>{showBots ? "Bots" : tab}</strong>
          </div>
          <a
            href="/openapi.json"
            target="_blank"
            rel="noreferrer"
            className="api-link"
          >
            <Code2 size={16} /> API reference <ArrowUpRight size={13} />
          </a>
        </header>
        <div className={`page ${pageClass}`.trimEnd()}>
          {message}
          {openingItem && (
            <span className="sr-only" role="status">
              Opening work item…
            </span>
          )}
          {showBots && me ? (
            <BotsPage
              admin={me.isDntAdmin}
              principal={me.principal}
              projects={projects}
            />
          ) : !project ? (
            <EmptyState
              icon={FolderOpen}
              title={
                me?.canCreateProject
                  ? "No projects yet"
                  : "No projects available"
              }
              heading="h1"
              description={
                me?.canCreateProject
                  ? "Create a project to organize your team’s work and documentation."
                  : "Ask a project administrator to add your account."
              }
            >
              {me?.canCreateProject && (
                <button
                  type="button"
                  className="primary"
                  onClick={() => setModal("project")}
                >
                  <Plus size={17} aria-hidden="true" /> Create project
                </button>
              )}
              {!me?.canCreateProject && me?.principal && (
                <p className="identity-note">
                  Your identity{" "}
                  {me.name ? <bdi>{me.name}</bdi> : <code>{me.principal}</code>}
                </p>
              )}
            </EmptyState>
          ) : (
            <>
              <div className="page-heading">
                <div>
                  <h1>
                    {tab === "Files" ? "Files" : tab === "Secrets"
                      ? "Secrets"
                      : tab === "Repos"
                        ? "Repositories"
                        : tab === "Board"
                          ? "Work board"
                          : tab === "Planning"
                            ? "Planning"
                            : tab === "Documentation"
                              ? "Documentation"
                              : tab === "Activity"
                                ? "Project activity"
                                : "Project members"}
                  </h1>
                </div>
                {tab !== "Activity" &&
                  tab !== "Secrets" &&
                  tab !== "Repos" &&
                  tab !== "Files" &&
                  canWrite &&
                  (loading || (!emptyWork && !emptyGuide)) && (
                    <button
                      className="primary"
                      disabled={busy || loading}
                      onClick={() =>
                        tab === "Documentation"
                          ? setModal("doc")
                          : tab === "Members"
                            ? setModal("member")
                            : newItem()
                      }
                    >
                      <Plus size={17} />
                      {tab === "Documentation"
                        ? "New page"
                        : tab === "Members"
                          ? "Add member"
                          : "New work item"}
                    </button>
                  )}
              </div>
              {(tab === "Board" || tab === "Planning") && (
                <>
                  {total > 0 && (
                    <div className="summary">
                      <div>
                        <span className="summary-number">{total}</span>
                        <span>Total tasks</span>
                      </div>
                      <div>
                        <span className="summary-number">
                          {
                            projectTasks.filter((i) => i.state === "Implement")
                              .length
                          }
                        </span>
                        <span>Implement</span>
                      </div>
                      <div>
                        <span className="summary-number attention-number">
                          {
                            projectTasks.filter(
                              (i) => i.state === "Needs Attention",
                            ).length
                          }
                        </span>
                        <span>Need attention</span>
                      </div>
                      <div className="progress-summary">
                        <div>
                          <span className="summary-number">{completion}%</span>
                          <span>Complete</span>
                        </div>
                        <div className="progress-track" aria-hidden="true">
                          <span style={{ width: `${completion}%` }} />
                        </div>
                      </div>
                    </div>
                  )}
                  <div className="toolbar">
                    <div
                      className="segmented"
                      role="group"
                      aria-label="Work view"
                    >
                      <button
                        className={tab === "Board" ? "selected" : ""}
                        aria-pressed={tab === "Board"}
                        onClick={() => setTab("Board")}
                      >
                        <LayoutGrid size={15} /> Board
                      </button>
                      <button
                        className={tab === "Planning" ? "selected" : ""}
                        aria-pressed={tab === "Planning"}
                        onClick={() => setTab("Planning")}
                      >
                        <ListTree size={15} /> Hierarchy
                      </button>
                    </div>
                    {(tab === "Board"
                      ? total > 0 || query
                      : items.length > 0 || query) && (
                      <label className="search">
                        <Search size={16} />
                        <input
                          list="work-label-filters"
                          ref={searchInput}
                          aria-label="Find work items"
                          placeholder={
                            tab === "Board" ? "Search tasks" : "Search plan"
                          }
                          value={search}
                          onChange={(e) => setSearch(e.target.value)}
                        />
                        <datalist id="work-label-filters">
                          {labelOptions.map((label) => (
                            <option key={label} value={`label:${label}`} />
                          ))}
                        </datalist>
                        {query && (
                          <span aria-live="polite" aria-atomic="true">
                            {matchCount}{" "}
                            {matchCount === 1 ? "match" : "matches"}
                          </span>
                        )}
                      </label>
                    )}
                  </div>
                </>
              )}
              {loading ? (
                <p className="loading-message" role="status">
                  Loading project…
                </p>
              ) : tab === "Board" ? (
                tasks.length === 0 ? (
                  <EmptyState
                    icon={query ? Search : LayoutGrid}
                    title={query ? "No matching tasks" : "No tasks yet"}
                    description={
                      query
                        ? "Search by task title, ID, or label."
                        : !canWrite
                          ? "Tasks will appear here as work is added to this project."
                          : items.length
                            ? "Add a task under an epic to start using the board."
                            : "Start with an initiative, then add epics and tasks."
                    }
                  >
                    {query ? (
                      <button
                        className="secondary"
                        type="button"
                        onClick={clearWorkSearch}
                      >
                        Clear search
                      </button>
                    ) : (
                      canWrite && (
                        <button
                          className="primary"
                          type="button"
                          onClick={newItem}
                          disabled={busy}
                        >
                          <Plus size={17} aria-hidden="true" /> New work item
                        </button>
                      )
                    )}
                  </EmptyState>
                ) : (
                  <>
                    <div className="board">
                      {states.map((state) => {
                        const columnTasks = tasks.filter(
                          (item) => item.state === state,
                        );
                        const StateIcon = stateIcons[state];
                        return (
                          <section
                            key={state}
                            className={`column ${stateClass(state)}`}
                            aria-labelledby={`column-${stateClass(state)}`}
                            onDragOver={(e) => e.preventDefault()}
                            onDrop={(e) => {
                              e.preventDefault();
                              const item = items.find(
                                (i) =>
                                  i.id === e.dataTransfer.getData("text/plain"),
                              );
                              if (
                                canWrite &&
                                item &&
                                item.kind === "Task" &&
                                item.state !== state &&
                                !busy
                              )
                                move(item, state);
                            }}
                          >
                            <div className="column-heading">
                              <StateIcon aria-hidden="true" size={16} />
                              <h2 id={`column-${stateClass(state)}`}>
                                {state}
                              </h2>
                              <span
                                className="count"
                                aria-label={`${columnTasks.length} tasks`}
                              >
                                {columnTasks.length}
                              </span>
                            </div>
                            <div className="cards">
                              <BoardHierarchy
                                items={items}
                                tasks={columnTasks}
                                query={query}
                                canDrag={canWrite && !busy}
                                openItem={(item) => navigate(itemLink(item.id))}
                              />
                              {!columnTasks.length && (
                                <div className="column-empty">
                                  {query ? "No matches" : "No tasks"}
                                </div>
                              )}
                            </div>
                          </section>
                        );
                      })}
                    </div>
                    <div className="board-note">
                      <Circle size={12} />{" "}
                      {canWrite
                        ? "Drag a task to change its state, or open it to edit."
                        : "Open a task to read its details and history."}
                    </div>
                  </>
                )
              ) : tab === "Planning" ? (
                <PlanningHierarchy
                  items={items}
                  matches={filtered}
                  query={query}
                  canWrite={canWrite}
                  openItem={(item) => navigate(itemLink(item.id))}
                  newItem={newItem}
                  clearSearch={clearWorkSearch}
                />
              ) : tab === "Documentation" ? (
                <>
                  <div
                    className="segmented tree-tabs"
                    role="group"
                    aria-label="Documentation guide"
                  >
                    {roles.map((t) => (
                      <button
                        className={tree === t ? "selected" : ""}
                        aria-pressed={tree === t}
                        key={t}
                        disabled={busy || editDoc}
                        onClick={() => {
                          navigate("/");
                          setTree(t);
                        }}
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                  <div
                    className={
                      docs.length
                        ? "docs-layout"
                        : "docs-layout docs-layout-single"
                    }
                  >
                    {docs.length > 0 && (
                      <aside
                        className={
                          selectedDoc ? "doc-nav has-selection" : "doc-nav"
                        }
                        aria-label={`${tree} guide pages`}
                      >
                        <h2>Pages</h2>
                        {selectedDoc && (
                          <button
                            type="button"
                            className="doc-pages-toggle"
                            aria-controls="doc-page-list"
                            aria-expanded={docPagesOpen}
                            onClick={() => setDocPagesOpen(!docPagesOpen)}
                          >
                            <BookOpen size={16} aria-hidden="true" /> Pages
                            <ChevronDown size={16} aria-hidden="true" />
                          </button>
                        )}
                        <div
                          id="doc-page-list"
                          className={
                            docPagesOpen
                              ? "doc-page-list expanded"
                              : "doc-page-list"
                          }
                        >
                          <DocTree
                            documents={currentDocumentTree(docs)}
                            disabled={busy || editDoc}
                            selected={
                              selectedDoc &&
                              (archiveParent(selectedDoc, docs)?.id ??
                                selectedDoc.id)
                            }
                            select={(doc) => {
                              if (doc.id !== selectedDoc?.id) {
                                setDocPagesOpen(false);
                                setDocSharingOpen(false);
                              }
                              setDocumentView(undefined);
                              setDocumentReadGeneration((n) => n + 1);
                              navigate(documentLink(doc.tree, doc.id));
                            }}
                          />
                        </div>
                      </aside>
                    )}
                    <article
                      className={
                        emptyGuide ? "document document-empty" : "document"
                      }
                    >
                      {selectedDoc ? (
                        editDoc ? (
                          <DocForm
                            initial={selectedDoc}
                            docs={docs}
                            busy={busy}
                            save={(body, key) =>
                              run(async () => {
                                await api(
                                  `/projects/${slug}/docs/${tree}/${selectedDoc.id}`,
                                  "PATCH",
                                  {
                                    title: body.title,
                                    content: body.content,
                                    public: body.public,
                                  },
                                  selectedDoc.version,
                                  key,
                                );
                                setSelectedDoc(
                                  await api(
                                    `/projects/${slug}/docs/${tree}/${selectedDoc.id}`,
                                  ),
                                );
                                setEditDoc(false);
                                await refresh();
                              })
                            }
                            cancel={() =>
                              run(async () => {
                                setSelectedDoc(
                                  await api(
                                    `/projects/${slug}/docs/${tree}/${selectedDoc.id}`,
                                  ),
                                );
                                setEditDoc(false);
                              })
                            }
                          />
                        ) : (
                          <>
                            <header className="document-heading">
                              <div>
                                <h2>
                                  {displayedDoc?.title ?? selectedDoc.title}
                                </h2>
                                {displayedDoc && (
                                  <p className="byline">
                                    Updated {shortDate(displayedDoc.updatedAt)}{" "}
                                    by{" "}
                                    <Byline
                                      attribution={displayedDoc.attribution}
                                      principal={displayedDoc.updatedBy}
                                    />
                                  </p>
                                )}
                              </div>
                              <button
                                className="secondary"
                                disabled={
                                  busy ||
                                  !canWrite ||
                                  activeDocumentView?.historical
                                }
                                onClick={() => setEditDoc(true)}
                              >
                                <Pencil size={15} aria-hidden="true" /> Edit
                                page
                              </button>
                            </header>
                            <div className="document-controls">
                              <div className="doc-actions">
                                <DocumentVersions
                                  key={`${selectedDoc.id}:${selectedDoc.version}:${documentReadGeneration}`}
                                  document={selectedDoc}
                                  documents={docs}
                                  navigate={(doc) =>
                                    navigate(documentLink(doc.tree, doc.id))
                                  }
                                  onView={setDocumentView}
                                />
                                <button
                                  className="secondary"
                                  onClick={() =>
                                    run(async () => {
                                      setRevisions(
                                        await all(
                                          `/projects/${slug}/docs/${tree}/${selectedDoc.id}/revisions`,
                                        ),
                                      );
                                      setModal("history");
                                    })
                                  }
                                >
                                  <History size={16} /> History
                                </button>
                                <button
                                  className="secondary danger"
                                  disabled={
                                    busy ||
                                    !canWrite ||
                                    activeDocumentView?.historical
                                  }
                                  onClick={() => {
                                    if (
                                      !confirm(
                                        `Are you sure you want to delete “${selectedDoc.title}”? Its direct link and public access will stop working.`,
                                      )
                                    )
                                      return;
                                    run(async () => {
                                      await api(
                                        `/projects/${slug}/docs/${tree}/${selectedDoc.id}`,
                                        "DELETE",
                                        undefined,
                                        selectedDoc.version,
                                      );
                                      navigate("/");
                                      setSelectedDoc(undefined);
                                      await refresh();
                                    });
                                  }}
                                >
                                  <Trash2 size={16} /> Delete page
                                </button>
                                <a
                                  className="direct-link"
                                  href={documentLink(
                                    selectedDoc.tree,
                                    selectedDoc.id,
                                  )}
                                  onClick={(e) => {
                                    if (
                                      !e.ctrlKey &&
                                      !e.metaKey &&
                                      !e.shiftKey &&
                                      !e.altKey
                                    )
                                      e.preventDefault();
                                  }}
                                >
                                  <LinkIcon size={15} /> Direct link
                                </a>
                                <button
                                  type="button"
                                  className="secondary doc-sharing-toggle"
                                  aria-expanded={docSharingOpen}
                                  aria-controls="doc-sharing"
                                  onClick={() =>
                                    setDocSharingOpen(!docSharingOpen)
                                  }
                                >
                                  Sharing{" "}
                                  <ChevronDown size={15} aria-hidden="true" />
                                </button>
                              </div>
                              <div
                                id="doc-sharing"
                                className={
                                  docSharingOpen
                                    ? "page-sharing expanded"
                                    : "page-sharing"
                                }
                              >
                                <DocumentCopyActions
                                  key={`${selectedDoc.tree}:${selectedDoc.id}:${selectedDoc.version}:${activeDocumentView?.historical ?? false}`}
                                  href={documentLink(
                                    selectedDoc.tree,
                                    selectedDoc.id,
                                  )}
                                  markdown={
                                    activeDocumentView?.historical
                                      ? undefined
                                      : displayedDoc?.content
                                  }
                                  title={
                                    activeDocumentView?.historical
                                      ? undefined
                                      : displayedDoc?.title
                                  }
                                />
                                <div className="document-visibility">
                                  <label className="checkbox-label">
                                    <input
                                      type="checkbox"
                                      aria-describedby="document-visibility-hint"
                                      checked={selectedDoc.public}
                                      disabled={
                                        busy ||
                                        !canWrite ||
                                        activeDocumentView?.historical
                                      }
                                      onChange={(e) => {
                                        const isPublic = e.target.checked;
                                        const original = selectedDoc;
                                        setSelectedDoc({
                                          ...original,
                                          public: isPublic,
                                        });
                                        run(async () => {
                                          let updated: Document;
                                          try {
                                            updated = await api<Document>(
                                              `/projects/${slug}/docs/${tree}/${selectedDoc.id}`,
                                              "PATCH",
                                              { public: isPublic },
                                              selectedDoc.version,
                                            );
                                          } catch (e) {
                                            setSelectedDoc(original);
                                            throw e;
                                          }
                                          setSelectedDoc({
                                            ...updated,
                                            content: selectedDoc.content,
                                          });
                                          await refresh();
                                        });
                                      }}
                                    />{" "}
                                    Public
                                  </label>
                                  <small id="document-visibility-hint">
                                    Anyone with the link can read a public page.
                                  </small>
                                </div>
                              </div>
                            </div>
                            {activeDocumentView?.historical && (
                              <p className="historical-notice">
                                Historical revision · read-only. Choose Current
                                version to edit.
                              </p>
                            )}
                            {activeDocumentView?.loading ? (
                              <p role="status">Loading revision…</p>
                            ) : activeDocumentView?.error ? (
                              <p role="alert" className="error">
                                {activeDocumentView.error}
                              </p>
                            ) : (
                              displayedDoc && (
                                <div className="document-reading">
                                  <Content>{displayedDoc.content}</Content>
                                </div>
                              )
                            )}
                          </>
                        )
                      ) : (
                        <EmptyState
                          icon={BookOpen}
                          title={
                            docs.length
                              ? "Choose a page to read"
                              : "No pages yet"
                          }
                          description={
                            docs.length
                              ? undefined
                              : canWrite
                                ? "Add a page to this guide for your team."
                                : "Project documentation will appear here as pages are added."
                          }
                          inset={!emptyGuide}
                        >
                          {!docs.length && canWrite && (
                            <button
                              className="primary"
                              type="button"
                              onClick={() => setModal("doc")}
                              disabled={busy}
                            >
                              <Plus size={16} aria-hidden="true" /> New page
                            </button>
                          )}
                        </EmptyState>
                      )}
                    </article>
                  </div>
                </>
              ) : tab === "Files" ? (
                <ProjectFilesPage key={slug} project={slug} role={role!} direct={parseDirectLink(path)?.kind==="file" ? path : undefined} />
              ) : tab === "Secrets" ? (
                role === "Administrator" &&
                me?.principal.startsWith("cognito:") ? (
                  <ProjectSecrets key={slug} project={slug} />
                ) : (
                  <p>Secret permission required.</p>
                )
              ) : tab === "Activity" ? (
                <ProjectActivity key={slug} project={slug} />
              ) : tab === "Repos" ? (
                <ProjectRepos
                  key={slug}
                  project={slug}
                  canManage={role === "Administrator" && !!me?.isDntAdmin}
                  canAuthorize={role === "Administrator"&&!!me?.principal.startsWith("cognito:")}
                />
              ) : (
                <>
                  <div className="admin-stack">
                    <section
                      className="admin-panel member-directory"
                      aria-labelledby="member-directory-heading"
                    >
                      <div className="admin-panel-heading">
                        <h2 id="member-directory-heading">
                          Members with access
                        </h2>
                        <span className="muted">
                          {members.length}{" "}
                          {members.length === 1 ? "member" : "members"}
                        </span>
                      </div>
                      <div className="member-list">
                        {memberIdentities.map(({ member, label, detail }) => (
                          <div key={member.principal} className="member-row">
                            <div className="avatar" aria-hidden="true">
                              {member.principal.startsWith("iam:") ? (
                                "AI"
                              ) : (
                                <UserRound size={16} />
                              )}
                            </div>
                            <div className="member-identity">
                              <bdi>{member.name ?? member.principal}</bdi>
                              {member.email && <small>{member.email}</small>}
                              {detail && <code>{detail}</code>}
                            </div>
                            <select
                              aria-label={`Role for ${label}`}
                              value={member.role}
                              disabled={busy}
                              onChange={(e) => {
                                const selected = e.target.value;
                                run(async () => {
                                  await api(
                                    `/projects/${slug}/members`,
                                    "POST",
                                    {
                                      principal: member.principal,
                                      role: selected,
                                    },
                                    member.version,
                                  );
                                  await loadProjects();
                                  if (member.principal === me?.principal) {
                                    setTree("User");
                                    setTab("Board");
                                  } else await refresh();
                                });
                              }}
                            >
                              {roles.map((r) => (
                                <option key={r}>{r}</option>
                              ))}
                            </select>
                            <button
                              className="icon member-remove"
                              aria-label={`Remove ${label}`}
                              disabled={busy}
                              onClick={() => {
                                if (confirm(`Remove ${label} from ${slug}?`))
                                  run(async () => {
                                    await api(
                                      `/projects/${slug}/members/${encodeURIComponent(member.principal)}`,
                                      "DELETE",
                                      undefined,
                                      member.version,
                                    );
                                    await loadProjects();
                                    if (member.principal === me?.principal) {
                                      setTree("User");
                                      setTab("Board");
                                    } else await refresh();
                                  });
                              }}
                            >
                              <Trash2 size={16} aria-hidden="true" />
                            </button>
                          </div>
                        ))}
                      </div>
                      <div className="member-directory-footer">
                        <details>
                          <summary>Project roles</summary>
                          <dl className="project-roles">
                            <dt>User</dt>
                            <dd>Read project tasks and documentation.</dd>
                            <dt>Maintainer</dt>
                            <dd>
                              Create, edit, and delete tasks and documentation.
                            </dd>
                            <dt>Administrator</dt>
                            <dd>Manage project access and review activity.</dd>
                          </dl>
                        </details>
                        <p className="identity-note">
                          Your identity:{" "}
                          {me?.name ? (
                            <bdi>{me.name}</bdi>
                          ) : (
                            <code>{me?.principal}</code>
                          )}
                        </p>
                      </div>
                    </section>
                    <ProjectGroups
                      key={`groups:${slug}`}
                      project={slug}
                      revision={JSON.stringify(
                        members.map((m) => [m.principal, m.version]),
                      )}
                      onDelete={
                        me?.isDntAdmin
                          ? async () => {
                              setDeletedProject(slug);
                              setTab("Board");
                              await loadProjects();
                            }
                          : undefined
                      }
                    />
                    {me?.isDntAdmin && (
                      <ProjectSlackChannels
                        key={`slack:${slug}`}
                        project={slug}
                      />
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </main>
      {showDependencies && (
        <Dialog
          title={`Dependency View · ${project?.name ?? slug}`}
          className="dependency-dialog"
          close={() => setShowDependencies(false)}
        >
          <DependencyView
            items={items.filter((item) => item.project === slug)}
          />
        </Dialog>
      )}
      {deletedProject && (
        <Dialog title="Project deletion" close={() => setDeletedProject("")}>
          <ProjectGroups project={deletedProject} deleted />
        </Dialog>
      )}
      {modal && (
        <Dialog
          actionsRef={modal === "item" ? setItemHeader : undefined}
          ticketId={modal === "item" ? editItem?.id : undefined}
          itemLabel={
            modal === "item" && editItem
              ? `${editItem.kind} · ${editItem.id}`
              : undefined
          }
          className={
            modal === "item"
              ? "work-item-dialog"
              : modal === "history"
                ? "wide-dialog"
                : undefined
          }
          title={
            modal === "project"
              ? "Create a project"
              : modal === "item"
                ? editItem
                  ? editItem.title
                  : "New work item"
                : modal === "doc"
                  ? "New documentation page"
                  : modal === "member"
                    ? "Add a project member"
                    : "Page history"
          }
          close={() => {
            if (!busy) {
              if (modal === "item") closeItem();
              else setModal(null);
            }
          }}
        >
          {message}
          {modal === "project" ? (
            <ProjectForm
              busy={busy}
              save={(body, key) =>
                run(async () => {
                  const result = await api<Project>(
                    "/projects",
                    "POST",
                    body,
                    undefined,
                    key,
                  );
                  await loadProjects(result.slug);
                  setModal(null);
                })
              }
            />
          ) : modal === "item" ? (
            <>
              {editItem && (
                <div className="item-byline">
                  <p className="byline">
                    Updated {shortDate(editItem.updatedAt)} by{" "}
                    <Byline
                      attribution={editItem.attribution}
                      principal={editItem.updatedBy}
                    />
                  </p>
                  <a
                    className="direct-link"
                    href={itemLink(editItem.id)}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <LinkIcon size={15} /> Direct link
                  </a>
                </div>
              )}
              <ItemForm
                header={itemHeader}
                key={`form:${editItem?.id ?? "new"}`}
                initial={editItem}
                labelOptions={labelOptions}
                project={slug}
                items={items}
                role={role}
                busy={busy}
                save={(body, key) =>
                  run(async () => {
                    const { kind, ...patch } = body;
                    await api(
                      `/projects/${slug}/items${editItem ? `/${editItem.id}` : ""}`,
                      editItem ? "PATCH" : "POST",
                      editItem ? patch : body,
                      editItem?.version,
                      key,
                    );
                    await refresh();
                    closeItem();
                  })
                }
              />
              {editItem && (
                <WorkItemComments
                  key={`${slug}/${editItem.id}`}
                  project={slug}
                  itemId={editItem.id}
                  principal={me?.principal ?? ""}
                  administrator={role === "Administrator"}
                  canWrite={canWrite}
                />
              )}
              {editItem && (
                <ItemHistory key={`history:${editItem.id}`} item={editItem} />
              )}
              {editItem && canWrite && (
                <button
                  className="secondary danger"
                  disabled={busy}
                  onClick={() => {
                    if (
                      !confirm(
                        `Delete ${editItem.id} “${editItem.title}”? It will leave active lists; its revision history remains retained. Use Cancelled instead to keep intentionally stopped work visible.`,
                      )
                    )
                      return;
                    run(async () => {
                      await api(
                        `/projects/${slug}/items/${editItem.id}`,
                        "DELETE",
                        undefined,
                        editItem.version,
                      );
                      await refresh();
                      closeItem();
                    });
                  }}
                >
                  <Trash2 size={16} /> Delete work item
                </button>
              )}
            </>
          ) : modal === "doc" ? (
            <DocForm
              docs={docs}
              busy={busy}
              save={(body, key) =>
                run(async () => {
                  const result = await api<Document>(
                    `/projects/${slug}/docs/${tree}`,
                    "POST",
                    body,
                    undefined,
                    key,
                  );
                  await refresh();
                  setModal(null);
                  navigate(documentLink(result.tree, result.id));
                })
              }
            />
          ) : modal === "member" ? (
            <MemberForm
              project={slug}
              busy={busy}
              save={(body, key) =>
                run(async () => {
                  await api(
                    `/projects/${slug}/members`,
                    "POST",
                    body,
                    undefined,
                    key,
                  );
                  await refresh();
                  setModal(null);
                })
              }
            />
          ) : (
            <DocumentHistory
              project={slug}
              tree={tree}
              revisions={revisions}
              busy={busy || !canWrite}
              restore={(rev) =>
                run(async () => {
                  const old = await api<Document & { content: string }>(
                    `/projects/${slug}/docs/${tree}/${rev.id}/revisions/${rev.version}`,
                  );
                  setSelectedDoc({
                    ...selectedDoc!,
                    content: old.content,
                    title: old.title,
                  });
                  setEditDoc(true);
                  setModal(null);
                })
              }
            />
          )}
        </Dialog>
      )}
    </div>
  );
}
function useRequestKey(body: unknown, draftKey: string) {
  const value = JSON.stringify(body);
  const [record, setRecord] = useDraftState(draftKey + ":request", () => ({
    value,
    key: crypto.randomUUID(),
  }));
  if (record.value !== value) {
    const next = { value, key: crypto.randomUUID() };
    setRecord(next);
    return next.key;
  }
  return record.key;
}
function ProjectForm({
  save,
  busy,
}: {
  save: (body: any, key: string) => void;
  busy: boolean;
}) {
  const draftKey = "project-form";
  const [name, setName] = useDraftState(draftKey + ":name", "");
  const [slug, setSlug] = useDraftState(draftKey + ":slug", "");
  const [description, setDescription] = useDraftState(
    draftKey + ":description",
    "",
  );
  const body = { name, slug, description };
  const key = useRequestKey(body, draftKey);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save(body, key);
      }}
    >
      <label>
        Project name
        <input
          required
          maxLength={200}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Root"
          autoFocus
        />
      </label>
      <label>
        Project key
        <input
          required
          pattern="[A-Z][A-Z0-9]{1,9}"
          maxLength={10}
          value={slug}
          onChange={(e) => setSlug(e.target.value.toUpperCase())}
          placeholder="ROOT"
        />
        <small>
          2–10 characters. Shared by initiatives, epics, and tasks: ROOT-1,
          ROOT-2…
        </small>
      </label>
      <label>
        Description
        <textarea
          value={description}
          maxLength={2000}
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>
      <div className="form-actions">
        <button disabled={busy} className="primary">
          {busy ? "Creating…" : "Create project"}
        </button>
      </div>
    </form>
  );
}
function ItemForm({
  header,
  project,
  initial,
  items,
  labelOptions,
  role,
  save,
  busy,
}: {
  header: HTMLDivElement | null;
  project: string;
  initial?: WorkItem;
  items: WorkItem[];
  labelOptions: string[];
  role: Role;
  save: (body: any, key: string) => void;
  busy: boolean;
}) {
  const draftKey = `item:${project}/${initial?.id ?? "new"}`;
  const [kind, setKind] = useDraftState<Kind>(
    draftKey + ":kind",
    initial?.kind ??
      (items.some((i) => i.kind === "Epic")
        ? "Task"
        : items.some((i) => i.kind === "Initiative")
          ? "Epic"
          : rank(role) > 0
            ? "Initiative"
            : "Task"),
  );
  const [title, setTitle] = useDraftState(
    draftKey + ":title",
    initial?.title ?? "",
  );
  const [description, setDescription] = useDraftState(
    draftKey + ":description",
    initial?.description ?? "",
  );
  const [editDescription, setEditDescription] = useDraftState(
    draftKey + ":editDescription",
    !initial,
  );
  const [parentId, setParent] = useDraftState(
    draftKey + ":parentId",
    initial?.parentId ?? "",
  );
  const [state, setState] = useDraftState<State>(
    draftKey + ":state",
    initial?.state ?? "Concept",
  );
  const [assignee, setAssignee] = useDraftState(
    draftKey + ":assignee",
    initial?.assignee ?? "",
  );
  const [labels, setLabels] = useDraftState<string[]>(
    draftKey + ":labels",
    initial?.labels ?? [],
  );
  const [pendingLabel, setPendingLabel] = useDraftState(
    draftKey + ":pendingLabel",
    "",
  );
  const [dueDate, setDueDate] = useDraftState(
    draftKey + ":dueDate",
    initial?.dueDate ?? "",
  );
  const [dependencies, setDependencies] = useDraftState(
    draftKey + ":dependencies",
    (initial?.dependencies ?? []).join(", "),
  );
  const [relatedTasks, setRelatedTasks] = useDraftState(
    draftKey + ":relatedTasks",
    (initial?.relatedTasks ?? []).join(", "),
  );
  const taskIds = (value: string) => [
    ...new Set(
      value
        .split(/[\s,]+/)
        .filter(Boolean)
        .map((id) => id.toUpperCase()),
    ),
  ];
  const parents = items.filter(
    (i) => i.kind === (kind === "Task" ? "Epic" : "Initiative"),
  );
  const body = {
    kind,
    title,
    description,
    parentId: kind === "Initiative" ? null : parentId || parents[0]?.id || null,
    ...(kind === "Task"
      ? {
          state,
          dueDate: dueDate || null,
        }
      : {}),
    ...(!initial ||
    JSON.stringify(taskIds(dependencies)) !==
      JSON.stringify(initial.dependencies ?? [])
      ? { dependencies: taskIds(dependencies) }
      : {}),
    ...(!initial ||
    JSON.stringify(taskIds(relatedTasks)) !==
      JSON.stringify(initial.relatedTasks ?? [])
      ? { relatedTasks: taskIds(relatedTasks) }
      : {}),
    labels: withPendingLabel(labels, pendingLabel),
    assignee: assignee || null,
  };
  const key = useRequestKey(body, draftKey);
  const readOnly = rank(role) < 1;
  return (
    <form
      id="work-item-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!readOnly) save(body, key);
      }}
    >
      {header &&
        createPortal(
          <>
            {kind !== "Task" && initial && (
              <p>
                State: {initial.state ?? "Concept"} (derived from descendant
                Tasks)
              </p>
            )}
            {kind === "Task" && (
              <label className={`header-state ${stateClass(state)}`}>
                State
                <select
                  aria-label="State"
                  disabled={busy || readOnly}
                  value={state}
                  onChange={(e) => setState(e.target.value as State)}
                >
                  {states.map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </label>
            )}
            {initial && (
              <button
                type="submit"
                form="work-item-form"
                className="primary"
                disabled={
                  busy || readOnly || (kind !== "Initiative" && !parents.length)
                }
              >
                {busy ? "Saving…" : "Save changes"}
              </button>
            )}
          </>,
          header,
        )}
      <fieldset disabled={busy || readOnly} className="item-fields">
        <div className="item-content">
          <label>
            Title
            <input
              required
              maxLength={200}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              autoFocus={!initial}
              placeholder="What needs to happen?"
            />
          </label>
          <section aria-label="Work item description">
            {editDescription && !readOnly ? (
              <MarkdownField
                label="Description"
                value={description}
                onChange={setDescription}
                maxLength={20000}
                disabled={busy}
              />
            ) : (
              <>
                <div className="editor-toolbar">
                  <span>Description</span>
                  {!readOnly && (
                    <button
                      type="button"
                      className="quiet"
                      onClick={() => setEditDescription(true)}
                    >
                      Edit description
                    </button>
                  )}
                </div>
                <Content>{description || "*No description yet.*"}</Content>
              </>
            )}
          </section>
        </div>
        <div className="item-properties">
          <h3>Details</h3>
          {!initial && (
            <label>
              Type
              <select
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value as Kind);
                  setParent("");
                }}
              >
                {kinds
                  .filter((k) => rank(role) > 0 || k === "Task")
                  .map((k) => (
                    <option key={k}>{k}</option>
                  ))}
              </select>
            </label>
          )}
          {kind !== "Initiative" && (
            <label>
              {kind === "Task" ? "Epic" : "Initiative"}
              <select
                required
                value={parentId || parents[0]?.id || ""}
                onChange={(e) => setParent(e.target.value)}
              >
                <option value="" disabled>
                  Select parent
                </option>
                {parents.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.id} · {p.title}
                  </option>
                ))}
              </select>
              {!readOnly &&
                (() => {
                  const selected = parents.find(
                    (p) => p.id === (parentId || parents[0]?.id),
                  );
                  return selected ? (
                    <span className="selected-parent-link">
                      <TicketLink id={selected.id}>{selected.title}</TicketLink>
                    </span>
                  ) : null;
                })()}
              {!parents.length && (
                <small>
                  Create a{" "}
                  {kind === "Task" ? "parent epic" : "parent initiative"} first.
                </small>
              )}
            </label>
          )}
          <AssigneePicker
            project={project}
            principal={assignee}
            assigneeName={
              initial?.assignee === assignee ? initial.assigneeName : undefined
            }
            onChange={setAssignee}
            readOnly={readOnly}
          />
          <LabelEditor
            labels={labels}
            pending={pendingLabel}
            setLabels={setLabels}
            setPending={setPendingLabel}
            suggestions={labelOptions}
            readOnly={readOnly}
          />
          <section aria-label="Work item scheduling and links">
            {kind === "Task" && (
              <label>
                Due date (optional)
                <input
                  type="date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                />
              </label>
            )}
            <label>
              Depends on work items
              <input
                value={dependencies}
                onChange={(e) => setDependencies(e.target.value)}
                placeholder="ROOT-3, PT-7"
                list="task-link-options"
              />
            </label>
            <small>Prerequisite IDs, separated by commas.</small>
            <label>
              Related work items
              <input
                value={relatedTasks}
                onChange={(e) => setRelatedTasks(e.target.value)}
                placeholder="ROOT-4"
                list="task-link-options"
              />
            </label>
            <small>Context IDs, separated by commas.</small>
            <datalist id="task-link-options">
              {items
                .filter((i) => i.id !== initial?.id)
                .map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.title}
                  </option>
                ))}
            </datalist>
            {!readOnly &&
              [...taskIds(dependencies), ...taskIds(relatedTasks)].length >
                0 && (
                <p className="task-links">
                  {[
                    ...new Set([
                      ...taskIds(dependencies),
                      ...taskIds(relatedTasks),
                    ]),
                  ].map((id) => (
                    <TicketLink key={id} id={id}>
                      {id}
                    </TicketLink>
                  ))}
                </p>
              )}
          </section>
        </div>
        {(!initial || !header) && (
          <div className="form-actions">
            <button
              className="primary"
              disabled={
                busy || !!readOnly || (kind !== "Initiative" && !parents.length)
              }
            >
              <Check size={16} />
              {busy ? "Saving…" : initial ? "Save changes" : "Create work item"}
            </button>
          </div>
        )}
      </fieldset>
      {readOnly && (
        <section
          className="readonly-ticket-references"
          aria-label="Ticket references"
        >
          {kind !== "Initiative" &&
            (() => {
              const parent = parents.find(
                (p) => p.id === (parentId || parents[0]?.id),
              );
              return parent ? (
                <p>
                  {kind === "Task" ? "Epic" : "Initiative"}:{" "}
                  <TicketLink id={parent.id}>{parent.title}</TicketLink>
                </p>
              ) : null;
            })()}
          {[
            ...new Set([...taskIds(dependencies), ...taskIds(relatedTasks)]),
          ].map((id) => (
            <TicketLink key={id} id={id}>
              {id}
            </TicketLink>
          ))}
        </section>
      )}
    </form>
  );
}
function DocForm({
  initial,
  docs,
  save,
  busy,
  cancel,
}: {
  initial?: Document & { content: string };
  docs: Document[];
  save: (body: any, key: string) => void;
  busy: boolean;
  cancel?: () => void;
}) {
  const draftKey = `document:${initial?.id ?? "new"}`;
  const [title, setTitle] = useDraftState(
    draftKey + ":title",
    initial?.title ?? "",
  );
  const [content, setContent] = useDraftState(
    draftKey + ":content",
    initial?.content ?? "",
  );
  const [parentId, setParent] = useDraftState(draftKey + ":parentId", "");
  const [isPublic, setPublic] = useDraftState(
    draftKey + ":isPublic",
    initial?.public ?? false,
  );
  const body = { title, content, public: isPublic, parentId: parentId || null };
  const key = useRequestKey(body, draftKey);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save(body, key);
      }}
    >
      <label>
        Page title
        <input
          required
          value={title}
          maxLength={200}
          onChange={(e) => setTitle(e.target.value)}
          autoFocus
        />
      </label>
      {!initial && (
        <label>
          Parent page
          <select value={parentId} onChange={(e) => setParent(e.target.value)}>
            <option value="">Top level</option>
            {docs.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="checkbox-label">
        <input
          type="checkbox"
          checked={isPublic}
          disabled={busy}
          onChange={(e) => setPublic(e.target.checked)}
        />{" "}
        Public
      </label>
      <p className="muted">Anyone with the link can read a public page.</p>
      <MarkdownField
        label="Page content"
        value={content}
        onChange={setContent}
        maxLength={100000}
        disabled={busy}
      />
      <div className="form-actions">
        {cancel && (
          <button type="button" className="secondary" onClick={cancel}>
            Cancel
          </button>
        )}
        <button className="primary" disabled={busy}>
          <Check size={16} />
          {busy ? "Saving…" : "Save page"}
        </button>
      </div>
    </form>
  );
}
function MemberForm({
  project,
  save,
  busy,
}: {
  project: string;
  save: (body: any, key: string) => void;
  busy: boolean;
}) {
  const draftKey = "member-form";
  const [principal, setPrincipal] = useDraftState(draftKey + ":principal", "");
  const [role, setRole] = useDraftState<Role>(draftKey + ":role", "User");
  const body = { principal, role };
  const key = useRequestKey(body, draftKey);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save(body, key);
      }}
    >
      <UserPicker
        project={project}
        select={(user) => setPrincipal(user.principal)}
      />
      <label>
        Identity
        <input
          required
          value={principal}
          onChange={(e) => setPrincipal(e.target.value)}
          placeholder="cognito:<sub> or iam:<IAM role ARN>"
          autoFocus
        />
        <small>
          Use the stable Cognito subject or a registered IAM role ARN. Email
          addresses are not identities.
        </small>
      </label>
      <label>
        Role
        <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
          {roles.map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
      </label>
      <div className="form-actions">
        <button className="primary" disabled={busy}>
          Add member
        </button>
      </div>
    </form>
  );
}
function DocTree({
  documents,
  parent = null,
  selected,
  select,
  disabled,
}: {
  documents: Document[];
  disabled?: boolean;
  parent?: string | null;
  selected?: string;
  select: (doc: Document) => void;
}) {
  const children = documents.filter((document) => document.parentId === parent);
  if (children.length === 0) return null;
  return (
    <ul>
      {children.map((d) => (
        <li key={d.id}>
          <button
            disabled={disabled}
            className={selected === d.id ? "selected" : ""}
            aria-current={selected === d.id ? "page" : undefined}
            onClick={() => select(d)}
          >
            <FileText size={15} aria-hidden="true" />
            <span>{d.title}</span>
          </button>
          <DocTree
            documents={documents}
            disabled={disabled}
            parent={d.id}
            selected={selected}
            select={select}
          />
        </li>
      ))}
    </ul>
  );
}
const root = createRoot(document.getElementById("root")!);
if(!relayGitHubCallback()) initialize()
  .then((boot) => root.render(<App boot={boot} />))
  .catch((error) =>
    root.render(<App boot={{ authenticated: false, error: error.message }} />),
  );

function ProjectActivity({ project }: { project: string }) {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    all<AuditEvent>(`/projects/${project}/audit`)
      .then((items) => {
        if (active) setEvents(items.reverse());
      })
      .catch((e) => {
        if (active) setError(e.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [project]);
  const actions: Record<string, string> = {
    "project.created": "Created project",
    "project.slack_channels.updated": "Updated Slack project channels",
    "groups.reconciled": "Retried Cognito synchronization",
    "item.created": "Created work item",
    "item.updated": "Updated work item",
    "item.deleted": "Deleted work item",
    "document.created": "Created document",
    "document.updated": "Updated document",
    "document.deleted": "Deleted document",
    "membership.set": "Set membership",
    "membership.removed": "Removed membership",
    "repository.added": "Registered repository",
    "repository.updated": "Updated repository",
    "repository.removed": "Removed repository",
    "comment.updated": "Edited comment",
    "comment.created": "Commented on work item",
    "comment.reaction.created": "Recorded comment reaction",
    "comment.reaction.withdrawn": "Withdrew comment reaction",
  };
  return (
    <section
      className="admin-panel activity-list"
      aria-label="Project activity"
    >
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {loading ? (
        <p role="status">Loading activity…</p>
      ) : events.length === 0 ? (
        !error && (
          <EmptyState
            icon={History}
            title="No activity yet"
            description="Project changes will appear here."
            inset
          />
        )
      ) : (
        events.map((event, index) => {
          const record = event.after ?? event.before;
          const subject =
            event.targetName ??
            (record && typeof record === "object"
              ? "title" in record
                ? record.title
                : "repository" in record
                  ? record.repository
                  : "name" in record && typeof record.name === "string"
                    ? botIdentity(event.target, record.name)?.name
                    : undefined
              : undefined);
          return (
            <article key={`${event.at}/${index}`}>
              <span className="activity-icon">
                <History size={16} aria-hidden="true" />
              </span>
              <div className="activity-entry">
                <div className="activity-heading">
                  <h2>{actions[event.action] ?? event.action}</h2>
                  <time dateTime={event.at}>
                    {new Date(event.at).toLocaleString()}
                  </time>
                </div>
                <p className="activity-subject">
                  {typeof subject === "string" && subject ? (
                    <strong>
                      {event.action.startsWith("item.") &&
                      parseDirectLink(itemLink(event.target)) ? (
                        <TicketLink id={event.target}>{subject}</TicketLink>
                      ) : (
                        subject
                      )}
                    </strong>
                  ) : (
                    <code>{event.target}</code>
                  )}
                  <Byline
                    attribution={event.attribution}
                    principal={event.principal}
                  />
                </p>
                <details>
                  <summary>Audit details</summary>
                  <pre className="markdown-source">
                    {JSON.stringify(event, null, 2)}
                  </pre>
                </details>
              </div>
            </article>
          );
        })
      )}
    </section>
  );
}

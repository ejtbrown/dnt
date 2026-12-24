import { useId, useState, type ReactNode } from "react";
import { ArrowUpRight, ChevronRight, Layers, Plus, Search } from "lucide-react";
import type { State, WorkItem } from "../shared/model.js";
import { LabelChips } from "./item-labels.js";
import { EmptyState } from "./empty-state.js";
import { TicketLink } from "./ticket-link.js";

type OpenItem = (item: WorkItem) => void;

function PlanningState({
  state,
  derived,
}: {
  state: State;
  derived?: boolean;
}) {
  return (
    <span
      className={`state-pill ${state.toLowerCase().replaceAll(" ", "-")}`}
      title={derived ? "Derived from descendant tasks" : undefined}
    >
      {state}
    </span>
  );
}

function PlanningGroup({
  item,
  childCount,
  childLabel,
  query,
  expanded,
  toggleGroup,
  openItem,
  children,
}: {
  item: WorkItem;
  childCount: number;
  childLabel: string;
  query: string;
  expanded: boolean;
  toggleGroup: (id: string) => void;
  openItem: OpenItem;
  children: ReactNode;
}) {
  const contentId = useId();
  const [collapsedQuery, setCollapsedQuery] = useState("");
  const open = query ? collapsedQuery !== query : expanded;

  return (
    <section className={`planning-group planning-${item.kind.toLowerCase()}`}>
      <div className="planning-group-header">
        <button
          type="button"
          className="planning-toggle"
          aria-label={`${item.kind} ${item.id}: ${item.title}`}
          aria-expanded={open}
          aria-controls={contentId}
          onClick={() => {
            if (query) setCollapsedQuery(open ? query : "");
            else toggleGroup(item.id);
          }}
        >
          <ChevronRight size={17} aria-hidden="true" />
        </button>
        <span className="planning-identity">
          <span className="planning-meta">
            {item.kind} <span aria-hidden="true">·</span> <code>{item.id}</code>
          </span>
          <strong>
            <TicketLink id={item.id}>{item.title}</TicketLink>
          </strong>
          <LabelChips labels={item.labels} />
        </span>
        <div className="planning-group-meta">
          <span className="planning-child-count">
            {childCount} {childLabel}
          </span>
          <PlanningState state={item.state ?? "Concept"} derived />
        </div>
        <button
          type="button"
          className="icon planning-open"
          aria-label={`Open ${item.id}: ${item.title}`}
          title="Open work item"
          onClick={() => openItem(item)}
        >
          <ArrowUpRight size={17} aria-hidden="true" />
        </button>
      </div>
      <div id={contentId} className="planning-children" hidden={!open}>
        {children}
      </div>
    </section>
  );
}

export function PlanningHierarchy({
  items,
  matches,
  query,
  canWrite,
  openItem,
  newItem,
  clearSearch,
}: {
  items: WorkItem[];
  matches: WorkItem[];
  query: string;
  canWrite: boolean;
  openItem: OpenItem;
  newItem: () => void;
  clearSearch: () => void;
}) {
  const [collapsed, setCollapsed] = useState(() => new Set<string>());
  function toggleGroup(id: string) {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  const childrenByParent = new Map<string, WorkItem[]>();
  for (const item of items) {
    if (!item.parentId) continue;
    const siblings = childrenByParent.get(item.parentId) ?? [];
    siblings.push(item);
    childrenByParent.set(item.parentId, siblings);
  }
  const matchingIds = new Set(matches.map((item) => item.id));
  const initiatives = items
    .filter((item) => item.kind === "Initiative")
    .map((initiative) => {
      const contextual = !query || matchingIds.has(initiative.id);
      const epics = (childrenByParent.get(initiative.id) ?? [])
        .filter((item) => item.kind === "Epic")
        .flatMap((epic) => {
          const showEpic = contextual || matchingIds.has(epic.id);
          const tasks = (childrenByParent.get(epic.id) ?? []).filter(
            (item) =>
              item.kind === "Task" && (showEpic || matchingIds.has(item.id)),
          );
          return showEpic || tasks.length ? [{ epic, tasks }] : [];
        });
      return { initiative, epics, visible: contextual || epics.length > 0 };
    })
    .filter(({ visible }) => visible);

  return (
    <section className="planning-hierarchy" aria-label="Planning hierarchy">
      {initiatives.map(({ initiative, epics }) => (
        <PlanningGroup
          key={initiative.id}
          item={initiative}
          query={query}
          expanded={!collapsed.has(initiative.id)}
          toggleGroup={toggleGroup}
          openItem={openItem}
          childCount={epics.length}
          childLabel={epics.length === 1 ? "epic" : "epics"}
        >
          {epics.map(({ epic, tasks }) => (
            <PlanningGroup
              key={epic.id}
              item={epic}
              query={query}
              expanded={!collapsed.has(epic.id)}
              toggleGroup={toggleGroup}
              openItem={openItem}
              childCount={tasks.length}
              childLabel={tasks.length === 1 ? "task" : "tasks"}
            >
              {tasks.length ? (
                tasks.map((task) => (
                  <div className="hierarchy-task" key={task.id}>
                    <span className="planning-identity">
                      <code className="planning-meta">{task.id}</code>
                      <strong>
                        <TicketLink id={task.id}>{task.title}</TicketLink>
                      </strong>
                      <LabelChips labels={task.labels} />
                    </span>
                    <PlanningState state={task.state ?? "Concept"} />
                    <button
                      type="button"
                      className="icon ticket-open"
                      aria-label={`Open ${task.id}: ${task.title}`}
                      title="Open in this tab"
                      onClick={() => openItem(task)}
                    >
                      <ArrowUpRight size={15} aria-hidden="true" />
                    </button>
                  </div>
                ))
              ) : (
                <p className="planning-empty">No tasks in this epic.</p>
              )}
            </PlanningGroup>
          ))}
          {!epics.length && (
            <p className="planning-empty">No epics in this initiative.</p>
          )}
        </PlanningGroup>
      ))}
      {initiatives.length === 0 && (
        <EmptyState
          icon={query ? Search : Layers}
          title={query ? "No matching work items" : "No initiatives yet"}
          description={
            query
              ? "Search by work item title, ID, or label."
              : canWrite
                ? "Create an initiative, then organize its epics and tasks."
                : "Initiatives will appear here as work is added to the project."
          }
        >
          {query ? (
            <button className="secondary" type="button" onClick={clearSearch}>
              Clear search
            </button>
          ) : (
            canWrite && (
              <button className="primary" type="button" onClick={newItem}>
                <Plus size={17} aria-hidden="true" /> New work item
              </button>
            )
          )}
        </EmptyState>
      )}
    </section>
  );
}

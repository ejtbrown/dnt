import { useId, useState, type ReactNode } from "react";
import {
  ArrowUpRight,
  CalendarDays,
  ChevronRight,
  UserRound,
} from "lucide-react";
import type { WorkItem } from "../shared/model.js";
import { LabelChips } from "./item-labels.js";
import { TicketLink } from "./ticket-link.js";

const calendarDate = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

type EpicGroup = { epic?: WorkItem; key: string; tasks: WorkItem[] };
type InitiativeGroup = {
  initiative?: WorkItem;
  key: string;
  epics: EpicGroup[];
};

/** Group only tasks actually visible in this column. Preserve orphaned tasks if
 * a parent is missing from the current response, rather than hiding work. */
export function groupBoardTasks(
  items: WorkItem[],
  tasks: WorkItem[],
): InitiativeGroup[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const result = new Map<string, InitiativeGroup>();
  for (const task of tasks) {
    const proposedEpic = task.parentId ? byId.get(task.parentId) : undefined;
    const epic = proposedEpic?.kind === "Epic" ? proposedEpic : undefined;
    const proposedInitiative = epic?.parentId
      ? byId.get(epic.parentId)
      : undefined;
    const initiative =
      proposedInitiative?.kind === "Initiative"
        ? proposedInitiative
        : undefined;
    const key = initiative?.id ?? "unavailable-initiative";
    let group = result.get(key);
    if (!group) {
      group = { key, initiative, epics: [] };
      result.set(key, group);
    }
    const epicKey = epic?.id ?? task.parentId ?? "unavailable-epic";
    let epicGroup = group.epics.find((e) => e.key === epicKey);
    if (!epicGroup) {
      epicGroup = { key: epicKey, epic, tasks: [] };
      group.epics.push(epicGroup);
    }
    epicGroup.tasks.push(task);
  }
  const order = (i?: WorkItem) => i?.ordinal ?? Number.MAX_SAFE_INTEGER;
  const groups = [...result.values()].sort(
    (a, b) => order(a.initiative) - order(b.initiative),
  );
  for (const group of groups)
    group.epics.sort((a, b) => order(a.epic) - order(b.epic));
  return groups;
}

function BoardGroup({
  item,
  kind,
  query,
  children,
}: {
  item?: WorkItem;
  kind: "Initiative" | "Epic";
  query: string;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(true);
  const [collapsedQuery, setCollapsedQuery] = useState("");
  const open = query ? query !== collapsedQuery : expanded;
  const contentId = useId();
  return (
    <section
      className={`board-group board-${kind.toLowerCase()}`}
      aria-label={
        item ? `${kind} ${item.id}` : `Unavailable ${kind.toLowerCase()}`
      }
    >
      <div className="board-group-header">
        <button
          type="button"
          className="icon board-group-toggle"
          aria-label={`${open ? "Collapse" : "Expand"} ${kind.toLowerCase()} ${item?.id ?? "unavailable"}`}
          aria-expanded={open}
          aria-controls={contentId}
          onClick={() =>
            query
              ? setCollapsedQuery(open ? query : "")
              : setExpanded(!expanded)
          }
        >
          <ChevronRight size={15} aria-hidden="true" />
        </button>
        <div className="board-group-identity">
          <small>
            {kind}
            {item && (
              <>
                {" "}
                · <code>{item.id}</code>
              </>
            )}
          </small>
          {item ? (
            <strong>
              <TicketLink id={item.id}>{item.title}</TicketLink>
            </strong>
          ) : (
            <strong>Parent unavailable</strong>
          )}
        </div>
      </div>
      <div className="board-group-children" id={contentId} hidden={!open}>
        {children}
      </div>
    </section>
  );
}

export function BoardHierarchy({
  items,
  tasks,
  query,
  canDrag,
  openItem,
}: {
  items: WorkItem[];
  tasks: WorkItem[];
  query: string;
  canDrag: boolean;
  openItem: (item: WorkItem) => void;
}) {
  return groupBoardTasks(items, tasks).map(({ key, initiative, epics }) => (
    <BoardGroup key={key} item={initiative} kind="Initiative" query={query}>
      {epics.map(({ key, epic, tasks }) => (
        <BoardGroup key={key} item={epic} kind="Epic" query={query}>
          {tasks.map((item) => {
            const assignee =
              item.assigneeName ?? (item.assignee ? "Assigned" : "Unassigned");
            return (
              <article
                key={item.id}
                className="task-card"
                draggable={canDrag}
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", item.id);
                }}
              >
                <div className="card-top">
                  <span>{item.id}</span>
                  <button
                    type="button"
                    className="icon ticket-open"
                    aria-label={`Open ${item.id}: ${item.title} · ${assignee}`}
                    title="Open in this tab"
                    onClick={() => openItem(item)}
                  >
                    <ArrowUpRight size={14} aria-hidden="true" />
                  </button>
                </div>
                <h3>
                  <TicketLink id={item.id}>{item.title}</TicketLink>
                </h3>
                <LabelChips labels={item.labels} />
                <div className="card-footer">
                  {item.dueDate && (
                    <span>
                      <CalendarDays size={13} aria-hidden="true" />
                      <time dateTime={item.dueDate} title={item.dueDate}>
                        Due {calendarDate.format(new Date(item.dueDate))}
                      </time>
                    </span>
                  )}
                  <span>
                    <UserRound size={13} aria-hidden="true" />
                    {assignee}
                  </span>
                </div>
              </article>
            );
          })}
        </BoardGroup>
      ))}
    </BoardGroup>
  ));
}

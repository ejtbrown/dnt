import { useId, useMemo, useState } from "react";
import { AlertCircle, ArrowUpRight, GitFork, List } from "lucide-react";
import type { WorkItem } from "../shared/model.js";
import { itemLink } from "../shared/links.js";
import { EmptyState } from "./empty-state.js";
import {
  buildDependencyGraph,
  dependencyToneLabels,
  type DependencyNode,
  type DependencyTone,
} from "./dependency-graph.js";
import "./dependency-view.css";

const NODE_WIDTH = 242;
const NODE_HEIGHT = 132;
const COLUMN_GAP = 78;
const ROW_GAP = 22;
const INSET = 22;
const tones = Object.keys(dependencyToneLabels) as DependencyTone[];

function layoutGraph(items: WorkItem[]) {
  const graph = buildDependencyGraph(items);
  const positions = new Map<string, { x: number; y: number; row: number }>();
  const prerequisites = new Map<string, string[]>();
  const connected = new Set<string>();
  const columns = new Map<number, DependencyNode[]>();
  const tonesById = new Map(
    graph.nodes.map((node) => [node.item.id, node.tone]),
  );

  for (const edge of graph.edges) {
    connected.add(edge.from);
    connected.add(edge.to);
    const parents = prerequisites.get(edge.to) ?? [];
    parents.push(edge.from);
    prerequisites.set(edge.to, parents);
  }
  for (const node of graph.nodes) {
    const column = columns.get(node.column) ?? [];
    column.push(node);
    columns.set(node.column, column);
  }

  const rowOfFirstPrerequisite = (node: DependencyNode) =>
    (prerequisites.get(node.item.id) ?? []).reduce(
      (first, id) => Math.min(first, positions.get(id)?.row ?? first),
      Number.MAX_SAFE_INTEGER,
    );
  const orderedColumns = [...columns].sort(([a], [b]) => a - b);
  const nodes = orderedColumns.flatMap(([column, columnNodes]) => {
    columnNodes.sort(
      (a, b) =>
        Number(connected.has(b.item.id)) - Number(connected.has(a.item.id)) ||
        rowOfFirstPrerequisite(a) - rowOfFirstPrerequisite(b) ||
        a.row - b.row,
    );
    columnNodes.forEach((node, row) => {
      positions.set(node.item.id, {
        x: INSET + column * (NODE_WIDTH + COLUMN_GAP),
        y: INSET + row * (NODE_HEIGHT + ROW_GAP),
        row,
      });
    });
    return columnNodes;
  });

  return {
    nodes,
    listNodes: [
      ...nodes.filter(({ item }) => connected.has(item.id)),
      ...nodes.filter(({ item }) => !connected.has(item.id)),
    ],
    edges: graph.edges,
    positions,
    prerequisites,
    tonesById,
    width:
      INSET * 2 +
      NODE_WIDTH +
      52 +
      Math.max(0, orderedColumns.at(-1)?.[0] ?? 0) * (NODE_WIDTH + COLUMN_GAP),
    height:
      INSET * 2 +
      NODE_HEIGHT +
      (Math.max(1, ...orderedColumns.map(([, column]) => column.length)) - 1) *
        (NODE_HEIGHT + ROW_GAP),
  };
}

function stateLabel({ item, tone }: DependencyNode) {
  return tone === "other"
    ? (item.state ?? dependencyToneLabels.other)
    : dependencyToneLabels[tone];
}

export function DependencyView({ items }: { items: WorkItem[] }) {
  const {
    nodes,
    listNodes,
    edges,
    positions,
    prerequisites,
    tonesById,
    width,
    height,
  } = useMemo(() => layoutGraph(items), [items]);
  const marker = `dependency-arrow-${useId().replaceAll(":", "")}`;
  const [view, setView] = useState<"diagram" | "list">("diagram");
  const upstreamRisk = nodes.filter(({ tone }) =>
    tone.startsWith("blocked-"),
  ).length;

  return (
    <section className="dependency-view" aria-label="Project dependency graph">
      {nodes.length === 0 ? (
        <EmptyState
          icon={GitFork}
          title="No active work items"
          description="Prerequisite links appear here as work is planned."
          inset
        />
      ) : (
        <>
          <div className="dependency-toolbar">
            <dl className="dependency-metrics">
              <div>
                <dt>Active work items</dt>
                <dd>{nodes.length}</dd>
              </div>
              <div>
                <dt>Prerequisite links</dt>
                <dd>{edges.length}</dd>
              </div>
              <div>
                <dt>Upstream risk</dt>
                <dd className={upstreamRisk ? "attention-number" : undefined}>
                  {upstreamRisk}
                </dd>
              </div>
            </dl>
            <div
              role="group"
              className="segmented"
              aria-label="Dependency view mode"
            >
              <button
                type="button"
                className={view === "diagram" ? "selected" : ""}
                aria-pressed={view === "diagram"}
                onClick={() => setView("diagram")}
              >
                <GitFork size={15} aria-hidden="true" /> Diagram
              </button>
              <button
                type="button"
                className={view === "list" ? "selected" : ""}
                aria-pressed={view === "list"}
                onClick={() => setView("list")}
              >
                <List size={16} aria-hidden="true" /> List
              </button>
            </div>
          </div>
          {nodes.some((node) => node.cycle) && (
            <p className="dependency-notice" role="status">
              <AlertCircle size={16} aria-hidden="true" />A dependency cycle
              needs to be resolved before planning execution order.
            </p>
          )}
          {nodes.some((node) => node.externalDependencies) && (
            <p className="dependency-notice">
              <AlertCircle size={16} aria-hidden="true" />
              Some prerequisites are outside this project or unavailable. Their
              states are unknown.
            </p>
          )}
          {view === "diagram" ? (
            <>
              <p className="dependency-guide">
                Arrows point from a prerequisite to the work that depends on it.
                Scroll to explore the diagram.
              </p>
              <ul
                className="dependency-legend"
                aria-label="Dependency color legend"
              >
                {tones.map((tone) => (
                  <li key={tone} className={`dependency-tone-${tone}`}>
                    <span className="dependency-swatch" aria-hidden="true" />
                    {dependencyToneLabels[tone]}
                  </li>
                ))}
              </ul>
              <div
                className="dependency-canvas"
                role="region"
                tabIndex={0}
                aria-label="Scrollable dependency diagram"
              >
                <div className="dependency-map" style={{ width, height }}>
                  <svg
                    width={width}
                    height={height}
                    className="dependency-lines"
                    aria-hidden="true"
                  >
                    <defs>
                      {tones.map((tone) => (
                        <marker
                          key={tone}
                          className={`dependency-tone-${tone}`}
                          id={`${marker}-${tone}`}
                          viewBox="0 0 10 10"
                          refX="9"
                          refY="5"
                          markerWidth="6"
                          markerHeight="6"
                          orient="auto"
                        >
                          <path d="M 0 0 L 10 5 L 0 10 z" />
                        </marker>
                      ))}
                    </defs>
                    {edges.map(({ from, to }) => {
                      const a = positions.get(from)!;
                      const b = positions.get(to)!;
                      const tone = tonesById.get(from)!;
                      const sameColumn = a.x === b.x;
                      const startX = a.x + NODE_WIDTH;
                      const startY = a.y + NODE_HEIGHT / 2;
                      const endX = sameColumn ? b.x + NODE_WIDTH + 4 : b.x - 4;
                      const endY = b.y + NODE_HEIGHT / 2;
                      const bend = sameColumn
                        ? startX + 40
                        : (startX + endX) / 2;
                      return (
                        <path
                          key={`${from}/${to}`}
                          className={`dependency-edge dependency-tone-${tone}`}
                          d={
                            from === to
                              ? `M ${startX} ${startY - 18} C ${startX + 48} ${startY - 48}, ${startX + 48} ${startY + 48}, ${endX} ${endY + 18}`
                              : `M ${startX} ${startY} C ${bend} ${startY}, ${bend} ${endY}, ${endX} ${endY}`
                          }
                          markerEnd={`url(#${marker}-${tone})`}
                        />
                      );
                    })}
                  </svg>
                  {nodes.map((node) => {
                    const { item, tone, cycle, externalDependencies } = node;
                    const { x, y } = positions.get(item.id)!;
                    return (
                      <a
                        key={item.id}
                        href={itemLink(item.id)}
                        className={`dependency-node dependency-tone-${tone}`}
                        style={{
                          left: x,
                          top: y,
                          width: NODE_WIDTH,
                          height: NODE_HEIGHT,
                        }}
                      >
                        <span className="dependency-node-header">
                          <code>{item.id}</code>
                          <span>{item.kind}</span>
                          <ArrowUpRight size={14} aria-hidden="true" />
                        </span>
                        <strong
                          className="dependency-node-title"
                          title={item.title}
                        >
                          {item.title}
                        </strong>
                        <span className="dependency-node-state">
                          {stateLabel(node)}
                        </span>
                        {(cycle || externalDependencies > 0) && (
                          <span className="dependency-node-alert">
                            {cycle && "Cycle"}
                            {cycle && externalDependencies > 0 && " · "}
                            {externalDependencies > 0 &&
                              `${externalDependencies} external / unavailable`}
                          </span>
                        )}
                      </a>
                    );
                  })}
                </div>
              </div>
            </>
          ) : (
            <ul
              className="dependency-list"
              aria-label="Work item prerequisites"
            >
              {listNodes.map((node) => {
                const { item, tone, cycle, externalDependencies } = node;
                const parents = prerequisites.get(item.id);
                return (
                  <li key={item.id} className={`dependency-tone-${tone}`}>
                    <a
                      href={itemLink(item.id)}
                      className="dependency-list-title"
                    >
                      <code>{item.id}</code>
                      <strong>{item.title}</strong>
                      <ArrowUpRight size={15} aria-hidden="true" />
                    </a>
                    <div className="dependency-list-meta">
                      <span>{item.kind}</span>
                      <span className="dependency-node-state">
                        {stateLabel(node)}
                      </span>
                    </div>
                    <p className="dependency-list-prerequisites">
                      <strong>Visible prerequisites</strong>
                      {parents?.length ? (
                        <span>
                          {parents.map((id) => (
                            <a key={id} href={itemLink(id)}>
                              {id}
                            </a>
                          ))}
                        </span>
                      ) : (
                        <span>None</span>
                      )}
                    </p>
                    {(cycle || externalDependencies > 0) && (
                      <p className="dependency-list-alert">
                        {cycle && "Dependency cycle"}
                        {cycle && externalDependencies > 0 && " · "}
                        {externalDependencies > 0 &&
                          `${externalDependencies} outside project or unavailable (state unknown)`}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

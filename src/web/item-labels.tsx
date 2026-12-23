import { useEffect, useId, useRef } from "react";
import { X } from "lucide-react";
import { itemLabels, type WorkItem } from "../shared/model.js";

export function projectLabels(items: WorkItem[]) {
  const labels = new Map<string, string>();
  for (const item of items)
    for (const label of item.labels ?? [])
      if (!labels.has(label.toLowerCase()))
        labels.set(label.toLowerCase(), label);
  return [...labels.values()].sort((a, b) => a.localeCompare(b));
}

export function LabelChips({
  labels = [],
  remove,
}: {
  labels?: string[];
  remove?: (label: string) => void;
}) {
  if (!labels.length) return null;
  return (
    <span className="item-labels" aria-label="Ticket labels">
      {labels.map((label) => (
        <span key={label} className="item-label">
          {label}
          {remove && (
            <button
              type="button"
              aria-label={`Remove label ${label}`}
              onClick={() => remove(label)}
            >
              <X size={13} aria-hidden="true" />
            </button>
          )}
        </span>
      ))}
    </span>
  );
}

export function withPendingLabel(labels: string[], pending: string) {
  const next = pending.trim();
  return next &&
    !labels.some((label) => label.toLowerCase() === next.toLowerCase())
    ? [...labels, next]
    : labels;
}

export function LabelEditor({
  labels,
  pending,
  setLabels,
  setPending,
  suggestions,
  readOnly,
}: {
  labels: string[];
  pending: string;
  setLabels: (labels: string[]) => void;
  setPending: (value: string) => void;
  suggestions: string[];
  readOnly: boolean;
}) {
  const list = useId();
  const input = useRef<HTMLInputElement>(null);
  const next = withPendingLabel(labels, pending);
  const validation = itemLabels.safeParse(next);
  const message = validation.success ? "" : validation.error.issues[0].message;
  useEffect(() => {
    input.current?.setCustomValidity(message);
  }, [message]);
  function add() {
    if (!input.current?.reportValidity()) return;
    setLabels(next);
    setPending("");
    input.current.focus();
  }
  return (
    <section aria-label="Work item labels">
      <label>
        Labels
        {!readOnly && (
          <input
            ref={input}
            list={list}
            maxLength={64}
            value={pending}
            placeholder="Add or choose a label"
            onChange={(event) => setPending(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                add();
              }
            }}
          />
        )}
      </label>
      {!readOnly && (
        <>
          <datalist id={list}>
            {suggestions
              .filter(
                (option) =>
                  !labels.some(
                    (label) => label.toLowerCase() === option.toLowerCase(),
                  ),
              )
              .map((option) => (
                <option key={option} value={option} />
              ))}
          </datalist>
          <button
            type="button"
            className="secondary"
            disabled={!pending.trim()}
            onClick={add}
          >
            Add label
          </button>
        </>
      )}
      <LabelChips
        labels={labels}
        remove={
          readOnly
            ? undefined
            : (removed) =>
                setLabels(labels.filter((label) => label !== removed))
        }
      />
      {readOnly && !labels.length && <span>None</span>}
    </section>
  );
}

import { ChevronDown, LockKeyhole } from "lucide-react";
import React, { useEffect, useRef, useState } from "react";
export type ProjectSignals = { attention: boolean; concept: boolean };
export function ProjectPicker({
  projects,
  value,
  disabled,
  signals,
  onOpen,
  onChange,
}: {
  projects: { slug: string; name: string; sessionLock?: string | null }[];
  onOpen: () => void;
  value: string;
  disabled: boolean;
  signals: Record<string, ProjectSignals | undefined>;
  onChange: (slug: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const close = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, []);
  const dots = (slug: string) => (
    <span className="project-signals">
      {slug && !signals[slug] && (
        <span
          title="Project status not loaded"
          aria-label="Project status not loaded"
        >
          ?
        </span>
      )}
      {signals[slug]?.attention && (
        <span
          className="project-dot attention"
          role="img"
          aria-label="Contains Needs Attention work"
          title="Needs Attention"
        />
      )}
      {signals[slug]?.concept && (
        <span
          className="project-dot concept"
          role="img"
          aria-label="Contains Concept work"
          title="Concept"
        />
      )}
    </span>
  );
  return (
    <div
      className="project-picker"
      ref={root}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="project-switch"
        aria-label="Project"
        value={value}
        disabled={disabled || projects.length === 0}
        aria-expanded={open}
        aria-controls="project-options"
        onClick={() => {
          if (!open) onOpen();
          setOpen(!open);
        }}
      >
        <span>
          {projects.find((p) => p.slug === value)?.name ??
            (projects.length ? "Select project" : "No projects")}
        </span>
        {dots(value)}
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      {open && (
        <div
          id="project-options"
          className="project-options"
          aria-label="Projects"
        >
          {projects.map((p) => (
            <button
              key={p.slug}
              type="button"
              aria-current={p.slug === value ? "true" : undefined}
              onClick={() => {
                onChange(p.slug);
                setOpen(false);
                trigger.current?.focus();
              }}
            >
              <span>{p.name}</span>
              {p.sessionLock && (
                <LockKeyhole size={14} role="img" aria-label="Session locked" />
              )}
              {dots(p.slug)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

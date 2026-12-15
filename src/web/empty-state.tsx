import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

export function EmptyState({
  icon: Icon,
  title,
  description,
  heading: Heading = "h2",
  inset,
  children,
}: {
  icon: LucideIcon;
  title: string;
  description?: string;
  heading?: "h1" | "h2" | "h3";
  inset?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={inset ? "empty-state empty-state-inset" : "empty-state"}>
      <span className="empty-state-icon">
        <Icon size={22} aria-hidden="true" />
      </span>
      <Heading>{title}</Heading>
      {description && <p>{description}</p>}
      {children && <div className="empty-state-actions">{children}</div>}
    </div>
  );
}

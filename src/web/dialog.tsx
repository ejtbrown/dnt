import React, { useId, useLayoutEffect, useRef } from "react";
import { X } from "lucide-react";

export function Dialog({
  title,
  itemLabel,
  children,
  close,
  className,
  actionsRef,
}: {
  actionsRef?: React.Ref<HTMLDivElement>;
  title: string;
  itemLabel?: string;
  className?: string;
  children: React.ReactNode;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      className={className}
      aria-labelledby={titleId}
    >
      <div className="dialog-title">
        <div className="dialog-heading">
          {itemLabel && <span className="item-reference">{itemLabel}</span>}
          <h2 id={titleId}>{title}</h2>
        </div>
        {actionsRef && <div className="item-header-actions" ref={actionsRef} />}
        <button className="icon" aria-label="Close dialog" onClick={close}>
          <X size={20} />
        </button>
      </div>
      <div className="dialog-body">{children}</div>
    </dialog>
  );
}

import { useEffect, useId, useRef, type ButtonHTMLAttributes, type ReactNode } from "react";

export function Button({ variant = "primary", type = "button", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "outline" | "destructive" }) {
  return <button {...props} type={type} data-variant={variant} />;
}

export function ConfirmDialog({ open, title, description, confirmLabel, cancelLabel, pending, onCancel, onConfirm, children }: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel: string;
  pending?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  children?: ReactNode;
}) {
  const node = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    if (open && !node.current?.open) {
      node.current?.showModal();
      cancel.current?.focus();
    } else if (!open && node.current?.open) {
      node.current.close();
    }
  }, [open]);

  return <dialog ref={node} className="confirm-dialog" role="alertdialog" aria-labelledby={titleId} aria-describedby={descriptionId} onCancel={(event) => {
    event.preventDefault();
    if (!pending) onCancel();
  }}><h2 id={titleId}>{title}</h2><p id={descriptionId}>{description}</p>{children}<div className="confirm-actions">
    <button ref={cancel} type="button" data-variant="outline" disabled={pending} onClick={onCancel}>{cancelLabel}</button>
    <Button variant="destructive" disabled={pending} onClick={onConfirm}>{confirmLabel}</Button>
  </div></dialog>;
}

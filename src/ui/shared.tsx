import {
  useEffect,
  useRef,
  useId,
  useState,
  cloneElement,
  isValidElement,
  type ReactNode,
} from "react";
import { ArrowUpRight, X, type LucideIcon } from "lucide-react";
import { useCoversBrowser } from "./browser-state";
import { useApp } from "./context";

/** Keep action failures in the modal, where they can be seen and announced. */
export function useDialogAction() {
  const { notify } = useApp();
  const [error, setError] = useState("");
  return {
    error,
    clearError: () => setError(""),
    run: async (fn: () => Promise<unknown>, success?: string) => {
      setError("");
      try {
        await fn();
        if (success) notify(success);
        return true;
      } catch (e) {
        setError(
          e instanceof Error ? e.message : "Something went wrong. Try again.",
        );
        return false;
      }
    },
  };
}
export function IconButton({
  label,
  onClick,
  children,
  ...props
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      className="icon-button"
      title={label}
      aria-label={label}
      onClick={onClick}
      {...props}
    >
      {children}
    </button>
  );
}
export function PageTitle({
  title,
  description,
  action,
}: {
  eyebrow?: string;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="page-heading">
      <div>
        <h1>{title}</h1>
        <p className="muted">{description}</p>
      </div>
      {action}
    </div>
  );
}
export function Empty({
  icon: Icon,
  title,
  children,
  action,
}: {
  icon: LucideIcon;
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <div className="empty-icon">
        <Icon size={28} />
      </div>
      <h3>{title}</h3>
      <p>{children}</p>
      {action}
    </div>
  );
}
/**
 * An error or status in the app: small, two lines at most. The rest of a long
 * one opens on request, so it never pushes away what the student is doing.
 */
export function Message({
  text,
  tone = "error",
  as: Tag = "p",
  role,
}: {
  text: string;
  tone?: "error" | "quiet" | "plain";
  as?: "p" | "span";
  role?: "alert" | "status";
}) {
  const [open, setOpen] = useState(false);
  const long = text.length > 90;
  return (
    <Tag className={`message ${tone}`}>
      <span role={role} className={long && !open ? "message-cut" : undefined}>
        {text}
      </span>
      {long && (
        <button
          type="button"
          className="text-link"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "Less" : "More"}
        </button>
      )}
    </Tag>
  );
}
export function Dialog({
  title,
  children,
  onClose,
  error,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  error?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useCoversBrowser(true);
  useEffect(() => {
    // Return focus to the control that opened the dialog when it goes away.
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.showModal();
    return () => {
      ref.current?.close();
      requestAnimationFrame(() => {
        if (opener?.isConnected) opener.focus();
      });
    };
  }, []);
  return (
    <dialog ref={ref} onCancel={onClose}>
      <div className="dialog-heading">
        <h2>{title}</h2>
        <IconButton label="Close dialog" onClick={onClose}>
          <X size={20} />
        </IconButton>
      </div>
      {children}
      {error && <Message role="alert" text={error} />}
    </dialog>
  );
}
export function ExternalLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <a
      className="text-link"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
    >
      {children}
      <ArrowUpRight size={14} />
    </a>
  );
}
export function Field({
  label,
  children,
  hint,
}: {
  label: string;
  children: ReactNode;
  hint?: string;
}) {
  const generated = useId();
  const field = isValidElement<{ id?: string; "aria-describedby"?: string }>(
    children,
  )
    ? children
    : null;
  const id = field?.props.id ?? generated;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {field
        ? cloneElement(field, {
            id,
            "aria-describedby": hint
              ? `${id}-hint`
              : field.props["aria-describedby"],
          })
        : children}
      {hint && <small id={`${id}-hint`}>{hint}</small>}
    </div>
  );
}

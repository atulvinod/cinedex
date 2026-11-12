import clsx from "clsx";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useUi } from "../store";

export function Button({
  children,
  onClick,
  variant = "default",
  className,
  disabled,
  title,
  type = "button",
}: {
  children: ReactNode;
  onClick?: (e: React.MouseEvent) => void;
  variant?: "default" | "primary" | "ghost" | "danger";
  className?: string;
  disabled?: boolean;
  title?: string;
  type?: "button" | "submit";
}) {
  return (
    <button
      type={type}
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={clsx(
        "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors disabled:opacity-40",
        variant === "default" && "bg-zinc-800 text-zinc-100 hover:bg-zinc-700",
        variant === "primary" && "bg-violet-600 text-white hover:bg-violet-500",
        variant === "ghost" && "text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100",
        variant === "danger" && "bg-red-600/90 text-white hover:bg-red-500",
        className,
      )}
    >
      {children}
    </button>
  );
}

/** Fixed-position floating panel that closes on outside click or Escape, kept inside the viewport. */
export function Popover({
  x,
  y,
  onClose,
  children,
  className,
}: {
  x: number;
  y: number;
  onClose: () => void;
  children: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({
      left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)),
    });
  }, [x, y]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    // Defer so the click that opened the popover doesn't immediately close it.
    const t = setTimeout(() => {
      window.addEventListener("mousedown", onDown);
      window.addEventListener("contextmenu", onDown);
    });
    window.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(t);
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("contextmenu", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  return createPortal(
    <div
      ref={ref}
      data-overlay
      style={pos}
      className={clsx(
        "fixed z-50 rounded-lg border border-zinc-700/80 bg-zinc-900/95 shadow-2xl shadow-black/50 backdrop-blur",
        className,
      )}
      onClick={(e) => e.stopPropagation()}
    >
      {children}
    </div>,
    document.body,
  );
}

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  onClick?: () => void;
  danger?: boolean;
  disabled?: boolean;
  submenu?: MenuItem[];
  separator?: boolean;
}

export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <Popover x={x} y={y} onClose={onClose} className="min-w-52 py-1 text-sm">
      {items.map((item, i) =>
        item.separator ? (
          <div key={i} className="my-1 border-t border-zinc-800" />
        ) : (
          <div key={i} className="relative" onMouseEnter={() => setOpen(item.submenu ? i : null)}>
            <button
              disabled={item.disabled}
              onClick={() => {
                if (item.submenu) return;
                item.onClick?.();
                onClose();
              }}
              className={clsx(
                "flex w-full items-center gap-2.5 px-3 py-1.5 text-left hover:bg-zinc-800 disabled:opacity-40",
                item.danger ? "text-red-400" : "text-zinc-200",
              )}
            >
              <span className="flex w-4 justify-center text-zinc-400">{item.icon}</span>
              <span className="flex-1">{item.label}</span>
              {item.submenu && <span className="text-subtle">›</span>}
            </button>
            {item.submenu && open === i && (
              <div className="absolute left-full top-0 ml-1 min-w-44 rounded-lg border border-zinc-700/80 bg-zinc-900 py-1 shadow-2xl">
                {item.submenu.map((s, j) => (
                  <button
                    key={j}
                    onClick={() => {
                      s.onClick?.();
                      onClose();
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-zinc-800"
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        ),
      )}
    </Popover>
  );
}

export function Modal({ title, width = "max-w-md", children, onClose }: { title: string; width?: string; children: ReactNode; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return createPortal(
    // data-overlay: global keyboard shortcuts stand down while a dialog or menu is open.
    <div data-overlay className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onMouseDown={onClose}>
      <div
        className={clsx("w-full rounded-xl border border-zinc-700/80 bg-zinc-900 p-5 shadow-2xl", width)}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2 className="mb-3 text-base font-semibold text-zinc-100">{title}</h2>
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel = "Confirm",
  danger,
  onConfirm,
  onClose,
}: {
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal title={title} onClose={onClose}>
      <div className="text-sm text-zinc-400">{message}</div>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant={danger ? "danger" : "primary"}
          onClick={() => {
            onConfirm();
            onClose();
          }}
        >
          {confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}

export function Toasts() {
  const { toasts, dismissToast } = useUi();
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[60] flex flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          onClick={() => dismissToast(t.id)}
          className={clsx(
            "pointer-events-auto max-w-sm cursor-pointer rounded-lg border px-4 py-2.5 text-sm shadow-xl",
            t.kind === "error"
              ? "border-red-500/40 bg-red-950/90 text-red-100"
              : "border-zinc-700 bg-zinc-900/95 text-zinc-100",
          )}
        >
          {t.message}
        </div>
      ))}
    </div>
  );
}

export function EmptyState({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 py-20 text-center text-subtle">
      <div className="mb-1 text-subtle">{icon}</div>
      <div className="text-sm font-medium text-zinc-300">{title}</div>
      {children && <div className="max-w-sm text-sm">{children}</div>}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex items-end justify-between gap-4">
      <div className="min-w-0">
        <h1 className="truncate text-xl font-semibold text-zinc-50">{title}</h1>
        {subtitle && <div className="mt-0.5 text-[13px] text-zinc-400">{subtitle}</div>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

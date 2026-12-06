import clsx from "clsx";
import { Check, ChevronDown, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useUi } from "../store";

/** Bespoke Cinedex brand mark: cinema frame with a crisp play prism on an accent gradient. */
export function BrandMark({ size = "md" }: { size?: "sm" | "md" }) {
  return (
    <span
      aria-hidden="true"
      className={clsx(
        "relative inline-flex shrink-0 items-center justify-center bg-gradient-to-br from-violet-500 to-violet-700 text-white shadow-sm shadow-violet-950/60 ring-1 ring-inset ring-white/20",
        size === "sm" ? "size-[22px] rounded-md" : "size-7 rounded-lg",
      )}
    >
      <svg
        viewBox="0 0 20 20"
        fill="none"
        className={size === "sm" ? "size-3.5" : "size-4"}
      >
        {/* Subtle film sprocket marks on left and right edges */}
        <rect x="2.25" y="4.5" width="1.6" height="2.2" rx="0.6" fill="currentColor" opacity="0.55" />
        <rect x="2.25" y="8.9" width="1.6" height="2.2" rx="0.6" fill="currentColor" opacity="0.55" />
        <rect x="2.25" y="13.3" width="1.6" height="2.2" rx="0.6" fill="currentColor" opacity="0.55" />
        <rect x="16.15" y="4.5" width="1.6" height="2.2" rx="0.6" fill="currentColor" opacity="0.55" />
        <rect x="16.15" y="8.9" width="1.6" height="2.2" rx="0.6" fill="currentColor" opacity="0.55" />
        <rect x="16.15" y="13.3" width="1.6" height="2.2" rx="0.6" fill="currentColor" opacity="0.55" />
        {/* Crisp central play prism */}
        <path
          d="M7.6 5.85C7.6 5.26 8.25 4.9 8.75 5.21L13.7 8.36C14.16 8.65 14.16 9.35 13.7 9.64L8.75 12.79C8.25 13.1 7.6 12.74 7.6 12.15V5.85Z"
          fill="currentColor"
          transform="translate(0 1)"
        />
      </svg>
    </span>
  );
}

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
        "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-all duration-150 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-40",
        variant === "default" && "border border-zinc-700/70 bg-zinc-800/90 text-zinc-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] hover:border-zinc-600 hover:bg-zinc-700/90",
        variant === "primary" && "bg-violet-600 text-white shadow-sm shadow-violet-950/50 ring-1 ring-inset ring-white/15 hover:bg-violet-500",
        variant === "ghost" && "text-zinc-300 hover:bg-zinc-800/80 hover:text-zinc-100",
        variant === "danger" && "bg-red-600/90 text-white shadow-sm shadow-red-950/50 ring-1 ring-inset ring-white/15 hover:bg-red-500",
        className,
      )}
    >
      {children}
    </button>
  );
}

/** Custom dark dropdown replacing native OS `<select>` menus for visual consistency. */
export function SelectMenu<T extends string>({
  value,
  options,
  onChange,
  label,
  className,
}: {
  value: T;
  options: readonly [T, string][];
  onChange: (value: T) => void;
  label?: string;
  className?: string;
}) {
  const [anchor, setAnchor] = useState<{ x: number; y: number; width: number } | null>(null);
  const current = options.find(([v]) => v === value)?.[1] ?? value;
  return (
    <>
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={!!anchor}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAnchor({ x: r.left, y: r.bottom + 6, width: Math.max(r.width, 176) });
        }}
        className={clsx(
          "inline-flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/80 px-3 py-1.5 text-[13px] text-zinc-200 transition-colors hover:border-zinc-700 hover:bg-zinc-800/80 hover:text-zinc-50",
          className,
        )}
      >
        {label && <span className="text-subtle">{label}</span>}
        <span className="font-medium">{current}</span>
        <ChevronDown className={clsx("size-3.5 text-subtle transition-transform duration-150", anchor && "rotate-180")} />
      </button>
      {anchor && (
        <Popover x={anchor.x} y={anchor.y} onClose={() => setAnchor(null)} className="min-w-44 py-1 text-sm">
          <div role="listbox" style={{ minWidth: anchor.width }}>
            {options.map(([v, text]) => (
              <button
                key={v}
                type="button"
                role="option"
                aria-selected={v === value}
                onClick={() => {
                  onChange(v);
                  setAnchor(null);
                }}
                className={clsx(
                  "flex w-full items-center gap-2 px-3 py-1.5 text-left transition-colors hover:bg-zinc-800/80",
                  v === value ? "text-zinc-50" : "text-zinc-300",
                )}
              >
                <Check className={clsx("size-3.5 text-violet-400", v !== value && "invisible")} />
                <span className="flex-1">{text}</span>
              </button>
            ))}
          </div>
        </Popover>
      )}
    </>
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
        "animate-overlay-in surface-overlay fixed z-50 rounded-xl border border-zinc-700/80 bg-zinc-900/95 backdrop-blur-xl",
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
    <Popover x={x} y={y} onClose={onClose} className="min-w-52 p-1 text-sm">
      {items.map((item, i) =>
        item.separator ? (
          <div key={i} className="my-1 border-t border-zinc-800/90" />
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
                "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors disabled:opacity-40",
                item.danger ? "text-red-400 hover:bg-red-500/15 hover:text-red-300" : "text-zinc-200 hover:bg-zinc-800/90 hover:text-zinc-50",
              )}
            >
              <span className={clsx("flex w-4 justify-center", item.danger ? "text-red-400/90" : "text-zinc-400")}>{item.icon}</span>
              <span className="flex-1">{item.label}</span>
              {item.submenu && <span className="text-subtle">›</span>}
            </button>
            {item.submenu && open === i && (
              <div className="animate-overlay-in surface-overlay absolute left-full top-0 ml-1.5 min-w-48 rounded-xl border border-zinc-700/80 bg-zinc-900/95 p-1 backdrop-blur-xl">
                {item.submenu.map((s, j) =>
                  s.separator ? (
                    <div key={j} className="my-1 border-t border-zinc-800/90" />
                  ) : (
                    <button
                      key={j}
                      disabled={s.disabled}
                      onClick={() => {
                        s.onClick?.();
                        onClose();
                      }}
                      className={clsx(
                        "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors disabled:opacity-40",
                        s.danger ? "text-red-400 hover:bg-red-500/15 hover:text-red-300" : "text-zinc-200 hover:bg-zinc-800/90 hover:text-zinc-50",
                      )}
                    >
                      {s.icon !== undefined && (
                        <span className={clsx("flex w-4 shrink-0 justify-center", s.danger ? "text-red-400/90" : "text-zinc-400")}>
                          {s.icon}
                        </span>
                      )}
                      <span className="min-w-0 flex-1 truncate">{s.label}</span>
                    </button>
                  ),
                )}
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
    <div
      data-overlay
      className="animate-backdrop-in fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
      onMouseDown={onClose}
    >
      <div
        className={clsx(
          "animate-overlay-in surface-overlay w-full rounded-2xl border border-zinc-700/80 bg-zinc-900/95 p-5 backdrop-blur-xl",
          width,
        )}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="mb-3.5 flex items-center justify-between gap-3">
          <h2 className="text-base font-semibold tracking-tight text-zinc-50">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="rounded-lg p-1 text-subtle transition-colors hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="size-4" />
          </button>
        </div>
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
      <div className="text-sm leading-relaxed text-zinc-400">{message}</div>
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
            "animate-toast-in surface-overlay pointer-events-auto flex max-w-sm cursor-pointer items-center gap-2.5 rounded-xl border px-4 py-2.5 text-sm backdrop-blur-xl",
            t.kind === "error"
              ? "border-red-500/40 bg-red-950/90 text-red-100"
              : "border-zinc-700/80 bg-zinc-900/95 text-zinc-100",
          )}
        >
          <span
            className={clsx(
              "size-2 shrink-0 rounded-full",
              t.kind === "error" ? "bg-red-400" : "bg-violet-400",
            )}
          />
          <span className="min-w-0 flex-1">{t.message}</span>
        </div>
      ))}
    </div>
  );
}

export function EmptyState({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2.5 py-20 text-center text-subtle">
      <div className="mb-1 flex size-16 items-center justify-center rounded-2xl border border-zinc-800/80 bg-zinc-900/60 text-zinc-400 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]">
        {icon}
      </div>
      <div className="text-[15px] font-semibold text-zinc-200">{title}</div>
      {children && <div className="max-w-sm text-sm leading-relaxed text-zinc-400">{children}</div>}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex items-end justify-between gap-4">
      <div className="min-w-0">
        <h1 className="truncate text-2xl font-bold tracking-tight text-zinc-50">{title}</h1>
        {subtitle && <div className="mt-0.5 text-[13px] text-zinc-400">{subtitle}</div>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

import { useId, useState, type ReactNode } from "react";

type CollapsibleHudPanelProps = {
  title: string;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  defaultOpen?: boolean;
  /** Stretch to fill leftover rail space while the body is open. */
  grow?: boolean;
  /** Fill a height-capped parent so the body can scroll. */
  fill?: boolean;
  leading?: ReactNode;
  headerRight?: ReactNode;
  subtitle?: string;
};

/** HUD box whose header toggles the body open or closed. */
export function CollapsibleHudPanel({
  title,
  children,
  className = "",
  bodyClassName = "",
  defaultOpen = true,
  grow = false,
  fill = false,
  leading,
  headerRight,
  subtitle,
}: CollapsibleHudPanelProps) {
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  const headingId = useId();

  return (
    <section
      className={`hud-panel pointer-events-auto flex flex-col ${
        fill && open
          ? "min-h-0 max-h-full flex-1"
          : grow && open
            ? "min-h-0 flex-1"
            : "shrink-0"
      } ${className}`}
      aria-labelledby={headingId}
    >
      <div className="flex items-stretch gap-1">
        <button
          type="button"
          className="hud-disclosure-toggle flex-1 min-w-0 flex items-center gap-2 bg-transparent border-0 px-3 py-2 text-left cursor-pointer"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((value) => !value)}
        >
          <span
            className="text-muted text-[10px] shrink-0 transition-transform"
            style={{ transform: open ? "rotate(90deg)" : "rotate(0deg)" }}
            aria-hidden
          >
            ▸
          </span>
          {leading}
          <span className="min-w-0">
            <h2
              id={headingId}
              className="block font-display text-[10px] uppercase tracking-[0.16em] text-cyan truncate"
            >
              {title}
            </h2>
            {subtitle ? (
              <span className="block text-[10px] text-muted truncate">
                {subtitle}
              </span>
            ) : null}
          </span>
        </button>
        {headerRight ? (
          <div
            className="shrink-0 flex items-center pr-2"
            onClick={(event) => event.stopPropagation()}
          >
            {headerRight}
          </div>
        ) : null}
      </div>
      <div
        id={bodyId}
        hidden={!open}
        className={open ? bodyClassName : undefined}
      >
        {children}
      </div>
    </section>
  );
}

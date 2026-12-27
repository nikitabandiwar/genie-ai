import type { ReactNode } from "react";
import type { VegType } from "@twiggy/contracts";
import { Link } from "react-router";
import { cuisineStyle } from "../lib/format";

/** The Indian standard veg / non-veg mark (square with dot or triangle). */
export function VegMark({ type, size = 16 }: { type: VegType; size?: number }) {
  const color = type === "veg" ? "#0E9F6E" : type === "egg" ? "#E8890C" : "#C0392B";
  const label = type === "veg" ? "Vegetarian" : type === "egg" ? "Contains egg" : "Non-vegetarian";
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="inline-grid place-items-center rounded-[3px] border-2 bg-white"
      style={{ width: size, height: size, borderColor: color }}
    >
      {type === "nonveg" ? (
        <span
          style={{
            width: 0,
            height: 0,
            borderLeft: `${size / 4}px solid transparent`,
            borderRight: `${size / 4}px solid transparent`,
            borderBottom: `${size / 2.4}px solid ${color}`,
          }}
        />
      ) : (
        <span className="rounded-full" style={{ width: size / 2.2, height: size / 2.2, background: color }} />
      )}
    </span>
  );
}

export function Spice({ level }: { level: number }) {
  if (level <= 0) return null;
  return (
    <span
      className="inline-flex items-center gap-px"
      aria-label={`Spice level ${level} of 5`}
      title={`Spice ${level}/5`}
    >
      {Array.from({ length: 5 }, (_, i) => (
        <span key={i} className={`text-[11px] leading-none ${i < level ? "" : "opacity-20 grayscale"}`}>
          🌶️
        </span>
      ))}
    </span>
  );
}

export function Rating({ value }: { value: number }) {
  const bg = value >= 4 ? "#0E9F6E" : value >= 3.5 ? "#4CAF50" : "#E8890C";
  return (
    <span
      className="inline-flex items-center gap-1 rounded-lg px-1.5 py-0.5 text-xs font-bold text-white"
      style={{ background: bg }}
    >
      ★ {value.toFixed(1)}
    </span>
  );
}

/** A designed tile standing in for a food photo (the dataset has no images). */
export function CuisineArt({
  cuisine,
  className = "",
  big = false,
  icon,
}: {
  cuisine: string;
  className?: string;
  big?: boolean;
  icon?: string;
}) {
  const s = cuisineStyle(cuisine);
  return (
    <div
      className={`relative overflow-hidden ${className}`}
      style={{ background: `linear-gradient(135deg, ${s.from}, ${s.to})` }}
      aria-hidden
    >
      <div className="absolute -right-6 -top-6 h-28 w-28 rounded-full bg-white/25" />
      <div className="absolute -bottom-8 -left-4 h-24 w-24 rounded-full bg-white/20" />
      <span className={`absolute inset-0 grid place-items-center drop-shadow-lg ${big ? "text-7xl" : "text-6xl"}`}>
        {icon ?? s.emoji}
      </span>
    </div>
  );
}

export function QtyStepper({
  qty,
  onChange,
  disabled,
  compact,
}: {
  qty: number;
  onChange(n: number): void;
  disabled?: boolean;
  compact?: boolean;
}) {
  return (
    <div
      className={`inline-flex items-center overflow-hidden rounded-xl border border-brand/40 bg-surface font-bold text-brand shadow-sm ${compact ? "text-sm" : ""}`}
    >
      <button
        type="button"
        className="px-3 py-1.5 hover:bg-brand/10"
        onClick={() => onChange(qty - 1)}
        disabled={disabled}
        aria-label="Remove one"
      >
        −
      </button>
      <span className="min-w-6 text-center tabular-nums" aria-live="polite">
        {qty}
      </span>
      <button
        type="button"
        className="px-3 py-1.5 hover:bg-brand/10"
        onClick={() => onChange(qty + 1)}
        disabled={disabled || qty >= 20}
        aria-label="Add one"
      >
        +
      </button>
    </div>
  );
}

export function Spinner({ className = "" }: { className?: string }) {
  return (
    <span
      className={`inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent ${className}`}
      aria-label="Loading"
    />
  );
}

export function EmptyState({
  emoji,
  title,
  children,
  action,
}: {
  emoji: string;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-3 py-16 text-center">
      <div className="grid h-20 w-20 place-items-center rounded-full bg-bg-2 text-4xl">{emoji}</div>
      <h2 className="text-xl font-extrabold">{title}</h2>
      {children ? <div className="text-muted">{children}</div> : null}
      {action}
    </div>
  );
}

export function Notice({
  tone = "info",
  children,
  className = "",
}: {
  tone?: "info" | "warn" | "bad" | "ok";
  children: ReactNode;
  className?: string;
}) {
  const styles = {
    info: "bg-genie/8 text-genie border-genie/20",
    warn: "bg-warn/10 text-[#9a5b00] border-warn/30",
    bad: "bg-bad/10 text-bad border-bad/30",
    ok: "bg-ok/10 text-ok border-ok/30",
  }[tone];
  return (
    <div
      role={tone === "bad" ? "alert" : "status"}
      className={`rounded-2xl border px-4 py-3 text-sm font-medium ${styles} ${className}`}
    >
      {children}
    </div>
  );
}

export function BackLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="inline-flex items-center gap-1 text-sm font-bold text-muted hover:text-ink">
      ← {children}
    </Link>
  );
}

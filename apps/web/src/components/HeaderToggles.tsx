import { setPrefs, usePrefs } from "../lib/prefs";

/** VEG, Healthy and light/dark switches. Each applies across the whole app and to Genie. */
export function HeaderToggles() {
  const p = usePrefs();
  return (
    <div className="flex items-center gap-1.5">
      <Switch
        on={p.veg}
        onChange={(v) => setPrefs({ veg: v })}
        label="VEG"
        title="Veg only: hides non-veg dishes everywhere, Genie included"
        color="var(--color-ok)"
      />
      <Switch
        on={p.healthy}
        onChange={(v) => setPrefs({ healthy: v })}
        label="🥗"
        srLabel="Healthy mode"
        title="Healthy mode: hides junk food (health score under 50) everywhere, Genie included"
        color="var(--color-ok)"
      />
      <button
        type="button"
        onClick={() => setPrefs({ theme: p.theme === "dark" ? "light" : "dark" })}
        className="grid h-9 w-9 place-items-center rounded-full border border-line bg-surface text-base hover:bg-bg-2"
        aria-label={p.theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
        title={p.theme === "dark" ? "Light mode" : "Dark mode"}
      >
        <span aria-hidden>{p.theme === "dark" ? "☀️" : "🌙"}</span>
      </button>
    </div>
  );
}

function Switch(props: {
  on: boolean;
  onChange: (v: boolean) => void;
  label: string;
  srLabel?: string;
  title: string;
  color: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.on}
      aria-label={props.srLabel ?? props.label}
      title={props.title}
      onClick={() => props.onChange(!props.on)}
      className="flex items-center gap-1.5 rounded-full border border-line bg-surface py-1 pl-2 pr-1 text-[11px] font-extrabold tracking-wide hover:bg-bg-2"
      style={props.on ? { borderColor: props.color, color: props.color } : undefined}
    >
      <span aria-hidden>{props.label}</span>
      <span
        aria-hidden
        className="relative h-4 w-7 rounded-full transition-colors"
        style={{ background: props.on ? props.color : "var(--color-line)" }}
      >
        <span
          className="absolute top-0.5 h-3 w-3 rounded-full bg-[#fff] shadow transition-all"
          style={{ left: props.on ? "14px" : "2px" }}
        />
      </span>
    </button>
  );
}

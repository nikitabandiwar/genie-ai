import { useEffect, useRef, useState } from "react";
import type { GenieCharacter, GeniePose } from "@twiggy/contracts";
import { crop, HEAD, POSE_FACE, POSE_H, POSE_W, SHEETS } from "./sprites";

const SPARKS: [number, number, number][] = [
  [8, 12, 0],
  [88, 20, 0.8],
  [14, 70, 1.6],
  [92, 64, 0.4],
  [50, 2, 1.2],
];

/**
 * The full-body genie: two cross-fading pose layers in a CSS 3D scene that tilts toward the
 * pointer, floats and breathes. Changing `pose` puffs glitter and fades to the new frame.
 */
/** Food that circles the genie on a tilted ring, passing behind and in front of it. */
const ORBIT = ["🍕", "🍔", "🍜", "🍩", "🥗", "🍛", "🌮", "🍦"];

const CONFETTI = ["#FFD27A", "#FF9AC6", "#B07CFF", "#5BD6A0", "#FF6B1A", "#7FC8FF"];

export interface Burst {
  /** Changes every time a new celebration should play. */
  id: number;
  big: boolean;
}

export function GenieAvatar({
  character,
  pose,
  burst,
  orbit = true,
  className = "",
}: {
  character: GenieCharacter;
  pose: GeniePose;
  burst?: Burst;
  /** Show the ring of food emojis around the genie. */
  orbit?: boolean;
  className?: string;
}) {
  const sheet = SHEETS[character];
  const [layers, setLayers] = useState<[GeniePose, GeniePose]>([pose, pose]);
  const [front, setFront] = useState(0);
  const [puffs, setPuffs] = useState<{ id: number; dx: number; dy: number }[]>([]);
  const tilt = useRef<HTMLDivElement>(null);
  const shown = layers[front];
  const [confetti, setConfetti] = useState<
    { id: number; dx: number; dy: number; rot: number; color: string; delay: number }[]
  >([]);

  // Celebrate: confetti thrown up and out from the genie's hands, then falling away.
  useEffect(() => {
    if (!burst) return;
    const n = burst.big ? 36 : 14;
    setConfetti(
      Array.from({ length: n }, (_, i) => {
        const a = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.3;
        const d = (burst.big ? 110 : 70) + Math.random() * (burst.big ? 90 : 50);
        return {
          id: burst.id * 100 + i,
          dx: Math.cos(a) * d,
          dy: Math.sin(a) * d,
          rot: (Math.random() - 0.5) * 720,
          color: CONFETTI[i % CONFETTI.length]!,
          delay: Math.random() * 0.15,
        };
      }),
    );
    const t = setTimeout(() => setConfetti([]), 1700);
    return () => clearTimeout(t);
  }, [burst]);

  useEffect(() => {
    if (pose === shown) return;
    const back = 1 - front;
    setLayers((l) => {
      const n: [GeniePose, GeniePose] = [...l];
      n[back] = pose;
      return n;
    });
    const raf = requestAnimationFrame(() => setFront(back));
    const id = Date.now();
    setPuffs(
      Array.from({ length: 10 }, (_, i) => {
        const a = Math.random() * Math.PI * 2;
        const d = 40 + Math.random() * 70;
        return { id: id + i, dx: Math.cos(a) * d, dy: Math.sin(a) * d };
      }),
    );
    const t = setTimeout(() => setPuffs([]), 1100);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(t);
    };
  }, [pose, shown, front]);

  const onMove = (e: React.PointerEvent) => {
    const el = tilt.current;
    if (!el) return;
    const r = e.currentTarget.getBoundingClientRect();
    el.style.setProperty("--ry", `${(((e.clientX - r.left) / r.width - 0.5) * 22).toFixed(1)}deg`);
    el.style.setProperty("--rx", `${(-((e.clientY - r.top) / r.height - 0.5) * 14).toFixed(1)}deg`);
  };
  const onLeave = () => {
    tilt.current?.style.setProperty("--ry", "0deg");
    tilt.current?.style.setProperty("--rx", "0deg");
  };

  return (
    <div
      className={`g3d ${className}`}
      data-pose={shown}
      onPointerMove={onMove}
      onPointerLeave={onLeave}
      role="img"
      aria-label={`Genie, ${pose}`}
    >
      <div className="g-float">
        <div className="g-tilt" ref={tilt}>
          <div className="g-glow" />
          {orbit ? (
            <div className="g-orbit" aria-hidden>
              {ORBIT.map((f, i) => (
                <span key={f} style={{ ["--i" as string]: i, ["--n" as string]: ORBIT.length }}>
                  {f}
                </span>
              ))}
            </div>
          ) : null}
          <div className="g-frame">
            {layers.map((p, i) => {
              const [x, y] = sheet.pose[p];
              return (
                <div
                  key={i}
                  className={`gs ${i === front ? "on" : ""}`}
                  style={crop(sheet.src, x, y, POSE_W, POSE_H)}
                />
              );
            })}
            {confetti.map((c) => (
              <span
                key={c.id}
                className="g-confetti"
                aria-hidden
                style={{
                  background: c.color,
                  animationDelay: `${c.delay}s`,
                  ["--dx" as string]: `${c.dx}px`,
                  ["--dy" as string]: `${c.dy}px`,
                  ["--rot" as string]: `${c.rot}deg`,
                }}
              />
            ))}
            {puffs.map((p) => (
              <span
                key={p.id}
                className="g-puff"
                style={{ ["--dx" as string]: `${p.dx}px`, ["--dy" as string]: `${p.dy}px` }}
              />
            ))}
          </div>
          <div className="g-spark">
            {SPARKS.map(([x, y, d]) => (
              <i key={`${x}-${y}`} style={{ left: `${x}%`, top: `${y}%`, animationDelay: `${d}s` }} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/** A round face crop for headers, buttons and chat bubbles. */
export function GenieHead({
  character,
  pose = "idle",
  size = 40,
  className = "",
}: {
  character: GenieCharacter;
  pose?: GeniePose;
  size?: number;
  className?: string;
}) {
  const sheet = SHEETS[character];
  const [x, y] = sheet.head[POSE_FACE[pose]] ?? sheet.head.happy!;
  return (
    <span
      className={`ghead ${className}`}
      role="img"
      aria-label="Genie"
      style={{ width: size, height: size, ...crop(sheet.src, x, y, HEAD, HEAD) }}
    />
  );
}

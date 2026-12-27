import type { GenieCharacter, GeniePose } from "@twiggy/contracts";

/**
 * Crop boxes on the owner's character sheets (1536 x 1024). Calibrated in the design preview.
 * Frames are cropped with CSS background-position, so the original art is never modified.
 */
const SHEET_W = 1536;
const SHEET_H = 1024;
export const POSE_W = 230;
export const POSE_H = 290;
export const HEAD = 118;

type XY = [number, number];
interface Sheet {
  src: string;
  pose: Record<GeniePose, XY>;
  head: Record<string, XY>;
}

export const SHEETS: Record<GenieCharacter, Sheet> = {
  him: {
    src: "/genie/genie-him.png",
    pose: {
      idle: [492, 82],
      listening: [695, 82],
      thinking: [930, 82],
      searching: [1185, 82],
      found: [415, 478],
      cart: [685, 478],
      waiting: [890, 478],
      success: [1103, 478],
      error: [1306, 478],
    },
    head: {
      happy: [440, 842],
      excited: [570, 842],
      think: [705, 842],
      surprised: [840, 842],
      concerned: [985, 842],
      reassuring: [1135, 842],
      wink: [1275, 842],
    },
  },
  her: {
    src: "/genie/genie-her.png",
    pose: {
      idle: [492, 82],
      listening: [695, 82],
      thinking: [930, 82],
      searching: [1175, 82],
      found: [415, 478],
      cart: [670, 478],
      waiting: [890, 478],
      success: [1103, 478],
      error: [1306, 478],
    },
    head: {
      happy: [395, 832],
      excited: [535, 832],
      think: [675, 832],
      surprised: [820, 832],
      concerned: [960, 832],
      reassuring: [1105, 832],
      playful: [1245, 832],
      wink: [1385, 832],
    },
  },
};

export function crop(src: string, x: number, y: number, w: number, h: number): React.CSSProperties {
  return {
    backgroundImage: `url('${src}')`,
    backgroundSize: `${((SHEET_W / w) * 100).toFixed(3)}% ${((SHEET_H / h) * 100).toFixed(3)}%`,
    backgroundPosition: `${((x / (SHEET_W - w)) * 100).toFixed(3)}% ${((y / (SHEET_H - h)) * 100).toFixed(3)}%`,
  };
}

/** Which face to show for each pose in small avatars. */
export const POSE_FACE: Record<GeniePose, string> = {
  idle: "happy",
  listening: "reassuring",
  thinking: "think",
  searching: "think",
  found: "excited",
  cart: "happy",
  waiting: "reassuring",
  success: "excited",
  error: "concerned",
};

export const POSE_CAPTION: Record<GeniePose, string> = {
  idle: "Ready when you are",
  listening: "Listening…",
  thinking: "Thinking…",
  searching: "Searching Twiggy…",
  found: "Found something!",
  cart: "Cart ready",
  waiting: "Waiting for your yes",
  success: "Order placed!",
  error: "I won't break your rules",
};

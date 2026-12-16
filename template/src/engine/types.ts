import type { TransitionEasing, TransitionIntent } from "../../../shared/transition.mjs";
import type { SurfaceColors } from "../../../shared/theme.mjs";
import type { Actor } from "../../../shared/actors.mjs";

export type Format = { prefix?: string; suffix?: string; decimals?: number; compact?: "none" | "zh" | "en" };

export type Theme = {
  name: string;
  colors: {
    bg: string; bgAlt: string; surface: string; border: string; text: string; muted: string;
    accent: string; accent2: string; positive: string; negative: string; highlight: string;
  } & SurfaceColors;
  palette: string[];
  fonts: { body: string; number: string; display?: string; label?: string };
  background: Background;
  radius: number;
  titleLayout?: "classic" | "editorial";
  transition: Transition | TransitionSpec;
  chapterTransition?: Transition | TransitionSpec;
  camera?: CameraMove | Camera;
  motion?: { pace?: "slow" | "medium" | "fast"; spring?: { damping?: number } };
  captionBg?: string;
  captionText?: string;
  captionHighlight?: string;
};

export type Transition = "fade" | "slide" | "push" | "whip" | "zoom" | "punch" | "iris" | "wipe" | "clock" | "dip" | "through" | "cut";
export type Direction = "left" | "right" | "up" | "down";
export type TransitionSpec = { type: Transition; duration?: number; direction?: Direction; easing?: TransitionEasing; sfx?: string | null; focus?: [number, number] };
// A boundary as compiled: `frames` of overlap, `lead` of them before this scene's own start (in)
// or `tail` of them after its end (out).
// `focus`: where a through transition dives, in frame coordinates of the outgoing scene's layer
// before its shot track ("screen": already on screen).
export type Focus = { x: number; y: number; layer: "content" | "backdrop" | "screen" };
export type TransitionIn = { type: Transition; frames: number; lead: number; direction: Direction; easing?: TransitionEasing; focus?: Focus; intent?: TransitionIntent; solidCrossfade?: boolean };
export type TransitionOut = { type: Transition; frames: number; tail: number; direction: Direction; easing?: TransitionEasing; nextOpaque: boolean; focus?: Focus; intent?: TransitionIntent; solidCrossfade?: boolean };
export type CameraMove = "static" | "drift" | "push" | "pull" | "pan-left" | "pan-right" | "rise" | "handheld";
export type Camera = { move: CameraMove; amount?: number };
export type Background = "default" | "plain" | "grid" | "stars" | "aurora" | "particles" | "waves" | "media";

export type Overlay = {
  type: "lottie" | "icon" | "burst" | "confetti" | "arrow" | "mark" | "callout" | "stamp" | "lower-third" | "spotlight" | "flash" | "image" | "sticker" | "word" | "hud";
  t: number; end: number;
  x?: number; y?: number; size?: number; color?: string;
  src?: string; loop?: boolean; speed?: number;
  icon?: string; label?: string; ring?: boolean; count?: number; origin?: "top" | "point";
  from?: [number, number]; to?: [number, number]; curve?: number;
  kind?: "circle" | "box" | "underline" | "highlight" | "strike"; rect?: [number, number, number, number];
  hud?: "route-tree" | "comment-feed" | "progress-bar" | "lock" | "choice-card" | "counter";
  entries?: string[]; value?: number; max?: number; locked?: boolean; scan?: boolean;
  // Pinned to a scene element (its data-anchor name) at `place`; x/y/rect are the fallback.
  on?: string; place?: "center" | "top" | "bottom" | "left" | "right" | "top-left" | "top-right" | "bottom-left" | "bottom-right"; offset?: [number, number];
  text?: string; subtitle?: string; side?: "left" | "right"; rotate?: number;
  asset?: string; shape?: "circle" | "rounded"; style?: "slam" | "rise" | "type";
  cutout?: { src: string; width: number; height: number };
  outlineWidth?: number; outlineColor?: string;
  shadow?: false | { color?: string; blur?: number; x?: number; y?: number };
  tags?: string[];
  stamp?: { text: string; color?: string; angle?: number };
  entry?: "pop" | "slap" | "wobble" | "none";
  // Word only: 0–1 strength of the backing that keeps it legible over bright or busy media.
  scrim?: number;
};
export type Look = { grain?: number; vignette?: number; leak?: number };

export type Line = { text: string; start: number; end: number };

export type Plane = { depth?: number; opacity?: number; blend?: "normal" | "multiply" | "screen" | "overlay" };
export type SceneLayers = {
  background?: Plane; content?: Plane; animation?: Plane;
  fx?: Plane & { effects?: import("../../../shared/effects.mjs").Effect[] };
};

// One framing of a scene's shot track: the camera is centred on (x, y) (0–1 of the frame) at
// `zoom`, reached at scene time `t` either by a hard cut or an `ease`-second move.
export type Shot = { t: number; zoom: number; x: number; y: number; rotate: number; cut: boolean; ease: number };

export type GradeSpec = import("../../../shared/grade.mjs").GradeSpec;

export type Scene = {
  chapterCard?: { title: string; number: number; frames: number };
  id: string;
  fragmentId?: string;
  theme?: Theme;
  type: string;
  from: number;
  durationInFrames: number;
  start: number;
  duration: number;
  audio: string | null;
  enter: Transition | TransitionSpec | null;
  exit: Transition | TransitionSpec | null;
  transitionIntent?: TransitionIntent;
  transitionIn: TransitionIn | null;
  transitionOut: TransitionOut | null;
  camera: Camera;
  opaque: boolean;
  header: { title: string; subtitle?: string; variant?: "field-note" } | null;
  background: Background | null;
  backdrop: { asset: string; dim: number; blur: number; motion: "in" | "out" | "left" | "right" | "up" | "none"; startFrom: number; grade?: GradeSpec | false } | null;
  captions: boolean;
  cues: Record<string, number>;
  lines: Line[];
  props: Record<string, any>;
  actors?: Actor[];
  mouthTrack?: number[];
  layers?: SceneLayers;
  overlays?: Overlay[];
  shots?: Shot[];
};

// Video assets carry a JPEG sequence (seq/0001.jpg…, `frames` long at `fps`) when one was extracted.
// `depth` is a near-is-white depth map (an image, or a sequence dir for a video) when one was made.
export type MediaLut = { file: string; license: string; source: string; author?: string; sha256: string; cube: import("../../../shared/cube.mjs").Cube | null };
export type Asset = { src: string; kind: "image" | "video"; credit: string | null; hideCredit?: boolean; generated?: boolean; seq?: string; frames?: number; fps?: number; depth?: string; depthStep?: number; depthFrames?: number; luma?: string; pages?: number; grade?: GradeSpec | false; lut?: MediaLut; colorSpace?: "display-p3" | "rec2020" };

// The channel mark (compiled from onevideo.json; a bare string there becomes { text }).
export type Watermark = {
  text?: string;
  sub?: string;
  logo?: string;
  icon?: string;
  position: "top-right" | "top-left" | "bottom-right" | "bottom-left";
  style: "badge" | "text";
};

export type Timeline = {
  version: number;
  colorBackend?: "webgl";
  title: string;
  fps: number;
  width: number;
  height: number;
  aspect: string;
  totalFrames: number;
  duration: number;
  theme: Theme;
  watermark: Watermark | null;
  captions: {
    enabled: boolean;
    style: "line" | "karaoke" | "kinetic" | "word-cards" | "none";
    readingHighlight?: boolean;
    wrap?: "smart";
    gradient?: boolean;
    preset?: import("../../../shared/safe-layout.mjs").CaptionPreset;
    bilingual?: { sourceLanguage: string; translationLanguage: string; sourceBurnIn: boolean; translationBurnIn: boolean; exportTranslation: boolean };
    items: { scene: string; text: string; start: number; end: number; top?: boolean; y?: number;
      externalCue?: number;
      translation?: { text: string; origin: "machine" | "human-authored"; rows?: string[] };
      style?: Exclude<Timeline["captions"]["style"], "none">;
      preset?: import("../../../shared/safe-layout.mjs").CaptionPreset;
      emphasis?: import("../../../shared/caption-emphasis.mjs").CaptionEmphasisSpan[];
      words?: import("../../../shared/caption-timing.mjs").CaptionWord[];
      pages?: import("../../../shared/caption-timing.mjs").CaptionPage[];
      cardSilences?: import("../../../shared/caption-timing.mjs").CaptionSilence[] }[];
  };
  narration: [number, number][];
  // `offset`: seconds into the track the video starts at.
  music: { src: string; offset?: number; trimAfter?: number; volume: number; duckTo: number; fade: number; credit?: string | null } | null;
  sfx: { sound: string; src: string; at: number; volume: number; duration?: number; endFrame?: number }[];
  soundDirection?: { scenes: { music: { fromFrame: number; toFrame: number; mode: "play" | "duck" | "silent"; gain: number }[] }[] };
  chapters: { title: string; start: number }[];
  fragments?: { id: string; title: string; pipeline: string; style: string; beat: string; energy: number; from: number; to: number; durationInFrames: number; start: number; duration: number; sceneIds: string[] }[];
  assets: Record<string, Asset>;
  icons?: Record<string, { body: string; viewBox: string }>;
  lottie?: Record<string, any>;
  libraryCredits?: string[];
  look?: Look | null;
  grade?: GradeSpec | false;
  // Music beat times in seconds (empty without music); shots and cues can snap to them.
  beats?: number[];
  scenes: Scene[];
  // Set only for a stem render: the one sound group to play.
  stem?: "voice" | "music" | "sfx";
  // Set only for onevideo stills / preview: each frame logs its overlay and text boxes (see Overlay.tsx).
  probe?: boolean;
  contrastProbe?: "measure" | "background";
  qcBounds?: { id: string; start: number; step: number };
};

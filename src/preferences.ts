export type ViewMode = "full" | "compact" | "edge" | "menu";
export const focusModes = ["upcoming", "highlights", "priority", "deadline", "today"] as const;
export type FocusMode = typeof focusModes[number];
export type Theme = "system" | "light" | "dark";
export type Surface = "system" | "dense" | "opaque";
export const snapCorners = {
  nearest: "最近的边", topRight: "右上角", topLeft: "左上角", bottomRight: "右下角", bottomLeft: "左下角",
} as const;
export interface DisplayPreferences {
  mode: ViewMode;
  hideDock: boolean;
  focus: FocusMode;
  count: number;
  surface: Surface;
  theme: Theme;
  snapEdge: boolean;
  snapCorner: keyof typeof snapCorners;
  marqueeTitles: boolean;
  autoHide: boolean;
  hideDelay: number;
  hoverExpand: boolean;
  idleOpacity: number;
}
export interface PreferencesState { display: DisplayPreferences; launchAtLogin: boolean | null; warning?: string | null }
export const defaultDisplay: DisplayPreferences = {
  mode: "full", hideDock: navigator.platform.startsWith("Mac"), focus: "upcoming", count: 3, surface: "system", theme: "system",
  snapEdge: false, snapCorner: "nearest", marqueeTitles: true, autoHide: false, hideDelay: 1000, hoverExpand: true, idleOpacity: 100,
};
export const focusLabels: Record<FocusMode, string> = { upcoming: "接下来", highlights: "今日重点", today: "今日未完成", priority: "最重要", deadline: "最近截止" };

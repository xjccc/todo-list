export type ViewMode = "full" | "compact" | "edge" | "menu";
export type FocusMode = "today" | "priority" | "deadline";
export type Theme = "system" | "light" | "dark";
export type Surface = "system" | "dense" | "opaque";
export const snapCorners = {
  nearest: "最近边角", topRight: "右上角", topLeft: "左上角", bottomRight: "右下角", bottomLeft: "左下角",
} as const;
export interface DisplayPreferences {
  mode: ViewMode;
  focus: FocusMode;
  count: number;
  surface: Surface;
  theme: Theme;
  snapEdge: boolean;
  snapCorner: keyof typeof snapCorners;
  marqueeTitles: boolean;
}
export interface PreferencesState { display: DisplayPreferences; launchAtLogin: boolean | null; warning?: string | null }
export const defaultDisplay: DisplayPreferences = { mode: "full", focus: "priority", count: 3, surface: "system", theme: "system", snapEdge: false, snapCorner: "nearest", marqueeTitles: true };
export const focusLabels: Record<FocusMode, string> = { today: "今日未完成", priority: "最重要", deadline: "最近截止" };

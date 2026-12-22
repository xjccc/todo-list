export type ViewMode = "full" | "compact" | "edge" | "menu";
export type FocusMode = "today" | "priority" | "deadline";
export type Theme = "system" | "light" | "dark";
export type Surface = "system" | "dense" | "opaque";
export interface DisplayPreferences {
  mode: ViewMode;
  focus: FocusMode;
  count: number;
  surface: Surface;
  theme: Theme;
  snapEdge: boolean;
  marqueeTitles: boolean;
}
export interface PreferencesState { display: DisplayPreferences; launchAtLogin: boolean | null; warning?: string | null }
export const defaultDisplay: DisplayPreferences = { mode: "full", focus: "priority", count: 3, surface: "system", theme: "system", snapEdge: false, marqueeTitles: true };
export const focusLabels: Record<FocusMode, string> = { today: "今日未完成", priority: "最重要", deadline: "最近截止" };

// The target determines which fields are meaningful. Parameters stay in
// step.text and must never be attached to the read-only preflight request.
interface Parameter {
  label: string;
  placeholder?: string;
  variables?: boolean;
}
interface DesktopStep {
  label: string;
  group: string;
  target: "control" | "window" | "application" | "notification" | "system";
  parameter?: Parameter;
  note?: string;
  foreground?: boolean;
  permission?: false;
}

const control = { group: "控件操作", target: "control" } as const;
const condition = { ...control, group: "读取与判断" };
const foreground = { ...control, group: "前台交互", foreground: true };
const windowStep = { group: "应用与窗口", target: "window" } as const;
const pointer = { ...windowStep, group: "鼠标与键盘" };
const clipboard = { group: "剪贴板", target: "system", permission: false } as const;
const system = { group: "本机信息", target: "system", permission: false } as const;
const notifications = { group: "通知", target: "system" } as const;
const shortcut = { label: "按键组合", placeholder: "例如 tab、cmd+f 或 ctrl+f" };
const point = { label: "窗口内坐标", placeholder: "横坐标,纵坐标，例如 120,48" };
const option = { label: "选项名称", placeholder: "与菜单中显示的名称完全一致" };
const clickNote = "可能发送消息或提交数据，请核对目标。";
const keyNote = "Mac 使用 cmd，Windows 使用 ctrl。回车等按键可能直接提交。";

const catalog = {
  appFill: { ...control, label: "填入应用内容", parameter: { label: "填入内容", variables: true },
    note: "默认后台填写，不主动聚焦或切窗。无法核对目标时停止。仅本次明确授权前台输入后才切窗模拟按键。仅后台操作只会填入已核实的空框。关闭仅后台后，「后台替换」会覆盖原值，应用可能自动保存。" },
  appClick: { ...control, label: "点击应用控件", note: clickNote },
  appClear: { ...control, label: "清空输入框", note: "将清空原有文字，应用可能自动保存。" },
  appSelect: { ...control, label: "选择选项", parameter: option, note: "后台选择，无法确认选项时停止。" },
  appFocus: { ...control, label: "聚焦控件", foreground: true, note: "聚焦控件可能切换到目标窗口，需本次确认。" },
  appCheckOn: { ...control, label: "勾选应用控件" },
  appCheckOff: { ...control, label: "取消勾选应用控件" },
  appExpand: { ...control, label: "展开应用控件" },
  appCollapse: { ...control, label: "收起应用控件" },
  appToggle: { ...control, label: "切换开关", note: "按确认时的状态反转一次，执行前再次核对。如需固定结果，请选勾选或取消勾选。" },
  appScrollTo: { ...control, label: "滚动到控件" },
  appScroll: { ...control, label: "滚动区域", parameter: { label: "方向和距离", placeholder: "例如向下 3 或 down 3" },
    note: "填写滚动方向，可指定 1 到 100 的距离。" },
  appCheck: { ...condition, label: "检查应用控件", note: "找不到指定控件或出现重名时，将停止后续步骤。" },
  appWait: { ...condition, label: "等待控件出现", note: "最多等待 10 秒，超时则停止。" },
  appRead: { ...condition, label: "读取控件内容",
    note: "普通文本框的内容将保存在本机执行记录中。可用于填写、判断或另行确认后发送给新会话。请避开敏感内容。" },
  appRequire: { ...condition, label: "判断控件内容", parameter: { label: "期望内容", variables: true },
    note: "与期望内容完全相同才继续，否则跳过后续步骤。" },
  appLaunch: { ...windowStep, target: "application", label: "启动应用", note: "按应用名称或标识后台启动，应用可能自行切窗。不接受路径或启动参数。" },
  appClose: { ...windowStep, label: "退出应用", note: "将退出整个应用。请先保存文件，并只保留一个可见窗口。" },
  appFocusWindow: { ...windowStep, label: "切换到窗口", foreground: true },
  appResizeWindow: { ...windowStep, label: "调整窗口大小", parameter: { label: "窗口宽高", placeholder: "例如 1024,768" } },
  appMoveWindow: { ...windowStep, label: "移动窗口", parameter: { label: "屏幕坐标", placeholder: "横坐标,纵坐标，例如 100,80" } },
  appMinimize: { ...windowStep, label: "最小化窗口" },
  appMaximize: { ...windowStep, label: "最大化窗口" },
  appRestore: { ...windowStep, label: "还原窗口", foreground: true },
  appSurfaces: { ...windowStep, label: "查看窗口弹层" },
  appScreenshot: { ...windowStep, label: "截取窗口", note: "截图保存在本机图片目录的 TodoList 文件夹，请避开敏感画面。" },
  appPress: { ...pointer, label: "后台按键", parameter: shortcut, note: "不切换窗口，目标窗口需已有键盘焦点。" + keyNote },
  appMouseClick: { ...pointer, label: "按坐标点击", parameter: point, note: "以窗口左上角为原点。位置可能变化，优先选用点击应用控件。" },
  appMouseMove: { ...pointer, label: "移动鼠标", parameter: point, foreground: true, note: "以窗口左上角为原点，将移动实际指针。" },
  appMouseWheel: { ...pointer, label: "鼠标滚轮", foreground: true,
    parameter: { label: "窗口内坐标和行数", placeholder: "例如 120,48,-3" },
    note: "以窗口左上角为原点。负数向下，正数向上，最多 100 行。" },
  appForegroundPress: { ...pointer, label: "前台按键", foreground: true, parameter: shortcut, note: keyNote },
  appForegroundClick: { ...foreground, label: "前台单击", note: clickNote },
  appForegroundDoubleClick: { ...foreground, label: "前台双击", note: clickNote },
  appTripleClick: { ...foreground, label: "三击控件" },
  appRightClick: { ...foreground, label: "右键点击" },
  appHover: { ...foreground, label: "悬停在控件上" },
  appMenuSelect: { ...foreground, label: "选择菜单项", parameter: option },
  appDrag: { ...foreground, label: "拖拽控件",
    parameter: { label: "拖到哪个控件", placeholder: "目标控件名称或 #标识" },
    note: "预检仅定位起点，执行时再核对同一窗口的终点。" },
  appClipboardSet: { ...clipboard, label: "写入剪贴板", parameter: { label: "剪贴板文本", variables: true },
    note: "将覆盖系统剪贴板中的原有内容。请勿写入敏感信息。" },
  appClipboardClear: { ...clipboard, label: "清空剪贴板", note: "将清空系统剪贴板中的原有内容。" },
  appClipboardRead: { ...clipboard, label: "检查剪贴板长度", note: "仅读取文本长度，不保存原文。" },
  appNotifications: { ...notifications, label: "统计通知数量", note: "统计已打开的通知中心内的通知。" },
  appNotificationCenter: { ...notifications, label: "打开通知中心", foreground: true },
  appDismiss: { ...notifications, label: "移除一条通知", target: "notification", foreground: true },
  appDismissAll: { ...notifications, label: "移除应用全部通知", target: "application", foreground: true, note: "将移除该应用的所有通知，包括操作期间新到的通知。" },
  appNotificationAction: { ...notifications, label: "点击通知按钮", target: "notification", foreground: true,
    parameter: { label: "按钮名称", placeholder: "与通知按钮名称一致" }, note: clickNote },
  appDisplays: { ...system, label: "统计显示器数量" },
  appDiagnostics: { ...system, label: "检查桌面能力" },
} satisfies Record<string, DesktopStep>;

export type DesktopKind = keyof typeof catalog;
export function isDesktop(kind: string): kind is DesktopKind {
  return Object.hasOwn(catalog, kind);
}
export function desktopStep(kind: string): DesktopStep | undefined {
  return isDesktop(kind) ? catalog[kind] : undefined;
}
export const desktopLabels = Object.fromEntries(Object.entries(catalog).map(([key, item]) =>
  [key, item.label])) as Record<DesktopKind, string>;

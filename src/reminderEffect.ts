export const effectLabels = { bomb: "炸弹", ring: "光环", confetti: "礼花", slap: "大逼斗" } as const;

export interface EffectTuning {
  density: number;
  size: number;
  glow: number;
  dim: number;
  color: string;
  text: string;
}
export const defaultTuning: EffectTuning = { density: 100, size: 100, glow: 80, dim: 35, color: "", text: "" };

export interface EffectSpec {
  effect: keyof typeof effectLabels;
  palette: "gold" | "silver" | "rose";
  duration: number;
  count: number;
  tuning?: EffectTuning;
}
const shapes = ["petal", "star", "spark", "heart", "orb", "ring", "snow", "meteor", "dust"] as const;
const motions = ["fall", "rise", "orbit", "burst", "pulse", "sweep", "vortex", "implode", "warp", "shockwave"] as const;
export interface SceneLayer {
  shape: typeof shapes[number];
  motion: typeof motions[number];
  color: string;
  count: number;
  size: number;
  x: number;
  y: number;
  spread: number;
  delay: number;
  /** Lifetime in seconds after delay. Defaults to the remaining scene time. */
  life?: number;
}
export interface SceneEffect { effect: "scene"; duration: number; layers: SceneLayer[]; tuning?: EffectTuning }
export type ScreenEffect = EffectSpec | SceneEffect;
export type ReminderEffect = ScreenEffect | { html: string };
export const defaultEffect: EffectSpec = { effect: "ring", palette: "silver", duration: 2, count: 24 };
export const blossomPrompt = "粉色樱花从屏幕上方飘落到屏幕底部，半秒后金色星光亮起，持续 3 秒";
export const blossomScene: SceneEffect = {
  effect: "scene", duration: 3, layers: [
    { shape: "petal", motion: "fall", color: "#ff83b5", count: 48, size: 7, x: 50, y: 50, spread: 100, delay: 0 },
    { shape: "spark", motion: "pulse", color: "#ffde86", count: 32, size: 4, x: 50, y: 50, spread: 90, delay: 0.5 },
  ],
};

interface Layer {
  text: string;
  color: string;
  size: number;
  left: number;
  top: number;
  animation: "pop" | "float" | "spin" | "pulse";
  duration: number;
  delay: number;
}

function parseLayer(text: string, style: string): Layer {
  const layer: Layer = {
    text, color: "#ea9240", size: 24, left: 50, top: 50, animation: "pulse", duration: 2, delay: 0,
  };
  for (const declaration of style.split(";")) {
    if (!declaration.trim()) continue;
    const [name, value, ...extra] = declaration.split(":").map(part => part.trim());
    if (!value || extra.length) throw new Error("请检查样式的冒号与分号");
    switch (name) {
      case "color":
        if (!/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(value)) throw new Error("颜色请用 #RGB 或 #RRGGBB");
        layer.color = value;
        break;
      case "font-size":
        if (!/^(?:[89]|[1-6]\d|7[0-2])px$/.test(value)) throw new Error("字号请用 8–72px 的整数");
        layer.size = Number(value.slice(0, -2));
        break;
      case "left":
      case "top":
        if (!/^\d{1,3}(?:\.\d+)?%$/.test(value) || parseFloat(value) > 100)
          throw new Error("位置请用 0%–100% 的百分比");
        layer[name] = parseFloat(value);
        break;
      case "animation": {
        const parts = /^(\w+)\s+(\d(?:\.\d+)?s)(?:\s+(\d(?:\.\d+)?s))?$/.exec(value);
        const motion = parts?.[1];
        if (!parts || (motion !== "pop" && motion !== "float" && motion !== "spin" && motion !== "pulse"))
          throw new Error("动画请用 pop、float、spin 或 pulse，例如 pop 2s");
        layer.animation = motion;
        layer.duration = parseFloat(parts[2]);
        layer.delay = parseFloat(parts[3] ?? "0");
        if (layer.duration < 1 || layer.duration + layer.delay > 5)
          throw new Error("动画至少 1 秒，含延迟最多 5 秒");
        break;
      }
      default:
        throw new Error("仅支持 color、font-size、left、top 和 animation 样式");
    }
  }
  return layer;
}

// Compile a small, flat grammar directly to canvas parameters. No DOM parsing,
// CSS evaluation or external resources, including during validation/preview.
export function parseLayers(html: string): Layer[] {
  if (html.length > 4096) throw new Error("HTML 最多 4096 个字符");
  const source = html.trim();
  const span = /<span(?:\s+style\s*=\s*(?:"([^"<>]*)"|'([^'<>]*)'))?\s*>([^<>]+)<\/span>\s*/y;
  const layers: Layer[] = [];
  while (span.lastIndex < source.length) {
    const match = span.exec(source);
    if (!match) throw new Error("仅支持并列的 span 标签和可选的 style 属性");
    const text = match[3].trim();
    if (!text || [...text].length > 32) throw new Error("每个 span 请填写 1–32 个字符");
    layers.push(parseLayer(text, match[1] ?? match[2] ?? ""));
  }
  if (layers.length < 1 || layers.length > 12) throw new Error("请填写 1–12 个 span 标签");
  return layers;
}

function isEffectName(value: unknown): value is EffectSpec["effect"] {
  return typeof value === "string" && Object.hasOwn(effectLabels, value);
}

function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

const hexColor = /^#[0-9a-f]{6}$/i;

function hasExactFields<K extends string>(value: object, fields: K[], optional?: string): value is Record<K, unknown> {
  const keys = Object.keys(value).filter(key => key !== optional);
  return keys.length === fields.length && fields.every(field => keys.includes(field));
}

function parseTuning(value: unknown): EffectTuning {
  if (!value || typeof value !== "object" || Array.isArray(value)
      || !hasExactFields(value, ["density", "size", "glow", "dim", "color", "text"]))
    throw new Error("请检查动效微调字段");
  const { density, size, glow, dim, color, text } = value;
  if (!integer(density, 25, 150) || !integer(size, 50, 150) || !integer(glow, 0, 150) || !integer(dim, 0, 70))
    throw new Error("动效微调百分比须为支持范围内的整数");
  if (typeof color !== "string" || (color !== "" && !hexColor.test(color)))
    throw new Error("动效颜色请留空或填写 #RRGGBB");
  // Unicode mode counts each surrogate pair once. Cc and Cs exclude controls and lone surrogates.
  if (typeof text !== "string" || !/^[^\p{Cc}\p{Cs}\u2028\u2029]{0,12}$/u.test(text))
    throw new Error("动效文字最多 12 个字符，不能含控制字符、换行或无效字符");
  return { density, size, glow, dim, color, text };
}

function parseSceneLayer(value: unknown, duration: number): SceneLayer {
  if (!value || typeof value !== "object" || Array.isArray(value)
      || !hasExactFields(value, ["shape", "motion", "color", "count", "size", "x", "y", "spread", "delay"], "life"))
    throw new Error("请检查自定义动效的图层字段");
  const shape = shapes.find(name => name === value.shape);
  const motion = motions.find(name => name === value.motion);
  const { color, count, size, x, y, spread, delay } = value;
  if (!shape || !motion || (motion === "shockwave" && shape !== "ring")
      || typeof color !== "string" || !hexColor.test(color)
      || !integer(count, 1, 100) || !integer(size, 1, 32) || !integer(x, 0, 100) || !integer(y, 0, 100)
      || !integer(spread, 0, 100) || typeof delay !== "number" || !Number.isFinite(delay) || delay < 0 || delay > duration - 0.5)
    throw new Error("自定义动效的图形、运动或参数超出支持范围");
  const layer = { shape, motion, color, count, size, x, y, spread, delay };
  if (!("life" in value) || !Object.hasOwn(value, "life")) return layer;
  const { life } = value;
  if (typeof life !== "number" || !Number.isFinite(life) || life < 0.5 || delay + life > duration + 1e-9)
    throw new Error("图层存活时间至少 0.5 秒，含延迟不能超过动效时长");
  return { ...layer, life };
}

export function parseEffect(value: unknown): ReminderEffect {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("请输入动效对象");
  if (hasExactFields(value, ["html"]) && typeof value.html === "string") {
    parseLayers(value.html);
    return { html: value.html };
  }
  const tuning = "tuning" in value && Object.hasOwn(value, "tuning") ? { tuning: parseTuning(value.tuning) } : {};
  if ("effect" in value && value.effect === "scene") {
    if (!hasExactFields(value, ["effect", "duration", "layers"], "tuning")
        || !Array.isArray(value.layers) || !integer(value.layers.length, 1, 8))
      throw new Error("自定义动效需要 1–8 个图层");
    const { duration } = value;
    if (typeof duration !== "number" || !Number.isFinite(duration) || duration < 1 || duration > 5)
      throw new Error("动效时长为 1–5 秒");
    const layers = Array.from(value.layers, (layer: unknown) => parseSceneLayer(layer, duration));
    if (layers.reduce((sum, layer) => sum + layer.count, 0) > 240) throw new Error("动效最多 240 个粒子");
    return { effect: "scene", duration, layers, ...tuning };
  }
  if (!hasExactFields(value, ["effect", "palette", "duration", "count"], "tuning"))
    throw new Error("动效仅包含 effect、palette、duration、count 和可选的 tuning");
  const { effect, palette, duration, count } = value;
  if (!isEffectName(effect)) throw new Error("动效请选 " + Object.keys(effectLabels).join("、"));
  if (palette !== "gold" && palette !== "silver" && palette !== "rose")
    throw new Error("配色请选 gold、silver 或 rose");
  if (typeof duration !== "number" || !Number.isFinite(duration) || duration < 1 || duration > 5)
    throw new Error("动效时长为 1–5 秒");
  if (typeof count !== "number" || !Number.isInteger(count) || count < 8 || count > 100)
    throw new Error("粒子数量为 8–100 的整数");
  return { effect, palette, duration, count, ...tuning };
}

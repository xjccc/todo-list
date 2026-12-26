export const effectLabels = { bomb: "炸弹", ring: "光环", confetti: "礼花", slap: "大逼斗" } as const;

export interface EffectSpec {
  effect: keyof typeof effectLabels;
  palette: "gold" | "silver" | "rose";
  duration: number;
  count: number;
}
export type ReminderEffect = EffectSpec | { html: string };
export const defaultEffect: EffectSpec = { effect: "ring", palette: "silver", duration: 2, count: 24 };
export const exampleHtml = `<span style="font-size:46px; animation:pop 2s">⏰</span>
<span style="left:30%; top:60%; color:#EFA049; animation:float 2s">✦</span>
<span style="left:70%; top:38%; color:#EFA049; animation:spin 2s">✦</span>`;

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

export function parseEffect(value: unknown): ReminderEffect {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("请输入动效对象");
  const keys = Object.keys(value);
  if (keys.length === 1 && "html" in value && typeof value.html === "string" && keys[0] === "html") {
    parseLayers(value.html);
    return { html: value.html };
  }
  if (keys.length !== 4 || !("effect" in value && "palette" in value && "duration" in value && "count" in value)
      || !keys.every(key => ["effect", "palette", "duration", "count"].includes(key)))
    throw new Error("动效仅包含 effect、palette、duration、count 四项");
  const { effect, palette, duration, count } = value;
  if (!isEffectName(effect)) throw new Error("动效请选 " + Object.keys(effectLabels).join("、"));
  if (palette !== "gold" && palette !== "silver" && palette !== "rose")
    throw new Error("配色请选 gold、silver 或 rose");
  if (typeof duration !== "number" || !Number.isFinite(duration) || duration < 1 || duration > 5)
    throw new Error("动效时长为 1–5 秒");
  if (typeof count !== "number" || !Number.isInteger(count) || count < 8 || count > 100)
    throw new Error("粒子数量为 8–100 的整数");
  return { effect, palette, duration, count };
}

import { blossomPrompt, blossomScene, type SceneEffect, type SceneLayer } from "./reminderEffect";

interface ScenePreset { id: string; label: string; prompt: string; effect: SceneEffect }

// Use the same field order as parseEffect so selections round-trip through the library.
export function centered(layer: Omit<SceneLayer, "x" | "y">): SceneLayer {
  const { shape, motion, color, count, size, spread, delay, life } = layer;
  const result = { shape, motion, color, count, size, x: 50, y: 50, spread, delay };
  return life === undefined ? result : { ...result, life };
}

export const blossom = { effect: blossomScene, prompt: blossomPrompt };

export const scenePresets: ScenePreset[] = [
  { id: "blossom", label: "樱花星光", ...blossom },
  {
    id: "nova", label: "超新星",
    prompt: "4 秒。紫色星尘旋转，冰蓝流星向中心汇聚。1.2 秒时星核骤亮，青色冲击波向外扩散，金色流星和蓝色星尘先后绽放，最后留下零星微光。",
    effect: { effect: "scene", duration: 4, layers: [
      centered({ shape: "dust", motion: "vortex", color: "#a28aff", count: 54, size: 2, spread: 100, delay: 0, life: 1.4 }),
      centered({ shape: "meteor", motion: "implode", color: "#68dfff", count: 32, size: 3, spread: 100, delay: 0, life: 1.25 }),
      centered({ shape: "orb", motion: "pulse", color: "#467eff", count: 1, size: 32, spread: 0, delay: .25, life: 2.1 }),
      centered({ shape: "ring", motion: "shockwave", color: "#69dbff", count: 1, size: 4, spread: 100, delay: 1.16, life: 1.6 }),
      centered({ shape: "spark", motion: "pulse", color: "#adf8ff", count: 1, size: 24, spread: 0, delay: 1.16, life: .6 }),
      centered({ shape: "meteor", motion: "burst", color: "#ffbd59", count: 45, size: 5, spread: 100, delay: 1.17, life: 2.1 }),
      centered({ shape: "dust", motion: "burst", color: "#58beff", count: 80, size: 3, spread: 90, delay: 1.35 }),
      centered({ shape: "spark", motion: "pulse", color: "#99acff", count: 26, size: 5, spread: 94, delay: 1.8 }),
    ] },
  },
  {
    id: "blizzard", label: "风雪夜",
    prompt: "5 秒。银蓝色远雪、白色中景雪花和几朵近景大雪花交错飘落，细碎冰晶闪烁，后半段几道淡紫色流星斜划过风雪。",
    effect: { effect: "scene", duration: 5, layers: [
      centered({ shape: "dust", motion: "fall", color: "#95cfff", count: 96, size: 2, spread: 100, delay: 0 }),
      centered({ shape: "snow", motion: "fall", color: "#80bdff", count: 63, size: 3, spread: 100, delay: 0 }),
      centered({ shape: "spark", motion: "pulse", color: "#88e6ff", count: 22, size: 3, spread: 98, delay: .25 }),
      centered({ shape: "meteor", motion: "sweep", color: "#ba96ff", count: 6, size: 4, spread: 100, delay: 2.2 }),
      centered({ shape: "snow", motion: "fall", color: "#dbf7ff", count: 38, size: 6, spread: 100, delay: .4 }),
      centered({ shape: "snow", motion: "fall", color: "#92daff", count: 10, size: 12, spread: 100, delay: 1 }),
    ] },
  },
  {
    id: "hyperspace", label: "星际跃迁",
    prompt: "3 秒。青色和紫色流星从消失点持续向外加速跃迁，穿过银蓝色星尘，中途两圈蓝色冲击波掠过视野。",
    effect: { effect: "scene", duration: 3, layers: [
      centered({ shape: "orb", motion: "pulse", color: "#573eff", count: 1, size: 28, spread: 0, delay: 0 }),
      centered({ shape: "dust", motion: "warp", color: "#91d8ff", count: 100, size: 2, spread: 100, delay: 0 }),
      centered({ shape: "meteor", motion: "warp", color: "#41e8ff", count: 82, size: 4, spread: 100, delay: .12 }),
      centered({ shape: "meteor", motion: "warp", color: "#b089ff", count: 54, size: 6, spread: 100, delay: .45 }),
      centered({ shape: "ring", motion: "shockwave", color: "#67a5ff", count: 2, size: 3, spread: 100, delay: .8, life: 1.8 }),
    ] },
  },
];

import { defaultEffect, effectLabels, parseEffect, type ReminderEffect, type ScreenEffect } from "./reminderEffect";

const libraryKey = "todo-reminder-library-v1";
const legacyKey = "todo-reminder-effect-v1";
export const maxEffectName = 40;
export interface EffectChoice { effect: ReminderEffect; prompt?: string; name?: string }
export interface FavoriteEffect extends EffectChoice { name: string; effect: ScreenEffect }
export interface EffectLibrary { active: EffectChoice; favorites: FavoriteEffect[] }

export function validPrompt(value: unknown): value is string {
  return typeof value === "string" && value.length <= 2000 && !!value.trim();
}

export function checkName(name: string, favorites: FavoriteEffect[]) {
  if (!name.trim() || name !== name.trim() || name.length > maxEffectName || /[\x00-\x1f]/.test(name)) {
    throw new Error("请填写 1–40 字的动效名称");
  }
  if ([...Object.values(effectLabels), "樱花星光", ...favorites.map(item => item.name)].includes(name)) {
    throw new Error("名称已使用，请换个名称");
  }
}

function readChoice(value: unknown): EffectChoice {
  if (!value || typeof value !== "object" || !("effect" in value)) throw new Error("动效记录不完整");
  const effect = parseEffect(value.effect);
  if (!("prompt" in value)) return { effect };
  if (!validPrompt(value.prompt) || "html" in effect) throw new Error("动效提示词无效");
  return { effect, prompt: value.prompt };
}

export function readLibrary(): EffectLibrary {
  const raw = localStorage.getItem(libraryKey);
  if (raw === null) {
    const old = localStorage.getItem(legacyKey);
    return { active: { effect: old ? parseEffect(JSON.parse(old)) : defaultEffect }, favorites: [] };
  }
  const data: unknown = JSON.parse(raw);
  if (!data || typeof data !== "object" || !("active" in data && "favorites" in data) || !Array.isArray(data.favorites)) {
    throw new Error("动效库格式无效");
  }
  const favorites: FavoriteEffect[] = [];
  for (const record of data.favorites as unknown[]) {
    if (!record || typeof record !== "object" || !("name" in record) || typeof record.name !== "string") throw new Error("缺少动效名称");
    checkName(record.name, favorites);
    const { effect, prompt } = readChoice(record);
    if ("html" in effect) throw new Error("收藏的动效格式无效");
    favorites.push({ name: record.name, effect, prompt });
  }
  const active = typeof data.active === "string" ? favorites.find(item => item.name === data.active) : readChoice(data.active);
  if (!active) throw new Error("找不到已启用的动效");
  return { active, favorites };
}

// Commit selection and favorites together, including deletion of an active effect.
export function writeLibrary({ active, favorites }: EffectLibrary) {
  localStorage.setItem(libraryKey, JSON.stringify({ active: active.name ?? active, favorites }));
}

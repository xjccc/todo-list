import { defaultTuning, type SceneEffect, type SceneLayer } from "./reminderEffect";
import { particleSprite } from "./particleSprites";

type Context = CanvasRenderingContext2D;
const turn = 2 * Math.PI;

// Stable seeds make seeking, replay and resizing independent of frame rate.
function particle(index: number, layer: number, count: number) {
  const seed = index + 1 + layer * 113;
  const random = (salt: number) => {
    const n = Math.sin(seed * 12.9898 + salt * 78.233) * 43758.5453;
    return n - Math.floor(n);
  };
  return {
    index,
    u: count === 1 ? 0 : (index + random(1)) / count - .5,
    v: count === 1 ? 0 : random(2) - .5,
    phase: count === 1 ? 0 : random(3),
    angle: turn * (index + random(4) * .88) / count,
    depth: count === 1 ? 1 : .36 + .64 * random(5),
    bend: random(6) - .5,
  };
}
type Particle = ReturnType<typeof particle>;

function position(motion: SceneLayer["motion"], p: Particle, t: number, w: number, h: number) {
  const short = Math.min(w, h);
  const wave = turn * (p.phase + t);
  let angle = p.angle;
  let reach = short * .5 * p.depth;
  let drop = 0;
  switch (motion) {
    case "fall":
    case "rise":
      return {
        x: p.u * w + short * (.047 * Math.sin(wave) + .08 * Math.sin(t * 4) * p.depth),
        y: (t - .5) * h * (motion === "fall" ? 1 : -1),
      };
    case "sweep": return { x: (.5 - t) * w, y: (t - .5 + p.v) * h };
    case "pulse": return { x: p.u * w, y: p.v * h };
    case "shockwave": return { x: 0, y: 0 };
    case "orbit":
      angle += turn * t;
      reach *= .85;
      break;
    case "burst":
      reach *= 1.43 * (1 - (1 - t) ** 3);
      angle += p.bend * t * .62;
      drop = short * .22 * t * t;
      break;
    case "vortex":
      angle += turn * (1.85 - p.depth) * t;
      reach *= .75 + .22 * Math.sin(wave);
      break;
    case "implode":
      angle += t * t * 2.6;
      reach *= 1.5 * (1 - t ** 1.6);
      break;
    case "warp":
      reach = Math.hypot(w, h) * (.01 + .58 * t ** 2.6) * (.7 + p.depth * .3);
      break;
  }
  return { x: Math.cos(angle) * reach, y: Math.sin(angle) * reach + drop };
}

// Sample the same trajectory backwards within this emission, never across a
// wrap. Fast meteors stretch; embers slow down and leave short curved wakes.
function trail(ctx: Context, layer: SceneLayer, p: Particle, t: number, w: number, h: number, radius: number) {
  const tail = Math.min(t, (.08 + .06 * p.phase) * (layer.motion === "burst" ? .74 : 1));
  const samples = 7;
  const opacity = ctx.globalAlpha;
  let from = position(layer.motion, p, t, w, h);
  ctx.strokeStyle = layer.color;
  ctx.lineCap = "round";
  for (let i = 1; i <= samples; i++) {
    const to = position(layer.motion, p, t - tail * i / samples, w, h);
    const weight = 1 - (i - 1) / samples;
    ctx.globalAlpha = opacity * weight * .85;
    ctx.lineWidth = radius * .22 * weight;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    from = to;
  }
  ctx.globalAlpha = opacity;
}

function drawLayer(layer: SceneLayer, index: number) {
  const { shape, motion } = layer;
  // A wave covers almost the entire surface. Overlapping dozens of these
  // would saturate the additive blend and redraw millions of pixels per ring.
  const count = motion === "shockwave" ? Math.min(layer.count, 3) : layer.count;
  const points = Array.from({ length: count }, (_, i) => particle(i, index, count));
  const sprites = Array.from({ length: shape === "snow" ? 3 : 1 }, (_, i) => particleSprite(shape, layer.color, i));
  const repeats = motion === "fall" || motion === "rise" || motion === "sweep" || motion === "warp";
  const spread = layer.spread / 100;
  return (ctx: Context, t: number, width: number, height: number) => {
    const short = Math.min(width, height);
    const w = width * spread, h = height * spread;
    ctx.save();
    ctx.translate((layer.x / 100 - .5) * width, (layer.y / 100 - .5) * height);
    if (shape !== "petal" && shape !== "heart" && shape !== "snow") ctx.globalCompositeOperation = "lighter";
    const opacity = ctx.globalAlpha * Math.min(1, t * 12, (1 - t) * 7);
    for (const p of points) {
      const wave = turn * (p.phase + t);
      let age = t;
      let radius = short * .005 * layer.size * p.depth;
      let alpha = opacity * (.5 + .5 * p.depth);
      if (repeats) {
        if (count > 1) age = (p.phase + t * (.55 + p.depth * (motion === "warp" ? 2.4 : .85))) % 1;
        alpha *= Math.min(1, age * 8, (1 - age) * 8);
        if (motion === "warp") radius *= .2 + 1.5 * age ** 2;
      } else if (motion === "shockwave") {
        age = count === 1 ? t : t * 1.5 - .5 * p.index / (count - 1);
        if (age <= 0 || age >= 1) continue;
        radius += short * spread * .65 * (1 - (1 - age) ** 3);
        alpha *= (1 - age) ** 1.6 * Math.min(1, age * 18);
      } else if (motion === "pulse") {
        radius *= .89 + .11 * Math.sin(wave);
        alpha *= .77 + .23 * Math.sin(wave);
      } else if (motion === "burst") {
        age = Math.max(0, (t - p.phase * .09) / (1 - p.phase * .09));
        alpha *= Math.min(1, age * 22) * (1 - age ** 1.6);
      }
      if (shape === "dust" || shape === "spark") alpha *= .82 + .18 * Math.sin(3 * wave);
      if (alpha < .005) continue;
      const { x, y } = position(motion, p, age, w, h);
      ctx.globalAlpha = alpha;
      if (shape === "meteor" && spread && motion !== "pulse") trail(ctx, layer, p, age, w, h, radius);
      ctx.save();
      ctx.translate(x, y);
      if (shape === "petal") ctx.scale(Math.cos(wave * 1.5), 1);
      ctx.rotate(shape === "ring" || shape === "snow" ? wave * (.6 + p.bend) : Math.sin(wave) * .65);
      sprites[p.index % sprites.length](ctx, radius);
      ctx.restore();
    }
    ctx.restore();
  };
}

export function sceneFrames(scene: SceneEffect) {
  const { density, size, color } = scene.tuning ?? defaultTuning;
  const layers = scene.layers.map((layer, index) => ({
    start: layer.delay, life: layer.life ?? scene.duration - layer.delay,
    paint: drawLayer({
      ...layer, color: color || layer.color, size: layer.size * size / 100,
      // Preserve singleton cores. Tuning only affects the render budget, not the saved scene.
      count: layer.count === 1 ? 1 : Math.max(1, Math.round(layer.count * density / 100)),
    }, index),
  }));
  function draw(ctx: Context, time: number, still: boolean, width: number, height: number) {
    for (const { start, life, paint } of layers) {
      const progress = still ? .36 : (time - start) / life;
      if (progress > 0 && progress < 1) paint(ctx, progress, width, height);
    }
  }
  return { duration: scene.duration, draw };
}

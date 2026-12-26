import { drawSlap } from "./slap";
import { centered } from "./scenePresets";
import { sceneFrames } from "./sceneEffects";
import { defaultTuning, type EffectSpec } from "./reminderEffect";

const palettes = {
  gold: ["#fff1b4", "#ffbf50", "#ed7624"],
  silver: ["#ffffff", "#ced2de", "#828799"],
  rose: ["#ffe1ec", "#ff91b0", "#e45171"],
};
const turn = 2 * Math.PI;
type Context = CanvasRenderingContext2D;

function circle(ctx: Context, radius: number, color: string | CanvasGradient, stroke = 0) {
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, turn);
  if (stroke) {
    ctx.strokeStyle = color;
    ctx.lineWidth = stroke;
    ctx.stroke();
  } else {
    ctx.fillStyle = color;
    ctx.fill();
  }
}

function bomb(ctx: Context, colors: string[], progress: number) {
  ctx.save();
  ctx.translate(-4, 8);
  ctx.rotate(.4 + .06 * progress);
  ctx.scale(1 + .09 * progress ** 4, 1 - .06 * progress ** 4);

  // Shorten the quadratic fuse from its lit end as it burns down.
  const remaining = 1 - progress;
  const tipX = 22 * remaining ** 2;
  const tipY = -29 - 42 * remaining + 17 * remaining ** 2;
  ctx.lineCap = "round";
  ctx.strokeStyle = "#ae8850";
  ctx.lineWidth = 3.5;
  ctx.beginPath();
  ctx.moveTo(0, -29);
  ctx.quadraticCurveTo(0, -29 - 21 * remaining, tipX, tipY);
  ctx.stroke();
  ctx.fillStyle = "#262627";
  ctx.fillRect(-7, -31, 14, 10);

  const surface = ctx.createRadialGradient(-11, -16, 0, 0, 0, 26);
  surface.addColorStop(0, "#82828a");
  surface.addColorStop(.4, "#353539");
  surface.addColorStop(.92, "#060607");
  surface.addColorStop(1, "#242426");
  ctx.shadowColor = "#0006";
  ctx.shadowBlur = 9;
  ctx.shadowOffsetY = 4;
  circle(ctx, 25, surface);
  ctx.shadowOffsetY = ctx.shadowBlur = 0;
  circle(ctx, 25, "#ffffff47", 1);
  ctx.beginPath();
  ctx.arc(0, 0, 20, 3.77, 4.35);
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = "#ffffff88";
  ctx.stroke();

  ctx.translate(tipX, tipY);
  ctx.shadowColor = colors[1];
  ctx.shadowBlur = 8;
  circle(ctx, 3.5, colors[0]);
  ctx.shadowBlur = 0;
  for (let i = 0; i < 10; i++) {
    ctx.rotate(turn / 10);
    ctx.fillStyle = colors[i % 3];
    ctx.fillRect(5, -1, 2 + 4 * Math.sin(progress * 26 + i) ** 2, 1.5);
  }
  ctx.restore();
}

function bloom(ctx: Context, radius: number, color: string, opacity: number) {
  const light = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
  light.addColorStop(0, color);
  light.addColorStop(.35, color + "74");
  light.addColorStop(1, color + "00");
  ctx.save();
  ctx.globalAlpha *= opacity;
  circle(ctx, radius, light);
  ctx.restore();
}

// Below, scene time spans the explosion only. Keep it in sync with the cue
// regardless of the original duration of a saved bomb.
export const bombImpact = .34;

function energy(spec: EffectSpec, colors: string[]) {
  const [white, gold, amber] = colors;
  const count = spec.count;
  if (spec.effect === "ring") return sceneFrames({ effect: "scene", duration: 1, tuning: spec.tuning, layers: [
    centered({ shape: "ring", motion: "shockwave", color: gold, count: 3, size: 6, spread: 90, delay: 0 }),
    centered({ shape: "meteor", motion: "vortex", color: amber, count: Math.ceil(count * .42), size: 4, spread: 84, delay: 0 }),
    centered({ shape: "spark", motion: "burst", color: white, count, size: 3, spread: 95, delay: .05 }),
    centered({ shape: "orb", motion: "pulse", color: gold, count: 1, size: 28, spread: 0, delay: 0 }),
    centered({ shape: "spark", motion: "pulse", color: "#ffffff", count: 1, size: 26, spread: 0, delay: 0 }),
  ] });
  if (spec.effect === "bomb") return sceneFrames({ effect: "scene", duration: 1, tuning: spec.tuning, layers: [
    centered({ shape: "ring", motion: "shockwave", color: amber, count: 1, size: 18, spread: 100, delay: 0, life: .72 }),
    centered({ shape: "orb", motion: "pulse", color: amber, count: 1, size: 32, spread: 0, delay: 0, life: .5 }),
    centered({ shape: "meteor", motion: "burst", color: gold, count, size: 5, spread: 100, delay: 0, life: .83 }),
    centered({ shape: "dust", motion: "burst", color: amber, count: Math.min(count * 2, 60), size: 3, spread: 98, delay: .03 }),
    centered({ shape: "dust", motion: "burst", color: gold, count: Math.ceil(count * .4), size: 2, spread: 48, delay: .26 }),
    centered({ shape: "spark", motion: "burst", color: white, count: Math.ceil(count * .35), size: 6, spread: 82, delay: .16 }),
  ] });
}

export function builtInFrames(spec: EffectSpec, fullscreen: boolean) {
  const { color, density, size: particleSize } = spec.tuning ?? defaultTuning;
  // Cool light on the silver halo echoes the mark on the app icon.
  const palette = spec.effect === "ring" && spec.palette === "silver"
    ? ["#a0ecff", "#4ebcfa", "#296de8"] : palettes[spec.palette];
  const colors = color ? ["#FFFFFF", color, color] : palette;
  const count = Math.max(1, Math.round(spec.count * density / 100));
  const light = energy(spec, colors);
  const points = Array.from({ length: spec.effect === "confetti" ? count : 0 }, (_, i) => ({
    angle: i * 2.4,
    speed: .48 + ((i + Math.random()) / count) * .62,
    size: (.7 + Math.random() * 1.15) * particleSize / 100,
    spin: Math.random() * 16 - 8,
    color: colors[i % 3],
  }));

  function confetti(ctx: Context, t: number, width: number, height: number) {
    // Two fans launch from below. Drag slows the paper while gravity and
    // alternating face / edge views carry it back across the screen.
    const travel = 1 - Math.exp(-4 * t);
    ctx.globalAlpha *= 1 - t ** 4;
    for (const p of points) {
      const direction = Math.cos(p.angle) > 0 ? 1 : -1;
      const x = direction * (.4 - (.05 + Math.cos(p.angle) ** 2 * .82) * travel);
      const y = .54 - (p.speed + .16 * Math.abs(Math.sin(p.angle))) * 1.26 * travel + 1.14 * t * t;
      const rotation = p.angle + p.spin * t;
      ctx.save();
      ctx.translate(width * x + 6 * Math.sin(rotation), height * y);
      ctx.rotate(rotation);
      ctx.scale(.2 + .8 * Math.abs(Math.cos(rotation * 1.7)), 1);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.size, -p.size * 2.2, p.size * 2, p.size * 4.4);
      ctx.fillStyle = "#ffffff52";
      ctx.fillRect(-p.size, -p.size * 2.2, p.size * 2, p.size * 1.4);
      ctx.restore();
    }
  }

  function paint(ctx: Context, t: number, width: number, height: number, still: boolean) {
    const size = Math.min(width, height);
    switch (spec.effect) {
      case "slap":
        drawSlap(ctx, still ? 1 : t, colors, count, width, height, particleSize / 100);
        break;
      case "bomb":
        if (still || t < bombImpact) {
          const scale = size / 112 * (fullscreen ? .72 : 1);
          ctx.scale(scale, scale);
          bloom(ctx, 66, colors[2], .24 + t);
          bomb(ctx, colors, still ? 0 : t / bombImpact);
        } else {
          const age = (t - bombImpact) / (1 - bombImpact);
          if (age < .35) {
            const power = (1 - age / .35) ** 2;
            bloom(ctx, size * (.53 + age), colors[1], .94 * power);
            bloom(ctx, size * .33, colors[0], power);
          }
          light?.draw(ctx, age, false, width, height);
        }
        break;
      case "ring":
        light?.draw(ctx, still ? .28 : t, false, width, height);
        break;
      case "confetti":
        confetti(ctx, still ? .42 : t, width, height);
        break;
    }
  }

  function draw(ctx: Context, time: number, still: boolean, width: number, height: number) {
    const t = still ? 0 : time / spec.duration;
    if (!still) {
      ctx.save();
      paint(ctx, t, width, height, false);
      ctx.restore();
    }
    if (still || (!fullscreen && t > .82 && spec.effect !== "slap")) {
      ctx.globalAlpha = still ? 1 : (t - .82) / .18;
      paint(ctx, 0, width, height, true);
    }
  }
  return { duration: spec.duration, draw };
}

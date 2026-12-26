import { drawSlap } from "./slap";
import type { EffectSpec } from "./reminderEffect";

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

function wave(ctx: Context, radius: number, color: string, line: number) {
  const rim = ctx.createRadialGradient(0, 0, radius * .7, 0, 0, radius);
  rim.addColorStop(0, color + "00");
  rim.addColorStop(.88, color + "19");
  rim.addColorStop(1, color + "65");
  circle(ctx, radius, rim);
  circle(ctx, radius, color, line);
}

export function builtInFrames(spec: EffectSpec, fullscreen: boolean) {
  // Cool light on the silver halo echoes the mark on the app icon.
  const colors = spec.effect === "ring" && spec.palette === "silver"
    ? ["#a0ecff", "#4ebcfa", "#296de8"] : palettes[spec.palette];
  const points = Array.from({ length: spec.effect === "slap" ? 0 : spec.count }, (_, i) => ({
    angle: i * 2.4,
    speed: .48 + ((i + Math.random()) / spec.count) * .62,
    size: .7 + Math.random() * 1.15,
    spin: Math.random() * 16 - 8,
    color: colors[i % 3],
  }));

  function rings(ctx: Context, t: number, reach: number) {
    const opacity = ctx.globalAlpha;
    for (let i = 0; i < 4; i++) {
      const age = t * 1.45 - i * .15;
      if (age < 0 || age > 1) continue;
      const radius = 3 + reach * (1 - (1 - age) ** 2);
      ctx.globalAlpha = opacity * (1 - age) ** .8;
      wave(ctx, radius, colors[i % 3], 1.25 - age);
    }
    ctx.globalAlpha = opacity * (1 - t);
    bloom(ctx, 34 + t * 32, colors[1], .76);
    ctx.save();
    ctx.scale(1 - t * .55, 1 - t * .55);
    ctx.beginPath();
    ctx.moveTo(0, -15);
    for (let i = 0; i < 4; i++) {
      ctx.bezierCurveTo(1.6, -4, 4, -1.6, 15, 0);
      ctx.rotate(turn / 4);
    }
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.restore();
    for (const p of points) {
      const radius = 5 + (1 - (1 - t) ** 2) * reach * p.speed;
      const angle = p.angle + t * p.spin * .12;
      ctx.save();
      ctx.translate(radius * Math.cos(angle), radius * Math.sin(angle));
      ctx.rotate(angle + t);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.size, -.35, 2 * p.size, .7);
      ctx.fillRect(-.35, -p.size, .7, 2 * p.size);
      ctx.restore();
    }
  }

  function explosion(ctx: Context, t: number, reach: number, height: number) {
    const travel = 1 - Math.exp(-4 * t);
    ctx.globalAlpha = (1 - t) ** 2;
    wave(ctx, 16 + reach * travel, colors[1], 2.5 - t * 2);
    bloom(ctx, 34 + reach * travel, colors[1], .6);
    bloom(ctx, 23 + 42 * travel, colors[0], (1 - t) ** 5);
    for (const p of points) {
      const radius = reach * p.speed * travel;
      const tail = Math.min(radius, reach * .24 * (1 - travel)) + p.size;
      ctx.save();
      ctx.translate(radius * Math.cos(p.angle), radius * Math.sin(p.angle) + height * .52 * t * t);
      ctx.rotate(p.angle + p.spin * t * t);
      ctx.globalAlpha = 1 - t * t;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.moveTo(-tail, 0);
      ctx.lineTo(0, -p.size * .45);
      ctx.lineTo(p.size, 0);
      ctx.lineTo(0, p.size * .45);
      ctx.fill();
      circle(ctx, p.size * .47, colors[0]);
      ctx.restore();
    }
  }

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
    const reach = Math.hypot(width, height) / 2;
    switch (spec.effect) {
      case "slap":
        drawSlap(ctx, still ? 1 : t, colors, spec.count, width, height);
        break;
      case "bomb":
        if (still || t < .34) {
          const scale = size / 112 * (fullscreen ? .72 : 1);
          ctx.scale(scale, scale);
          bloom(ctx, 66, colors[2], .24 + t);
          bomb(ctx, colors, still ? 0 : t / .34);
        } else {
          explosion(ctx, (t - .34) / .66, reach, height);
        }
        break;
      case "ring":
        rings(ctx, still ? .24 : t, fullscreen ? reach : size * .52);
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

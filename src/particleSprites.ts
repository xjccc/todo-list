import type { SceneLayer } from "./reminderEffect";

type Context = CanvasRenderingContext2D;
const turn = 2 * Math.PI;

// Rasterize each layer once, including the soft halo. The transparent margin
// lets light spill beyond the shape without a full-canvas blur on each frame.
export function particleSprite(shape: SceneLayer["shape"], color: string, variant = 0) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = shape === "ring" ? 512 : 192;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法绘制动效");
  const half = canvas.width / 2;
  ctx.translate(half, half);
  const margin = shape === "ring" ? 1.16 : 1.8;
  ctx.scale(half / margin, half / margin);
  paint(ctx, shape, color, variant);
  return (target: Context, radius: number) => {
    const r = radius * margin;
    target.drawImage(canvas, -r, -r, r * 2, r * 2);
  };
}

function paint(ctx: Context, shape: SceneLayer["shape"], color: string, variant: number) {
  const light = ctx.createRadialGradient(0, 0, 0, 0, 0, 1.8);
  light.addColorStop(0, "#ffffff");
  light.addColorStop(.08, color);
  light.addColorStop(.26, color + "8a");
  light.addColorStop(.55, color + "27");
  light.addColorStop(1, color + "00");
  if (shape === "ring") {
    const rim = ctx.createRadialGradient(0, 0, .64, 0, 0, 1.16);
    rim.addColorStop(0, color + "00");
    rim.addColorStop(.54, color + "18");
    rim.addColorStop(.66, color + "80");
    rim.addColorStop(.69, "#fff");
    rim.addColorStop(.71, color + "96");
    rim.addColorStop(1, color + "00");
    ctx.fillStyle = rim;
    ctx.fillRect(-1.16, -1.16, 2.32, 2.32);
    for (let i = 0; i < 3; i++) {
      ctx.rotate(turn / 3);
      ctx.strokeStyle = color + "bb";
      ctx.lineWidth = .009;
      ctx.beginPath();
      ctx.arc(0, 0, .94, -.65, .24);
      ctx.stroke();
      ctx.save();
      ctx.translate(1, 0);
      ctx.scale(.1, .28);
      ctx.fillStyle = light;
      ctx.fillRect(-2, -2, 4, 4);
      ctx.restore();
    }
    return;
  }
  if (shape !== "heart" && shape !== "petal") {
    ctx.fillStyle = light;
    ctx.fillRect(-1.8, -1.8, 3.6, 3.6);
  }
  const shade = ctx.createLinearGradient(-.3, -.94, .25, .9);
  shade.addColorStop(0, "#fff");
  shade.addColorStop(.5, color);
  shade.addColorStop(1, color + "90");
  ctx.fillStyle = shade;
  ctx.beginPath();
  switch (shape) {
    case "orb":
    case "meteor":
    case "dust":
      ctx.fillStyle = "#fffffff0";
      ctx.arc(0, 0, shape === "dust" ? .31 : .105, 0, turn);
      break;
    case "petal":
      ctx.moveTo(0, 1);
      ctx.bezierCurveTo(-1, .1, -.63, -1.45, -.05, -.68);
      ctx.bezierCurveTo(.54, -1.46, 1.02, .02, 0, 1);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(0, .88);
      ctx.quadraticCurveTo(.16, .15, -.05, -.62);
      ctx.strokeStyle = "#FFFFFF75";
      ctx.lineWidth = .045;
      ctx.stroke();
      return;
    case "heart":
      ctx.moveTo(0, .95);
      ctx.bezierCurveTo(-2, -.42, -.48, -1.42, 0, -.5);
      ctx.bezierCurveTo(.48, -1.42, 2, -.42, 0, .95);
      break;
    case "star":
      for (let i = 0; i < 10; i++) {
        const r = i % 2 ? .39 : 1;
        ctx.lineTo(Math.sin(turn * i / 10) * r, -Math.cos(turn * i / 10) * r);
      }
      break;
    case "snow":
      ctx.strokeStyle = shade;
      ctx.lineWidth = .065;
      ctx.lineCap = "round";
      for (let i = 0; i < 6; i++) {
        ctx.rotate(turn / 6);
        ctx.moveTo(0, 0); ctx.lineTo(0, 1);
        for (const y of variant === 0 ? [.76] : [.5, .8]) {
          const branch = variant === 2 ? .17 : .26;
          ctx.moveTo(-branch, y + .18); ctx.lineTo(0, y); ctx.lineTo(branch, y + .18);
        }
        if (variant === 2) {
          ctx.moveTo(0, .4); ctx.lineTo(.346, .2);
        }
      }
      ctx.stroke();
      return;
    case "spark":
      ctx.fillStyle = "#fffcf2";
      ctx.moveTo(0, -1);
      for (let i = 0; i < 4; i++) {
        ctx.quadraticCurveTo(.04, -.04, 1, 0);
        ctx.rotate(turn / 4);
      }
      break;
  }
  ctx.fill();
}

type Context = CanvasRenderingContext2D;

// Illustrated in palm coordinates. The heel runs into the wrist so at contact
// it passes through the bottom edge, while the fingertips fan towards the viewer.
const hand = new Path2D([
  "M-27 100 Q-27 68 -35 60 C-51 45 -54 29 -68 13 L-94 -8",
  "C-107 -20 -96 -32 -81 -25 C-66 -19 -52 -1 -46 -7",
  "Q-42 -10 -47 -29 L-63 -83 C-67 -99 -49 -106 -43 -90",
  "L-23 -35 Q-20 -30 -19 -37 L-22 -103 C-22 -121 0 -121 1 -104",
  "L5 -36 Q6 -32 9 -36 L21 -92 C25 -109 45 -104 42 -87",
  "L31 -26 Q31 -22 35 -25 L56 -63 C64 -77 80 -69 74 -54",
  "L53 -4 C45 17 49 38 33 59 Q26 67 30 97 Q4 109 -27 100 Z",
].join(" "));

const folds = new Path2D([
  "M-44 -5 Q-12 1 -14 42 M-30 -11 Q-10 -10 18 11 M-9 -20 Q16 -21 39 -9",
  "M-19 65 Q1 69 20 65 M-77 -4 Q-72 -5 -69 -11",
  "M-53 -68 Q-47 -65 -40 -71 M-45 -47 Q-39 -46 -33 -50",
  "M-17 -85 Q-11 -81 -4 -86 M-15 -59 Q-9 -56 -2 -60",
  "M23 -76 Q29 -72 35 -74 M18 -54 Q24 -50 30 -52",
  "M52 -44 Q55 -40 61 -40 M43 -29 Q47 -25 53 -25",
].join(" "));

const highlights = new Path2D([
  "M-95 -18 Q-90 -26 -73 -13 M-57 -80 Q-62 -94 -51 -92",
  "M-16 -93 Q-17 -109 -9 -109 M24 -81 Q26 -99 35 -95 M56 -51 Q62 -67 68 -62",
  "M-55 18 Q-39 36 -35 44",
].join(" "));

function softLight(ctx: Context, x: number, y: number, w: number, h: number, color: string) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(w, h);
  const light = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  light.addColorStop(0, color);
  light.addColorStop(1, color.slice(0, 7) + "00");
  ctx.fillStyle = light;
  ctx.fillRect(-1, -1, 2, 2);
  ctx.restore();
}

function palm(ctx: Context, [light, mid, deep]: string[]) {
  const skin = ctx.createLinearGradient(-40, -108, 50, 72);
  skin.addColorStop(0, light);
  skin.addColorStop(.48, mid);
  skin.addColorStop(1, deep);
  ctx.save();
  ctx.translate(1, 4);
  ctx.fillStyle = "#30112336";
  ctx.fill(hand);
  ctx.restore();
  ctx.fillStyle = skin;
  ctx.fill(hand);
  ctx.save();
  ctx.clip(hand);
  ctx.lineWidth = 10;
  ctx.strokeStyle = deep + "58";
  ctx.stroke(hand);
  softLight(ctx, -2, 16, 42, 52, deep + "bd");
  softLight(ctx, -37, 20, 23, 39, light + "cf");
  softLight(ctx, 24, 25, 25, 51, light + "a6");
  softLight(ctx, -5, -24, 55, 26, light + "9c");
  softLight(ctx, 0, 86, 32, 50, mid);
  ctx.translate(0, 1.6);
  ctx.strokeStyle = "#ffffff54";
  ctx.lineWidth = 1.6;
  ctx.stroke(folds);
  ctx.translate(0, -1.6);
  ctx.strokeStyle = "#56263850";
  ctx.stroke(folds);
  ctx.strokeStyle = "#ffffff90";
  ctx.lineWidth = 3;
  ctx.stroke(highlights);
  ctx.restore();
  ctx.strokeStyle = "#4523386e";
  ctx.lineWidth = 1.7;
  ctx.stroke(hand);
}

const contact = .52;
const unit = (v: number) => Math.max(0, Math.min(1, v));

function wind(ctx: Context, width: number, height: number, x: number, y: number, colors: string[], strength: number) {
  ctx.save();
  ctx.globalAlpha *= strength;
  const length = x + width / 2;
  ctx.translate(x, y);
  const streak = ctx.createLinearGradient(-length, 0, 0, 0);
  streak.addColorStop(0, colors[0] + "00");
  streak.addColorStop(.65, colors[0]);
  streak.addColorStop(1, colors[1]);
  ctx.fillStyle = streak;
  for (let i = -4; i <= 4; i++) {
    const end = height * i * .073;
    const tail = end * 1.18 + height * .13;
    const thickness = height * (i % 3 === 0 ? .022 : .009);
    ctx.beginPath();
    ctx.moveTo(-length, tail);
    ctx.quadraticCurveTo(-length * .44, tail + height * .07, 0, end);
    ctx.quadraticCurveTo(-length * .44, tail + height * .07 + thickness, -length, tail);
    ctx.fill();
  }
  ctx.restore();
}

function impact(ctx: Context, age: number, colors: string[], count: number, size: number, radius: number, particleScale: number) {
  const progress = 1 - (1 - unit(age / .32)) ** 3;
  ctx.save();
  ctx.scale(size, size);
  const wave = .17 + progress * radius / size;
  ctx.globalAlpha *= (1 - progress) ** .7;
  ctx.strokeStyle = colors[0];
  ctx.lineWidth = .023 * (1 - progress);
  ctx.beginPath();
  ctx.arc(0, 0, wave, 0, Math.PI * 2);
  ctx.stroke();
  for (let i = 0; i < count; i++) {
    ctx.rotate(2.4);
    const length = (.08 + (i * 31 % 19) / 64) * particleScale;
    const start = wave * (.52 + (i * 13 % 23) / 48);
    ctx.fillStyle = colors[i % 3];
    ctx.beginPath();
    ctx.moveTo(start, -.004);
    ctx.lineTo(start + length, 0);
    ctx.lineTo(start, .004);
    ctx.fill();
  }
  ctx.restore();
}

export function drawSlap(ctx: Context, t: number, colors: string[], count: number, width: number, height: number, particleScale = 1) {
  const approach = unit(t / contact);
  const age = Math.max(0, t - contact);
  const size = Math.min(height, width * 1.03);
  const radius = Math.hypot(width, height) / 2;
  const travel = .24 * approach + .76 * approach ** 3;
  const recoil = Math.exp(-age * 15) * Math.sin(age * 52);
  const x = width * (-.45 * (1 - travel)) + size * .043 * recoil;
  const y = size * (.105 * Math.sin(Math.PI * approach) - .018 * recoil);
  const zoom = .16 + .13 * approach + .71 * approach ** 3;
  const scale = (zoom - .25 * unit(age / .23) - .11 * recoil) * size / 200;
  ctx.save();
  ctx.lineCap = ctx.lineJoin = "round";
  if (age < .08) wind(ctx, width, size, x, y, colors, approach ** 2 * (1 - age / .08));
  if (age < .32 && t >= contact) impact(ctx, age, colors, count, size, radius, particleScale);

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-.39 + .68 * travel + .13 * recoil);
  ctx.scale(scale, scale);
  ctx.translate(0, 10);
  palm(ctx, colors);
  ctx.restore();

  // One diffused contact glint, not a repeating full-field flash.
  if (age < .11 && t >= contact) {
    const reach = size * (.29 + 3 * age);
    ctx.globalAlpha *= .76 * (1 - age / .11) ** 2;
    softLight(ctx, 0, 0, reach, reach, "#fffef7");
  }
  ctx.restore();
}

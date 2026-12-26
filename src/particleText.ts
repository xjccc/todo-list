type Context = CanvasRenderingContext2D;

const em = 144;
const leading = em * 1.2;
const font = `700 ${em}px "PingFang SC", "Microsoft YaHei", system-ui, sans-serif`;
const maxParticles = 1440;
const turn = 2 * Math.PI;

function surface(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(width);
  canvas.height = Math.ceil(height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法绘制粒子文字");
  return ctx;
}

// Measure whole lines so kerning and emoji sequences survive wrapping.
function layouts(text: string) {
  const ctx = surface(1, 1);
  ctx.font = font;
  const chars = Array.from(new Intl.Segmenter().segment(text), part => part.segment);
  return Array.from({ length: Math.min(chars.length, 4) }, (_, index) => {
    const rows = index + 1;
    const lines: { line: string; x: number; y: number }[] = [];
    let width = 0, top = Infinity, bottom = -Infinity;
    for (let i = 0; i < rows; i++) {
      const from = Math.round(chars.length * i / rows);
      const to = Math.round(chars.length * (i + 1) / rows);
      const line = chars.slice(from, to).join("").trim();
      if (!line) continue;
      const m = ctx.measureText(line);
      const y: number = lines.length * leading;
      width = Math.max(width, m.actualBoundingBoxLeft + m.actualBoundingBoxRight);
      top = Math.min(top, y - m.actualBoundingBoxAscent);
      bottom = Math.max(bottom, y + m.actualBoundingBoxDescent);
      lines.push({ line, x: (m.actualBoundingBoxLeft - m.actualBoundingBoxRight) / 2, y });
    }
    return { lines, width, height: bottom - top, center: (top + bottom) / 2 };
  });
}
type Layout = ReturnType<typeof layouts>[number];

function fit(layout: Layout, width: number, height: number) {
  return Math.min(Math.min(width, height) * .42 / em, width * .84 / layout.width, height * .7 / layout.height);
}

function sample(ctx: Context) {
  const { width, height } = ctx.canvas;
  const { data } = ctx.getImageData(0, 0, width, height);
  let ink = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] > 96) ink++;

  // One seeded sample per equal portion of the ink, including the last glyph.
  let seed = 17;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const count = Math.min(maxParticles, ink, Math.round(180 + Math.sqrt(ink) * 9));
  const points = [];
  let seen = 0, next = count ? random() * ink / count : 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] <= 96 || ++seen <= next) continue;
    const pixel = (i - 3) / 4;
    const angle = random() * turn;
    const reach = .46 + random() * .25;
    points.push({
      x: pixel % width + .5 - width / 2,
      y: Math.floor(pixel / width) + .5 - height / 2,
      dx: Math.cos(angle) * reach, dy: Math.sin(angle) * reach,
      bend: random() - .32, phase: random() * turn,
      delay: random() * .125, depth: random(),
    });
    next = (points.length + random()) * ink / count;
  }
  return points;
}

function rasterize(layout: Layout, color: string) {
  const ctx = surface(layout.width + em * .6, layout.height + em * .6);
  const { width, height } = ctx.canvas;
  ctx.translate(width / 2, height / 2 - layout.center);
  ctx.font = font;
  ctx.fillStyle = color;
  for (const { line, x, y } of layout.lines) ctx.fillText(line, x, y);
  const points = sample(ctx);

  // Bake the glow after sampling so it never fills the counters of small glyphs.
  ctx.shadowColor = color;
  ctx.shadowBlur = em * .14;
  const light = ctx.createLinearGradient(0, layout.center - layout.height / 2, 0, layout.center + layout.height / 2);
  light.addColorStop(0, "#ffffffcb");
  light.addColorStop(.54, "#ffffff38");
  light.addColorStop(1, "#ffffff88");
  for (const { line, x, y } of layout.lines) {
    ctx.fillStyle = color;
    ctx.fillText(line, x, y);
    ctx.save();
    ctx.shadowBlur = 0;
    ctx.fillStyle = light;
    ctx.fillText(line, x, y);
    ctx.restore();
  }
  return { layout, points, image: ctx.canvas };
}

function spark(color: string, rays: boolean) {
  const ctx = surface(64, 64);
  ctx.translate(32, 32);
  const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, 32);
  glow.addColorStop(0, "#fff");
  glow.addColorStop(.12, "#ffffffed");
  glow.addColorStop(.21, color + "ce");
  glow.addColorStop(.46, color + "46");
  glow.addColorStop(1, color + "00");
  ctx.fillStyle = glow;
  ctx.fillRect(-32, -32, 64, 64);
  if (rays) {
    ctx.fillStyle = "#fff";
    ctx.moveTo(0, -32);
    for (let i = 0; i < 4; i++) {
      ctx.quadraticCurveTo(1, -1, 32, 0);
      ctx.rotate(turn / 4);
    }
    ctx.fill();
  }
  return ctx.canvas;
}

function smooth(value: number) {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

export function particleText(text: string, color: string) {
  const options = layouts(text.trim());
  const dust = spark(color, false), star = spark(color, true);
  let cache: ReturnType<typeof rasterize> | undefined;

  return (ctx: Context, progress: number, width: number, height: number) => {
    if (!options.length || progress <= 0 || progress >= 1 || width <= 0 || height <= 0) return;
    let layout = options[0];
    for (const candidate of options) {
      if (fit(candidate, width, height) > fit(layout, width, height) * 1.12) layout = candidate;
    }
    if (cache?.layout !== layout) cache = rasterize(layout, color);
    const { image, points } = cache;
    const scale = fit(layout, width, height);
    const short = Math.min(width, height);
    const entering = progress < .5;
    const time = entering ? progress : 1 - progress;
    const hold = smooth((time - .275) / .115);
    const opacity = ctx.globalAlpha * smooth(time / .12);
    ctx.save();
    if (hold > 0) {
      ctx.globalAlpha = opacity * hold;
      const w = image.width * scale, h = image.height * scale;
      ctx.drawImage(image, -w / 2, -h / 2, w, h);
    }
    ctx.globalCompositeOperation = "lighter";
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      const flight = 1 - smooth((time - p.delay * .45) / (.29 + p.delay * .55));
      const wave = progress * 18 + p.phase;
      const shimmer = .68 + .32 * Math.sin(wave);
      const glint = i % 53 === 0;
      const drift = i % 7 === 0 ? (1 - flight) * short * (.02 + p.depth * .26) : 0;
      const curve = p.bend * flight * (1 - flight) * (entering ? 1 : -1);
      const dx = entering ? p.dx : -p.dy, dy = entering ? p.dy : p.dx;
      const x = p.x * scale + width * (dx * flight - dy * curve) + drift * p.dx;
      const y = p.y * scale + height * (dy * flight + dx * curve) + drift * p.dy;
      const radius = short * (glint ? .037 * shimmer : .005 + .014 * p.depth ** 2);
      ctx.globalAlpha = opacity * shimmer * (glint || drift ? 1 : 1 - .38 * hold);
      ctx.drawImage(glint ? star : dust, x - radius, y - radius, radius * 2, radius * 2);
    }
    ctx.restore();
  };
}

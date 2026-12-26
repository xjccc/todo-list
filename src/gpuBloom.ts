const maxEdge = 768;

const vertexShader = `#version 300 es
out vec2 uv;
void main() {
  uv = vec2(gl_VertexID == 1 ? 2.0 : 0.0, gl_VertexID == 2 ? 2.0 : 0.0);
  gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
}`;

const fragmentShader = `#version 300 es
precision highp float;
in vec2 uv;
uniform sampler2D inputImage;
uniform sampler2D source;
uniform vec2 axis;
uniform float strength;
out vec4 color;

vec4 pairAt(float distancePx) {
  vec2 offset = axis * distancePx;
  return texture(inputImage, uv + offset) + texture(inputImage, uv - offset);
}

void main() {
  // Linear filtering combines adjacent taps of a 13-tap Gaussian (sigma 2.5).
  color = texture(inputImage, uv) * 0.161003
        + pairAt(1.440286) * 0.265537
        + pairAt(3.363547) * 0.123134
        + pairAt(5.293178) * 0.030827;
  if (axis.y > 0.0) {
    // Mask out the cores already painted by the canvas underneath.
    color *= strength * (1.0 - texture(source, uv).a);
  }
}`;

type GL = WebGL2RenderingContext;

function attach(gl: GL, program: WebGLProgram, type: number, code: string) {
  const shader = gl.createShader(type);
  if (!shader) return false;
  gl.shaderSource(shader, code);
  gl.compileShader(shader);
  gl.attachShader(program, shader);
  gl.deleteShader(shader); // Released with the program, including on link failure.
  return true;
}

function bindTexture(gl: GL, unit: number, texture: WebGLTexture) {
  gl.activeTexture(unit);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}

/** Owns the target's WebGL2 state and backing size until dispose(). */
export function createBloom(target: HTMLCanvasElement) {
  try {
    const gl = target.getContext("webgl2", {
      alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false,
    });
    const attributes = gl?.getContextAttributes();
    if (!gl || !attributes?.alpha || !attributes.premultipliedAlpha) return null;
    const small = target.ownerDocument.createElement("canvas").getContext("2d");
    return small ? initialize(target, gl, small) : null;
  } catch {
    return null;
  }
}

function initialize(target: HTMLCanvasElement, gl: GL, small: CanvasRenderingContext2D) {
  const program = gl.createProgram();
  const input = gl.createTexture();
  const horizontal = gl.createTexture();
  const framebuffer = gl.createFramebuffer();
  let disposed = false;

  function dispose() {
    if (disposed) return;
    disposed = true;
    target.removeEventListener("webglcontextlost", dispose);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(null);
    gl.deleteFramebuffer(framebuffer);
    gl.deleteTexture(horizontal);
    gl.deleteTexture(input);
    gl.deleteProgram(program);
    small.canvas.width = 0;
  }

  if (!program || !input || !horizontal || !framebuffer
    || !attach(gl, program, gl.VERTEX_SHADER, vertexShader)
    || !attach(gl, program, gl.FRAGMENT_SHADER, fragmentShader)) {
    dispose();
    return null;
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    dispose();
    return null;
  }

  gl.useProgram(program);
  const sampler = gl.getUniformLocation(program, "inputImage");
  const axis = gl.getUniformLocation(program, "axis");
  const gain = gl.getUniformLocation(program, "strength");
  gl.uniform1i(gl.getUniformLocation(program, "source"), 0);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.disable(gl.DITHER);
  bindTexture(gl, gl.TEXTURE1, horizontal);
  bindTexture(gl, gl.TEXTURE0, input);
  target.addEventListener("webglcontextlost", dispose);

  let ready = false;
  function resize(w: number, h: number) {
    if (ready && w === target.width && h === target.height) return true;
    if (target.width !== w) target.width = w;
    if (target.height !== h) target.height = h;
    small.canvas.width = w;
    small.canvas.height = h;
    small.globalCompositeOperation = "copy";
    small.imageSmoothingQuality = "medium";
    gl.viewport(0, 0, w, h);
    for (const unit of [gl.TEXTURE1, gl.TEXTURE0]) {
      gl.activeTexture(unit);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, horizontal, 0);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    ready = gl.getError() === gl.NO_ERROR && status === gl.FRAMEBUFFER_COMPLETE;
    return ready;
  }

  function render(source: HTMLCanvasElement, strength = 0.8) {
    if (disposed || gl.isContextLost() || source === target) return false;
    const scale = Math.min(1 / 3, maxEdge / Math.max(source.width, source.height));
    const w = Math.min(maxEdge, Math.ceil(source.width * scale));
    const h = Math.min(maxEdge, Math.ceil(source.height * scale));
    if (!w || !h || !resize(w, h)) {
      gl.clear(gl.COLOR_BUFFER_BIT);
      return false;
    }
    const amount = Number.isFinite(strength) ? Math.min(1.5, Math.max(0, strength)) : 0.8;
    if (!amount) {
      gl.clear(gl.COLOR_BUFFER_BIT);
      return true;
    }

    try {
      // Downsample before uploading so even high-DPI sources use bounded textures.
      small.drawImage(source, 0, 0, w, h);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, small.canvas);
    } catch {
      // A cross-origin source can taint the staging canvas until its next resize.
      ready = false;
      gl.clear(gl.COLOR_BUFFER_BIT);
      return false;
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.uniform1i(sampler, 0);
    gl.uniform2f(axis, 1 / w, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.uniform1i(sampler, 1);
    gl.uniform2f(axis, 0, 1 / h);
    gl.uniform1f(gain, amount);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return !gl.isContextLost();
  }

  return { render, dispose };
}

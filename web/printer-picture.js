// The chamber camera's picture, drawn sharp. Zoomed in on a small job, the browser's own scaling (the CSS transform on
// the player) is bilinear: it blends the four camera pixels nearest each screen pixel, which softens edges the zoom
// enlarges. Here the camera's own frame (the player's <video>, or a still's <img>) is resampled straight to the
// screen's pixels with a Lanczos-3 filter instead — six camera pixels each way weighed by a windowed sinc, as image
// editors scale — in two passes (across, then down), zoomed and moved as the overlay's view says, so the walls stay on
// the part. Below the camera's own resolution it widens the filter, so a picture shown smaller does not alias either.
//
// It covers the player exactly (the same view, the same box), so where WebGL 2 is missing nothing changes: the player
// shows as before. The player stays where it is underneath, playing: its frames are what is drawn.

const VERTEX = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

// One pass of the filter along one axis. uAcross: 1 → along x (source → the across pass's texture, a row per camera
// row), 0 → along y (that texture → the screen). The sums are in camera px: texel i's centre is at i + 0.5.
const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform ivec2 uSrcSize;    // the texture read: the camera's frame, or the across pass's
uniform vec2 uOut;         // this pass's target, device px
uniform vec2 uOrigin;      // the canvas's top left from the box's, device px (≤ 0: the canvas is snapped outwards)
uniform float uPx;         // picture px per device px
uniform vec2 uCam;         // the frame's size, px
uniform float uZoom;       // picture px per frame px
uniform vec2 uOffset;      // picture px
uniform float uScale;      // device px per frame px, at most 1: the filter is widened by 1 / uScale below 1
uniform int uAcross;
out vec4 colour;
const float PI = 3.14159265;
float lanczos(float x) {
  x = abs(x);
  if (x < 1e-5) return 1.0;
  if (x >= 3.0) return 0.0;
  float p = PI * x;
  return 3.0 * sin(p) * sin(p / 3.0) / (p * p);
}
void main() {
  // where this device pixel's centre falls on the camera's frame (y down, as the picture's)
  vec2 box = (vec2(gl_FragCoord.x, uOut.y - gl_FragCoord.y) + uOrigin) * uPx;
  vec2 cam = (box - uOffset) / uZoom;
  if (uAcross == 0 && (cam.x < 0.0 || cam.y < 0.0 || cam.x > uCam.x || cam.y > uCam.y)) { colour = vec4(0.0); return; } // the box's own background
  float c = (uAcross == 1 ? cam.x : cam.y) - 0.5;
  float r = 3.0 / uScale;
  int first = int(floor(c - r)) + 1, last = int(floor(c + r));
  int n = uAcross == 1 ? uSrcSize.x : uSrcSize.y;
  ivec2 fixedAt = ivec2(gl_FragCoord.xy); // the other axis: this target pixel's own column or row
  // the across pass's target has a row per camera row, the camera's top row first
  if (uAcross == 1) fixedAt.y = int(uOut.y) - 1 - fixedAt.y;
  vec4 sum = vec4(0.0);
  float weights = 0.0;
  for (int i = first; i <= last; i++) {
    float w = lanczos((float(i) - c) * uScale);
    int k = clamp(i, 0, n - 1);
    sum += w * texelFetch(uSrc, uAcross == 1 ? ivec2(k, fixedAt.y) : ivec2(fixedAt.x, uSrcSize.y - 1 - k), 0);
    weights += w;
  }
  colour = vec4((sum / weights).rgb, 1.0);
}`;

/**
 * holder: the camera's box; before: the element to draw over (the player's box); cam: printer.js CAMERA; view() → the
 * picture's view now ({zoom, x, y}, picture px: printer-camera.js pictureView); source() → the element whose frame is
 * shown (<video> or <img>), or null. → {canvas, snapshot(), setActive(on)}, or null when the browser has no WebGL 2.
 */
export function createPicture(holder, before, cam, view, source) {
  const canvas = document.createElement('canvas');
  canvas.className = 'picture';
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: false });
  if (!gl) return null;
  const shader = (type, text) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, text);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const program = gl.createProgram();
  gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  const u = Object.fromEntries(['uSrc', 'uSrcSize', 'uOut', 'uOrigin', 'uPx', 'uCam', 'uZoom', 'uOffset', 'uScale', 'uAcross'].map((n) => [n, gl.getUniformLocation(program, n)]));
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(program, 'aPos');
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
  const texture = () => {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t;
  };
  const frame = texture(), across = texture(), fbo = gl.createFramebuffer();
  const W = cam.size[0];
  let acrossSize = '', shown = null, fresh = false, drawnKey = '', timer = null, watched = null;
  holder.insertBefore(canvas, before.nextSibling);

  /** A video calls back with each new frame it presents; a still is fresh when it has (re)loaded. */
  const watch = (el) => {
    if (el === watched) return;
    watched = el;
    fresh = true;
    if (el instanceof HTMLVideoElement && el.requestVideoFrameCallback) {
      const next = () => { if (watched !== el) return; fresh = true; el.requestVideoFrameCallback(next); };
      el.requestVideoFrameCallback(next);
    } else if (el) el.addEventListener('load', () => { if (watched === el) fresh = true; });
  };

  function draw() {
    const el = source();
    watch(el);
    const ready = el && (el instanceof HTMLVideoElement ? el.readyState >= 2 && el.videoWidth : el.complete && el.naturalWidth);
    canvas.classList.toggle('shown', !!ready);
    if (!ready) { shown = null; return; }
    // the canvas on whole device pixels, just covering the box (#dashboard is scaled to the screen, so the box's edges
    // fall between them): one canvas pixel to one screen pixel, so nothing resamples what is drawn here a second time
    const r = holder.getBoundingClientRect(), dpr = window.devicePixelRatio || 1, s = r.width / (holder.clientWidth || 1);
    const L = r.left * dpr, T = r.top * dpr, left = Math.floor(L), top = Math.floor(T);
    const ow = Math.ceil(r.right * dpr) - left, oh = Math.ceil(r.bottom * dpr) - top;
    if (!(ow > 0 && oh > 0 && r.width > 0)) return;
    const v = view(), key = [left, top, ow, oh, L.toFixed(2), T.toFixed(2), v.zoom.toFixed(4), v.x.toFixed(2), v.y.toFixed(2)].join('|');
    if (!fresh && el === shown && key === drawnKey) return; // nothing new to show
    if (canvas.width !== ow || canvas.height !== oh) { canvas.width = ow; canvas.height = oh; }
    // placed by a transform: layout would round a left or a width to 1/64 px, enough to have the screen resample it
    Object.assign(canvas.style, { width: `${ow}px`, height: `${oh}px`,
      transform: `translate(${(left / dpr - r.left) / s}px, ${(top / dpr - r.top) / s}px) scale(${1 / (s * dpr)})` });
    gl.activeTexture(gl.TEXTURE0);
    if (fresh || el !== shown) {
      gl.bindTexture(gl.TEXTURE_2D, frame);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, el);
      fresh = false;
      shown = el;
    }
    const sw = el.videoWidth || el.naturalWidth, sh = el.videoHeight || el.naturalHeight;
    // the frame is the camera's whole picture whatever its own size (W picture px across): the sums are in its px
    gl.uniform1i(u.uSrc, 0);
    gl.uniform2f(u.uOrigin, left - L, top - T);
    gl.uniform1f(u.uPx, W / (r.width * dpr)); // the picture's W px span the box's width
    gl.uniform2f(u.uCam, sw, sh);
    gl.uniform1f(u.uZoom, (v.zoom * W) / sw); // a frame px is this many picture px
    gl.uniform2f(u.uOffset, v.x, v.y);
    gl.uniform1f(u.uScale, Math.min(1, (v.zoom * ow) / sw)); // device px per frame px
    // across: the frame → a texture the screen's width, a row per row of the frame
    if (acrossSize !== `${ow}x${sh}`) {
      acrossSize = `${ow}x${sh}`;
      gl.bindTexture(gl.TEXTURE_2D, across);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, ow, sh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, across, 0);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, ow, sh);
    gl.bindTexture(gl.TEXTURE_2D, frame);
    gl.uniform2i(u.uSrcSize, sw, sh);
    gl.uniform2f(u.uOut, ow, sh);
    gl.uniform1i(u.uAcross, 1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    // down: that texture → the screen
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, ow, oh);
    gl.bindTexture(gl.TEXTURE_2D, across);
    gl.uniform2i(u.uSrcSize, ow, sh);
    gl.uniform2f(u.uOut, ow, oh);
    gl.uniform1i(u.uAcross, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    drawnKey = key;
  }

  return {
    canvas,
    /** The picture as drawn, as a PNG data URL (DevTools, tools/: drawn afresh, read before the page composites it). */
    snapshot() { drawnKey = ''; draw(); return canvas.toDataURL('image/png'); },
    /** Draw (every animation frame, only when there is something new to show) while the screen is up. */
    setActive(on) {
      if (on && timer == null) {
        const loop = () => { try { draw(); } catch (err) { console.warn('printer picture failed', err); } timer = requestAnimationFrame(loop); };
        timer = requestAnimationFrame(loop);
      } else if (!on && timer != null) { cancelAnimationFrame(timer); timer = null; }
    },
  };
}

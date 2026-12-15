// The job over the chamber camera, as a translucent hologram: the walls of the job as Studio sliced them (the plan
// service's toolpath — printer-camera.js wallMesh), drawn through the camera's own lens (printer.js CAMERA, the sums
// of printer-camera.js `project`, here in the vertex shader) at the plate's height of the moment, so the walls stand
// where the printer is building them.
//
// The look: a hologram in the frame's accent — faint glass whose silhouettes glow (the wall seen edge-on), ruled every
// OVERLAY.gridMm in x, y and z like a wire mesh, a band of light sweeping up the part every OVERLAY.scanSeconds and a
// slow ripple through it; a bright ring at the layer being printed; what is already printed only a ghost of the rest,
// so the real plastic shows through. Added light, so it never darkens the picture.
//
// Three.js is imported only when a job first has walls, and it renders only while it has something to show.

const VERTEX = /* glsl */ `
uniform mat3 uR;
uniform vec3 uT, uEye;
uniform vec2 uF, uC, uSize;
uniform vec4 uK;
uniform float uZoom, uDrop;
uniform vec2 uOffset;
attribute vec2 aNormal;
varying vec3 vPlate;
varying vec2 vNormal;
varying float vFacing;
void main() {
  vec3 w = vec3(position.xy, position.z - uDrop);
  vec3 c = uR * w + uT;
  float r = length(c.xy);
  float th = atan(r, c.z);
  float t2 = th * th;
  float thd = th * (1.0 + t2 * (uK.x + t2 * (uK.y + t2 * (uK.z + t2 * uK.w))));
  vec2 px = uF * (r > 1e-9 ? c.xy * (thd / r) : vec2(0.0)) + uC;
  px = px * uZoom + uOffset; // the picture's view: zoomed in on the job, moved down for what is to come
  gl_Position = vec4(px.x / uSize.x * 2.0 - 1.0, 1.0 - px.y / uSize.y * 2.0, 0.0, 1.0);
  vec3 view = normalize(uEye - w);
  vFacing = abs(dot(vec3(aNormal, 0.0), view));
  vPlate = position;
  vNormal = aNormal;
}`;

const FRAGMENT = /* glsl */ `
uniform vec3 uColour;
uniform float uTime, uNow, uTop, uGrid, uScanSeconds, uPrinted, uDim;
varying vec3 vPlate;
varying vec2 vNormal;
varying float vFacing;
// 1 on a rule every uGrid mm of coordinate s, antialiased by how fast s changes across the pixel
float rule(float s) {
  float d = abs(fract(s / uGrid + 0.5) - 0.5) * uGrid;
  return 1.0 - smoothstep(0.0, 1.25, d / max(fwidth(s), 1e-4));
}
void main() {
  // the mesh: rules in z (level rings) and, along each wall, in whichever of x and y runs along it
  float mesh = max(rule(vPlate.z), max(rule(vPlate.x) * abs(vNormal.y), rule(vPlate.y) * abs(vNormal.x)));
  float rim = pow(1.0 - vFacing, 2.5);
  float span = max(uTop, 1.0);
  float scanZ = mod(uTime / uScanSeconds, 1.25) * span * 1.0 - 0.1 * span;
  float scan = exp(-pow((vPlate.z - scanZ) / (0.035 * span + 2.0), 2.0));
  float ripple = 0.8 + 0.2 * sin(uTime * 2.1 + (vPlate.x + vPlate.y) * 0.21 + vPlate.z * 0.34);
  float a = (0.05 + 0.32 * rim + 0.42 * mesh) * ripple + 0.55 * scan * (0.4 + 0.6 * mesh);
  a *= vPlate.z < uNow ? uPrinted : 1.0;
  a += 0.85 * exp(-pow((vPlate.z - uNow) / 0.6, 2.0));
  gl_FragColor = vec4(uColour * a, clamp(a, 0.0, 1.0) * uDim); // light added; the picture behind dimmed only a little
}`;

/** holder: the element the canvas fills (the camera's box: the walls are drawn zoomed and moved as the picture is);
 *  cam, pose the lens (printer.js CAMERA, printer-camera.js cameraPose); cfg printer.js OVERLAY; `at()` → {drop: the
 *  plate's drop (mm), now: the top of what is printed (mm), view: the picture's (printer-camera.js pictureView)},
 *  asked every frame, and handed to `drawn` once the frame is drawn (for what goes over the walls). Drawn at the box's
 *  own resolution, so zoomed walls stay sharp.
 *  → {walls, set(walls | null, bounds), setActive(on), resize()} */
export async function createOverlay(holder, cam, pose, cfg, at, drawn = () => {}) {
  const THREE = await import('three');
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true }) // premultiplied: the page adds rgb and dims by alpha;
  renderer.setClearColor(0x000000, 0);
  renderer.domElement.className = 'overlay';
  holder.append(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.Camera(); // the vertex shader does the projecting
  const R = pose.R;
  const uniforms = {
    uR: { value: new THREE.Matrix3().set(...R) }, // set() takes rows first; GLSL gets it column-major, so uR * w is R·w
    uT: { value: new THREE.Vector3(...pose.t) },
    uEye: { value: new THREE.Vector3(...pose.eye) },
    uF: { value: new THREE.Vector2(...cam.f) },
    uC: { value: new THREE.Vector2(...cam.c) },
    uK: { value: new THREE.Vector4(...cam.k) },
    uSize: { value: new THREE.Vector2(...cam.size) },
    uZoom: { value: 1 }, uOffset: { value: new THREE.Vector2(0, 0) }, uDrop: { value: 0 },
    uColour: { value: new THREE.Color(cfg.colour) },
    uTime: { value: 0 }, uNow: { value: 0 }, uTop: { value: 1 },
    uGrid: { value: cfg.gridMm }, uScanSeconds: { value: cfg.scanSeconds }, uPrinted: { value: cfg.printed }, uDim: { value: cfg.dim },
  };
  const material = new THREE.ShaderMaterial({
    uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT,
    transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor,
  });
  let mesh = null, timer = null;
  const started = performance.now();

  function resize() {
    const w = holder.clientWidth, h = holder.clientHeight;
    if (!w || !h) return;
    const scale = holder.getBoundingClientRect().width / w; // #dashboard is scaled to the screen
    renderer.setPixelRatio(Math.min(2, scale * (window.devicePixelRatio || 1)));
    renderer.setSize(w, h, false);
    uniforms.uSize.value.set(cam.size[0], (cam.size[0] * h) / w); // picture px across the canvas: the box can be taller than the picture
  }
  function frame() {
    const now = at();
    uniforms.uTime.value = (performance.now() - started) / 1000;
    uniforms.uDrop.value = now.drop;
    uniforms.uNow.value = now.now;
    uniforms.uZoom.value = now.view.zoom;
    uniforms.uOffset.value.set(now.view.x, now.view.y);
    renderer.render(scene, camera);
    drawn(now);
  }

  const view = {
    walls: null, // the walls drawn (wallMesh's answer), null none
    /** Draw these walls (printer-camera.js wallMesh, and the job's bounds), or none. */
    set(walls, bounds) {
      view.walls = walls;
      if (mesh) { scene.remove(mesh); mesh.geometry.dispose(); mesh = null; }
      if (!walls) { renderer.clear(); return; }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(walls.position, 3));
      geometry.setAttribute('aNormal', new THREE.BufferAttribute(walls.normal, 2));
      geometry.setIndex(new THREE.BufferAttribute(walls.index, 1));
      mesh = new THREE.Mesh(geometry, material);
      mesh.frustumCulled = false; // its positions are the plate's, not the scene's: the shader places them
      scene.add(mesh);
      uniforms.uTop.value = bounds[5];
      resize();
      frame();
    },
    /** Shimmer (there are walls and the screen is up) or rest on the last frame. */
    setActive(on) {
      if (on && timer == null) timer = setInterval(frame, 1000 / cfg.fps);
      else if (!on && timer != null) { clearInterval(timer); timer = null; }
    },
    resize,
  };
  new ResizeObserver(() => { resize(); if (mesh) frame(); }).observe(holder); // the box grows while the picture is moved down
  return view;
}

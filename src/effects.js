// Optional visual effects. Nothing here touches physics, controls or scoring.
// Every effect is a switch: off means exactly how the game looked without it.
import * as THREE from 'three';
import { BALL_R, HEAD_Z, LANE } from './physics.js';
import { HALL, PITCH } from './layout.js';

/** Order and wording of the debug panel. `on` is the default. */
export const EFFECTS = [
  { id: 'glow', name: 'Neon glow', on: true },
  { id: 'noise', name: 'Surface noise', on: true },
  { id: 'normal', name: 'Normal maps', on: true },
  { id: 'rough', name: 'Roughness', on: true },
  { id: 'ao', name: 'Contact shade (AO)', on: true },
  { id: 'env', name: 'HDR room light', on: true },
  { id: 'shadow', name: 'Soft shadows', on: true },
  { id: 'particles', name: 'Particles', on: true },
  { id: 'blur', name: 'Motion blur', on: true },
  { id: 'grade', name: 'Colour grade', on: true },
  { id: 'planar', name: 'Floor reflection', on: true },
];
/** The game before any of this: no effects, just the polished floor it always had. */
export const BEFORE = Object.fromEntries(EFFECTS.map((e) => [e.id, e.id === 'planar']));

// ------------------------------------------------------------- tiling textures, made at load
const SIZE = 256;

/** Tiling value noise: px by py lattice cells across the texture. */
function lattice(px, py, rnd) {
  const g = Float32Array.from({ length: px * py }, rnd);
  return (u, v) => {
    const x = u * px;
    const y = v * py;
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    let fx = x - xi;
    let fy = y - yi;
    fx *= fx * (3 - 2 * fx);
    fy *= fy * (3 - 2 * fy);
    const at = (i, j) => g[(i % px) + (j % py) * px];
    return (at(xi, yi) * (1 - fx) + at(xi + 1, yi) * fx) * (1 - fy) + (at(xi, yi + 1) * (1 - fx) + at(xi + 1, yi + 1) * fx) * fy;
  };
}

function field(octaves, rnd) {
  const layers = octaves.map(([px, py, w]) => [lattice(px, py, rnd), w]);
  const out = new Float32Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) for (const [f, w] of layers) out[y * SIZE + x] += f(x / SIZE, y / SIZE) * w;
  return out;
}

function packed(channels, aniso) {
  const data = new Uint8Array(SIZE * SIZE * 4);
  channels.forEach((c, k) => { for (let i = 0; i < c.length; i++) data[i * 4 + k] = Math.max(0, Math.min(255, c[i] * 255)); });
  const t = new THREE.DataTexture(data, SIZE, SIZE);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = Math.min(aniso, 4);
  t.needsUpdate = true;
  return t;
}

/** Slopes of a height field, as the two halves of a normal map. */
function slopes(h, strength) {
  const at = (x, y) => h[((y + SIZE) % SIZE) * SIZE + ((x + SIZE) % SIZE)];
  const sx = new Float32Array(h.length);
  const sy = new Float32Array(h.length);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      sx[y * SIZE + x] = 0.5 + (at(x - 1, y) - at(x + 1, y)) * strength;
      sy[y * SIZE + x] = 0.5 + (at(x, y - 1) - at(x, y + 1)) * strength;
    }
  }
  return [sx, sy];
}

function makeTextures(aniso) {
  let s = 20260101;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const fine = field([[8, 8, 0.4], [19, 19, 0.3], [47, 47, 0.2], [101, 101, 0.1]], rnd);
  const broad = field([[3, 3, 0.5], [7, 7, 0.32], [13, 13, 0.18]], rnd);
  const grain = field([[40, 3, 0.45], [97, 5, 0.35], [128, 11, 0.2]], rnd);
  const specks = field([[61, 61, 0.6], [113, 113, 0.4]], rnd).map((v) => Math.max(0, v - 0.62) * 2.6);
  const plaster = field([[23, 23, 0.5], [53, 53, 0.35], [109, 109, 0.15]], rnd);
  return {
    detail: packed([fine, broad, grain, specks], aniso),
    bump: packed([...slopes(plaster, 1.5), ...slopes(grain, 1.5)], aniso),
  };
}

// ------------------------------------------------------------- the hall's surfaces
// noise, bump, roughness, roughness variation | texture repeats per metre, F0, Fresnel limit, 1 for wood grain
const SURFACES = {
  wood: [0.20, 0.10, 0.20, 0.30, 0.9, 0.05, 0.62, 1],
  walnut: [0.45, 0.12, 0.50, 0.30, 1.1, 0.03, 0.20, 1],
  gutter: [0.30, 0.05, 0.50, 0.35, 1.3, 0.04, 0.24, 0],
  carpet: [0.55, 0.90, 0.95, 0.05, 4.0, 0.00, 0.02, 0],
  cap: [0.10, 0.04, 0.24, 0.25, 1.4, 0.05, 0.45, 0],
  dark: [0.25, 0.30, 0.60, 0.30, 1.5, 0.03, 0.15, 0],
  paint: [0.10, 0.13, 0.46, 0.40, 2.7, 0.03, 0.28, 0],
  gloss: [0.03, 0.02, 0.10, 0.15, 2.0, 0.05, 0.60, 0],
};
const surfaceFor = (name) => SURFACES[name] ?? (/^ball_|chrome/.test(name) ? SURFACES.gloss : SURFACES.paint);

const HALL_VERTEX = /* glsl */ `
varying vec3 vWorldPos;
varying vec3 vWorldN;
void main() {
  vWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;
  vWorldN = mat3(modelMatrix) * normal;`;

const HALL_PARS = /* glsl */ `
varying vec3 vWorldPos;
varying vec3 vWorldN;
uniform float uNoise, uNormal, uRough, uAO, uEnv, uPlanar;
uniform sampler2D tDetail, tBump, tAO;
uniform samplerCube tRoom;
uniform vec4 uSurfA, uSurfB;
void main() {`;

// Neighbouring lanes share one plank texture; shifting each by whole boards hides the repeat.
const TILE = (2 * HALL.x) / Math.floor((2 * HALL.x) / 1.0541);
const HALL_MAP = /* glsl */ `
#ifdef USE_MAP
  float tile = vWorldPos.z > 0.0 ? floor((vWorldPos.x + ${HALL.x.toFixed(3)}) / ${TILE.toFixed(5)}) : floor(vWorldPos.x / ${PITCH.toFixed(3)} + 0.5) + 20.0;
  vec2 plankUv = vMapUv + vec2(floor(fract(sin(tile * 12.9898) * 43758.5) * 39.0) / 39.0 * uNoise, 0.0);
  diffuseColor *= textureGrad(map, plankUv, dFdx(vMapUv), dFdy(vMapUv));
#endif`;

const HALL_SURFACE = /* glsl */ `
  {
    vec3 N = normalize(vWorldN);
    vec3 a = abs(N);
    bool flat_ = uSurfB.w < 0.5 ? a.y > 0.35 : a.y > 0.6;
    vec2 w; vec3 T; vec3 B;
    if (flat_) { w = vWorldPos.xz; T = vec3(1.0, 0.0, 0.0); B = vec3(0.0, 0.0, 1.0); }
    else if (a.x > a.z) { w = vWorldPos.yz; T = vec3(0.0, 1.0, 0.0); B = vec3(0.0, 0.0, 1.0); }
    else { w = vWorldPos.xy; T = vec3(1.0, 0.0, 0.0); B = vec3(0.0, 1.0, 0.0); }
    if (uSurfB.w > 0.5) w.y *= 0.12;                      // grain runs along the board
    vec2 uv1 = w * uSurfB.x;
    vec2 uv2 = mat2(0.8, 0.6, -0.6, 0.8) * w * uSurfB.x * 0.37 + 0.31;   // turned and rescaled, so repeats never line up
    vec4 d1 = texture2D(tDetail, uv1);
    vec4 d2 = texture2D(tDetail, uv2);
    float broad = texture2D(tDetail, w * 0.09 + 0.17).g - 0.5;
    float n = mix(d1.r, d1.b, uSurfB.w) * 0.55 + d2.g * 0.45 - 0.5;

    outgoingLight *= 1.0 + uNoise * uSurfA.x * (n * 1.5 + broad * 1.6);
    outgoingLight *= mix(vec3(1.0), vec3(1.0 + broad * 0.10, 1.0, 1.0 - broad * 0.16), uNoise * uSurfB.w);

    vec4 bump = texture2D(tBump, uv1) * 2.0 - 1.0;
    vec2 slope = mix(bump.rg, bump.ba * vec2(1.0, 0.3), uSurfB.w);
    #ifdef USE_MAP
      float board = vMapUv.x * 39.0;                      // tiny bevel where two boards meet
      float edge = fract(board);
      slope.x += (smoothstep(0.08, 0.0, edge) - smoothstep(0.92, 1.0, edge)) * 0.9 * (1.0 - smoothstep(0.08, 0.35, fwidth(board)));
    #endif
    vec2 px = fwidth(uv1);
    float near_ = 1.0 - smoothstep(0.006, 0.05, max(px.x, px.y));   // too fine to see from here would only sparkle
    vec3 Nb = normalize(N + (T * slope.x + B * slope.y) * uSurfA.y * uNormal * near_);
    const vec3 lamp = vec3(0.17, 0.84, 0.51);             // the baked light mostly comes from overhead
    outgoingLight *= clamp(1.0 + (dot(Nb, lamp) - dot(N, lamp)) * 2.2, 0.4, 1.7);

    #ifdef USE_LIGHTMAP
      float ao = 0.3 + 0.7 * texture2D(tAO, vLightMapUv).r;
      outgoingLight *= mix(1.0, ao * (0.35 + 0.65 * ao), uAO);
    #else
      float ao = 1.0;
    #endif

    float rough = uSurfA.z;
    #ifdef USE_MAP
      // Fresh oil shines on the first two thirds of a lane; the last third and the approach are dry.
      float oil = step(vWorldPos.z, 0.0) * (1.0 - smoothstep(11.5, 13.5, -vWorldPos.z + n * 1.6));
      rough = mix(0.36, 0.09, oil);
    #endif
    rough = mix(0.32, clamp(rough + uSurfA.w * (d2.g - 0.5 + (d1.r - 0.5) * 0.5 * near_), 0.04, 1.0), uRough);
    vec3 V = normalize(cameraPosition - vWorldPos);
    float facing = clamp(dot(N, V), 0.0, 1.0);
    vec3 R = reflect(-V, Nb);
    // Aim the reflection at the real walls, not at infinity.
    vec3 far_ = max((vec3(${HALL.x.toFixed(2)}, ${HALL.ceiling.toFixed(2)}, ${HALL.back.toFixed(2)}) - vWorldPos) / R, (vec3(-${HALL.x.toFixed(2)}, 0.0, ${HALL.mask.toFixed(2)}) - vWorldPos) / R);
    float hit = max(min(min(far_.x, far_.y), far_.z), 0.0);
    vec3 dir = vWorldPos + R * hit - vec3(0.0, 1.1, -9.0);
    vec3 room = textureLod(tRoom, dir, rough * 7.5).rgb;
    float fresnel = uSurfB.y + (uSurfB.z - uSurfB.y) * pow(1.0 - facing, 5.0);
    float shine = max(uEnv, uRough * 0.6) * (1.0 - rough * 0.55) * mix(1.0, ao, uAO);
    #ifdef USE_MAP
      shine *= 1.0 - uPlanar;                             // the mirror floor already covers the boards
    #endif
    outgoingLight = mix(outgoingLight, room, fresnel * shine);
  }
  #include <opaque_fragment>`;

const PROP_PARS = /* glsl */ `
varying vec3 vObj;
uniform float uNoise, uNormal, uRough, uGlow;
uniform sampler2D tDetail, tBump;
uniform vec2 uRim;
uniform vec4 uProp; // bump, roughness, roughness variation, scuffing
vec4 around(sampler2D t, float s) { // projected from the front and the side, so there is no seam
  vec3 k = abs(normalize(vec3(vObj.x, 0.0001, vObj.z)));
  k.x *= k.x;
  return mix(texture2D(t, vObj.xy * s), texture2D(t, vObj.zy * s + 0.37), k.x);
}
void main() {`;

/** Shared switches and textures; one change here updates every material. */
export class Surfaces {
  constructor(aniso) {
    const { detail, bump } = makeTextures(aniso);
    const v = (value) => ({ value });
    this.u = { uNoise: v(0), uNormal: v(0), uRough: v(0), uAO: v(0), uEnv: v(0), uPlanar: v(0), uGlow: v(0), tDetail: v(detail), tBump: v(bump), tAO: v(null), tRoom: v(null) };
  }

  hall(material, name) {
    const s = surfaceFor(name);
    material.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, this.u, { uSurfA: { value: new THREE.Vector4(...s.slice(0, 4)) }, uSurfB: { value: new THREE.Vector4(...s.slice(4)) } });
      sh.vertexShader = sh.vertexShader.replace('void main() {', HALL_VERTEX);
      sh.fragmentShader = sh.fragmentShader.replace('void main() {', HALL_PARS).replace('#include <map_fragment>', HALL_MAP).replace('#include <opaque_fragment>', HALL_SURFACE);
    };
    material.customProgramCacheKey = () => 'hall';
  }

  /** rim: how much neon catches the edges. lamp: light rising from the strips beside the pin deck. */
  prop(material, { bump, rough, vary, scuff, rim = 0.35, lamp = 0 }) {
    material.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, this.u, { uProp: { value: new THREE.Vector4(bump, rough, vary, scuff) }, uRim: { value: new THREE.Vector2(rim, lamp) } });
      sh.vertexShader = sh.vertexShader.replace('void main() {', 'varying vec3 vObj;\nvoid main() {\n  vObj = position;');
      sh.fragmentShader = sh.fragmentShader
        .replace('void main() {', PROP_PARS)
        .replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
          vec4 marks = around(tDetail, 7.0);
          // Pins wear where they hit each other and the ball: a grubby band at the belly.
          float wear = uProp.w * smoothstep(0.05, 0.10, vObj.y) * smoothstep(0.17, 0.12, vObj.y);
          diffuseColor.rgb *= 1.0 - uNoise * (wear * (0.10 + marks.a * 0.75) + uProp.w * (0.5 - marks.g) * 0.10);`)
        .replace('#include <roughnessmap_fragment>', /* glsl */ `#include <roughnessmap_fragment>
          roughnessFactor = mix(roughnessFactor, clamp(uProp.y + (marks.g - 0.5) * uProp.z * 2.0 + wear * 0.35, 0.05, 1.0), uRough);`)
        .replace('#include <normal_fragment_maps>', /* glsl */ `#include <normal_fragment_maps>
          normal = normalize(normal + vec3(around(tBump, 5.0).rg * 2.0 - 1.0, 0.0) * uProp.x * uNormal);`)
        .replace('#include <opaque_fragment>', /* glsl */ `
          {
            float edge = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 2.2);
            vec3 neon = mix(vec3(0.10, 0.75, 1.0), vec3(1.0, 0.12, 0.52), smoothstep(-0.35, 0.35, normal.x));
            outgoingLight += uGlow * (neon * edge * uRim.x + vec3(0.75, 0.35, 1.0) * exp(-max(vObj.y, 0.0) * 16.0) * uRim.y);
          }
          #include <opaque_fragment>`);
    };
    material.customProgramCacheKey = () => 'prop';
  }
}

// ------------------------------------------------------------- contact shade under pins
export class ContactShade {
  constructor(texture, count) {
    const mat = new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, opacity: 0.85 });
    this.mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), mat, count);
    this.mesh.renderOrder = 3;
    this.mesh.frustumCulled = false;
    this.m = new THREE.Matrix4();
    this.q = new THREE.Quaternion();
    this.up = new THREE.Vector3();
    this.Y = new THREE.Vector3(0, 1, 0);
  }

  /** Upright pins get a round patch; toppled ones a long patch along their length. */
  set(i, pos, quat) {
    let lift = 0;
    const p = new THREE.Vector3();
    const s = new THREE.Vector3(0, 0, 0);
    if (pos && pos.y > -0.05 && Math.abs(pos.x) < LANE.half && pos.z > -LANE.end) {
      this.up.set(0, 1, 0).applyQuaternion(quat);
      const flat = Math.hypot(this.up.x, this.up.z);
      lift = Math.max(0, 1 - Math.max(0, pos.y - 0.06) / 0.25);
      p.set(pos.x + this.up.x * 0.19 * flat, 0.0045, pos.z + this.up.z * 0.19 * flat);
      s.set((0.17 + 0.03 * flat) * lift, 1, (0.17 + 0.32 * flat) * lift);
      this.q.setFromAxisAngle(this.Y, Math.atan2(this.up.x, this.up.z));
    }
    this.mesh.setMatrixAt(i, this.m.compose(p, this.q, s));
  }

  done() { this.mesh.instanceMatrix.needsUpdate = true; }
}

// ------------------------------------------------------------- particles: feedback only
const MAX = 140;
export class Particles {
  constructor() {
    this.p = Array.from({ length: MAX }, () => ({ life: 0 }));
    this.next = 0;
    this.last = 0;
    this.time = 0;
    const g = new THREE.BufferGeometry();
    this.pos = new THREE.BufferAttribute(new Float32Array(MAX * 3), 3);
    this.col = new THREE.BufferAttribute(new Float32Array(MAX * 4), 4);
    this.size = new THREE.BufferAttribute(new Float32Array(MAX), 1);
    g.setAttribute('position', this.pos);
    g.setAttribute('tint', this.col);
    g.setAttribute('size', this.size);
    this.points = new THREE.Points(g, new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uScale: { value: 800 } },
      vertexShader: `attribute vec4 tint; attribute float size; varying vec4 vTint; uniform float uScale;
        void main() { vTint = tint; vec4 v = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * v; gl_PointSize = min(size * uScale / -v.z, 90.0); }`,
      fragmentShader: `varying vec4 vTint;
        void main() { float a = smoothstep(0.5, 0.05, length(gl_PointCoord - 0.5)); if (a * vTint.a < 0.004) discard; gl_FragColor = vec4(vTint.rgb, a * vTint.a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        }`,
    }));
    this.points.frustumCulled = false;
    this.points.renderOrder = 6;
  }

  #puff(at, n, { spread, rise, size, life, color, alpha, drift = 0, fall = 0 }) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = spread * (0.35 + Math.random() * 0.65);
      Object.assign(this.p[this.next], {
        x: at.x + Math.cos(a) * 0.05, y: Math.max(at.y, 0.012), z: at.z + Math.sin(a) * 0.05,
        vx: Math.cos(a) * r, vy: rise * (0.4 + Math.random()), vz: Math.sin(a) * r - drift,
        life: life * (0.6 + Math.random() * 0.4), full: life, size: size * (0.6 + Math.random() * 0.8), color, alpha, fall,
      });
      this.next = (this.next + 1) % MAX;
    }
  }

  /** kind is a physics hit, or 'release' when the ball lands on the boards. */
  emit(kind, speed, at) {
    if (this.time - this.last < 0.03 && kind !== 'release') return;
    const v = Math.min(speed / 8, 1);
    if (kind === 'release') this.#puff({ x: at.x, y: 0.01, z: at.z }, 12, { spread: 0.45, rise: 0.12, size: 0.10, life: 0.5, color: [0.85, 0.74, 0.58], alpha: 0.22, drift: 0.8 });
    else if (kind === 'pin-ball' && v > 0.12) {
      this.#puff({ x: at.x, y: 0.2, z: at.z - BALL_R * 0.5 }, Math.round(5 + 9 * v), { spread: 2.0 * v, rise: 2.1 * v, size: 0.022, life: 0.55, color: [1, 0.97, 0.9], alpha: 0.95, drift: 0.4 * v, fall: 6 });
      this.#puff({ x: at.x, y: 0.2, z: at.z - BALL_R }, 5, { spread: 0.9, rise: 0.5, size: 0.17, life: 0.5, color: [0.9, 0.86, 0.78], alpha: 0.20 * v });
    } else if (kind === 'ball-gutter') this.#puff({ x: at.x, y: 0.02, z: at.z }, 10, { spread: 0.35, rise: 0.35, size: 0.10, life: 0.5, color: [0.55, 0.52, 0.5], alpha: 0.28, drift: 1.4 });
    else return;
    this.last = this.time;
  }

  update(dt) {
    this.time += dt;
    this.p.forEach((q, i) => {
      if (q.life > 0) {
        q.life -= dt;
        q.vy -= q.fall * dt;
        const drag = Math.exp(-(q.fall ? 0.6 : 3.2) * dt);
        q.vx *= drag;
        q.vz *= drag;
        q.x += q.vx * dt;
        q.y = Math.max(0.008, q.y + q.vy * dt);
        q.z += q.vz * dt;
      }
      const f = Math.max(0, q.life / (q.full || 1));
      this.pos.setXYZ(i, q.x ?? 0, q.y ?? 0, q.z ?? 0);
      this.col.setXYZW(i, ...(q.color ?? [0, 0, 0]), f * (q.alpha ?? 0));
      this.size.setX(i, f > 0 ? q.size * (q.fall ? 1 : 1.9 - 0.9 * f) : 0);
    });
    this.pos.needsUpdate = this.col.needsUpdate = this.size.needsUpdate = true;
  }

  clear() { for (const q of this.p) q.life = 0; }
}

// ------------------------------------------------------------- glow, motion blur and colour grade, in one pass
/** The glow: bright parts of the picture, shrunk and blurred. Quarter and eighth size, so it stays cheap. */
function u0(pass) {
  pass.bu = { tFrom: { value: null }, uStep: { value: new THREE.Vector2() }, uMode: { value: 0 } };
  pass.bloom = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: pass.bu,
    vertexShader: 'varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      uniform sampler2D tFrom;
      uniform vec2 uStep;
      uniform int uMode;
      vec3 lit(vec2 at) { // keeps saturated neon and near-white; leaves lit wood and walls alone
        vec3 c = texture2D(tFrom, at).rgb;
        float hi = max(c.r, max(c.g, c.b));
        float lo = min(c.r, min(c.g, c.b));
        return c * max(smoothstep(0.86, 1.0, lo + 0.12), smoothstep(0.86, 1.0, hi) * smoothstep(0.35, 0.75, hi - lo));
      }
      void main() {
        vec3 c;
        if (uMode == 0) c = (lit(vUv + uStep) + lit(vUv - uStep) + lit(vUv + vec2(uStep.x, -uStep.y)) + lit(vUv - vec2(uStep.x, -uStep.y))) * 0.25;
        else {
          c = texture2D(tFrom, vUv).rgb * 0.227;
          c += (texture2D(tFrom, vUv + uStep * 1.385).rgb + texture2D(tFrom, vUv - uStep * 1.385).rgb) * 0.316;
          c += (texture2D(tFrom, vUv + uStep * 3.231).rgb + texture2D(tFrom, vUv - uStep * 3.231).rgb) * 0.0703;
        }
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
}

export class FinalPass {
  constructor() {
    // The picture is stored exactly as it would appear on screen (tone mapped, sRGB). Transparent
    // things, above all the floor reflection, then blend just as they do without this pass.
    this.target = new THREE.WebGLRenderTarget(4, 4, { samples: 4, colorSpace: THREE.SRGBColorSpace, internalFormat: 'RGBA8', depthTexture: new THREE.DepthTexture(4, 4, THREE.UnsignedIntType) });
    this.target.isXRRenderTarget = true; // makes three.js treat it like the screen
    const m = () => ({ value: new THREE.Matrix4() });
    const v = () => ({ value: new THREE.Vector3() });
    this.u = { tColor: { value: this.target.texture }, tDepth: { value: this.target.depthTexture }, uInv: m(), uPrev: m(), uNow: m(), uBall: v(), uBallMove: v(), uBlur: { value: 0 }, uGrade: { value: 0 }, tNear: { value: null }, tWide: { value: null }, uGlow: { value: 0 } };
    const small = () => new THREE.WebGLRenderTarget(4, 4, { depthBuffer: false });
    [this.glowA, this.glowB, this.glowC] = [small(), small(), small()];
    u0(this);
    this.quad = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3)), new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: this.u,
      vertexShader: 'varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        uniform sampler2D tColor;
        uniform highp sampler2D tDepth;
        uniform mat4 uInv, uPrev, uNow;
        uniform vec3 uBall, uBallMove;
        uniform float uBlur, uGrade, uGlow;
        uniform sampler2D tNear, tWide;
        void main() {
          vec3 c = texture2D(tColor, vUv).rgb;
          if (uBlur > 0.0) {
            float depth = texture2D(tDepth, vUv).r;
            vec4 p = uInv * vec4(vec3(vUv, depth) * 2.0 - 1.0, 1.0);
            p /= p.w;
            // The camera chases the ball, so the ball must be judged by its own movement or it would smear.
            if (distance(p.xyz, uBall) < ${(BALL_R * 1.12).toFixed(4)}) p.xyz -= uBallMove;
            vec4 q = uPrev * vec4(p.xyz, 1.0);
            vec2 v = (vUv - (q.xy / q.w * 0.5 + 0.5)) * uBlur;
            float len = length(v);
            v *= min(1.0, 0.022 / max(len, 1e-5));
            if (len > 0.0009) {
              float total = 1.0;
              for (int i = 1; i <= 6; i++) {
                vec2 at = vUv - v * (float(i) / 6.0 - 0.5);
                float w = texture2D(tDepth, at).r < depth - 0.0008 ? 0.0 : 1.0;   // nearer things stay out of the streak
                c += texture2D(tColor, at).rgb * w;
                total += w;
              }
              c /= total;
            }
          }
          if (uGlow > 0.0) {
            vec3 g = texture2D(tNear, vUv).rgb * 0.45 + texture2D(tWide, vUv).rgb * 0.95;
            c = 1.0 - (1.0 - c) * (1.0 - min(g * uGlow, 1.0));
          }
          gl_FragColor = vec4(c, 1.0);
          if (uGrade > 0.0) {
            vec3 g = gl_FragColor.rgb;
            g = mix(g, g * g * (3.0 - 2.0 * g), 0.16);                          // soft contrast
            float l = dot(g, vec3(0.2126, 0.7152, 0.0722));
            g = mix(vec3(l), g, 1.03);                                          // a touch more colour
            g *= mix(vec3(0.975, 1.0, 1.025), vec3(1.012, 1.0, 0.985), smoothstep(0.1, 0.8, l));
            vec2 e = vUv - 0.5;
            g *= 1.0 - 0.30 * smoothstep(0.32, 0.78, length(e));
            gl_FragColor.rgb = g;
          }
          gl_FragColor.rgb += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
        }`,
    }));
    this.quad.frustumCulled = false;
    this.mix = this.quad.material;
    this.scene = new THREE.Scene().add(this.quad);
    this.cam = new THREE.Camera();
    this.lastEye = new THREE.Vector3();
    this.lastBall = new THREE.Vector3();
    this.ballSeen = false;
  }

  setSize(w, h) {
    this.target.setSize(w, h);
    this.glowA.setSize(Math.max(1, w >> 2), Math.max(1, h >> 2));
    this.glowB.setSize(Math.max(1, w >> 3), Math.max(1, h >> 3));
    this.glowC.setSize(Math.max(1, w >> 3), Math.max(1, h >> 3));
  }

  #pass(renderer, from, to, mode, x, y) {
    const { bu } = this;
    bu.tFrom.value = from.texture;
    bu.uStep.value.set(x / from.width, y / from.height);
    bu.uMode.value = mode;
    this.quad.material = this.bloom;
    renderer.setRenderTarget(to);
    renderer.render(this.scene, this.cam);
    this.quad.material = this.mix;
  }

  render(renderer, scene, camera, ball, on, dt) {
    const { u } = this;
    camera.updateMatrixWorld();
    const now = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse.copy(camera.matrixWorld).invert());
    const cut = camera.position.distanceTo(this.lastEye) > 1.5; // a jump is a cut, not a fast pan
    u.uPrev.value.copy(cut ? now : u.uNow.value);
    u.uNow.value.copy(now);
    u.uInv.value.copy(now).invert();
    const move = u.uBallMove.value.subVectors(ball.position, this.lastBall);
    if (!ball.visible || !this.ballSeen || move.length() > 1.5) move.set(0, 0, 0);
    u.uBall.value.copy(ball.visible ? ball.position : this.lastEye.set(0, -99, 0));
    this.lastBall.copy(ball.position);
    this.ballSeen = ball.visible;
    this.lastEye.copy(camera.position);
    // Same shutter time whatever the frame rate.
    u.uBlur.value = on.blur && !cut && dt > 0.002 ? 0.45 * Math.min(1 / 60 / dt, 1.5) : 0;
    u.uGrade.value = on.grade ? 1 : 0;
    u.uGlow.value = on.glow ? 1 : 0;
    if (!on.blur && !on.grade && !on.glow) return renderer.render(scene, camera);
    renderer.setRenderTarget(this.target);
    renderer.render(scene, camera);
    if (on.glow) {
      this.#pass(renderer, this.target, this.glowA, 0, 1, 1);
      this.#pass(renderer, this.glowA, this.glowB, 1, 1, 0);
      this.#pass(renderer, this.glowB, this.glowC, 1, 0, 1);
      this.#pass(renderer, this.glowC, this.glowB, 1, 2, 0);
      this.#pass(renderer, this.glowB, this.glowC, 1, 0, 2);
      u.tNear.value = this.glowA.texture;
      u.tWide.value = this.glowC.texture;
    }
    renderer.setRenderTarget(null);
    renderer.render(this.scene, this.cam);
  }
}

// ------------------------------------------------------------- frame-rate guard
/** Calls `trip(fps)` once if the rate stays under 45 for a second and a half, and `ease()` while it is under 55. */
export class FrameGuard {
  constructor(trip, ease = () => {}) {
    this.trip = trip;
    this.ease = ease;
    this.slack = 0;
    this.reset();
  }

  reset() {
    this.fps = 60;
    this.low = 0;
    this.warm = 2;
    this.tripped = false;
  }

  frame(dt) {
    if (dt <= 0 || dt > 0.5 || document.hidden) return; // came back from another tab
    this.fps += (1 / dt - this.fps) * Math.min(1, dt * 3);
    if ((this.warm -= dt) > 0) return;
    this.slack = this.fps < 55 ? this.slack + dt : 0;
    if (this.slack > 0.7) { this.slack = 0; this.ease(); }
    this.low = this.fps < 45 ? this.low + dt : 0;
    if (this.low > 1.5 && !this.tripped) {
      this.tripped = true;
      this.trip(Math.round(this.fps));
    }
  }
}

/** Where the shadow camera should look: the ball while it travels, then the pins. */
export function shadowFocus(ball) {
  const pins = HEAD_Z - 0.4;
  if (!ball.visible) return pins;
  const t = Math.min(1, Math.max(0, (ball.position.z - (HEAD_Z + 1.2)) / 1.8));
  return pins + (ball.position.z - pins) * t;
}

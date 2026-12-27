// Everything you see: the Blender-built alley, pins, ball, reflections and camera.
import * as THREE from 'three';
import { GLTFLoader } from '../vendor/three/loaders/GLTFLoader.js';
import { Reflector } from '../vendor/three/objects/Reflector.js';
import { BALL_R, HEAD_Z, LANE, SPOTS } from './physics.js';
import { HALL, LANES, OTHERS, PITCH } from './layout.js';
import { BEFORE, ContactShade, FinalPass, Particles, Surfaces, shadowFocus } from './effects.js';
import { Neighbours, Throws } from './neighbours.js';
import { Screens } from './screens.js';
import { Tray } from './tray.js';

const GUIDE = 15;

const FLOOR_SHADER = {
  name: 'PolishedFloor',
  uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null } },
  vertexShader: /* glsl */ `
    uniform mat4 textureMatrix;
    varying vec4 vUv;
    varying vec3 vWorld;
    void main() {
      vUv = textureMatrix * vec4(position, 1.0);
      vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    varying vec4 vUv;
    varying vec3 vWorld;
    void main() {
      vec3 toEye = cameraPosition - vWorld;
      float d = length(toEye);
      float facing = toEye.y / d;
      vec2 uv = vUv.xy / vUv.w;
      // Smear the reflection vertically, the way varnished boards do.
      float s = 0.0035;
      vec3 c = texture2D(tDiffuse, uv).rgb * 0.28;
      c += (texture2D(tDiffuse, uv + vec2(0.0, s)).rgb + texture2D(tDiffuse, uv - vec2(0.0, s)).rgb) * 0.22;
      c += (texture2D(tDiffuse, uv + vec2(0.0, s * 2.3)).rgb + texture2D(tDiffuse, uv - vec2(0.0, s * 2.3)).rgb) * 0.14;
      float fresnel = 0.05 + 0.62 * pow(1.0 - facing, 5.0);
      gl_FragColor = vec4(c, fresnel);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
};

/** Fetches a file, reporting bytes as they arrive. */
async function download(url, onBytes) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  if (!res.body) return res.arrayBuffer();
  const reader = res.body.getReader();
  const parts = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    onBytes(value.length);
  }
  return new Blob(parts).arrayBuffer();
}

const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

export class AlleyView {
  constructor(canvas) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#0b0820');
    this.camera = new THREE.PerspectiveCamera(45, 1, 0.1, 45);
    this.eye = new THREE.Vector3(0, 2.2, 10.5);
    this.look = new THREE.Vector3(0, 1.4, -8);
    this.fov = 45;
    this.scale = 1; // lowered a step at a time if the frame rate drops
    this.calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.on = { ...BEFORE };
    this.surfaces = new Surfaces(this.renderer.capabilities.getMaxAnisotropy());
    this.final = new FinalPass();
    this.particles = new Particles();
    this.scene.add(this.particles.points);
    this.time = 0;
    this.neon = { uTime: { value: 0 }, uFlash: { value: new Float32Array(LANES.length) } };
    this.cardTop = 0.5; // where the menu card starts, as a share of the window height
  }

  async load(base, onProgress) {
    const info = await (await fetch(`${base}assets.json`)).json();
    const total = Object.values(info.bytes).reduce((a, b) => a + b, 0);
    let got = 0;
    const get = (f) => download(base + f, (n) => onProgress(Math.min((got += n) / total, 1)));
    const model = async (name) => {
      if (!info.wrapped) return get(`${name}.glb`);
      const { glb } = JSON.parse(new TextDecoder().decode(await get(`${name}.json`)));
      return Uint8Array.from(atob(glb), (c) => c.charCodeAt(0)).buffer;
    };
    const [hall, neon, props, light, ao, throws] = await Promise.all([model('alley'), model('neon'), model('props'), get('lightmap.jpg'), get('ao.jpg'), get('throws.json')]);
    const loader = new GLTFLoader();
    const [hallGltf, neonGltf, propsGltf, bitmap] = await Promise.all([
      loader.parseAsync(hall, ''),
      loader.parseAsync(neon, ''),
      loader.parseAsync(props, ''),
      createImageBitmap(new Blob([light], { type: 'image/jpeg' })),
    ]);
    const shade = new THREE.Texture(await createImageBitmap(new Blob([ao], { type: 'image/jpeg' })));
    shade.flipY = false;
    shade.needsUpdate = true;
    this.surfaces.u.tAO.value = shade;
    this.screens = new Screens(LANES, this.renderer.capabilities.getMaxAnisotropy());
    this.scene.add(this.screens.group);
    this.#buildHall([hallGltf.scene, neonGltf.scene], bitmap, info.lightmapScale);
    this.#buildProps(propsGltf.scene);
    this.#buildOthers(propsGltf.scene, new Throws(JSON.parse(new TextDecoder().decode(throws))));
    this.#buildFloor();
    this.#buildGuide();
    // Build the shaders while the loading bar is still up, so the first frame does not stall.
    this.renderer.setRenderTarget(this.final.target);
    const ready = this.renderer.compileAsync(this.scene, this.camera);
    this.renderer.setRenderTarget(null);
    await ready;
  }

  #buildHall(roots, bitmap, scale) {
    const lm = new THREE.Texture(bitmap);
    lm.flipY = false;
    lm.colorSpace = THREE.SRGBColorSpace;
    lm.channel = 1;
    lm.needsUpdate = true;
    const aniso = this.renderer.capabilities.getMaxAnisotropy();
    // Blender already worked out the light, so the hall needs no live lights at all.
    const glows = [];
    for (const root of roots) {
      root.traverse((o) => {
        if (!o.isMesh) return;
        const m = o.material;
        if (m.map) m.map.anisotropy = aniso;
        if (m.name.startsWith('glow_')) {
          o.material = new THREE.MeshBasicMaterial({ color: m.emissive.clone().multiplyScalar(m.name === 'glow_pins' ? 1.6 : 1.35) });
          if (m.name === 'glow_led') this.#chase(o.material);
          if (m.name === 'glow_amber') this.amber = { m: o.material, base: o.material.color.clone() };
          glows.push(o.material);
        } else {
          o.material = new THREE.MeshBasicMaterial({ color: m.color, map: m.map, lightMap: lm, lightMapIntensity: scale * Math.PI });
          this.surfaces.hall(o.material, m.name);
        }
      });
      this.scene.add(root);
    }
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const around = (z, y) => pmrem.fromScene(this.scene, 0.01, 0.1, 40, { position: new THREE.Vector3(0, y, z) }).texture;
    this.envPlain = around(-9, 0.6);
    // For the HDR version the lamps are captured at something nearer their true brightness,
    // so they leave real highlights, and the pins get the light of their own bay.
    for (const g of glows) g.color.multiplyScalar(3.5);
    this.envBall = around(-7, 0.4);
    this.envPins = around(-17.0, 0.45);
    const room = new THREE.WebGLCubeRenderTarget(256, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
    const cube = new THREE.CubeCamera(0.1, 40, room);
    cube.position.set(0, 1.1, -9);
    cube.update(this.renderer, this.scene);
    this.surfaces.u.tRoom.value = room.texture;
    for (const g of glows) g.color.multiplyScalar(1 / 3.5);
    pmrem.dispose();
  }

  /** The strips along the lanes: colours drift towards the pins, and a lane flashes on a strike. */
  #chase(material) {
    material.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, this.neon);
      sh.vertexShader = sh.vertexShader.replace('void main() {', 'varying vec3 vAt;\nvoid main() {\n  vAt = (modelMatrix * vec4(position, 1.0)).xyz;');
      sh.fragmentShader = sh.fragmentShader
        .replace('void main() {', `varying vec3 vAt;\nuniform float uTime;\nuniform float uFlash[${LANES.length}];\nvoid main() {`)
        .replace('#include <opaque_fragment>', /* glsl */ `
          float w = vAt.z * 0.42 + uTime * 1.5 + vAt.x * 0.35;
          vec3 hue = mix(mix(vec3(1.0, 0.10, 0.48), vec3(0.42, 0.18, 1.0), 0.5 + 0.5 * sin(w)), vec3(0.05, 0.68, 0.95), smoothstep(0.1, 0.9, 0.5 + 0.5 * sin(w * 0.6 + 2.0)));
          outgoingLight = hue * (0.75 + 0.6 * pow(0.5 + 0.5 * sin(w * 2.0), 6.0));
          float f = uFlash[int(clamp(floor(vAt.x / ${PITCH.toFixed(3)} + ${(LANES.length / 2).toFixed(1)}), 0.0, ${(LANES.length - 1).toFixed(1)}))];
          outgoingLight = mix(outgoingLight, vec3(1.9, 1.7, 1.2) * step(0.0, sin(vAt.z * 2.2 + uTime * 26.0)), min(f, 1.0));
          #include <opaque_fragment>`);
    };
    material.customProgramCacheKey = () => 'chase';
  }

  #buildProps(root) {
    const pin = root.getObjectByName('Pin');
    const ball = root.getObjectByName('Ball');
    this.sweep = root.getObjectByName('Sweep');
    this.scene.add(this.sweep);

    this.pinParts = [];
    pin.traverse((o) => o.isMesh && this.pinParts.push(o));
    // Real pins are maple under a thick clear coat: a soft body with a hard, wet-looking shine on top.
    for (const p of this.pinParts) {
      const map = p.material.map;
      map.anisotropy = 4;
      p.material = new THREE.MeshPhysicalMaterial({ map, roughness: 0.42, clearcoat: 1, clearcoatRoughness: 0.07, name: 'pin' });
      this.surfaces.prop(p.material, { bump: 0.05, rough: 0.42, vary: 0.2, scuff: 1, rim: 0.6, lamp: 0.2 });
    }
    this.pinPool = Array.from({ length: 10 }, () => {
      const g = new THREE.Group();
      for (const p of this.pinParts) {
        const m = new THREE.Mesh(p.geometry, p.material);
        m.castShadow = m.receiveShadow = true;
        g.add(m);
      }
      this.scene.add(g);
      return g;
    });
    this.ball = new THREE.Group();
    this.ball.rotation.set(0.9, 0.3, 0);
    ball.traverse((o) => {
      if (!o.isMesh) return;
      const m = new THREE.Mesh(o.geometry, o.material);
      if (o.material.name === 'ball') {
        this.ballMaterial = o.material;
        this.surfaces.prop(o.material, { bump: 0.02, rough: 0.09, vary: 0.2, scuff: 0, rim: 0.5 });
      }
      m.castShadow = true;
      this.ball.add(m);
    });
    this.scene.add(this.ball);
    // The tray's balls are the same model, each in its own colour.
    this.tray = new Tray(root.getObjectByName('Tray'), (color) => {
      const g = new THREE.Group();
      for (const part of this.ball.children) {
        let m = part.material;
        if (m === this.ballMaterial) {
          m = m.clone();
          m.color.set(color);
          this.surfaces.prop(m, { bump: 0.02, rough: 0.09, vary: 0.2, scuff: 0, rim: 0.5 });
        }
        g.add(new THREE.Mesh(part.geometry, m));
      }
      g.rotation.set(Math.random() * 6, Math.random() * 6, 0);
      return g;
    });
    this.scene.add(this.tray.group);

    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(10,4,20,.85)');
    grad.addColorStop(0.35, 'rgba(10,4,20,.5)');
    grad.addColorStop(1, 'rgba(10,4,20,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    this.blob = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.34).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false }));
    this.blob.renderOrder = 3;
    this.scene.add(this.blob);
    this.contact = new ContactShade(this.blob.material.map, 10 + OTHERS.length * 10 + 1);
    const upright = new THREE.Quaternion();
    const at = new THREE.Matrix4();
    let n = 10;
    for (const lane of OTHERS) for (const [x, z] of SPOTS) {
      this.contact.set(0, { x, y: 0, z }, upright); // measured on our own lane, then moved across
      this.contact.mesh.getMatrixAt(0, at);
      this.contact.mesh.setMatrixAt(n++, at.premultiply(new THREE.Matrix4().makeTranslation(lane * PITCH, 0, 0)));
    }
    this.scene.add(this.contact.mesh);
    this.trayShade = n;

    const sun = new THREE.DirectionalLight('#fff7ea', 2.7);
    sun.position.set(-0.5, 2.6, HEAD_Z + 2.4);
    sun.target.position.set(0, 0, HEAD_Z - 0.4);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    Object.assign(sun.shadow.camera, { left: -1.1, right: 1.1, top: 1.3, bottom: -1.3, near: 0.5, far: 6 });
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 0.004;
    this.scene.add(sun, sun.target);
    this.sun = sun;
  }

  #buildOthers(root, throws) {
    const mesh = (name) => { let g; root.getObjectByName(name).traverse((o) => { if (o.isMesh) g ??= o.geometry; }); return g; };
    const farPin = new THREE.MeshStandardMaterial({ map: this.pinParts[0].material.map, roughness: 0.25 });
    this.surfaces.prop(farPin, { bump: 0, rough: 0.25, vary: 0.1, scuff: 1, rim: 0.5, lamp: 0.2 });
    this.farPins = farPin;
    const many = (geometry, material, count) => {
      const m = new THREE.InstancedMesh(geometry, material, count);
      m.frustumCulled = false;
      this.scene.add(m);
      return m;
    };
    const pins = [many(mesh('PinFar'), farPin, OTHERS.length * 10)];
    const ballSkin = new THREE.MeshStandardMaterial({ map: this.ballMaterial.map, roughness: 0.12 });
    this.surfaces.prop(ballSkin, { bump: 0, rough: 0.12, vary: 0, scuff: 0, rim: 0.5 });
    const balls = many(new THREE.SphereGeometry(BALL_R, 20, 14), ballSkin, OTHERS.length);
    ['#f29a18', '#f0308f', '#0fb3b0', '#7a48e6', '#e0202e', '#4fd873', '#3c67f0', '#f0308f'].forEach((c, i) => balls.setColorAt(i, new THREE.Color(c)));
    const sweeps = [];
    this.sweep.traverse((o) => o.isMesh && sweeps.push(many(o.geometry, o.material, OTHERS.length)));
    this.others = new Neighbours(throws, { pins, balls, sweeps }, {
      hit: (l, strength) => this.onOther?.('hit', l, strength),
      score: (l, text) => {
        this.screens.show(l.lane, l.team, l.turn);
        if (l.happy || text === 'Gutter ball') this.screens.flash(l.lane, text, l.happy ? '#ff3f97' : '#2f7fd8');
        if (l.happy) this.flash(l.lane, 0.7);
        this.onOther?.('score', l, l.happy);
      },
      change: (l) => this.screens.show(l.lane, l.team, l.turn),
    });
    for (const l of this.others.list) this.screens.show(l.lane, l.team, l.turn);
    this.screens.show(0, null);
  }

  /** Lights a lane's strips up: 0 to 1 and beyond holds longer. */
  flash(lane, strength = 1) {
    if (!this.calm) this.neon.uFlash.value[LANES.indexOf(lane)] = strength * 1.8;
  }

  #buildFloor() {
    const { half, end } = LANE;
    const pos = [];
    const rect = (x0, x1, y0, y1) => pos.push(x0, y0, 0, x1, y0, 0, x1, y1, 0, x0, y0, 0, x1, y1, 0, x0, y1, 0);
    for (const i of LANES) rect(i * PITCH - half, i * PITCH + half, 0, end);
    rect(-HALL.x, HALL.x, -HALL.approach, 0);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    this.mirror = new Reflector(geo, { shader: FLOOR_SHADER, textureWidth: 512, textureHeight: 512 });
    this.mirror.material.transparent = true;
    this.mirror.material.depthWrite = false;
    this.mirror.rotation.x = -Math.PI / 2;
    this.mirror.position.y = 0.003;
    this.mirror.renderOrder = 1;
    this.scene.add(this.mirror);

    const shade = new THREE.Mesh(new THREE.PlaneGeometry(half * 2, 2.6).rotateX(-Math.PI / 2), new THREE.ShadowMaterial({ opacity: 0.45, depthWrite: false }));
    shade.position.set(0, 0.004, HEAD_Z + 0.42);
    shade.receiveShadow = true;
    shade.renderOrder = 2;
    this.scene.add(shade);
    // The soft-shadow version follows the action, so it needs the whole lane and approach.
    const long = [];
    const strip = (w, z0, z1) => long.push(-w, 0, z0, w, 0, z0, w, 0, z1, -w, 0, z0, w, 0, z1, -w, 0, z1);
    strip(half, 0, -end);
    strip(1.6, HALL.approach, 0);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(long, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(long.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
    this.shadeLong = new THREE.Mesh(g, new THREE.ShadowMaterial({ opacity: 0.5, depthWrite: false }));
    this.shadeLong.position.y = 0.004;
    this.shadeLong.receiveShadow = true;
    this.shadeLong.renderOrder = 2;
    this.scene.add(this.shadeLong);
    this.shadeDeck = shade;
  }

  /** Applies a full set of switches, { noise: true, ... }. Cheap: nothing is recompiled. */
  setEffects(on) {
    this.on = { ...on };
    const u = this.surfaces.u;
    for (const [key, id] of [['uNoise', 'noise'], ['uNormal', 'normal'], ['uRough', 'rough'], ['uAO', 'ao'], ['uEnv', 'env'], ['uPlanar', 'planar'], ['uGlow', 'glow']]) u[key].value = on[id] ? 1 : 0;
    this.mirror.visible = on.planar;
    this.contact.mesh.visible = on.ao;
    this.blob.material.opacity = on.shadow && !on.ao ? 0.6 : 1;
    this.scene.environment = on.env ? this.envBall : this.envPlain;
    this.scene.environmentIntensity = on.env ? 1.15 : 1.5;
    for (const m of [...this.pinParts.map((p) => p.material), this.farPins]) {
      m.envMap = on.env ? this.envPins : this.envPlain;
      m.envMapIntensity = on.env ? 0.62 : 0.8; // mostly lamp light, so white paint stays white
    }
    this.shadeDeck.visible = !on.shadow;
    this.shadeLong.visible = on.shadow;
    this.sun.shadow.radius = on.shadow ? 3.2 : 1;
    this.particles.points.visible = on.particles;
    if (!on.particles) this.particles.clear();
  }

  /** Something hit something; at is where. Purely visual. */
  spark(kind, speed, at) {
    if (this.on.particles) this.particles.emit(kind, speed, at);
  }

  /** The aimer: neon chevrons streaming up the lane, and a ring where the ball stands. */
  #buildGuide() {
    const g = new THREE.BufferGeometry();
    const [w, d, t] = [0.075, 0.075, 0.055];
    const v = [];
    for (const s of [-1, 1]) {
      const quad = [[0, -d], [0, -d + t], [s * w, t], [s * w, 0]];
      const order = s > 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2];
      for (const k of order) v.push(quad[k][0], 0, quad[k][1]);
    }
    g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    this.guide = new THREE.InstancedMesh(g, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false, side: THREE.DoubleSide }), GUIDE);
    this.guide.renderOrder = 4;
    this.guide.frustumCulled = false;
    const shine = new THREE.Color();
    for (let i = 0; i < GUIDE; i++) this.guide.setColorAt(i, shine.set('#ffffff'));
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.15, 0.17, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false, color: '#25e0ff' }));
    this.ring.renderOrder = 4;
    this.scene.add(this.guide, this.ring);
  }

  setColor(hex) {
    this.ballMaterial.color.set(hex);
  }

  /** mode: null hides it, 'aim' sweeps in cyan, 'locked' turns from pink to gold with power. */
  setGuide(x, z, angle, bend, mode, power = 0) {
    this.guide.visible = mode === 'aim' || mode === 'locked';
    this.ring.visible = !!mode;
    if (!mode) return;
    const beat = this.calm ? 0.5 : 0.5 + 0.5 * Math.sin(this.time * 5);
    this.ring.position.set(x, 0.006, z);
    this.ring.scale.setScalar(mode === 'place' ? 1 + 0.22 * beat : 1);
    this.ring.material.color.set(mode === 'locked' ? '#ff4fa3' : '#25e0ff');
    if (!this.guide.visible) return;
    const m = new THREE.Matrix4();
    const turn = new THREE.Matrix4();
    const c = new THREE.Color();
    const from = new THREE.Color(mode === 'aim' ? '#25e0ff' : '#ff4fa3');
    const to = new THREE.Color(mode === 'aim' ? '#ffffff' : '#ffd23c');
    const run = this.calm ? 0 : (this.time * (mode === 'aim' ? 1.6 : 1.5 + 3 * power)) % 1;
    for (let i = 0; i < GUIDE; i++) {
      const d = 0.3 + (i + run) * 0.42;
      const px = x + Math.tan(angle) * d + bend * d * d * 0.012;
      const on = Math.abs(px) < LANE.half - 0.04 || z - d > 0 ? 1 : 0;
      const fade = Math.min(1, d / 0.8) * Math.min(1, (6.6 - d) / 1.6);
      const s = on * Math.max(0, fade) * (1 + d * 0.13);
      turn.makeRotationY(-Math.atan(Math.tan(angle) + bend * d * 0.024));
      this.guide.setMatrixAt(i, m.makeScale(s, 1, s * (1 + d * 0.16)).premultiply(turn).setPosition(px, 0.007, z - d));
      this.guide.setColorAt(i, c.copy(from).lerp(to, mode === 'aim' ? (i % 3 === 0 ? 0.35 : 0) : power));
    }
    this.guide.instanceMatrix.needsUpdate = this.guide.instanceColor.needsUpdate = true;
  }

  /** Ball waiting in the bowler's hand. `spin` turns it slowly as a preview. */
  placeBall(x, z, spin, dt, lift = 0) {
    this.ball.visible = !this.tray.busy;
    this.up_ = (this.up_ ?? 0) + (lift - (this.up_ ?? 0)) * (1 - Math.exp(-14 * dt));
    this.ball.position.set(x, BALL_R + this.up_, z);
    if (!this.calm) this.ball.rotateOnWorldAxis(new THREE.Vector3(0, 0, 1), -spin * dt * 7);
  }

  sync(lane) {
    this.pinPool.forEach((g, i) => {
      const p = lane.pins[i];
      g.visible = !!p;
      if (!p) return;
      g.position.copy(p.body.translation());
      g.quaternion.copy(p.body.rotation());
    });
    if (this.on.ao) {
      for (let i = 0; i < 10; i++) this.contact.set(i, lane.pins[i] && this.pinPool[i].position, this.pinPool[i].quaternion);
      this.contact.done();
    }
    if (lane.ball) {
      this.ball.position.copy(lane.ball.body.translation());
      this.ball.quaternion.copy(lane.ball.body.rotation()).multiply(this.throwPose);
    }
    this.sweep.position.copy(lane.sweep.translation());
    this.sweep.visible = this.sweep.position.y < 1.2;
  }

  /** Remembers how the ball was turned at release, since the physics body starts unrotated. */
  startThrow() {
    this.throwPose = this.ball.quaternion.clone();
  }

  resize(w, h) {
    // Never more than about 2 million pixels: past that a phone works harder for no visible gain.
    const dpr = Math.min(devicePixelRatio || 1, 2, Math.sqrt(2.1e6 / (w * h))) * this.scale;
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.tall = w / h < 0.8;
    if (this.tray) this.setTray();
    this.camera.updateProjectionMatrix();
    this.final.setSize(Math.round(w * dpr), Math.round(h * dpr));
    this.pixels = h * dpr;
    this.mirror?.getRenderTarget().setSize(Math.round((w * dpr) / 2), Math.round((h * dpr) / 2));
  }

  /** One notch less resolution, to win frames back. False once there is nothing left to give. */
  ease(w, h) {
    if (this.scale < 0.62) return false;
    this.scale *= 0.86;
    this.resize(w, h);
    return true;
  }

  /** shot: 'lobby' | 'stand' | 'follow' | 'pins' */
  moveCamera(shot, dt, x = 0) {
    const eye = new THREE.Vector3();
    const look = new THREE.Vector3();
    const tall = this.tall;
    let rate = 3;
    let fov = tall ? 58 : 42;
    if (shot === 'lobby') {
      // A slow drift behind the lanes, with the alley filling whatever the card leaves free.
      const t = this.calm ? 0 : this.time / 7;
      eye.set(Math.sin(t) * (tall ? 1.6 : 2.6), 2.35, tall ? 11.2 : 10.4);
      look.set(Math.sin(t) * 0.5, tall ? 1.7 : 1.5, -8);
      fov = tall ? 62 : 46;
      look.y -= (1 - this.cardTop) * (tall ? 11 : 5.5);
      rate = 1.6;
    } else if (shot === 'stand') {
      eye.set(x * 0.3 + (tall ? 0.12 : 0.2), 1.72, tall ? 5.7 : 5.4);
      look.set(x * 0.12 + (tall ? 0.1 : 0.12), tall ? 0.98 : 0.45, -8);
      rate = 4;
    } else {
      const z = shot === 'follow' ? Math.max(this.ball.position.z + 2.9, HEAD_Z + 4.3) : HEAD_Z + 4.3;
      const near = smooth((-z - 6) / 8);
      eye.set(x * 0.3, 1.5 - 0.3 * near, z);
      look.set(x * 0.1, -0.1 + (tall ? 0.42 : 0.42) * near, Math.max(z - 9, HEAD_Z - 0.4));
      fov = (tall ? 54 : 42) - (tall ? 8 : 4) * near;
      rate = 7;
    }
    const jump = this.calm && shot !== this.lastShot;
    const k = jump || dt === Infinity ? 1 : 1 - Math.exp(-rate * dt);
    this.lastShot = shot;
    this.eye.lerp(eye, k);
    this.look.lerp(look, k);
    this.fov += (fov - this.fov) * k;
    if (Math.abs(this.camera.fov - this.fov) > 0.01) {
      this.camera.fov = this.fov;
      this.camera.updateProjectionMatrix();
    }
    this.camera.position.copy(this.eye);
    this.camera.lookAt(this.look);
  }

  /** Where a tap at (px, py) lands on the floor, or on a level plane at height y. */
  floorAt(px, py, w, h, y = 0) {
    this.camera.updateMatrixWorld();
    const p = new THREE.Vector3((px / w) * 2 - 1, 1 - (py / h) * 2, 0.5).unproject(this.camera).sub(this.camera.position);
    if (p.y > -0.02) return null;
    return p.multiplyScalar((y - this.camera.position.y) / p.y).add(this.camera.position);
  }

  /** The tray ball under a tap, if any. Generous, because they are small and moving. */
  trayBallAt(px, py, w, h) {
    let best = null;
    let near = 34;
    for (const [i, p] of this.tray.spots()) {
      p.project(this.camera);
      const d = Math.hypot(((p.x + 1) / 2) * w - px, ((1 - p.y) / 2) * h - py);
      if (d < near) { near = d; best = i; }
    }
    return best;
  }

  /** Keeps the rest of the alley going. */
  live(dt) {
    this.time += dt;
    this.neon.uTime.value = this.calm ? 0 : this.time;
    const f = this.neon.uFlash.value;
    for (let i = 0; i < f.length; i++) f[i] = Math.max(0, f[i] - dt);
    if (this.amber && !this.calm) this.amber.m.color.copy(this.amber.base).multiplyScalar(0.78 + 0.32 * Math.abs(Math.sin(this.time * 2.3)));
    this.others.update(dt);
    this.screens.update(dt, this.calm);
    this.tray.update(dt, false);
    if (this.on.ao) {
      const m = new THREE.Matrix4();
      this.contact.mesh.setMatrixAt(this.trayShade, m.makeScale(1.0, 1, 2.5).setPosition(this.tray.group.position.x, 0.0042, this.tray.group.position.z));
      this.contact.done();
    }
  }

  /** Puts the tray where it can be reached: closer in on a narrow screen. */
  setTray() {
    this.tray.group.position.set(this.tall ? 0.84 : 1.0, 0, this.tall ? 1.75 : 2.2);
  }

  /** Screen position of the ball in CSS pixels, and pixels per metre there. */
  ballOnScreen(w, h) {
    const p = this.ball.position.clone().project(this.camera);
    const dist = this.ball.position.distanceTo(this.camera.position);
    return { x: ((p.x + 1) / 2) * w, y: ((1 - p.y) / 2) * h, scale: h / (2 * Math.tan((this.camera.fov * Math.PI) / 360) * dist) };
  }

  render(dt = 0) {
    const b = this.ball.position;
    this.blob.visible = this.ball.visible && Math.abs(b.x) < LANE.half && b.z > -LANE.end;
    this.blob.position.set(b.x, 0.005, b.z);
    const z = this.on.shadow ? shadowFocus(this.ball) : HEAD_Z - 0.4;
    this.sun.position.set(-0.5, 2.6, z + 2.8);
    this.sun.target.position.set(0, 0, z);
    this.particles.points.material.uniforms.uScale.value = this.pixels / (2 * Math.tan((this.camera.fov * Math.PI) / 360));
    if (this.on.particles) this.particles.update(dt);
    this.final.render(this.renderer, this.scene, this.camera, this.ball, this.on, dt);
  }
}

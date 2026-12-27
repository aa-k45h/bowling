// Everything you see: the Blender-built alley, pins, ball, reflections and camera.
import * as THREE from 'three';
import { GLTFLoader } from '../vendor/three/loaders/GLTFLoader.js';
import { Reflector } from '../vendor/three/objects/Reflector.js';
import { BALL_R, HEAD_Z, LANE, SPOTS } from './physics.js';
import { BEFORE, ContactShade, FinalPass, Particles, Surfaces, shadowFocus } from './effects.js';

const PITCH = 1.76; // lane spacing in tools/blender/build_assets.py
const APPROACH = 4.7;
const HALL_HALF = 4.75;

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
    this.scene.background = new THREE.Color('#1d1a1b');
    this.camera = new THREE.PerspectiveCamera(38, 1, 0.1, 45);
    this.eye = new THREE.Vector3(0, 2.0, -5);
    this.look = new THREE.Vector3(0, 2.0, -17.6);
    this.calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.on = { ...BEFORE };
    this.surfaces = new Surfaces(this.renderer.capabilities.getMaxAnisotropy());
    this.final = new FinalPass();
    this.particles = new Particles();
    this.scene.add(this.particles.points);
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
    const [hall, props, light, ao] = await Promise.all([model('alley'), model('props'), get('lightmap.jpg'), get('ao.jpg')]);
    const loader = new GLTFLoader();
    const [hallGltf, propsGltf, bitmap] = await Promise.all([
      loader.parseAsync(hall, ''),
      loader.parseAsync(props, ''),
      createImageBitmap(new Blob([light], { type: 'image/jpeg' })),
    ]);
    const shade = new THREE.Texture(await createImageBitmap(new Blob([ao], { type: 'image/jpeg' })));
    shade.flipY = false;
    shade.needsUpdate = true;
    this.surfaces.u.tAO.value = shade;
    this.#buildHall(hallGltf.scene, bitmap, info.lightmapScale);
    this.#buildProps(propsGltf.scene);
    this.#buildFloor();
    this.#buildGuide();
    // Build the shaders while the loading bar is still up, so the first frame does not stall.
    this.renderer.setRenderTarget(this.final.target);
    const ready = this.renderer.compileAsync(this.scene, this.camera);
    this.renderer.setRenderTarget(null);
    await ready;
  }

  #buildHall(root, bitmap, scale) {
    const lm = new THREE.Texture(bitmap);
    lm.flipY = false;
    lm.colorSpace = THREE.SRGBColorSpace;
    lm.channel = 1;
    lm.needsUpdate = true;
    const aniso = this.renderer.capabilities.getMaxAnisotropy();
    // Blender already worked out the light, so the hall needs no live lights at all.
    const glows = [];
    root.traverse((o) => {
      if (!o.isMesh) return;
      const m = o.material;
      if (m.map) m.map.anisotropy = aniso;
      if (m.name.startsWith('glow_')) {
        const strength = { glow_lamp: 1.6, glow_pins: 2.5, glow_porthole: 1.3, glow_sign: 1.15 }[m.name] ?? 1;
        o.material = new THREE.MeshBasicMaterial({ color: m.emissive.clone().multiplyScalar(strength) });
        glows.push(o.material);
      } else {
        o.material = new THREE.MeshBasicMaterial({ color: m.color, map: m.map, lightMap: lm, lightMapIntensity: scale * Math.PI });
        this.surfaces.hall(o.material, m.name);
      }
    });
    this.scene.add(root);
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

  #buildProps(root) {
    const pin = root.getObjectByName('Pin');
    const ball = root.getObjectByName('Ball');
    this.sweep = root.getObjectByName('Sweep');
    this.scene.add(this.sweep);

    this.pinParts = [];
    pin.traverse((o) => o.isMesh && this.pinParts.push(o));
    for (const p of this.pinParts) {
      p.material.roughness = 0.22;
      this.surfaces.prop(p.material, { bump: 0.05, rough: 0.2, vary: 0.22, scuff: 1 });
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
    // Full racks on the neighbouring lanes, one draw call per material.
    const at = new THREE.Matrix4();
    for (const p of this.pinParts) {
      const inst = new THREE.InstancedMesh(p.geometry, p.material, 40);
      let k = 0;
      for (const lane of [-2, -1, 1, 2]) for (const [x, z] of SPOTS) inst.setMatrixAt(k++, at.makeTranslation(x + lane * PITCH, 0, z));
      this.scene.add(inst);
    }

    this.ball = new THREE.Group();
    this.ball.rotation.set(0.9, 0.3, 0);
    ball.traverse((o) => {
      if (!o.isMesh) return;
      const m = new THREE.Mesh(o.geometry, o.material);
      if (o.material.name === 'ball') {
        this.ballMaterial = o.material;
        this.surfaces.prop(o.material, { bump: 0.02, rough: 0.09, vary: 0.2, scuff: 0 });
      }
      m.castShadow = true;
      this.ball.add(m);
    });
    this.scene.add(this.ball);

    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(20,8,0,.8)');
    grad.addColorStop(0.35, 'rgba(20,8,0,.45)');
    grad.addColorStop(1, 'rgba(20,8,0,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    this.blob = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.34).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false }));
    this.blob.renderOrder = 3;
    this.scene.add(this.blob);
    this.contact = new ContactShade(this.blob.material.map, 50);
    const upright = new THREE.Quaternion();
    let n = 10;
    for (const lane of [-2, -1, 1, 2]) for (const [x, z] of SPOTS) {
      this.contact.set(0, { x, y: 0, z }, upright); // measured on our own lane, then moved across
      this.contact.mesh.getMatrixAt(0, at);
      this.contact.mesh.setMatrixAt(n++, at.premultiply(new THREE.Matrix4().makeTranslation(lane * PITCH, 0, 0)));
    }
    this.scene.add(this.contact.mesh);

    const sun = new THREE.DirectionalLight('#fff3df', 2.4);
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

  #buildFloor() {
    const { half, end } = LANE;
    const pos = [];
    const rect = (x0, x1, y0, y1) => pos.push(x0, y0, 0, x1, y0, 0, x1, y1, 0, x0, y0, 0, x1, y1, 0, x0, y1, 0);
    for (let i = -2; i <= 2; i++) rect(i * PITCH - half, i * PITCH + half, 0, end);
    rect(-HALL_HALF, HALL_HALF, -APPROACH, 0);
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
    strip(1.6, APPROACH, 0);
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
    for (const [key, id] of [['uNoise', 'noise'], ['uNormal', 'normal'], ['uRough', 'rough'], ['uAO', 'ao'], ['uEnv', 'env'], ['uPlanar', 'planar']]) u[key].value = on[id] ? 1 : 0;
    this.mirror.visible = on.planar;
    this.contact.mesh.visible = on.ao;
    this.blob.material.opacity = on.shadow && !on.ao ? 0.6 : 1;
    this.scene.environment = on.env ? this.envBall : this.envPlain;
    this.scene.environmentIntensity = on.env ? 1.15 : 1.5;
    for (const p of this.pinParts) {
      p.material.envMap = on.env ? this.envPins : this.envPlain;
      p.material.envMapIntensity = on.env ? 1.05 : 1.5;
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

  #buildGuide() {
    const n = 16;
    this.guide = new THREE.InstancedMesh(new THREE.CircleGeometry(0.017, 20).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.95, depthWrite: false, toneMapped: false }), n);
    this.guide.renderOrder = 4;
    this.guide.frustumCulled = false;
    this.scene.add(this.guide);
  }

  setColor(hex) {
    this.ballMaterial.color.set(hex);
  }

  /** Aim dots run from the ball to just past the arrows; reading the hook beyond that is up to you. */
  setGuide(x, angle, visible) {
    this.guide.visible = visible;
    if (!visible) return;
    const m = new THREE.Matrix4();
    for (let i = 0; i < this.guide.count; i++) {
      const d = 0.35 + i * 0.36;
      const px = x + Math.sin(angle) * d;
      const s = Math.abs(px) < LANE.half ? 1 : 0;
      m.makeScale(s, 1, s * (1 + d * 0.5)).setPosition(px, 0.006, -Math.cos(angle) * d);
      this.guide.setMatrixAt(i, m);
    }
    this.guide.instanceMatrix.needsUpdate = true;
  }

  /** Ball waiting in the bowler's hand. `spin` turns it slowly as a preview. */
  placeBall(x, z, spin, dt) {
    this.ball.visible = true;
    this.ball.position.set(x, BALL_R, z);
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
    const dpr = Math.min(devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.tall = w / h < 0.8;
    this.camera.updateProjectionMatrix();
    this.final.setSize(Math.round(w * dpr), Math.round(h * dpr));
    this.particles.points.material.uniforms.uScale.value = (h * dpr) / (2 * Math.tan((this.camera.fov * Math.PI) / 360));
    this.mirror?.getRenderTarget().setSize(Math.round((w * dpr) / 2), Math.round((h * dpr) / 2));
  }

  /** shot: 'sign' | 'stand' | 'follow' | 'pins' */
  moveCamera(shot, dt, x = 0) {
    const eye = new THREE.Vector3();
    const look = new THREE.Vector3();
    let rate = 3;
    if (shot === 'sign') {
      const t = this.calm ? 0 : performance.now() / 9000;
      eye.set(Math.sin(t) * 0.7, 1.35, this.tall ? -3.5 : -8.5);
      // Centre the sign (2.2 m up) in whatever room the card leaves above it.
      const seen = 2 * (17.6 + eye.z) * Math.tan((this.camera.fov * Math.PI) / 360);
      look.set(0, 2.2 - (0.5 - this.cardTop / 2) * seen, -17.6);
      rate = 1.6;
    } else if (shot === 'stand') {
      // Far enough back that the ball clears the control panel.
      eye.set(x * 0.45, 1.5, 5.2);
      look.set(x * 0.2, -0.75, -8);
      rate = 4;
    } else {
      const z = shot === 'follow' ? Math.max(this.ball.position.z + 2.6, HEAD_Z + 4.1) : HEAD_Z + 4.1;
      const near = smooth((-z - 6) / 8);
      eye.set(x * 0.3, 1.45 - 0.33 * near, z);
      look.set(x * 0.1, -0.1 + 0.2 * near, Math.max(z - 9, HEAD_Z - 0.4));
      rate = 7;
    }
    const jump = this.calm && shot !== this.lastShot;
    const k = jump ? 1 : 1 - Math.exp(-rate * dt);
    this.lastShot = shot;
    this.eye.lerp(eye, k);
    this.look.lerp(look, k);
    this.camera.position.copy(this.eye);
    this.camera.lookAt(this.look);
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
    if (this.on.particles) this.particles.update(dt);
    this.final.render(this.renderer, this.scene, this.camera, this.ball, this.on, dt);
  }
}

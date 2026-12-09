import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { worldUniforms } from './materials.js';
import { clamp, lerp, smoothstep } from '../core/utils.js';

// Time-of-day palette: [hour, fogColor, sunColor, sunIntensity, hemiSky, hemiGround, hemiIntensity, exposure]
const KEYS = [
  [0, '#0a1226', '#8fa6ff', 0.22, '#1b2a4a', '#0b0d12', 0.35, 1.0],
  [4.5, '#141a33', '#8fa6ff', 0.2, '#22304e', '#0c0e14', 0.35, 1.0],
  [6.0, '#c99484', '#ffb27a', 1.0, '#7a8fb5', '#4a3f3a', 0.4, 0.9],
  [8.0, '#a9bdd2', '#ffe2bd', 1.7, '#8eabd0', '#5b5650', 0.45, 0.8],
  [12.0, '#adc5dc', '#fff4e6', 2.0, '#9cbbe0', '#5e5a55', 0.5, 0.75],
  [16.0, '#b9bec8', '#ffe3c2', 1.8, '#9fb5d4', '#5e5752', 0.48, 0.78],
  [18.0, '#d69c76', '#ff9a52', 1.5, '#8a9cc4', '#5a4840', 0.42, 0.85],
  [19.2, '#9a5a58', '#ff6a3d', 0.8, '#5c5f8c', '#3a3036', 0.38, 0.95],
  [20.3, '#272241', '#8fa6ff', 0.25, '#2c2f58', '#121218', 0.36, 1.0],
  [24, '#0a1226', '#8fa6ff', 0.22, '#1b2a4a', '#0b0d12', 0.35, 1.0],
];

function sampleKeys(h) {
  let a = KEYS[0], b = KEYS[1];
  for (let i = 0; i < KEYS.length - 1; i++) {
    if (h >= KEYS[i][0] && h <= KEYS[i + 1][0]) {
      a = KEYS[i];
      b = KEYS[i + 1];
      break;
    }
  }
  const t = (h - a[0]) / Math.max(0.0001, b[0] - a[0]);
  const c = (i) => new THREE.Color(a[i]).lerp(new THREE.Color(b[i]), t);
  const n = (i) => lerp(a[i], b[i], t);
  return { fog: c(1), sun: c(2), sunI: n(3), hemiSky: c(4), hemiGround: c(5), hemiI: n(6), exposure: n(7) };
}

export class Environment {
  constructor(scene, renderer) {
    this.scene = scene;
    this.renderer = renderer;
    this.hours = 17.6; // golden hour start
    this.daySpeed = 24 / (24 * 60); // game hours per real second (24 min day)
    this.paused = false;

    this.sky = new Sky();
    this.sky.scale.setScalar(7000);
    const su = this.sky.material.uniforms;
    su.turbidity.value = 2.6;
    su.rayleigh.value = 1.3;
    su.mieCoefficient.value = 0.003;
    su.mieDirectionalG.value = 0.82;
    if (su.cloudCoverage) {
      su.cloudCoverage.value = 0.35;
      su.cloudDensity.value = 0.45;
      su.cloudScale.value = 0.00025;
    }
    scene.add(this.sky);

    this.sun = new THREE.DirectionalLight(0xffffff, 3);
    this.sun.castShadow = true;
    const S = 140;
    this.sun.shadow.camera.left = -S;
    this.sun.shadow.camera.right = S;
    this.sun.shadow.camera.top = S;
    this.sun.shadow.camera.bottom = -S;
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 1500;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.6;
    scene.add(this.sun, this.sun.target);

    this.hemi = new THREE.HemisphereLight(0xb5d0f0, 0x5e5a55, 1);
    scene.add(this.hemi);

    scene.fog = new THREE.FogExp2(0xb9cfe3, 0.00042);
    this.fogBase = 0.00042;

    // stars
    const starGeo = new THREE.BufferGeometry();
    const sp = [];
    for (let i = 0; i < 2500; i++) {
      const u = Math.random() * 2 - 1, th = Math.random() * Math.PI * 2;
      const r = Math.sqrt(1 - u * u);
      const y = Math.abs(u);
      sp.push(r * Math.cos(th) * 6000, y * 6000 + 200, r * Math.sin(th) * 6000);
    }
    starGeo.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
    this.starMat = new THREE.PointsMaterial({ color: 0xffffff, size: 2.2, sizeAttenuation: false, transparent: true, opacity: 0, fog: false, depthWrite: false });
    this.stars = new THREE.Points(starGeo, this.starMat);
    scene.add(this.stars);

    // moon
    const mc = document.createElement('canvas');
    mc.width = mc.height = 128;
    const g = mc.getContext('2d');
    const grd = g.createRadialGradient(64, 64, 20, 64, 64, 64);
    grd.addColorStop(0, 'rgba(255,255,245,1)');
    grd.addColorStop(0.45, 'rgba(240,240,255,0.95)');
    grd.addColorStop(0.5, 'rgba(200,210,255,0.25)');
    grd.addColorStop(1, 'rgba(200,210,255,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, 128, 128);
    this.moon = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(mc), fog: false, transparent: true, depthWrite: false }));
    this.moon.scale.setScalar(380);
    scene.add(this.moon);

    this._buildWater();

    this.pmrem = new THREE.PMREMGenerator(renderer);
    // Reflection/ambient environment: a controlled gradient dome (the physical sky is too hot to light with).
    this.envScene = new THREE.Scene();
    this.envUniforms = {
      top: { value: new THREE.Color() },
      horizon: { value: new THREE.Color() },
      ground: { value: new THREE.Color() },
      sunCol: { value: new THREE.Color() },
      sunDir: { value: new THREE.Vector3(0, 1, 0) },
    };
    this.envDome = new THREE.Mesh(
      new THREE.SphereGeometry(100, 32, 16),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        uniforms: this.envUniforms,
        vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
        fragmentShader: `uniform vec3 top, horizon, ground, sunCol, sunDir; varying vec3 vD;
          void main(){ float y = vD.y; vec3 c = y > 0.0 ? mix(horizon, top, pow(y, 0.6)) : mix(horizon, ground, pow(-y, 0.4));
            c += sunCol * pow(max(dot(vD, normalize(sunDir)), 0.0), 24.0) * 2.0; gl_FragColor = vec4(c, 1.0); }`,
      })
    );
    this.envScene.add(this.envDome);
    this._lastEnvHour = -10;
    this.night = 0;
    this.sunDir = new THREE.Vector3();
    this.update(0, new THREE.Vector3());
  }

  _buildWater() {
    // tileable normal map from summed sine waves
    const N = 256;
    const c = document.createElement('canvas');
    c.width = c.height = N;
    const g = c.getContext('2d');
    const img = g.createImageData(N, N);
    const waves = [];
    for (let i = 0; i < 14; i++) waves.push({ kx: Math.floor(Math.random() * 9) - 4, ky: Math.floor(Math.random() * 9) - 4, a: 0.3 + Math.random(), p: Math.random() * 6.28 });
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++) {
        let dx = 0, dy = 0;
        for (const w of waves) {
          if (!w.kx && !w.ky) continue;
          const ph = ((w.kx * x + w.ky * y) / N) * Math.PI * 2 + w.p;
          const cc = Math.cos(ph) * w.a;
          dx += cc * w.kx;
          dy += cc * w.ky;
        }
        const nx = -dx * 0.05, ny = -dy * 0.05;
        const l = Math.hypot(nx, ny, 1);
        const i = (y * N + x) * 4;
        img.data[i] = ((nx / l) * 0.5 + 0.5) * 255;
        img.data[i + 1] = ((ny / l) * 0.5 + 0.5) * 255;
        img.data[i + 2] = ((1 / l) * 0.5 + 0.5) * 255;
        img.data[i + 3] = 255;
      }
    g.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(900, 900);
    this.waterNormal = tex;
    const tex2 = tex.clone();
    tex2.repeat.set(420, 420);
    tex2.needsUpdate = true;
    this.waterNormal2 = tex2;
    const mat = new THREE.MeshStandardMaterial({
      color: 0x0f2a36,
      roughness: 0.06,
      metalness: 0.2,
      normalMap: tex,
      normalScale: new THREE.Vector2(0.35, 0.35),
      envMapIntensity: 1.2,
    });
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.normalMap2 = { value: tex2 };
      shader.uniforms.uTime = worldUniforms.uTime;
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D normalMap2;\nuniform float uTime;')
        .replace(
          '#include <normal_fragment_maps>',
          `vec3 mapN = texture2D( normalMap, vNormalMapUv + vec2(uTime*0.004, uTime*0.002) ).xyz * 2.0 - 1.0;
           vec3 mapN2 = texture2D( normalMap, vNormalMapUv * 0.467 + vec2(-uTime*0.003, uTime*0.0035) ).xyz * 2.0 - 1.0;
           mapN = normalize(vec3(mapN.xy + mapN2.xy, mapN.z));
           mapN.xy *= normalScale;
           normal = normalize( tbn * mapN );`
        );
    };
    mat.customProgramCacheKey = () => 'water-v1';
    const water = new THREE.Mesh(new THREE.PlaneGeometry(30000, 30000), mat);
    water.rotation.x = -Math.PI / 2;
    water.position.y = -1.2;
    water.receiveShadow = true;
    this.water = water;
    this.scene.add(water);
  }

  setHour(h) {
    this.hours = ((h % 24) + 24) % 24;
    this._lastEnvHour = -10;
  }

  update(dt, focus) {
    if (!this.paused) this.hours = (this.hours + dt * this.daySpeed) % 24;
    const h = this.hours;
    // sun path: rises ~6, sets ~19.5
    const dayT = (h - 6.2) / (19.6 - 6.2);
    const elev = Math.sin(clamp(dayT, -0.3, 1.3) * Math.PI) * 62 * (Math.PI / 180);
    const azim = lerp(-1.9, 1.6, dayT);
    this.sunDir.set(Math.cos(elev) * Math.sin(azim), Math.sin(elev), Math.cos(elev) * Math.cos(azim) * 0.6 - 0.4).normalize();
    const night = 1 - smoothstep(-0.12, 0.12, this.sunDir.y);
    this.night = night;
    worldUniforms.uNight.value = smoothstep(0.1, 0.9, 1 - smoothstep(-0.05, 0.22, this.sunDir.y));

    const k = sampleKeys(h);
    const su = this.sky.material.uniforms;
    su.sunPosition.value.copy(this.sunDir).multiplyScalar(1000);
    su.showSunDisc && (su.showSunDisc.value = 1);
    if (su.time) su.time.value += dt;
    su.rayleigh.value = lerp(1.6, 0.5, night);
    // light direction: sun by day, moon by night
    const moonDir = new THREE.Vector3(-this.sunDir.x, Math.max(0.35, -this.sunDir.y), -this.sunDir.z).normalize();
    const lightDir = this.sunDir.y > -0.02 ? this.sunDir : moonDir;
    this.sun.position.copy(focus).addScaledVector(lightDir, 600);
    this.sun.target.position.copy(focus);
    this.sun.color.copy(k.sun);
    this.sun.intensity = k.sunI;
    this.hemi.color.copy(k.hemiSky);
    this.hemi.groundColor.copy(k.hemiGround);
    this.hemi.intensity = k.hemiI;
    this.scene.fog.color.copy(k.fog);
    this.scene.fog.density = this.fogBase * (1 + night * 0.4);
    this.renderer.toneMappingExposure = k.exposure;
    this.starMat.opacity = night * 0.9;
    this.moon.position.copy(moonDir).multiplyScalar(5500).add(focus);
    this.moon.material.opacity = night;
    this.stars.position.copy(focus);
    this.sky.position.copy(focus);
    this.water.position.x = Math.round(focus.x / 100) * 100;
    this.water.position.z = Math.round(focus.z / 100) * 100;
    // keep texture fixed in world space while the plane follows the player
    const rep = this.waterNormal.repeat.x;
    this.waterNormal.offset.set((this.water.position.x / 30000) * rep, (-this.water.position.z / 30000) * rep);
    this.water.material.color.setRGB(lerp(0.06, 0.01, night), lerp(0.16, 0.03, night), lerp(0.21, 0.06, night));

    // regenerate reflection environment occasionally
    if (Math.abs(h - this._lastEnvHour) > 0.2) {
      this._lastEnvHour = h;
      const eu = this.envUniforms;
      eu.top.value.copy(k.hemiSky).multiplyScalar(0.9);
      eu.horizon.value.copy(k.fog);
      eu.ground.value.copy(k.hemiGround).multiplyScalar(0.6);
      eu.sunCol.value.copy(k.sun).multiplyScalar(Math.max(0, this.sunDir.y) > 0 ? 1 : 0);
      eu.sunDir.value.copy(this.sunDir);
      const rt = this.pmrem.fromScene(this.envScene, 0.02, 1, 500);
      if (this.envRT) this.envRT.dispose();
      this.envRT = rt;
      this.scene.environment = rt.texture;
      this.scene.environmentIntensity = lerp(0.85, 0.5, night);
    }
  }

  timeString() {
    const h = Math.floor(this.hours);
    const m = Math.floor((this.hours - h) * 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }
}

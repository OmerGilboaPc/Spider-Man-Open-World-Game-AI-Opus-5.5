import * as THREE from 'three/webgpu';
import {
  Fn, vec2, vec3, vec4, float, fract, sin, floor, mix, pow, exp, max, dot, normalize, cross, smoothstep, clamp, length, atan, step, If,
  uniform, positionLocal, positionWorld, cameraPosition, texture, uv, equirectUV,
} from 'three/tsl';
import { worldUniforms } from './materials.js';
import { hash21, hash31, noise2, shadedMaterial } from '../render/tsl.js';
import { atmosphere } from '../render/atmosphere.js';
import { clamp as clampN, lerp, smoothstep as smoothN } from '../core/utils.js';

// Art-directed time-of-day palette.
// [hour, zenith, horizon, sunColor, sunI, hemiSky, hemiGround, hemiI, exposure, cloudLit, cloudShade, fogMul, interior]
const _fogTmp = new THREE.Color();
const _lx = new THREE.Vector3(), _ly = new THREE.Vector3(), _sf = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
const KEYS = [
  [0.0, '#02050f', '#1b1d36', '#7f9cff', 0.28, '#24345e', '#0c0d14', 0.5, 1.15, '#262c4a', '#0b0e1c', 1.0, 0.0],
  [4.6, '#040919', '#20253f', '#7f9cff', 0.25, '#24345e', '#0c0d14', 0.5, 1.15, '#2a2f4e', '#0c0f1e', 1.0, 0.0],
  [5.7, '#1c2b58', '#d98466', '#ff9468', 0.5, '#5d6c9c', '#3a3134', 0.45, 1.0, '#f09a7c', '#4a3d5c', 1.25, 0.02],
  [7.0, '#3a6bb4', '#f1c7a0', '#ffcf9c', 1.6, '#8daedb', '#5b524a', 0.5, 0.85, '#fff0df', '#8a8ea8', 1.2, 0.072],
  [9.5, '#2c6ac2', '#b7d3ee', '#fff0dc', 2.7, '#bccbdc', '#998a76', 0.78, 0.78, '#ffffff', '#a4adc0', 0.95, 0.12],
  [12.0, '#2864bf', '#b2d0ee', '#fff2e0', 2.9, '#bfcddd', '#9c8c78', 0.8, 0.8, '#ffffff', '#a8b2c4', 0.9, 0.128],
  [15.5, '#2b63ba', '#b9d2eb', '#ffecd2', 2.7, '#bcc9da', '#9a8874', 0.78, 0.76, '#fffaf0', '#a3a9bc', 0.95, 0.12],
  [17.4, '#2c5eb0', '#e9c9a6', '#ffb466', 2.3, '#8fa8d4', '#5f4d42', 0.52, 0.8, '#ffd7a8', '#7c7290', 0.7, 0.096],
  [18.7, '#24428a', '#f79a62', '#ff7c3c', 1.5, '#6f78ae', '#4a3838', 0.46, 0.92, '#ff9d6a', '#5a4466', 0.85, 0.056],
  [19.6, '#141e48', '#a85a78', '#ff6a4a', 0.35, '#464c86', '#2a2430', 0.44, 1.05, '#c46c7c', '#2e2a48', 1.15, 0.02],
  [20.6, '#060c25', '#2e3160', '#8fa6ff', 0.28, '#2b3866', '#121320', 0.48, 1.12, '#3a3a66', '#141834', 1.05, 0.0],
  [24.0, '#02050f', '#1b1d36', '#7f9cff', 0.28, '#24345e', '#0c0d14', 0.5, 1.15, '#262c4a', '#0b0e1c', 1.0, 0.0],
];

const _ca = new THREE.Color(), _cb = new THREE.Color();

/** Photographed city panorama for the reflection environment (loaded once, sky in alpha = 0). */
const cityEnv = { tex: texture(new THREE.Texture()), ready: uniform(0) };
function loadCityEnv(onReady) {
  const base = (import.meta.env?.BASE_URL || './') + 'hdri/';
  new THREE.TextureLoader().load(base + 'city_env.webp', (t) => {
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = THREE.RepeatWrapping;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    cityEnv.tex.value = t;
    cityEnv.ready.value = 1;
    onReady();
  }, undefined, () => console.warn('city environment panorama unavailable'));
}
function sampleKeys(h, out) {
  let a = KEYS[0], b = KEYS[1];
  for (let i = 0; i < KEYS.length - 1; i++) {
    if (h >= KEYS[i][0] && h <= KEYS[i + 1][0]) {
      a = KEYS[i];
      b = KEYS[i + 1];
      break;
    }
  }
  const t = smoothN(0, 1, (h - a[0]) / Math.max(0.0001, b[0] - a[0]));
  const c = (i, o) => o.copy(_ca.set(a[i])).lerp(_cb.set(b[i]), t);
  const n = (i) => lerp(a[i], b[i], t);
  c(1, out.zenith);
  c(2, out.horizon);
  c(3, out.sun);
  out.sunI = n(4);
  c(5, out.hemiSky);
  c(6, out.hemiGround);
  out.hemiI = n(7);
  out.exposure = n(8);
  c(9, out.cloudLit);
  c(10, out.cloudShade);
  out.fogMul = n(11);
  out.interior = n(12);
  return out;
}

// ------------------------------------------------------------------ sky (TSL)
const sh1 = Fn(([n]) => fract(sin(n).mul(43758.5453123))).setLayout({ name: 'skyHash1', type: 'float', inputs: [{ name: 'n', type: 'float' }] });

/** fbm over 5 octaves with a rotating lattice (clouds). */
const sfbm = Fn(([p_in]) => {
  const p = vec2(p_in).toVar();
  const s = float(0.0).toVar();
  const a = float(0.5).toVar();
  for (let i = 0; i < 5; i++) {
    s.addAssign(a.mul(noise2(p)));
    p.assign(vec2(p.x.mul(1.6).sub(p.y.mul(1.2)), p.x.mul(1.2).add(p.y.mul(1.6))));
    a.mulAssign(0.5);
  }
  return s;
}).setLayout({ name: 'skyFbm', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] });

/**
 * Sky colour for a world direction. `skyline` adds a distant city silhouette (used for the
 * reflection / ambient environment), otherwise sun disc, moon and stars are drawn.
 */
function skyColor(U, rdIn, skyline) {
  return Fn(() => {
    const rd = normalize(rdIn);
    const y = rd.y;
    const hy = max(y, 0.0);
    const col = mix(U.uHorizon, U.uZenith, pow(hy, 0.48)).toVar();
    col.assign(mix(col, U.uHorizon.mul(1.04), exp(hy.mul(-16.0)).mul(0.45)));
    const sd = dot(rd, U.uSunDir);
    const sdp = max(sd, 0.0);
    const sunUp = smoothstep(-0.14, 0.04, U.uSunDir.y);
    col.addAssign(U.uSunCol.mul(pow(sdp, 4.0).mul(0.16).add(pow(sdp, 32.0).mul(0.45)).add(pow(sdp, 400.0).mul(1.5))).mul(sunUp).mul(hy.mul(0.5).oneMinus()));
    if (!skyline) {
      col.addAssign(U.uSunCol.mul(smoothstep(0.99955, 0.99972, sd)).mul(30.0).mul(sunUp));
      // moon
      const md = dot(rd, U.uMoonDir);
      const mdisc = smoothstep(0.99935, 0.99948, md);
      const mp = vec2(dot(rd, normalize(cross(U.uMoonDir, vec3(0.0, 1.0, 0.0)))), rd.y.sub(U.uMoonDir.y)).mul(900.0);
      const crater = noise2(mp.mul(0.6)).mul(noise2(mp.mul(1.7).add(3.0))).mul(0.22).add(0.78);
      col.assign(mix(col, vec3(1.0, 0.97, 0.9).mul(2.2).mul(crater), mdisc.mul(U.uNight)));
      col.addAssign(vec3(0.55, 0.65, 1.0).mul(pow(max(md, 0.0), 300.0).mul(0.25).add(pow(max(md, 0.0), 30.0).mul(0.04))).mul(U.uNight));
      // stars
      If(U.uNight.greaterThan(0.01).and(y.greaterThan(0.0)), () => {
        const sp = rd.mul(300.0);
        const cell = floor(sp);
        const h = hash31(cell);
        If(h.greaterThan(0.9955), () => {
          const c = cell.add(0.5).add(vec3(hash31(cell.add(1.7)), hash31(cell.add(4.1)), hash31(cell.add(8.3))).sub(0.5).mul(0.6));
          const st = smoothstep(0.16, 0.0, length(sp.sub(c)));
          const tw = sin(U.uTime.mul(h.mul(3.0).add(2.0)).add(h.mul(900.0))).mul(0.4).add(0.6);
          const sc = mix(vec3(0.75, 0.85, 1.0), vec3(1.0, 0.85, 0.7), hash31(cell.add(2.2)));
          col.addAssign(sc.mul(st).mul(tw).mul(U.uNight).mul(2.5).mul(smoothstep(0.02, 0.25, y)));
        });
      });
    }
    // clouds: a projected fbm layer lit from the sun direction
    If(y.greaterThan(0.0), () => {
      const cp = rd.xz.div(y.add(0.09)).mul(0.85);
      const wind = vec2(U.uTime.mul(0.0045), U.uTime.mul(0.0017));
      const n = sfbm(cp.mul(1.15).add(wind));
      const dens = smoothstep(U.uCover.oneMinus(), U.uCover.oneMinus().add(0.32), n);
      const n2 = sfbm(cp.mul(vec2(0.5, 2.6)).mul(1.4).add(wind.mul(2.2)).add(13.0));
      const wisp = smoothstep(0.58, 0.92, n2).mul(0.32);
      const sOff = normalize(U.uSunDir.xz.add(1e-4)).mul(0.14);
      const n3 = sfbm(cp.mul(1.15).add(wind).add(sOff));
      const lit = clamp(n.sub(n3).mul(3.2).add(0.55), 0.0, 1.0);
      const cc = mix(U.uCloudShade, U.uCloudLit, lit).add(U.uSunCol.mul(pow(sdp, 7.0)).mul(dens.mul(0.7).oneMinus()).mul(0.7).mul(sunUp));
      const a = max(dens, wisp).mul(smoothstep(0.0, 0.14, y));
      col.assign(mix(col, cc, a.mul(0.9)));
    });
    if (skyline) {
      // distant city silhouette for reflections and ambient
      const az = atan(rd.z, rd.x);
      const cid = floor(az.mul(46.0));
      const bh = pow(sh1(cid.mul(1.31).add(0.7)), 2.4).mul(0.1).add(0.012).add(sh1(cid.add(7.1)).mul(0.02));
      If(y.lessThan(bh), () => {
        const bcol = mix(U.uHorizon.mul(0.42), U.uZenith.mul(0.5), 0.25).toVar();
        const wg = vec2(az.mul(46.0 * 7.0), y.mul(340.0));
        const wl = step(0.72, hash21(floor(wg))).mul(step(0.25, fract(wg.x))).mul(step(0.3, fract(wg.y)));
        bcol.addAssign(mix(vec3(1.0, 0.72, 0.42), vec3(0.8, 0.9, 1.0), hash21(floor(wg).add(3.0))).mul(wl).mul(U.uNight.mul(0.22).add(0.03)));
        col.assign(mix(col, bcol, smoothstep(bh, bh.sub(0.004), y)));
      });
      If(y.lessThan(-0.03), () => {
        col.assign(mix(col, U.uHorizon.mul(0.18).add(0.01), smoothstep(-0.03, -0.12, y)));
      });
      // photographed city (Poly Haven HDRI, sky masked out): real towers in every reflection
      If(cityEnv.ready.greaterThan(0.5), () => {
        const t = cityEnv.tex.sample(equirectUV(rd));
        const hl = dot(U.uHorizon, vec3(0.2126, 0.7152, 0.0722));
        const tint = mix(vec3(hl), U.uHorizon, 0.35).mul(1.5).add(U.uSunCol.mul(0.08));
        const photo = t.rgb.mul(tint).toVar();
        // night: offices light up in the reflected towers
        const wg = vec2(atan(rd.z, rd.x).mul(260.0), rd.y.mul(420.0));
        const lit = step(0.8, hash21(floor(wg))).mul(step(0.3, fract(wg.x))).mul(step(0.35, fract(wg.y))).mul(step(-0.01, y));
        photo.addAssign(mix(vec3(1.0, 0.72, 0.42), vec3(0.8, 0.9, 1.0), hash21(floor(wg).add(5.0))).mul(lit).mul(U.uNight).mul(0.35));
        col.assign(mix(col, photo, t.a));
      });
    } else {
      col.assign(mix(col, U.uHorizon.mul(0.85), smoothstep(0.0, -0.06, y)));
    }
    // overcast: a flat grey ceiling replaces the blue sky
    const cl = worldUniforms.uCloud;
    const lum = dot(col, vec3(0.3, 0.59, 0.11));
    const grey = vec3(lum).mul(0.7).add(U.uHorizon.mul(0.18)).add(vec3(0.05, 0.055, 0.06).mul(worldUniforms.uNight.oneMinus()));
    col.assign(mix(col, grey, cl.mul(0.85).mul(smoothstep(-0.1, 0.1, y))));
    return col;
  })();
}

export class Environment {
  constructor(scene, renderer) {
    this.scene = scene;
    this.renderer = renderer;
    this.hours = 17.6; // golden hour start
    this.daySpeed = 24 / (24 * 60); // game hours per real second (24 min day)
    this.paused = false;
    this.k = {
      zenith: new THREE.Color(), horizon: new THREE.Color(), sun: new THREE.Color(), hemiSky: new THREE.Color(), hemiGround: new THREE.Color(),
      cloudLit: new THREE.Color(), cloudShade: new THREE.Color(), sunI: 1, hemiI: 1, exposure: 1, fogMul: 1, interior: 0,
    };

    this.skyUniforms = {
      uZenith: uniform(new THREE.Color()),
      uHorizon: uniform(new THREE.Color()),
      uSunCol: uniform(new THREE.Color()),
      uSunDir: uniform(new THREE.Vector3(0, 1, 0)),
      uMoonDir: uniform(new THREE.Vector3(0, 1, 0)),
      uCloudLit: uniform(new THREE.Color()),
      uCloudShade: uniform(new THREE.Color()),
      uNight: uniform(0),
      uTime: worldUniforms.uTime,
      uCover: uniform(0.42),
    };
    const skyMat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false });
    skyMat.colorNode = skyColor(this.skyUniforms, positionLocal, false);
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), skyMat);
    this.sky.scale.setScalar(8000);
    this.sky.renderOrder = -10;
    this.sky.frustumCulled = false;
    scene.add(this.sky);

    this.sun = new THREE.DirectionalLight(0xffffff, 3);
    this.sun.castShadow = true;
    this.setShadowExtent(150);
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 2600;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0003;
    this.sun.shadow.normalBias = 0.5;
    scene.add(this.sun, this.sun.target);

    this.hemi = new THREE.HemisphereLight(0xb5d0f0, 0x5e5a55, 1);
    scene.add(this.hemi);

    // scene.fog (FogExp2) is created by installAtmosphere(); the day cycle animates it
    this.fogBase = 0.00042;

    this._buildWater();

    // reflection / ambient environment: the same sky with a distant skyline, prefiltered
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.envScene = new THREE.Scene();
    const envMat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false });
    envMat.colorNode = skyColor(this.skyUniforms, positionLocal, true);
    const envSky = new THREE.Mesh(new THREE.SphereGeometry(100, 64, 32), envMat);
    envSky.frustumCulled = false;
    this.envScene.add(envSky);
    this._lastEnvHour = -10;
    loadCityEnv(() => { this._lastEnvHour = -10; });
    this.night = 0;
    this.sunDir = new THREE.Vector3();
    this.moonDir = new THREE.Vector3();
    this.lightDir = new THREE.Vector3();
    this.update(0, new THREE.Vector3());
  }

  setShadowExtent(S) {
    const c = this.sun.shadow.camera;
    c.left = -S;
    c.right = S;
    c.top = S;
    c.bottom = -S;
    c.updateProjectionMatrix();
  }

  _buildWater() {
    // tileable normal map from summed sine waves
    const N = 256;
    const c = document.createElement('canvas');
    c.width = c.height = N;
    const g = c.getContext('2d');
    const img = g.createImageData(N, N);
    const waves = [];
    for (let i = 0; i < 18; i++) waves.push({ kx: Math.floor(Math.random() * 11) - 5, ky: Math.floor(Math.random() * 11) - 5, a: 0.25 + Math.random(), p: Math.random() * 6.28 });
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++) {
        let dx = 0, dy = 0;
        for (const w of waves) {
          if (!w.kx && !w.ky) continue;
          const ph = ((w.kx * x + w.ky * y) / N) * Math.PI * 2 + w.p;
          const cc = Math.cos(ph) * w.a / Math.hypot(w.kx, w.ky);
          dx += cc * w.kx;
          dy += cc * w.ky;
        }
        const nx = -dx * 0.12, ny = -dy * 0.12;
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
    tex.anisotropy = 8;
    this.waterNormal = tex;
    this.waterColor = uniform(new THREE.Color(0x0f2a36));
    const U = worldUniforms;
    const mat = shadedMaterial({ roughness: 0.04, metalness: 0.0, envMapIntensity: 1.0 }, (S) => {
      const W = positionWorld;
      // shoreline foam against the island seawall
      const edge = max(W.x.abs(), W.z.abs()).sub(1166.0);
      const fn = noise2(W.xz.mul(0.35).add(U.uTime.mul(0.3))).mul(0.6).add(noise2(W.xz.mul(1.3).sub(U.uTime.mul(0.5))).mul(0.4));
      const foam = smoothstep(7.0, 0.0, edge).mul(step(0.0, edge)).mul(smoothstep(0.35, 0.75, fn.add(smoothstep(3.0, 0.0, edge).mul(0.4))));
      const col = this.waterColor.mul(noise2(W.xz.mul(0.01)).mul(0.3).add(0.85));
      // three scrolling octaves of the wave normal map, flattened with distance
      const t = U.uTime;
      const n1 = texture(tex, W.xz.mul(0.031).add(vec2(t.mul(0.011), t.mul(0.006)))).xyz.mul(2.0).sub(1.0);
      const n2 = texture(tex, W.xz.mul(0.0123).add(vec2(t.mul(-0.006), t.mul(0.0085)))).xyz.mul(2.0).sub(1.0);
      const n3 = texture(tex, W.xz.mul(0.0041).add(vec2(t.mul(0.002), t.mul(-0.0027)))).xyz.mul(2.0).sub(1.0);
      const dist = length(W.xz.sub(cameraPosition.xz));
      const fade = mix(1.0, 0.35, smoothstep(80.0, 1500.0, dist));
      const nxy = n1.xy.mul(0.55).add(n2.xy.mul(0.8)).add(n3.xy.mul(0.9)).mul(fade).mul(0.45);
      S.nrm.assign(normalize(vec3(nxy.x, 1.0, nxy.y)));
      S.rough.assign(mix(0.04, 0.9, foam));
      return mix(col, vec3(0.8, 0.85, 0.88).mul(U.uNight.mul(0.85).oneMinus()), foam.mul(0.8));
    });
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

  update(dt, focus, shadowFocus = focus) {
    if (!this.paused) this.hours = (this.hours + dt * this.daySpeed) % 24;
    const h = this.hours;
    // sun path: rises ~6, sets ~19.5
    const dayT = (h - 6.2) / (19.6 - 6.2);
    const elev = Math.sin(clampN(dayT, -0.3, 1.3) * Math.PI) * 50 * (Math.PI / 180);
    const azim = lerp(-1.9, 1.6, dayT);
    this.sunDir.set(Math.cos(elev) * Math.sin(azim), Math.sin(elev), Math.cos(elev) * Math.cos(azim) * 0.6 - 0.4).normalize();
    const night = 1 - smoothN(-0.12, 0.12, this.sunDir.y);
    this.night = night;
    worldUniforms.uNight.value = smoothN(0.1, 0.9, 1 - smoothN(-0.05, 0.22, this.sunDir.y));

    const k = sampleKeys(h, this.k);
    // light direction: sun by day, moon by night
    this.moonDir.set(-this.sunDir.x * 0.8 + 0.2, Math.max(0.42, -this.sunDir.y), -this.sunDir.z * 0.8 - 0.3).normalize();
    const lightDir = this.sunDir.y > -0.02 ? this.sunDir : this.moonDir;
    this.lightDir.copy(lightDir);
    // shadow frustum: centred where the camera looks, snapped to shadow texels so edges don't crawl
    const c = this.sun.shadow.camera;
    const texel = (c.right - c.left) / this.sun.shadow.mapSize.x;
    _lx.crossVectors(_up, lightDir);
    if (_lx.lengthSq() < 1e-6) _lx.set(1, 0, 0);
    _lx.normalize();
    _ly.crossVectors(lightDir, _lx);
    const fx = Math.round(shadowFocus.dot(_lx) / texel) * texel, fy = Math.round(shadowFocus.dot(_ly) / texel) * texel, fz = shadowFocus.dot(lightDir);
    _sf.copy(_lx).multiplyScalar(fx).addScaledVector(_ly, fy).addScaledVector(lightDir, fz);
    this.sun.position.copy(_sf).addScaledVector(lightDir, 1200);
    this.sun.target.position.copy(_sf);
    this.sun.color.copy(k.sun);
    this.sun.intensity = k.sunI;
    this.hemi.color.copy(k.hemiSky);
    this.hemi.groundColor.copy(k.hemiGround);
    this.hemi.intensity = k.hemiI;
    // aerial perspective: blue-grey haze, the warm sun tint is added per-pixel by the fog shader
    this.scene.fog.color.copy(k.horizon).lerp(_fogTmp.copy(k.zenith).lerp(k.hemiSky, 0.6), 0.38);
    this.scene.fog.density = this.fogBase * k.fogMul;
    this.exposure = k.exposure;
    worldUniforms.uInterior.value = k.interior;
    worldUniforms.uSunDir.value.copy(lightDir);
    atmosphere.sunDir.value.copy(lightDir);
    atmosphere.sunCol.value.copy(k.sun).multiplyScalar(k.sunI);

    const su = this.skyUniforms;
    su.uZenith.value.copy(k.zenith);
    su.uHorizon.value.copy(k.horizon);
    su.uSunCol.value.copy(k.sun).multiplyScalar(this.sunDir.y > -0.1 ? 1 : 0);
    su.uSunDir.value.copy(this.sunDir);
    su.uMoonDir.value.copy(this.moonDir);
    su.uCloudLit.value.copy(k.cloudLit);
    su.uCloudShade.value.copy(k.cloudShade);
    su.uNight.value = night;
    this.sky.position.copy(focus);

    this.water.position.x = Math.round(focus.x / 100) * 100;
    this.water.position.z = Math.round(focus.z / 100) * 100;
    this.waterColor.value.setRGB(lerp(0.035, 0.008, night), lerp(0.1, 0.02, night), lerp(0.13, 0.04, night));

    // regenerate reflection environment occasionally
    if (Math.abs(h - this._lastEnvHour) > 0.15) {
      this._lastEnvHour = h;
      const rt = this.pmrem.fromScene(this.envScene, 0, 1, 500);
      if (this.envRT) this.envRT.dispose();
      this.envRT = rt;
      this.scene.environment = rt.texture;
      this.scene.environmentIntensity = lerp(0.72, 0.45, night);
    }
  }

  timeString() {
    const h = Math.floor(this.hours);
    const m = Math.floor((this.hours - h) * 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }
}

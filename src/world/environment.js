import * as THREE from 'three';
import { worldUniforms } from './materials.js';
import { clamp, lerp, smoothstep } from '../core/utils.js';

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
  [12.0, '#2864bf', '#b2d0ee', '#fff2e0', 2.9, '#bfcddd', '#9c8c78', 0.8, 0.74, '#ffffff', '#a8b2c4', 0.9, 0.128],
  [15.5, '#2b63ba', '#b9d2eb', '#ffecd2', 2.7, '#bcc9da', '#9a8874', 0.78, 0.76, '#fffaf0', '#a3a9bc', 0.95, 0.12],
  [17.4, '#2c5eb0', '#e9c9a6', '#ffb466', 2.3, '#8fa8d4', '#5f4d42', 0.52, 0.8, '#ffd7a8', '#7c7290', 0.7, 0.096],
  [18.7, '#24428a', '#f79a62', '#ff7c3c', 1.5, '#6f78ae', '#4a3838', 0.46, 0.92, '#ff9d6a', '#5a4466', 0.85, 0.056],
  [19.6, '#141e48', '#a85a78', '#ff6a4a', 0.35, '#464c86', '#2a2430', 0.44, 1.05, '#c46c7c', '#2e2a48', 1.15, 0.02],
  [20.6, '#060c25', '#2e3160', '#8fa6ff', 0.28, '#2b3866', '#121320', 0.48, 1.12, '#3a3a66', '#141834', 1.05, 0.0],
  [24.0, '#02050f', '#1b1d36', '#7f9cff', 0.28, '#24345e', '#0c0d14', 0.5, 1.15, '#262c4a', '#0b0e1c', 1.0, 0.0],
];

const _ca = new THREE.Color(), _cb = new THREE.Color();
function sampleKeys(h, out) {
  let a = KEYS[0], b = KEYS[1];
  for (let i = 0; i < KEYS.length - 1; i++) {
    if (h >= KEYS[i][0] && h <= KEYS[i + 1][0]) {
      a = KEYS[i];
      b = KEYS[i + 1];
      break;
    }
  }
  const t = smoothstep(0, 1, (h - a[0]) / Math.max(0.0001, b[0] - a[0]));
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

const NOISE_GLSL = /* glsl */ `
float sh1(float n) { return fract(sin(n) * 43758.5453123); }
float sh2(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float sh3(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float snoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(sh2(i), sh2(i + vec2(1, 0)), f.x), mix(sh2(i + vec2(0, 1)), sh2(i + vec2(1, 1)), f.x), f.y);
}
float sfbm(vec2 p) {
  float s = 0.0, a = 0.5;
  mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 5; i++) { s += a * snoise(p); p = m * p; a *= 0.5; }
  return s;
}
`;

const SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = (modelMatrix * vec4(position, 0.0)).xyz;
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww; // pin to the far plane
}
`;

const SKY_FRAG = /* glsl */ `
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uSunCol;
uniform vec3 uSunDir;
uniform vec3 uMoonDir;
uniform vec3 uCloudLit;
uniform vec3 uCloudShade;
uniform float uNight;
uniform float uTime;
uniform float uCover;
varying vec3 vDir;
${NOISE_GLSL}
void main() {
  vec3 rd = normalize(vDir);
  float y = rd.y;
  float hy = max(y, 0.0);
  vec3 col = mix(uHorizon, uZenith, pow(hy, 0.48));
  col = mix(col, uHorizon * 1.04, exp(-hy * 16.0) * 0.45);
  float sd = dot(rd, uSunDir);
  float sdp = max(sd, 0.0);
  float sunUp = smoothstep(-0.14, 0.04, uSunDir.y);
  col += uSunCol * (pow(sdp, 4.0) * 0.16 + pow(sdp, 32.0) * 0.45 + pow(sdp, 400.0) * 1.5) * sunUp * (1.0 - hy * 0.5);
#ifndef SKYLINE
  col += uSunCol * smoothstep(0.99955, 0.99972, sd) * 30.0 * sunUp;
  // moon
  float md = dot(rd, uMoonDir);
  float mdisc = smoothstep(0.99935, 0.99948, md);
  vec2 mp = vec2(dot(rd, normalize(cross(uMoonDir, vec3(0.0, 1.0, 0.0)))), rd.y - uMoonDir.y) * 900.0;
  float crater = 0.78 + 0.22 * snoise(mp * 0.6) * snoise(mp * 1.7 + 3.0);
  col = mix(col, vec3(1.0, 0.97, 0.9) * 2.2 * crater, mdisc * uNight);
  col += vec3(0.55, 0.65, 1.0) * (pow(max(md, 0.0), 300.0) * 0.25 + pow(max(md, 0.0), 30.0) * 0.04) * uNight;
  // stars
  if (uNight > 0.01 && y > 0.0) {
    vec3 sp = rd * 300.0;
    vec3 cell = floor(sp);
    float h = sh3(cell);
    if (h > 0.9955) {
      vec3 c = cell + 0.5 + (vec3(sh3(cell + 1.7), sh3(cell + 4.1), sh3(cell + 8.3)) - 0.5) * 0.6;
      float st = smoothstep(0.16, 0.0, length(sp - c));
      float tw = 0.6 + 0.4 * sin(uTime * (2.0 + h * 3.0) + h * 900.0);
      vec3 sc = mix(vec3(0.75, 0.85, 1.0), vec3(1.0, 0.85, 0.7), sh3(cell + 2.2));
      col += sc * st * tw * uNight * 2.5 * smoothstep(0.02, 0.25, y);
    }
  }
#endif
  // clouds: a projected fbm layer lit from the sun direction
  if (y > 0.0) {
    vec2 cp = rd.xz / (y + 0.09) * 0.85;
    vec2 wind = vec2(uTime * 0.0045, uTime * 0.0017);
    float n = sfbm(cp * 1.15 + wind);
    float dens = smoothstep(1.0 - uCover, 1.0 - uCover + 0.32, n);
    float n2 = sfbm(cp * vec2(0.5, 2.6) * 1.4 + wind * 2.2 + 13.0);
    float wisp = smoothstep(0.58, 0.92, n2) * 0.32;
    vec2 sOff = normalize(uSunDir.xz + 1e-4) * 0.14;
    float n3 = sfbm(cp * 1.15 + wind + sOff);
    float lit = clamp(0.55 + (n - n3) * 3.2, 0.0, 1.0);
    vec3 cc = mix(uCloudShade, uCloudLit, lit);
    cc += uSunCol * pow(sdp, 7.0) * (1.0 - dens * 0.7) * 0.7 * sunUp;
    float a = max(dens, wisp) * smoothstep(0.0, 0.14, y);
    col = mix(col, cc, a * 0.9);
  }
#ifdef SKYLINE
  // distant city silhouette for reflections and ambient
  float az = atan(rd.z, rd.x);
  float cid = floor(az * 46.0);
  float bh = 0.012 + 0.1 * pow(sh1(cid * 1.31 + 0.7), 2.4) + 0.02 * sh1(cid + 7.1);
  if (y < bh) {
    vec3 bcol = mix(uHorizon * 0.42, uZenith * 0.5, 0.25);
    vec2 wg = vec2(az * 46.0 * 7.0, y * 340.0);
    float wl = step(0.72, sh2(floor(wg))) * step(0.25, fract(wg.x)) * step(0.3, fract(wg.y));
    bcol += mix(vec3(1.0, 0.72, 0.42), vec3(0.8, 0.9, 1.0), sh2(floor(wg) + 3.0)) * wl * (0.03 + uNight * 0.22);
    col = mix(col, bcol, smoothstep(bh, bh - 0.004, y));
  }
  if (y < -0.03) col = mix(col, uHorizon * 0.18 + vec3(0.01), smoothstep(-0.03, -0.12, y));
#else
  col = mix(col, uHorizon * 0.85, smoothstep(0.0, -0.06, y));
#endif
  gl_FragColor = vec4(col, 1.0);
}
`;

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
      uZenith: { value: new THREE.Color() },
      uHorizon: { value: new THREE.Color() },
      uSunCol: { value: new THREE.Color() },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uMoonDir: { value: new THREE.Vector3(0, 1, 0) },
      uCloudLit: { value: new THREE.Color() },
      uCloudShade: { value: new THREE.Color() },
      uNight: { value: 0 },
      uTime: worldUniforms.uTime,
      uCover: { value: 0.42 },
    };
    const skyMat = new THREE.ShaderMaterial({ vertexShader: SKY_VERT, fragmentShader: SKY_FRAG, uniforms: this.skyUniforms, side: THREE.BackSide, depthWrite: false, fog: false });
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

    scene.fog = new THREE.FogExp2(0xb9cfe3, 0.0005);
    this.fogBase = 0.00042;

    this._buildWater();

    // reflection / ambient environment: the same sky with a distant skyline, prefiltered
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.envScene = new THREE.Scene();
    const envMat = new THREE.ShaderMaterial({ vertexShader: SKY_VERT, fragmentShader: SKY_FRAG, uniforms: this.skyUniforms, side: THREE.BackSide, depthWrite: false, fog: false, defines: { SKYLINE: 1 } });
    const envSky = new THREE.Mesh(new THREE.SphereGeometry(100, 64, 32), envMat);
    envSky.frustumCulled = false;
    this.envScene.add(envSky);
    this._lastEnvHour = -10;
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
    const mat = new THREE.MeshStandardMaterial({
      color: 0x0f2a36,
      roughness: 0.04,
      metalness: 0.0,
      normalMap: tex,
      envMapIntensity: 1.0,
    });
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = worldUniforms.uTime;
      shader.uniforms.uNight = worldUniforms.uNight;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWW;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvWW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
          uniform float uTime;
          uniform float uNight;
          varying vec3 vWW;
          float wFoam = 0.0;
          float wh(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
          float wn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
            return mix(mix(wh(i), wh(i + vec2(1, 0)), f.x), mix(wh(i + vec2(0, 1)), wh(i + vec2(1, 1)), f.x), f.y); }`)
        .replace('#include <color_fragment>', `#include <color_fragment>
          {
            // shoreline foam against the island seawall
            float edge = max(abs(vWW.x), abs(vWW.z)) - 1166.0;
            float fn = wn(vWW.xz * 0.35 + uTime * 0.3) * 0.6 + wn(vWW.xz * 1.3 - uTime * 0.5) * 0.4;
            wFoam = smoothstep(7.0, 0.0, edge) * step(0.0, edge) * smoothstep(0.35, 0.75, fn + smoothstep(3.0, 0.0, edge) * 0.4);
            float dist = length(vWW.xz - cameraPosition.xz);
            diffuseColor.rgb *= 0.85 + 0.3 * wn(vWW.xz * 0.01);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.8, 0.85, 0.88) * (1.0 - uNight * 0.85), wFoam * 0.8);
          }`)
        .replace(
          '#include <normal_fragment_maps>',
          `{
            vec2 wuv = vWW.xz;
            vec3 n1 = texture2D(normalMap, wuv * 0.031 + vec2(uTime * 0.011, uTime * 0.006)).xyz * 2.0 - 1.0;
            vec3 n2 = texture2D(normalMap, wuv * 0.0123 + vec2(-uTime * 0.006, uTime * 0.0085)).xyz * 2.0 - 1.0;
            vec3 n3 = texture2D(normalMap, wuv * 0.0041 + vec2(uTime * 0.002, -uTime * 0.0027)).xyz * 2.0 - 1.0;
            float dist = length(vWW.xz - cameraPosition.xz);
            float fade = mix(1.0, 0.35, smoothstep(80.0, 1500.0, dist));
            vec2 nxy = (n1.xy * 0.55 + n2.xy * 0.8 + n3.xy * 0.9) * fade * 0.45;
            vec3 wN = normalize(vec3(nxy.x, 1.0, nxy.y));
            normal = normalize((viewMatrix * vec4(wN, 0.0)).xyz);
          }`
        )
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.9, wFoam);');
    };
    mat.customProgramCacheKey = () => 'water-v2';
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
    const elev = Math.sin(clamp(dayT, -0.3, 1.3) * Math.PI) * 50 * (Math.PI / 180);
    const azim = lerp(-1.9, 1.6, dayT);
    this.sunDir.set(Math.cos(elev) * Math.sin(azim), Math.sin(elev), Math.cos(elev) * Math.cos(azim) * 0.6 - 0.4).normalize();
    const night = 1 - smoothstep(-0.12, 0.12, this.sunDir.y);
    this.night = night;
    worldUniforms.uNight.value = smoothstep(0.1, 0.9, 1 - smoothstep(-0.05, 0.22, this.sunDir.y));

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
    this.water.material.color.setRGB(lerp(0.035, 0.008, night), lerp(0.1, 0.02, night), lerp(0.13, 0.04, night));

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

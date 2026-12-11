import * as THREE from 'three/webgpu';
import { damp, mulberry32 } from '../core/utils.js';
import { worldUniforms } from './materials.js';

/**
 * Dynamic weather: clear skies, overcast and rain.
 * Rain darkens and wets the streets (lower roughness so screen-space reflections pick up the city lights),
 * thickens the haze, dims the sun and draws wind-blown streaks around the camera.
 */
export const WEATHER = ['clear', 'overcast', 'rain'];
const TARGETS = {
  clear: { cloud: 0, rain: 0 },
  overcast: { cloud: 0.75, rain: 0 },
  rain: { cloud: 1, rain: 1 },
};
const N = 5000;
const BOX = { x: 46, y: 34, z: 46 };

export class Weather {
  constructor(game) {
    this.game = game;
    this.rng = mulberry32(99);
    this.kind = 'clear';
    this.cloud = 0;
    this.rain = 0;
    this.wet = 0;
    this.timer = 240 + this.rng() * 200;
    this.auto = true;
    // streaks: two vertices per drop, positions relative to the box origin
    this.drops = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      this.drops[i * 3] = this.rng() * BOX.x;
      this.drops[i * 3 + 1] = this.rng() * BOX.y;
      this.drops[i * 3 + 2] = this.rng() * BOX.z;
    }
    this.pos = new Float32Array(N * 6);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.mat = new THREE.LineBasicMaterial({ color: 0xc8d4e0, transparent: true, opacity: 0, depthWrite: false, fog: false });
    this.lines = new THREE.LineSegments(geo, this.mat);
    this.lines.frustumCulled = false;
    this.lines.visible = false;
    this.lines.renderOrder = 4;
    game.scene.add(this.lines);
    this.speed = 34;
    // lightning: a jagged additive bolt far away, a sky flash and delayed thunder
    this.flash = 0;
    this.boltT = 0;
    this.nextBolt = 6 + this.rng() * 10;
    this.boltGeo = new THREE.BufferGeometry();
    this.boltPos = new Float32Array(64 * 2 * 3);
    this.boltGeo.setAttribute('position', new THREE.BufferAttribute(this.boltPos, 3));
    const idx = [];
    for (let i = 0; i < 63; i++) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    this.boltGeo.setIndex(idx);
    this.boltMat = new THREE.MeshBasicMaterial({ color: 0xd8e4ff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, side: THREE.DoubleSide });
    this.bolt = new THREE.Mesh(this.boltGeo, this.boltMat);
    this.bolt.frustumCulled = false;
    this.bolt.visible = false;
    game.scene.add(this.bolt);
    this.splashT = 0;
  }

  set(kind) {
    this.kind = kind;
    this.timer = 200 + this.rng() * 260;
  }

  cycle() {
    this.set(WEATHER[(WEATHER.indexOf(this.kind) + 1) % WEATHER.length]);
    return this.kind;
  }

  /** Scales the day-cycle lighting; call after Environment.update. */
  applyLighting(env) {
    const c = this.cloud;
    env.sun.intensity *= 1 - 0.78 * c;
    env.hemi.intensity *= 1 - 0.15 * c;
    const scene = this.game.scene;
    if (scene.fog) {
      scene.fog.density *= 1 + 0.9 * c + 0.6 * this.rain;
      scene.fog.color.lerp(_grey.setRGB(0.42, 0.45, 0.5).multiplyScalar(1 - 0.7 * worldUniforms.uNight.value), c * 0.6);
    }
    env.exposure *= 1 + 0.18 * c + this.flash * (1.2 + 2 * worldUniforms.uNight.value);
    env.hemi.intensity *= 1 + this.flash * 3;
  }

  _strike(camera) {
    const game = this.game;
    const cp = camera.position;
    const ang = this.rng() * Math.PI * 2;
    const dist = 700 + this.rng() * 1100;
    const base = new THREE.Vector3(cp.x + Math.cos(ang) * dist, 0, cp.z + Math.sin(ang) * dist);
    const top = 650 + this.rng() * 200;
    // jagged path from cloud base to the ground, ribbon facing the camera
    const toCam = new THREE.Vector3(cp.x - base.x, 0, cp.z - base.z).normalize();
    const side = new THREE.Vector3(-toCam.z, 0, toCam.x);
    const P = this.boltPos;
    let x = 0, z = 0;
    for (let i = 0; i < 64; i++) {
      const t = i / 63;
      x += (this.rng() - 0.5) * 34;
      z += (this.rng() - 0.5) * 10;
      const y = top * (1 - t);
      const w = 2.6 * (1 - t * 0.6);
      const cx = base.x + side.x * x + toCam.x * z, cz = base.z + side.z * x + toCam.z * z;
      P.set([cx - side.x * w, y, cz - side.z * w, cx + side.x * w, y, cz + side.z * w], i * 6);
    }
    this.boltGeo.attributes.position.needsUpdate = true;
    this.boltGeo.computeBoundingSphere();
    this.bolt.visible = true;
    this.boltT = 0;
    const delay = dist / 340;
    setTimeout(() => game.audio.thunder?.(dist / 700), Math.min(4, delay) * 1000);
  }

  update(dt, camera) {
    if (this.auto) {
      this.timer -= dt;
      if (this.timer <= 0) {
        const r = this.rng();
        this.set(this.kind === 'clear' ? (r < 0.6 ? 'overcast' : 'rain') : this.kind === 'overcast' ? (r < 0.5 ? 'rain' : 'clear') : r < 0.6 ? 'overcast' : 'clear');
      }
    }
    const T = TARGETS[this.kind];
    this.cloud = damp(this.cloud, T.cloud, 0.12, dt);
    this.rain = damp(this.rain, this.cloud > 0.8 ? T.rain : 0, 0.25, dt);
    // streets get wet quickly and dry slowly
    this.wet = this.rain > this.wet ? damp(this.wet, this.rain, 0.2, dt) : damp(this.wet, 0, 0.03, dt);
    worldUniforms.uWet.value = this.wet;
    worldUniforms.uCloud.value = this.cloud;

    // lightning during heavy rain
    this.flash = Math.max(0, this.flash - dt * 3.5);
    if (this.bolt.visible) {
      this.boltT += dt;
      const flick = this.boltT < 0.08 ? 1 : this.boltT < 0.14 ? 0.2 : this.boltT < 0.24 ? 0.9 : Math.max(0, 1 - (this.boltT - 0.24) * 4);
      this.boltMat.opacity = flick;
      this.flash = Math.max(this.flash, flick * 0.55);
      if (this.boltT > 0.5) this.bolt.visible = false;
    }
    if (this.rain > 0.75) {
      this.nextBolt -= dt;
      if (this.nextBolt <= 0) {
        this.nextBolt = 7 + this.rng() * 16;
        this._strike(camera);
      }
    }

    const on = this.rain > 0.02;
    this.lines.visible = on;
    if (!on) return;
    // splashes on the ground around the player
    const fx = this.game.fx;
    const pp = this.game.player?.pos;
    if (pp && this.game.mode === 'play') {
      this.splashT += dt * this.rain * 70;
      const city = this.game.city;
      while (this.splashT > 1) {
        this.splashT -= 1;
        const sx = pp.x + (this.rng() - 0.5) * 36, sz = pp.z + (this.rng() - 0.5) * 36;
        const gy = city.groundHeight(sx, sz, pp.y + 20);
        if (Math.abs(gy - pp.y) > 25) continue;
        _sp.set(sx, gy + 0.05, sz);
        fx.emit(_sp, _sv.set((this.rng() - 0.5) * 1.2, 1.4 + this.rng() * 1.2, (this.rng() - 0.5) * 1.2), { color: [0.32, 0.36, 0.42], size: 0.16, life: 0.22, gravity: 14 });
      }
    }
    this.mat.opacity = 0.16 * this.rain;
    this.mat.color.setRGB(0.78, 0.83, 0.88).multiplyScalar(1 - 0.55 * worldUniforms.uNight.value);
    const cp = camera.position;
    const ox = cp.x - BOX.x / 2, oy = cp.y - BOX.y * 0.55, oz = cp.z - BOX.z / 2;
    const wind = this.game.ambientWind || 0.25;
    const fall = this.speed * dt;
    const L = 0.9;
    const D = this.drops, P = this.pos;
    const active = Math.floor(N * Math.min(1, this.rain * 1.1));
    for (let i = 0; i < N; i++) {
      let x = D[i * 3], y = D[i * 3 + 1] - fall, z = D[i * 3 + 2];
      x += fall * wind * 0.25;
      if (y < 0) y += BOX.y;
      D[i * 3] = x;
      D[i * 3 + 1] = y;
      // wrap into the box that follows the camera
      const wx = ox + (((x - ox) % BOX.x) + BOX.x) % BOX.x;
      const wz = oz + (((z - oz) % BOX.z) + BOX.z) % BOX.z;
      const wy = oy + y;
      const k = i * 6;
      if (i >= active) {
        P[k] = P[k + 3] = wx;
        P[k + 1] = P[k + 4] = -1000;
        P[k + 2] = P[k + 5] = wz;
        continue;
      }
      P[k] = wx;
      P[k + 1] = wy;
      P[k + 2] = wz;
      P[k + 3] = wx - wind * 0.25 * L;
      P[k + 4] = wy + L;
      P[k + 5] = wz;
    }
    this.lines.geometry.attributes.position.needsUpdate = true;
  }
}
const _grey = new THREE.Color();
const _sp = new THREE.Vector3();
const _sv = new THREE.Vector3();

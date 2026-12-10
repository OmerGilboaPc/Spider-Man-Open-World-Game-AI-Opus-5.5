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
    env.exposure *= 1 + 0.18 * c;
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

    const on = this.rain > 0.02;
    this.lines.visible = on;
    if (!on) return;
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

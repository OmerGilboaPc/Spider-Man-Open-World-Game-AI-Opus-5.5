import * as THREE from 'three';
import { GRID, HALF, PITCH, roadCenter, mergeGeos } from './city.js';
import { mulberry32, pick, clamp } from '../core/utils.js';
import { createNightGlowMaterial } from './materials.js';

// Roads through the park interior carry no traffic.
const BLOCKED_NS = new Set([9, 10, 11]);
const BLOCKED_EW = new Set([6, 7, 8, 9]);
const CAR_COLORS = ['#d8b11c', '#d8b11c', '#d8b11c', '#1c1e22', '#e8e8e8', '#9aa0a6', '#7a1414', '#1f3e74', '#2d4d34', '#5a5f66', '#c4c7c8', '#3a2b22', '#b84a12'];

export class Traffic {
  constructor(game, count = 150) {
    this.game = game;
    this.count = count;
    this.rng = mulberry32(4242);
    this.cars = [];
    this.lightT = 0;

    const body = new THREE.BoxGeometry(1.9, 0.8, 4.4);
    body.translate(0, 0.62, 0);
    const hood = new THREE.BoxGeometry(1.86, 0.2, 1.2);
    hood.translate(0, 1.0, 1.4);
    this.bodyMesh = new THREE.InstancedMesh(mergeGeos([body, hood]), new THREE.MeshStandardMaterial({ roughness: 0.3, metalness: 0.6 }), count);
    const cabin = new THREE.BoxGeometry(1.7, 0.62, 2.2);
    cabin.translate(0, 1.33, -0.25);
    this.cabinMesh = new THREE.InstancedMesh(cabin, new THREE.MeshStandardMaterial({ color: 0x15191e, roughness: 0.1, metalness: 0.8 }), count);
    const wheelGeo = [];
    for (const [x, z] of [[-0.88, 1.35], [0.88, 1.35], [-0.88, -1.35], [0.88, -1.35]]) {
      const w = new THREE.CylinderGeometry(0.36, 0.36, 0.26, 10);
      w.rotateZ(Math.PI / 2);
      w.translate(x, 0.36, z);
      wheelGeo.push(w);
    }
    this.wheelMesh = new THREE.InstancedMesh(mergeGeos(wheelGeo), new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.9 }), count);
    const hl = [new THREE.BoxGeometry(0.4, 0.16, 0.05).translate(-0.62, 0.78, 2.21), new THREE.BoxGeometry(0.4, 0.16, 0.05).translate(0.62, 0.78, 2.21)];
    this.headMesh = new THREE.InstancedMesh(mergeGeos(hl), createNightGlowMaterial(0xfff4dd, 0.3, 6), count);
    const tl = [new THREE.BoxGeometry(0.36, 0.14, 0.05).translate(-0.66, 0.8, -2.21), new THREE.BoxGeometry(0.36, 0.14, 0.05).translate(0.66, 0.8, -2.21)];
    this.tailMesh = new THREE.InstancedMesh(mergeGeos(tl), createNightGlowMaterial(0xff1a0a, 0.6, 4), count);
    for (const m of [this.bodyMesh, this.cabinMesh, this.wheelMesh, this.headMesh, this.tailMesh]) {
      m.frustumCulled = false;
      m.castShadow = m === this.bodyMesh || m === this.cabinMesh;
      game.scene.add(m);
    }
    const col = new THREE.Color();
    for (let i = 0; i < count; i++) {
      const car = { i, s: 0, speed: 0, maxSpeed: 0, axis: 'z', k: 0, dir: 1, lane: 3, scale: new THREE.Vector3(1, 1, 1), honkT: 0, stopped: false, special: false, pos: new THREE.Vector3(), yaw: 0 };
      this.cars.push(car);
      const c = pick(this.rng, CAR_COLORS);
      col.set(c);
      this.bodyMesh.setColorAt(i, col);
      if (this.rng() < 0.08) car.scale.set(1.15, 1.7, 2.4); // bus
      else if (this.rng() < 0.15) car.scale.set(1.05, 1.35, 1.25); // van
      this._respawn(car, true);
    }
  }

  _laneKey(c) {
    return `${c.axis}${c.k}${c.dir}${c.lane}`;
  }

  _respawn(car, initial = false) {
    const rng = this.rng;
    const p = this.game.player ? this.game.player.pos : new THREE.Vector3();
    for (let tries = 0; tries < 30; tries++) {
      const axis = rng() < 0.5 ? 'x' : 'z';
      const blocked = axis === 'z' ? BLOCKED_NS : BLOCKED_EW;
      // choose a road near the player
      const cross = axis === 'z' ? p.x : p.z;
      const k = clamp(Math.round((cross + HALF) / PITCH + (rng() * 2 - 1) * 3.5), 0, GRID);
      if (blocked.has(k)) continue;
      const dir = rng() < 0.5 ? 1 : -1;
      const lane = rng() < 0.5 ? 3 : 7.5;
      const along = axis === 'z' ? p.z : p.x;
      let s = along + (rng() * 2 - 1) * 380;
      s = clamp(s, -HALF - 6, HALF + 6);
      const c = roadCenter(k);
      const off = axis === 'z' ? -dir * lane : dir * lane;
      const x = axis === 'z' ? c + off : s;
      const z = axis === 'z' ? s : c + off;
      const d = Math.hypot(x - p.x, z - p.z);
      if (!initial && d < 160) continue;
      if (d > 400) continue;
      Object.assign(car, { axis, k, dir, lane, s });
      car.maxSpeed = 9 + rng() * 6;
      car.speed = car.maxSpeed * 0.8;
      return;
    }
  }

  lightState(axis) {
    const t = this.lightT % 32;
    if (axis === 'z') return t < 14 ? 'green' : t < 16 ? 'yellow' : 'red';
    return t >= 16 && t < 30 ? 'green' : t >= 30 ? 'yellow' : 'red';
  }

  update(dt) {
    this.lightT += dt;
    this.game.city.signals?.set(this.lightState('z'), this.lightState('x'));
    const player = this.game.player;
    const p = player.pos;
    // group by lane for following
    const lanes = new Map();
    for (const c of this.cars) {
      if (c.special) continue;
      const key = this._laneKey(c);
      let arr = lanes.get(key);
      if (!arr) lanes.set(key, (arr = []));
      arr.push(c);
    }
    for (const arr of lanes.values()) arr.sort((a, b) => b.s * b.dir - a.s * a.dir);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const yAxis = new THREE.Vector3(0, 1, 0);
    for (const arr of lanes.values()) {
      for (let idx = 0; idx < arr.length; idx++) {
        const c = arr[idx];
        let target = c.maxSpeed;
        // car ahead
        if (idx > 0) {
          const lead = arr[idx - 1];
          const gap = (lead.s - c.s) * c.dir - 2.5 * (lead.scale.z + c.scale.z);
          if (gap < 18) target = Math.min(target, Math.max(0, (gap - 3) * 0.8));
        }
        // traffic light at next intersection
        const rel = (c.s + HALF) / PITCH;
        const nextK = c.dir > 0 ? Math.ceil(rel + 0.0001) : Math.floor(rel - 0.0001);
        const interS = roadCenter(nextK);
        const stopS = interS - c.dir * 15;
        const distToStop = (stopS - c.s) * c.dir;
        const light = this.lightState(c.axis);
        if (distToStop > 0 && distToStop < 30 && light !== 'green') {
          target = Math.min(target, Math.max(0, (distToStop - 1) * 0.6));
        }
        // stop for the hero standing in the lane
        const cx = c.axis === 'z' ? roadCenter(c.k) + (-c.dir * c.lane) : c.s;
        const cz = c.axis === 'z' ? c.s : roadCenter(c.k) + c.dir * c.lane;
        const fx = c.axis === 'x' ? c.dir : 0, fz = c.axis === 'z' ? c.dir : 0;
        const dx = p.x - cx, dz = p.z - cz;
        const ahead = dx * fx + dz * fz;
        const lateral = Math.abs(dx * fz - dz * fx);
        if (p.y < 3 && ahead > 0 && ahead < 14 && lateral < 2.5) {
          target = 0;
          c.honkT -= dt;
          if (c.honkT <= 0 && ahead < 10) {
            this.game.audio.horn();
            c.honkT = 2 + Math.random() * 2;
          }
        }
        if (this.game.activities?.blocksTraffic(cx, cz)) target = 0;
        c.speed += clamp(target - c.speed, -18 * dt, 4 * dt);
        c.s += c.speed * c.dir * dt;
        // wrap / recycle
        const far = Math.hypot(cx - p.x, cz - p.z) > 420;
        if (far || c.s > HALF + 20 || c.s < -HALF - 20) this._respawn(c);
        c.pos.set(cx, 0, cz);
        c.yaw = Math.atan2(fx, fz);
      }
    }
    for (const c of this.cars) {
      q.setFromAxisAngle(yAxis, c.yaw);
      m.compose(c.pos, q, c.scale);
      this.bodyMesh.setMatrixAt(c.i, m);
      this.cabinMesh.setMatrixAt(c.i, m);
      this.wheelMesh.setMatrixAt(c.i, m);
      this.headMesh.setMatrixAt(c.i, m);
      this.tailMesh.setMatrixAt(c.i, m);
    }
    for (const mesh of [this.bodyMesh, this.cabinMesh, this.wheelMesh, this.headMesh, this.tailMesh]) mesh.instanceMatrix.needsUpdate = true;
  }

  /** Take a car out of normal traffic to be driven by an activity. */
  borrow() {
    const c = this.cars.find((c) => !c.special);
    if (c) c.special = true;
    return c;
  }
  giveBack(c) {
    c.special = false;
    this._respawn(c);
  }
}

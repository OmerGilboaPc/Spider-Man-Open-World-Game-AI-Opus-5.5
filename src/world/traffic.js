import * as THREE from 'three/webgpu';
import { GRID, HALF, PITCH, roadCenter, mergeGeos } from './city.js';
import { mulberry32, pick, clamp } from '../core/utils.js';
import { createNightGlowMaterial, worldUniforms } from './materials.js';
import { positionGeometry, step, smoothstep, abs, mix, clamp as tclamp, vec3, float, fract, select, materialColor, materialRoughness, materialClearcoat } from 'three/tsl';

const POLICE = 8; // the first cars are patrol cruisers with roof light bars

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

    const G = carGeometries();
    const paint = new THREE.MeshPhysicalNodeMaterial({ roughness: 0.38, metalness: 0.35, clearcoat: 1, clearcoatRoughness: 0.08 });
    {
      // black plastic bumpers / rockers, grille, door shut lines
      const P = positionGeometry;
      const trim = step(0.47, P.y).oneMinus();
      const grille = step(2.05, P.z).mul(step(0.5, P.y)).mul(step(P.y, 0.68)).mul(step(abs(P.x), 0.5));
      const shut = smoothstep(0.0, 0.012, abs(P.z.sub(0.15))).oneMinus().add(smoothstep(0.0, 0.012, abs(P.z.add(0.95))).oneMinus())
        .mul(step(0.5, P.y)).mul(step(P.y, 0.97)).mul(step(0.8, abs(P.x)));
      paint.colorNode = mix(materialColor, vec3(0.025), tclamp(trim.add(grille), 0.0, 1.0)).mul(shut.mul(0.6).oneMinus());
      paint.roughnessNode = mix(materialRoughness, float(0.7), trim);
      paint.clearcoatNode = materialClearcoat.mul(trim.oneMinus());
    }
    this.bodyMesh = new THREE.InstancedMesh(G.body, paint, count);
    this.cabinMesh = new THREE.InstancedMesh(G.glass, new THREE.MeshStandardMaterial({ color: 0x0b0e12, roughness: 0.04, metalness: 0.9 }), count);
    this.wheelMesh = new THREE.InstancedMesh(G.wheels, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.5 }), count);
    this.headMesh = new THREE.InstancedMesh(G.head, createNightGlowMaterial(0xfff4dd, 0.3, 6), count);
    this.tailMesh = new THREE.InstancedMesh(G.tail, createNightGlowMaterial(0xff1a0a, 0.6, 4), count);
    // police light bars: alternating red / blue strobes, bright enough to bloom at night
    const barGeo = mergeGeos([
      new THREE.BoxGeometry(1.15, 0.13, 0.26).translate(0, 1.48, -0.25),
      new THREE.BoxGeometry(1.75, 0.07, 0.07).translate(0, 0.88, 2.16), // grille strobes
    ]);
    const barMat = new THREE.MeshBasicNodeMaterial();
    {
      const P = positionGeometry;
      const left = P.x.lessThan(0.0);
      const ph = fract(worldUniforms.uTime.mul(2.2));
      const on = select(left, step(0.5, ph), step(ph, 0.5)).mul(step(0.0, fract(worldUniforms.uTime.mul(8.8)).sub(0.25)));
      const c = select(left, vec3(1.0, 0.06, 0.04), vec3(0.08, 0.25, 1.0));
      barMat.colorNode = c.mul(on.mul(mix(3.0, 9.0, worldUniforms.uNight)).add(0.12));
    }
    this.barMesh = new THREE.InstancedMesh(barGeo, barMat, POLICE);
    for (const m of [this.bodyMesh, this.cabinMesh, this.wheelMesh, this.headMesh, this.tailMesh, this.barMesh]) {
      m.frustumCulled = false;
      m.castShadow = m === this.bodyMesh || m === this.cabinMesh;
      game.scene.add(m);
    }
    const col = new THREE.Color();
    for (let i = 0; i < count; i++) {
      const car = { i, s: 0, speed: 0, maxSpeed: 0, axis: 'z', k: 0, dir: 1, lane: 3, scale: new THREE.Vector3(1, 1, 1), honkT: 0, stopped: false, special: false, pos: new THREE.Vector3(), yaw: 0 };
      this.cars.push(car);
      const c = pick(this.rng, CAR_COLORS);
      col.set(i < POLICE ? '#e9ecef' : c);
      this.bodyMesh.setColorAt(i, col);
      if (i < POLICE) car.police = true;
      else if (this.rng() < 0.08) car.scale.set(1.15, 1.7, 2.4); // bus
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
      if (c.i < POLICE) this.barMesh.setMatrixAt(c.i, m);
    }
    for (const mesh of [this.bodyMesh, this.cabinMesh, this.wheelMesh, this.headMesh, this.tailMesh, this.barMesh]) mesh.instanceMatrix.needsUpdate = true;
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

let _carGeo = null;
/** Sedan built from an extruded side profile: wheel arches, raked glass, rounded edges. */
function carGeometries() {
  if (_carGeo) return _carGeo;
  const sh = new THREE.Shape();
  sh.moveTo(-2.22, 0.32);
  sh.lineTo(-2.27, 0.48);
  sh.lineTo(-2.26, 0.76);
  sh.lineTo(-2.14, 0.95);
  sh.lineTo(-1.55, 1.0);
  sh.lineTo(-0.95, 1.38);
  sh.lineTo(0.35, 1.4);
  sh.lineTo(1.0, 1.0);
  sh.lineTo(2.12, 0.86);
  sh.lineTo(2.26, 0.7);
  sh.lineTo(2.27, 0.48);
  sh.lineTo(2.2, 0.32);
  sh.lineTo(1.82, 0.32);
  sh.absarc(1.4, 0.34, 0.42, 0, Math.PI, false);
  sh.lineTo(-0.98, 0.32);
  sh.absarc(-1.4, 0.34, 0.42, 0, Math.PI, false);
  sh.lineTo(-2.22, 0.32);
  const halfW = 0.86, bt = 0.08;
  const body = new THREE.ExtrudeGeometry(sh, { depth: halfW * 2 - bt * 2, bevelEnabled: true, bevelThickness: bt, bevelSize: 0.05, bevelSegments: 3, curveSegments: 10 });
  body.translate(0, 0, -(halfW - bt));
  body.rotateY(-Math.PI / 2);
  body.computeVertexNormals();
  const gs = new THREE.Shape();
  gs.moveTo(-1.719, 0.97);
  gs.lineTo(-1.07, 1.38);
  gs.lineTo(0.506, 1.38);
  gs.lineTo(1.173, 0.97);
  gs.lineTo(-1.719, 0.97);
  const glass = new THREE.ExtrudeGeometry(gs, { depth: halfW * 2 + 0.02, bevelEnabled: false });
  glass.translate(0, 0, -(halfW + 0.01));
  glass.rotateY(-Math.PI / 2);
  // wheels: tyre + alloy face, vertex-coloured
  const parts = [];
  const colorize = (g, c) => {
    const n = g.attributes.position.count, a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) a.set(c, i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    return g.index ? g.toNonIndexed() : g;
  };
  for (const [x, z] of [[-0.8, 1.4], [0.8, 1.4], [-0.8, -1.4], [0.8, -1.4]]) {
    const t = new THREE.CylinderGeometry(0.34, 0.34, 0.24, 16);
    t.rotateZ(Math.PI / 2);
    t.translate(x, 0.34, z);
    parts.push(colorize(t, [0.03, 0.03, 0.03]));
    const r = new THREE.CylinderGeometry(0.21, 0.21, 0.02, 12);
    r.rotateZ(Math.PI / 2);
    r.translate(x + Math.sign(x) * 0.121, 0.34, z);
    parts.push(colorize(r, [0.55, 0.56, 0.58]));
  }
  const wheels = mergeGeos(parts);
  const lamp = (x, y, z, w, h) => new THREE.BoxGeometry(w, h, 0.06).translate(x, y, z);
  const head = mergeGeos([lamp(-0.6, 0.76, 2.24, 0.44, 0.13), lamp(0.6, 0.76, 2.24, 0.44, 0.13)]);
  const tail = mergeGeos([lamp(-0.64, 0.84, -2.25, 0.4, 0.12), lamp(0.64, 0.84, -2.25, 0.4, 0.12)]);
  _carGeo = { body, glass, wheels, head, tail };
  return _carGeo;
}

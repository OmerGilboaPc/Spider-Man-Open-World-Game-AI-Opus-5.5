import * as THREE from 'three/webgpu';
import { BLOCK, blockRect, blockIndexAt, isPark, GRID, SIDEWALK_H } from './city.js';
import { mulberry32, pick, clamp, damp } from '../core/utils.js';
import { worldUniforms } from './materials.js';
import { attribute, select, vec3, float, sin, cos, abs, If, positionGeometry, normalGeometry } from 'three/tsl';
import { preDeform, rotX, rotZ } from '../render/tsl.js';

const SHIRTS = ['#2a4d8f', '#8f2a2a', '#d9d9d9', '#1c1c1c', '#3d6b3a', '#c9a227', '#6b3f8f', '#d86b2a', '#4a7a8c', '#efe6d0', '#7a5a3a', '#2f2f3a'];
const PANTS = ['#1d2433', '#2b2b2b', '#3a3a44', '#5a4a3a', '#20304a', '#6b6b6b'];
const SKINS = ['#e0b18f', '#c08a64', '#8d5a3b', '#5c3a25', '#f0c9a8', '#a8724c'];

const HAIRS = ['#1a1410', '#2b1d14', '#4a3020', '#6b4a2a', '#b08850', '#141414', '#8a8a8a', '#3a2a20', '#d8c090'];
const SHOES = ['#141414', '#e8e8e8', '#3a2a20', '#20283a', '#5a3a2a'];

// part: deformation group (0 rigid, 1 head, 2/3 legs, 4/5 arms); mat: 0 shirt, 1 skin, 2 pants, 3 hair, 4 shoes
function tag(g, part, mat) {
  g = g.index ? g.toNonIndexed() : g;
  const n = g.attributes.position.count;
  g.setAttribute('aPart', new THREE.Float32BufferAttribute(new Array(n).fill(part), 1));
  g.setAttribute('aMat', new THREE.Float32BufferAttribute(new Array(n).fill(mat), 1));
  return g;
}
function capsule(r, len, x, y, z, sx = 1, sz = 1) {
  const g = new THREE.CapsuleGeometry(r, len, 3, 10);
  g.scale(sx, 1, sz);
  g.translate(x, y, z);
  return g;
}

function buildPedGeometry() {
  const parts = [
    tag(capsule(0.16, 0.34, 0, 1.19, 0, 1.3, 0.72), 0, 0), // torso
    tag(capsule(0.14, 0.08, 0, 0.93, 0, 1.25, 0.8), 0, 2), // pelvis
    tag(capsule(0.05, 0.08, 0, 1.47, 0.005), 0, 1), // neck
    (() => {
      const g = new THREE.SphereGeometry(0.112, 14, 10);
      g.scale(0.92, 1.12, 1.02);
      g.translate(0, 1.62, 0.01);
      return tag(g, 1, 1);
    })(),
    (() => {
      // hair cap, slightly larger than the skull and set back
      const g = new THREE.SphereGeometry(0.122, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.52);
      g.scale(0.95, 1.08, 1.06);
      g.rotateX(-0.25);
      g.translate(0, 1.64, -0.005);
      return tag(g, 1, 3);
    })(),
  ];
  for (const s of [1, -1]) {
    const leg = s > 0 ? 2 : 3, arm = s > 0 ? 4 : 5;
    parts.push(tag(capsule(0.072, 0.7, s * 0.09, 0.49, 0, 1, 1.05), leg, 2));
    const shoe = new THREE.BoxGeometry(0.11, 0.08, 0.25, 1, 1, 1);
    shoe.translate(s * 0.09, 0.04, 0.035);
    parts.push(tag(shoe, leg, 4));
    parts.push(tag(capsule(0.052, 0.46, s * 0.245, 1.14, 0), arm, 0));
    const hand = new THREE.SphereGeometry(0.048, 8, 6);
    hand.scale(0.8, 1.1, 0.9);
    hand.translate(s * 0.245, 0.84, 0.0);
    parts.push(tag(hand, arm, 1));
  }
  let total = 0;
  for (const g of parts) total += g.attributes.position.count;
  // part id and material id share one vertex buffer (WebGPU allows only 8 per draw)
  const pos = new Float32Array(total * 3), nor = new Float32Array(total * 3), pm = new Float32Array(total * 2);
  let o = 0;
  for (const g of parts) {
    pos.set(g.attributes.position.array, o * 3);
    nor.set(g.attributes.normal.array, o * 3);
    const n = g.attributes.position.count;
    for (let k = 0; k < n; k++) {
      pm[(o + k) * 2] = g.attributes.aPart.array[k];
      pm[(o + k) * 2 + 1] = g.attributes.aMat.array[k];
    }
    o += n;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('aPM', new THREE.BufferAttribute(pm, 2));
  return geo;
}

function pedMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.8 });
  const pmA = attribute('aPM', 'vec2');
  const part = pmA.x, anim = attribute('aAnim', 'vec3');
  const isPants = part.greaterThan(1.5).and(part.lessThan(3.5));
  const mt = pmA.y;
  const fold = sin(positionGeometry.y.mul(70.0)).mul(0.05).add(0.95);
  mat.colorNode = select(mt.lessThan(0.5), attribute('aShirt', 'vec3').mul(fold),
    select(mt.lessThan(1.5), attribute('aSkin', 'vec3'),
      select(mt.lessThan(2.5), attribute('aPants', 'vec3').mul(fold), select(mt.lessThan(3.5), attribute('aHair', 'vec3'), attribute('aShoe', 'vec3')))));
  mat.roughnessNode = select(mt.greaterThan(3.5), float(0.45), select(mt.greaterThan(2.5).and(mt.lessThan(3.5)), float(0.6), float(0.85)));
  preDeform(mat, () => {
    const ph = anim.x, mode = anim.y, amt = anim.z;
    const sw = sin(ph);
    const hip = vec3(0.0, 0.88, 0.0), sh = vec3(0.0, 1.42, 0.0);
    const p = vec3(positionGeometry).toVar(), n = vec3(normalGeometry).toVar();
    If(isPants, () => {
      const side = select(part.lessThan(2.5), float(1.0), float(-1.0));
      const a = select(mode.greaterThan(2.5).and(mode.lessThan(3.5)), sw.mul(0.95).mul(side), sw.mul(0.55).mul(amt).mul(side));
      p.assign(rotX(p.sub(hip), a).add(hip));
      n.assign(rotX(n, a));
    }).ElseIf(part.greaterThan(3.5), () => {
      const side = select(part.lessThan(4.5), float(1.0), float(-1.0));
      If(mode.greaterThan(1.5).and(mode.lessThan(2.5)), () => {
        // cheering: arms up and waving
        const a = side.mul(sin(worldUniforms.uTime.mul(9.0).add(ph)).mul(0.35).add(2.7));
        p.assign(rotZ(p.sub(sh), a).add(sh));
        n.assign(rotZ(n, a));
      }).ElseIf(mode.greaterThan(4.5), () => {
        // chatting: hands gesture in front of the body
        const a = sin(worldUniforms.uTime.mul(2.6).add(ph).add(side.mul(1.7))).mul(0.25).sub(0.55).mul(select(side.lessThan(0.0), float(1.0), float(0.5)));
        const b = side.mul(-0.12);
        p.assign(rotX(rotZ(p.sub(sh), b), a).add(sh));
        n.assign(rotX(rotZ(n, b), a));
      }).ElseIf(mode.greaterThan(3.5), () => {
        // phone up to take a photo (right arm)
        const a = select(side.lessThan(0.0), float(-1.9), float(-0.3));
        p.assign(rotX(p.sub(sh), a).add(sh));
        n.assign(rotX(n, a));
      }).Else(() => {
        const a = select(mode.greaterThan(2.5), sw.mul(-1.1).mul(side), sw.negate().mul(0.5).mul(amt).mul(side));
        const b = side.mul(0.06);
        p.assign(rotX(rotZ(p.sub(sh), b), a).add(sh));
        n.assign(rotX(rotZ(n, b), a));
      });
    });
    If(mode.greaterThan(2.5).and(mode.lessThan(3.5)), () => {
      // running lean
      p.assign(rotX(p.sub(hip), float(0.25)).add(hip));
    });
    p.y.addAssign(abs(cos(ph)).mul(0.035).mul(amt));
    return { position: p, normal: n };
  });
  return mat;
}

export class Pedestrians {
  constructor(game, count = 420) {
    this.game = game;
    this.count = count;
    this.rng = mulberry32(5150);
    const geo = buildPedGeometry();
    this.anim = new Float32Array(count * 3);
    // all per-person colours in one interleaved instance buffer: shirt, skin, pants, hair, shoes
    const cols = new Float32Array(count * 15);
    const shirt = { o: 0 }, skin = { o: 3 }, pants = { o: 6 }, hair = { o: 9 }, shoe = { o: 12 };
    const put = (c, slot, i) => c.toArray(cols, i * 15 + slot.o);
    const col = new THREE.Color();
    this.mesh = new THREE.InstancedMesh(geo, pedMaterial(), count);
    this.peds = [];
    for (let i = 0; i < count; i++) {
      put(col.set(pick(this.rng, SHIRTS)), shirt, i);
      put(col.set(pick(this.rng, SKINS)), skin, i);
      put(col.set(pick(this.rng, PANTS)), pants, i);
      put(col.set(pick(this.rng, HAIRS)), hair, i);
      put(col.set(pick(this.rng, SHOES)), shoe, i);
      const p = {
        i, bi: 0, bj: 0, u: 0, dir: 1, speed: 1.2 + this.rng() * 0.6, phase: this.rng() * 6.28, mode: 0,
        modeT: 0, pos: new THREE.Vector3(), yaw: 0, flee: null, inset: 2 + this.rng() * 2.2, idleT: 0, scale: 0.92 + this.rng() * 0.16,
        width: 0.88 + this.rng() * 0.3, pair: null,
      };
      this.peds.push(p);
      this._respawn(p, true);
      // some people stop to chat in pairs
      const prev = this.peds[i - 1];
      if (prev && !prev.pair && this.rng() < 0.28) this._pairUp(prev, p);
    }
    geo.setAttribute('aAnim', new THREE.InstancedBufferAttribute(this.anim, 3));
    const ib = new THREE.InstancedInterleavedBuffer(cols, 15);
    geo.setAttribute('aShirt', new THREE.InterleavedBufferAttribute(ib, 3, 0));
    geo.setAttribute('aSkin', new THREE.InterleavedBufferAttribute(ib, 3, 3));
    geo.setAttribute('aPants', new THREE.InterleavedBufferAttribute(ib, 3, 6));
    geo.setAttribute('aHair', new THREE.InterleavedBufferAttribute(ib, 3, 9));
    geo.setAttribute('aShoe', new THREE.InterleavedBufferAttribute(ib, 3, 12));
    this.filmCD = 0;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    game.scene.add(this.mesh);
    this._m = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._s = new THREE.Vector3();
  }

  _pairUp(a, b) {
    b.bi = a.bi;
    b.bj = a.bj;
    b.inset = a.inset;
    b.dir = a.dir;
    b.u = a.u + 1.05;
    a.pair = b;
    b.pair = a;
    a.mode = b.mode = 5;
    a.idleT = b.idleT = 25 + this.rng() * 50;
  }

  _unpair(p) {
    if (!p.pair) return;
    const o = p.pair;
    p.pair = o.pair = null;
    if (o.mode === 5) o.mode = 0;
    if (p.mode === 5) p.mode = 0;
  }

  _respawn(p, initial) {
    this._unpair(p);
    const pl = this.game.player ? this.game.player.pos : new THREE.Vector3();
    for (let t = 0; t < 25; t++) {
      const x = pl.x + (this.rng() * 2 - 1) * 260, z = pl.z + (this.rng() * 2 - 1) * 260;
      const [i, j] = blockIndexAt(x, z);
      if (isPark(i, j) || i < 0 || j < 0 || i >= GRID || j >= GRID) continue;
      const r = blockRect(i, j);
      const d = Math.hypot((r.x0 + r.x1) / 2 - pl.x, (r.z0 + r.z1) / 2 - pl.z);
      if (!initial && d < 120) continue;
      p.bi = i;
      p.bj = j;
      p.u = this.rng() * 4 * BLOCK;
      p.dir = this.rng() < 0.5 ? 1 : -1;
      p.mode = this.rng() < 0.12 ? 1 : 0;
      p.idleT = 3 + this.rng() * 10;
      p.flee = null;
      return;
    }
  }

  _perimeterPos(p, out) {
    const r = blockRect(p.bi, p.bj);
    const ins = p.inset;
    const L = BLOCK - 2 * ins;
    let u = ((p.u % (4 * L)) + 4 * L) % (4 * L);
    let x, z, fx, fz;
    if (u < L) { x = r.x0 + ins + u; z = r.z0 + ins; fx = 1; fz = 0; }
    else if (u < 2 * L) { x = r.x1 - ins; z = r.z0 + ins + (u - L); fx = 0; fz = 1; }
    else if (u < 3 * L) { x = r.x1 - ins - (u - 2 * L); z = r.z1 - ins; fx = -1; fz = 0; }
    else { x = r.x0 + ins; z = r.z1 - ins - (u - 3 * L); fx = 0; fz = -1; }
    // walk on the outer edge (curb side) of the sidewalk
    out.set(x, SIDEWALK_H, z);
    return Math.atan2(fx * p.dir, fz * p.dir);
  }

  /** Make nearby pedestrians react to the hero. */
  react(pos, radius, kind) {
    let n = 0;
    for (const p of this.peds) {
      const d = p.pos.distanceTo(pos);
      if (d > radius) continue;
      if (kind === 'flee') {
        this._unpair(p);
        p.flee = { from: pos.clone(), t: 6 + Math.random() * 3 };
        p.mode = 3;
      } else if (kind === 'cheer' && !p.flee) {
        this._unpair(p);
        p.mode = Math.random() < 0.6 ? 2 : 4;
        p.modeT = 2.5 + Math.random() * 1.5;
        p.lookAt = pos.clone();
        n++;
      }
    }
    return n;
  }

  update(dt) {
    const pl = this.game.player.pos;
    const m = this._m, q = this._q, s = this._s;
    const yAxis = new THREE.Vector3(0, 1, 0);
    for (const p of this.peds) {
      let yaw;
      if (p.flee) {
        p.flee.t -= dt;
        const away = new THREE.Vector3().subVectors(p.pos, p.flee.from);
        away.y = 0;
        if (away.lengthSq() < 0.01) away.set(1, 0, 0);
        away.normalize();
        p.pos.addScaledVector(away, 4.8 * dt);
        // keep inside current block sidewalks roughly by clamping to island
        yaw = Math.atan2(away.x, away.z);
        p.phase += dt * 11;
        if (p.flee.t <= 0) {
          // snap back onto the nearest sidewalk loop
          const [i, j] = blockIndexAt(p.pos.x, p.pos.z);
          if (!isPark(i, j)) {
            p.bi = i;
            p.bj = j;
          }
          p.flee = null;
          p.mode = 0;
          p.u = this.rng() * 4 * BLOCK;
        }
        const gy = this.game.city.groundHeight(p.pos.x, p.pos.z, 2);
        p.pos.y = gy;
      } else {
        if (p.mode === 5 && p.pair) {
          // chatting: face the partner, break up after a while
          p.idleT -= dt;
          this._perimeterPos(p, p.pos);
          const o = p.pair;
          yaw = Math.atan2(o.pos.x - p.pos.x, o.pos.z - p.pos.z);
          p.phase += dt;
          if (p.idleT <= 0) this._unpair(p);
        } else if (p.mode === 2 || p.mode === 4) {
          p.modeT -= dt;
          if (p.modeT <= 0) p.mode = 0;
          const to = new THREE.Vector3().subVectors(p.lookAt || pl, p.pos);
          yaw = Math.atan2(to.x, to.z);
          this._perimeterPos(p, p.pos);
          p.phase += dt * 6;
        } else if (p.mode === 1) {
          p.idleT -= dt;
          yaw = this._perimeterPos(p, p.pos) + Math.PI / 2;
          if (p.idleT <= 0) {
            p.mode = 0;
            p.idleT = 6 + this.rng() * 20;
          }
        } else {
          p.u += p.speed * p.dir * dt;
          yaw = this._perimeterPos(p, p.pos);
          p.phase += dt * p.speed * 5.2;
          p.idleT -= dt;
          if (p.idleT <= 0) {
            if (this.rng() < 0.3) {
              p.mode = 1;
              p.idleT = 3 + this.rng() * 6;
            } else p.idleT = 6 + this.rng() * 20;
          }
        }
        // the hero swinging overhead: people stop to film or cheer
        if ((p.mode === 0 || p.mode === 1) && this.filmCD <= 0) {
          const pst = this.game.player.state;
          if (pst === 'swing' || pst === 'air') {
            const d2 = (p.pos.x - pl.x) ** 2 + (p.pos.z - pl.z) ** 2;
            if (d2 < 30 * 30 && pl.y - p.pos.y > 6 && this.rng() < dt * 1.5) {
              p.mode = this.rng() < 0.65 ? 4 : 2;
              p.modeT = 2 + this.rng() * 2;
              p.lookAt = pl.clone();
            }
          }
        }
        // friendly wave when the hero walks by
        if (p.mode === 0 && this.game.player.state === 'ground') {
          const d2 = (p.pos.x - pl.x) ** 2 + (p.pos.z - pl.z) ** 2;
          if (d2 < 9 && this.rng() < dt * 0.8) {
            p.mode = 2;
            p.modeT = 1.5;
            p.lookAt = pl.clone();
          }
        }
      }
      p.yaw = yaw;
      const dx = p.pos.x - pl.x, dz = p.pos.z - pl.z;
      if (dx * dx + dz * dz > 300 * 300) this._respawn(p, false);
      q.setFromAxisAngle(yAxis, yaw);
      s.set(p.scale * p.width, p.scale, p.scale * (0.9 + p.width * 0.1));
      m.compose(p.pos, q, s);
      this.mesh.setMatrixAt(p.i, m);
      // keep filming phones tracking the hero
      if (p.mode === 4 && p.lookAt && (this.game.player.state === 'swing' || this.game.player.state === 'air')) p.lookAt.copy(pl);
      const amt = p.mode === 0 ? 1 : p.mode === 3 ? 1 : 0;
      this.anim[p.i * 3] = p.phase;
      this.anim[p.i * 3 + 1] = p.mode;
      this.anim[p.i * 3 + 2] = amt;
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.geometry.attributes.aAnim.needsUpdate = true;
    void clamp;
    void damp;
  }
}

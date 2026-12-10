import * as THREE from 'three/webgpu';
import { BLOCK, GRID, blockRect, blockIndexAt, isPark, SIDEWALK_H } from './city.js';
import { mulberry32 } from '../core/utils.js';
import { attribute, vec3, float, sin, select, If, positionGeometry, normalGeometry, mix, max } from 'three/tsl';
import { preDeform, rotZ, rotX } from '../render/tsl.js';
import { worldUniforms } from './materials.js';

/**
 * Street pigeons: small flocks pecking on the sidewalks that burst into the air
 * when the hero runs or lands near them.
 */
const FLOCKS = 10;
const PER = 12;

function pigeonGeometry() {
  const parts = [];
  const tag = (g, p) => {
    g = g.index ? g.toNonIndexed() : g;
    g.setAttribute('aPart', new THREE.Float32BufferAttribute(new Array(g.attributes.position.count).fill(p), 1));
    return g;
  };
  const body = new THREE.SphereGeometry(0.11, 10, 8);
  body.scale(0.85, 0.8, 1.45);
  body.translate(0, 0.16, 0);
  parts.push(tag(body, 0));
  const head = new THREE.SphereGeometry(0.055, 8, 6);
  head.translate(0, 0.27, 0.12);
  parts.push(tag(head, 1));
  const beak = new THREE.ConeGeometry(0.014, 0.04, 5);
  beak.rotateX(Math.PI / 2);
  beak.translate(0, 0.265, 0.18);
  parts.push(tag(beak, 1));
  const tail = new THREE.BoxGeometry(0.1, 0.015, 0.12);
  tail.translate(0, 0.15, -0.19);
  parts.push(tag(tail, 0));
  for (const s of [1, -1]) {
    const w = new THREE.BoxGeometry(0.2, 0.012, 0.13);
    w.translate(s * 0.13, 0.19, -0.02);
    parts.push(tag(w, s > 0 ? 2 : 3));
  }
  let total = 0;
  for (const g of parts) total += g.attributes.position.count;
  const pos = new Float32Array(total * 3), nor = new Float32Array(total * 3), part = new Float32Array(total);
  let o = 0;
  for (const g of parts) {
    pos.set(g.attributes.position.array, o * 3);
    nor.set(g.attributes.normal.array, o * 3);
    part.set(g.attributes.aPart.array, o);
    o += g.attributes.position.count;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('aPart', new THREE.BufferAttribute(part, 1));
  return geo;
}

function pigeonMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.85 });
  const part = attribute('aPart', 'float');
  const anim = attribute('aBird', 'vec3'); // phase, flying, peck
  const isHead = part.greaterThan(0.5).and(part.lessThan(1.5));
  const isWing = part.greaterThan(1.5);
  mat.colorNode = select(isHead, vec3(0.16, 0.18, 0.22), mix(vec3(0.33, 0.35, 0.4), vec3(0.22, 0.23, 0.27), select(isWing, float(1), float(0))));
  preDeform(mat, () => {
    const p = vec3(positionGeometry).toVar(), n = vec3(normalGeometry).toVar();
    const fly = anim.y;
    If(isWing, () => {
      const side = select(part.lessThan(2.5), float(1.0), float(-1.0));
      const flap = sin(anim.x.mul(1.0)).mul(1.1).mul(fly).add(fly.oneMinus().mul(-0.05));
      const pivot = vec3(side.mul(0.04), 0.19, 0.0);
      p.assign(rotZ(p.sub(pivot), flap.mul(side)).add(pivot));
      n.assign(rotZ(n, flap.mul(side)));
    });
    If(isHead, () => {
      // pecking: head dips toward the ground
      const pivot = vec3(0.0, 0.2, 0.06);
      const a = anim.z.mul(max(sin(worldUniforms.uTime.mul(14.0).add(anim.x)), 0.0)).mul(0.9);
      p.assign(rotX(p.sub(pivot), a).add(pivot));
    });
    return { position: p, normal: n };
  });
  return mat;
}

export class Pigeons {
  constructor(game) {
    this.game = game;
    this.rng = mulberry32(31337);
    const n = FLOCKS * PER;
    const geo = pigeonGeometry();
    this.anim = new Float32Array(n * 3);
    geo.setAttribute('aBird', new THREE.InstancedBufferAttribute(this.anim, 3));
    this.mesh = new THREE.InstancedMesh(geo, pigeonMaterial(), n);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    game.scene.add(this.mesh);
    this.flocks = [];
    for (let f = 0; f < FLOCKS; f++) {
      const fl = { birds: [], state: 'ground', t: 0, center: new THREE.Vector3() };
      for (let i = 0; i < PER; i++) fl.birds.push({ i: f * PER + i, pos: new THREE.Vector3(), vel: new THREE.Vector3(), yaw: 0, phase: this.rng() * 6, peck: 0, walkT: 0 });
      this.flocks.push(fl);
      this._place(fl, true);
    }
    this._m = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._e = new THREE.Euler();
    this._s = new THREE.Vector3(1, 1, 1);
  }

  _place(fl, initial) {
    const p = this.game.player ? this.game.player.pos : new THREE.Vector3();
    for (let t = 0; t < 30; t++) {
      const x = p.x + (this.rng() * 2 - 1) * 220, z = p.z + (this.rng() * 2 - 1) * 220;
      const [i, j] = blockIndexAt(x, z);
      if (i < 0 || j < 0 || i >= GRID || j >= GRID) continue;
      const d = Math.hypot(x - p.x, z - p.z);
      if (!initial && d < 90) continue;
      const r = blockRect(i, j);
      let cx, cz;
      if (isPark(i, j)) {
        cx = x;
        cz = z;
      } else {
        // a spot on the sidewalk ring of the block
        const side = Math.floor(this.rng() * 4), u = 8 + this.rng() * (BLOCK - 16), ins = 1.5 + this.rng() * 2;
        cx = side === 0 ? r.x0 + u : side === 1 ? r.x1 - ins : side === 2 ? r.x0 + u : r.x0 + ins;
        cz = side === 0 ? r.z0 + ins : side === 1 ? r.z0 + u : side === 2 ? r.z1 - ins : r.z0 + u;
      }
      const gy = this.game.city.groundHeight(cx, cz, 3);
      if (gy > 1) continue;
      fl.center.set(cx, Math.max(SIDEWALK_H, gy), cz);
      fl.state = 'ground';
      fl.t = 0;
      for (const b of fl.birds) {
        const a = this.rng() * Math.PI * 2, rr = this.rng() * 2.2;
        b.pos.set(cx + Math.cos(a) * rr, fl.center.y, cz + Math.sin(a) * rr);
        b.vel.set(0, 0, 0);
        b.yaw = this.rng() * Math.PI * 2;
        b.peck = 0;
        b.walkT = this.rng() * 2;
      }
      return;
    }
  }

  /** Scatter every flock within r of pos. */
  scare(pos, r) {
    for (const fl of this.flocks) {
      if (fl.state !== 'ground' || fl.center.distanceToSquared(pos) > r * r) continue;
      fl.state = 'fly';
      fl.t = 0;
      for (const b of fl.birds) {
        const away = Math.atan2(b.pos.x - pos.x, b.pos.z - pos.z) + (this.rng() - 0.5) * 1.2;
        const sp = 5 + this.rng() * 4;
        b.vel.set(Math.sin(away) * sp, 5 + this.rng() * 4, Math.cos(away) * sp);
        b.yaw = away;
      }
      this.game.audio.whoosh?.(0.35);
    }
  }

  update(dt) {
    const player = this.game.player;
    const p = player.pos;
    const sp2 = player.vel.x * player.vel.x + player.vel.z * player.vel.z;
    const m = this._m, q = this._q, e = this._e, s = this._s;
    for (const fl of this.flocks) {
      fl.t += dt;
      const d2 = fl.center.distanceToSquared(p);
      if (d2 > 280 * 280 || (fl.state === 'fly' && fl.t > 9)) this._place(fl, false);
      if (fl.state === 'ground' && d2 < (sp2 > 20 ? 11 * 11 : 4.5 * 4.5) && Math.abs(p.y - fl.center.y) < 6) this.scare(p, 14);
      for (const b of fl.birds) {
        if (fl.state === 'fly') {
          b.vel.y = Math.min(b.vel.y + dt * 1.5, 9);
          b.pos.addScaledVector(b.vel, dt);
          b.phase += dt * 34;
          b.peck = 0;
          e.set(-0.35, b.yaw, 0);
        } else {
          b.walkT -= dt;
          if (b.walkT <= 0) {
            b.walkT = 0.6 + this.rng() * 2.5;
            b.yaw += (this.rng() - 0.5) * 2.4;
            b.peck = this.rng() < 0.5 ? 1 : 0;
          }
          if (!b.peck) {
            const sp = 0.35 * dt;
            b.pos.x += Math.sin(b.yaw) * sp;
            b.pos.z += Math.cos(b.yaw) * sp;
            // stay near the flock centre
            if (b.pos.distanceToSquared(fl.center) > 9) b.yaw = Math.atan2(fl.center.x - b.pos.x, fl.center.z - b.pos.z);
          }
          b.phase += dt * 2;
          e.set(0, b.yaw, 0);
        }
        q.setFromEuler(e);
        m.compose(b.pos, q, s);
        this.mesh.setMatrixAt(b.i, m);
        this.anim[b.i * 3] = b.phase;
        this.anim[b.i * 3 + 1] = fl.state === 'fly' ? 1 : 0;
        this.anim[b.i * 3 + 2] = b.peck;
      }
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.geometry.attributes.aBird.needsUpdate = true;
  }
}

import * as THREE from 'three';
import { BLOCK, blockRect, blockIndexAt, isPark, GRID, SIDEWALK_H } from './city.js';
import { mulberry32, pick, clamp, damp } from '../core/utils.js';
import { worldUniforms } from './materials.js';

const SHIRTS = ['#2a4d8f', '#8f2a2a', '#d9d9d9', '#1c1c1c', '#3d6b3a', '#c9a227', '#6b3f8f', '#d86b2a', '#4a7a8c', '#efe6d0', '#7a5a3a', '#2f2f3a'];
const PANTS = ['#1d2433', '#2b2b2b', '#3a3a44', '#5a4a3a', '#20304a', '#6b6b6b'];
const SKINS = ['#e0b18f', '#c08a64', '#8d5a3b', '#5c3a25', '#f0c9a8', '#a8724c'];

function partBox(w, h, d, x, y, z, part) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  const n = g.attributes.position.count;
  g.setAttribute('aPart', new THREE.Float32BufferAttribute(new Array(n).fill(part), 1));
  return g;
}

function buildPedGeometry() {
  const parts = [
    partBox(0.42, 0.56, 0.24, 0, 1.17, 0, 0), // torso
    (() => {
      const g = new THREE.SphereGeometry(0.115, 10, 8).toNonIndexed();
      g.scale(1, 1.15, 1.05);
      g.translate(0, 1.62, 0.01);
      g.setAttribute('aPart', new THREE.Float32BufferAttribute(new Array(g.attributes.position.count).fill(1), 1));
      return g;
    })(),
    partBox(0.16, 0.86, 0.17, 0.1, 0.45, 0, 2),
    partBox(0.16, 0.86, 0.17, -0.1, 0.45, 0, 3),
    partBox(0.1, 0.6, 0.11, 0.27, 1.14, 0, 4),
    partBox(0.1, 0.6, 0.11, -0.27, 1.14, 0, 5),
  ];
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

function pedMaterial() {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.8 });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = worldUniforms.uTime;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aPart;
        attribute vec3 aAnim; // phase, mode, amount
        attribute vec3 aSkin;
        attribute vec3 aPants;
        uniform float uTime;
        mat3 rotX(float a){ float c=cos(a), s=sin(a); return mat3(1.,0.,0., 0.,c,s, 0.,-s,c); }
        mat3 rotZ(float a){ float c=cos(a), s=sin(a); return mat3(c,s,0., -s,c,0., 0.,0.,1.); }`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          float ph = aAnim.x; float mode = aAnim.y; float amt = aAnim.z;
          float sw = sin(ph);
          vec3 hip = vec3(0.0, 0.88, 0.0);
          vec3 sh = vec3(0.0, 1.42, 0.0);
          mat3 R = mat3(1.0);
          if (aPart > 1.5 && aPart < 3.5) {
            float side = aPart < 2.5 ? 1.0 : -1.0;
            float a = sw * 0.55 * amt * side;
            if (mode > 2.5 && mode < 3.5) a = sw * 0.95 * side;
            R = rotX(a);
            transformed = R * (transformed - hip) + hip;
            objectNormal = R * objectNormal;
          } else if (aPart > 3.5) {
            float side = aPart < 4.5 ? 1.0 : -1.0;
            if (mode > 1.5 && mode < 2.5) {
              // cheering: arms up and waving
              R = rotZ(side * (2.7 + sin(uTime * 9.0 + ph) * 0.35));
            } else if (mode > 3.5) {
              // phone up to take a photo (right arm)
              R = side < 0.0 ? rotX(-1.9) : rotX(-0.3);
            } else {
              float a = -sw * 0.5 * amt * side;
              if (mode > 2.5) a = -sw * 1.1 * side;
              R = rotX(a) * rotZ(side * 0.06);
            }
            transformed = R * (transformed - sh) + sh;
            objectNormal = R * objectNormal;
          }
          if (mode > 2.5 && mode < 3.5) {
            // running lean
            mat3 L = rotX(0.25);
            transformed = L * (transformed - hip) + hip;
          }
          transformed.y += abs(cos(ph)) * 0.035 * amt;
        }`
      )
      .replace(
        '#include <color_vertex>',
        `#include <color_vertex>
        #if defined( USE_COLOR_ALPHA ) || defined( USE_COLOR ) || defined( USE_INSTANCING_COLOR )
        if (aPart > 0.5 && aPart < 1.5) vColor.xyz = aSkin;
        else if (aPart > 1.5 && aPart < 3.5) vColor.xyz = aPants;
        #endif`
      );
    // beginnormal_vertex must come before begin_vertex; objectNormal is declared there, so we modify it above.
  };
  mat.customProgramCacheKey = () => 'ped-v1';
  return mat;
}

export class Pedestrians {
  constructor(game, count = 280) {
    this.game = game;
    this.count = count;
    this.rng = mulberry32(5150);
    const geo = buildPedGeometry();
    this.anim = new Float32Array(count * 3);
    const skin = new Float32Array(count * 3), pants = new Float32Array(count * 3);
    const col = new THREE.Color();
    this.mesh = new THREE.InstancedMesh(geo, pedMaterial(), count);
    this.peds = [];
    for (let i = 0; i < count; i++) {
      col.set(pick(this.rng, SHIRTS));
      this.mesh.setColorAt(i, col);
      col.set(pick(this.rng, SKINS)).toArray(skin, i * 3);
      col.set(pick(this.rng, PANTS)).toArray(pants, i * 3);
      const p = {
        i, bi: 0, bj: 0, u: 0, dir: 1, speed: 1.2 + this.rng() * 0.6, phase: this.rng() * 6.28, mode: 0,
        modeT: 0, pos: new THREE.Vector3(), yaw: 0, flee: null, inset: 2 + this.rng() * 2.2, idleT: 0, scale: 0.92 + this.rng() * 0.16,
      };
      this.peds.push(p);
      this._respawn(p, true);
    }
    geo.setAttribute('aAnim', new THREE.InstancedBufferAttribute(this.anim, 3));
    geo.setAttribute('aSkin', new THREE.InstancedBufferAttribute(skin, 3));
    geo.setAttribute('aPants', new THREE.InstancedBufferAttribute(pants, 3));
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    game.scene.add(this.mesh);
    this._m = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._s = new THREE.Vector3();
  }

  _respawn(p, initial) {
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
        p.flee = { from: pos.clone(), t: 6 + Math.random() * 3 };
        p.mode = 3;
      } else if (kind === 'cheer' && !p.flee) {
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
        if (p.mode === 2 || p.mode === 4) {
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
      s.setScalar(p.scale);
      m.compose(p.pos, q, s);
      this.mesh.setMatrixAt(p.i, m);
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

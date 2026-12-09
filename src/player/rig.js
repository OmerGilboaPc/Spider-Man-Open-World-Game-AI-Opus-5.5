import * as THREE from 'three';
import { worldUniforms } from '../world/materials.js';

// Procedural articulated humanoid. Faces +Z. Limbs hang along -Y.
// Rotations: thigh/shoulder.x < 0 swings the limb forward. Left side is +X.

const JOINTS = ['hips', 'spine', 'chest', 'neck', 'head', 'shL', 'elL', 'shR', 'elR', 'thL', 'knL', 'thR', 'knR'];

let _suitTex = null;
function suitTextures() {
  if (_suitTex) return _suitTex;
  const N = 512;
  const c = document.createElement('canvas');
  c.width = c.height = N;
  const g = c.getContext('2d');
  const grd = g.createLinearGradient(0, 0, 0, N);
  grd.addColorStop(0, '#18213d');
  grd.addColorStop(1, '#10172c');
  g.fillStyle = grd;
  g.fillRect(0, 0, N, N);
  const e = document.createElement('canvas');
  e.width = e.height = N;
  const ge = e.getContext('2d');
  ge.fillStyle = '#000';
  ge.fillRect(0, 0, N, N);
  // hex lattice
  const r = 26;
  const hw = Math.sqrt(3) * r;
  const drawHex = (ctx, cx, cy) => {
    ctx.beginPath();
    for (let k = 0; k <= 6; k++) {
      const a = (Math.PI / 3) * k + Math.PI / 6;
      const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
      k ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.stroke();
  };
  g.strokeStyle = 'rgba(70,95,150,0.55)';
  g.lineWidth = 2.5;
  ge.strokeStyle = '#33f0dc';
  ge.lineWidth = 1.6;
  let row = 0;
  for (let y = -r; y < N + r; y += r * 1.5, row++) {
    for (let x = -hw; x < N + hw; x += hw) {
      const cx = x + (row % 2 ? hw / 2 : 0);
      drawHex(g, cx, y);
      // only some cells glow, in diagonal bands
      if ((Math.floor(cx / hw) + row) % 5 === 0) drawHex(ge, cx, y);
    }
  }
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(1.5, 1.5);
  const emap = new THREE.CanvasTexture(e);
  emap.colorSpace = THREE.SRGBColorSpace;
  emap.wrapS = emap.wrapT = THREE.RepeatWrapping;
  emap.repeat.set(1.5, 1.5);
  _suitTex = { map, emap };
  return _suitTex;
}

function nightBoost(mat, day, night) {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = worldUniforms.uNight;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNight;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\ntotalEmissiveRadiance *= mix(${day.toFixed(2)}, ${night.toFixed(2)}, uNight);`);
  };
  mat.customProgramCacheKey = () => `nb-${day}-${night}`;
  return mat;
}

export function heroMaterials() {
  const { map, emap } = suitTextures();
  return {
    suit: nightBoost(new THREE.MeshStandardMaterial({ map, emissive: 0xffffff, emissiveMap: emap, emissiveIntensity: 1, roughness: 0.45, metalness: 0.25 }), 0.6, 1.1),
    accent: new THREE.MeshStandardMaterial({ color: 0xd4621f, roughness: 0.35, metalness: 0.4 }),
    dark: new THREE.MeshStandardMaterial({ color: 0x0b0f1a, roughness: 0.4, metalness: 0.5 }),
    lens: nightBoost(new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xcffaff, emissiveIntensity: 1, roughness: 0.1 }), 0.6, 1.8),
    glow: nightBoost(new THREE.MeshStandardMaterial({ color: 0x0a1a1a, emissive: 0x38f5e2, emissiveIntensity: 1, roughness: 0.3 }), 1.6, 3.5),
  };
}

export function thugMaterials(rng) {
  const jackets = [0x3a3f47, 0x5a2a2a, 0x2a3a2a, 0x4a3a28, 0x222222, 0x39304a, 0x6a5a2a];
  const skins = [0xc89a7a, 0x8a5a3c, 0x5a3a28, 0xe0b090, 0xa87050];
  const pick = (a) => a[Math.floor(rng() * a.length)];
  return {
    suit: new THREE.MeshStandardMaterial({ color: pick(jackets), roughness: 0.85 }),
    accent: new THREE.MeshStandardMaterial({ color: 0x1b1d22, roughness: 0.9 }),
    dark: new THREE.MeshStandardMaterial({ color: 0x15161a, roughness: 0.8 }),
    skin: new THREE.MeshStandardMaterial({ color: pick(skins), roughness: 0.7 }),
    mask: new THREE.MeshStandardMaterial({ color: pick([0x111111, 0x7a1f1f, 0x1f2f5a, 0x333333]), roughness: 0.8 }),
  };
}

const capsule = (r, len, seg = 8) => new THREE.CapsuleGeometry(r, len, 4, seg);

export class Rig {
  constructor({ type = 'hero', rng = Math.random, scale = 1 } = {}) {
    this.type = type;
    this.root = new THREE.Group();
    this.body = new THREE.Group(); // allows flips / tilts independent of root
    this.root.add(this.body);
    this.j = {};
    for (const n of JOINTS) this.j[n] = new THREE.Group();
    const j = this.j;
    const M = type === 'hero' ? heroMaterials() : thugMaterials(rng);
    this.mats = M;
    const add = (parent, geo, mat, x = 0, y = 0, z = 0, sx = 1, sy = 1, sz = 1) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.scale.set(sx, sy, sz);
      m.castShadow = true;
      parent.add(m);
      return m;
    };
    const skin = type === 'hero' ? M.suit : M.skin;

    this.body.add(j.hips);
    j.hips.position.y = 0.95;
    j.hips.add(j.spine);
    j.spine.add(j.chest);
    j.chest.position.y = 0.22;
    j.chest.add(j.neck);
    j.neck.position.y = 0.3;
    j.neck.add(j.head);
    j.head.position.y = 0.08;

    // torso
    add(j.hips, capsule(0.13, 0.12), M.suit, 0, 0.02, 0, 1.25, 1, 0.85); // pelvis
    add(j.spine, capsule(0.12, 0.16), M.suit, 0, 0.14, 0, 1.15, 1, 0.8); // abdomen
    add(j.chest, capsule(0.16, 0.16), M.suit, 0, 0.1, 0, 1.3, 1, 0.82); // chest
    add(j.neck, capsule(0.05, 0.05), type === 'hero' ? M.suit : M.skin, 0, 0.0, 0);
    const head = add(j.head, new THREE.SphereGeometry(0.115, 20, 16), type === 'hero' ? M.suit : M.skin, 0, 0.1, 0.01, 0.95, 1.15, 1.02);
    if (type === 'hero') {
      // angular lenses
      const lensGeo = new THREE.SphereGeometry(0.045, 12, 8);
      for (const s of [-1, 1]) {
        const l = add(j.head, lensGeo, M.lens, s * 0.045, 0.125, 0.095, 1.05, 0.55, 0.35);
        l.rotation.z = s * 0.45;
        l.rotation.y = s * 0.35;
        l.castShadow = false;
        const rim = add(j.head, lensGeo, M.dark, s * 0.047, 0.124, 0.092, 1.25, 0.72, 0.3);
        rim.rotation.copy(l.rotation);
        rim.castShadow = false;
      }
      // head crest line
      add(j.head, new THREE.BoxGeometry(0.012, 0.12, 0.2), M.glow, 0, 0.2, 0.0).castShadow = false;
      // chest emblem: woven wings chevron
      const sh = new THREE.Shape();
      sh.moveTo(0, -0.07);
      sh.lineTo(0.15, 0.06);
      sh.lineTo(0.1, 0.07);
      sh.lineTo(0, -0.01);
      sh.lineTo(-0.1, 0.07);
      sh.lineTo(-0.15, 0.06);
      sh.lineTo(0, -0.07);
      const em = add(j.chest, new THREE.ShapeGeometry(sh), M.glow, 0, 0.14, 0.135);
      em.rotation.x = -0.12;
      em.castShadow = false;
      const sh2 = new THREE.Shape();
      sh2.moveTo(0, 0.02);
      sh2.lineTo(0.05, 0.09);
      sh2.lineTo(0, 0.12);
      sh2.lineTo(-0.05, 0.09);
      sh2.lineTo(0, 0.02);
      const em2 = add(j.chest, new THREE.ShapeGeometry(sh2), M.glow, 0, 0.14, 0.137);
      em2.rotation.x = -0.12;
      em2.castShadow = false;
      // orange side panels
      for (const s of [-1, 1]) add(j.spine, capsule(0.03, 0.22), M.accent, s * 0.135, 0.17, 0, 1, 1, 1.4);
      // belt
      add(j.hips, new THREE.TorusGeometry(0.15, 0.018, 6, 20), M.dark, 0, 0.1, 0, 1.08, 0.85, 1).rotation.x = Math.PI / 2;
    } else {
      // beanie / mask
      add(j.head, new THREE.SphereGeometry(0.122, 14, 10, 0, Math.PI * 2, 0, Math.PI / 2), M.mask, 0, 0.12, 0.0, 1, 1.0, 1.05);
    }

    // arms
    const armSide = (s, sh, el) => {
      j.chest.add(sh);
      sh.position.set(s * 0.215, 0.19, 0);
      add(sh, new THREE.SphereGeometry(0.07, 10, 8), M.suit, 0, 0, 0);
      add(sh, capsule(0.055, 0.2), M.suit, 0, -0.14, 0);
      sh.add(el);
      el.position.y = -0.29;
      add(el, capsule(0.048, 0.18), M.suit, 0, -0.12, 0);
      add(el, capsule(0.054, 0.08), M.accent, 0, -0.18, 0); // gauntlet
      add(el, new THREE.SphereGeometry(0.052, 10, 8), type === 'hero' ? M.dark : M.skin, 0, -0.3, 0.005, 0.9, 1.1, 0.75); // hand
      if (type === 'hero') add(el, new THREE.CylinderGeometry(0.018, 0.018, 0.03, 8), M.glow, 0, -0.235, 0.05).rotation.x = Math.PI / 2;
      const hand = new THREE.Object3D();
      hand.position.y = -0.31;
      el.add(hand);
      return hand;
    };
    this.handL = armSide(1, j.shL, j.elL);
    this.handR = armSide(-1, j.shR, j.elR);

    // legs
    const legSide = (s, th, kn) => {
      j.hips.add(th);
      th.position.set(s * 0.1, -0.02, 0);
      add(th, capsule(0.075, 0.28), M.suit, 0, -0.2, 0);
      th.add(kn);
      kn.position.y = -0.43;
      add(kn, capsule(0.06, 0.28), M.suit, 0, -0.2, 0);
      add(kn, capsule(0.065, 0.14), M.accent, 0, -0.33, 0.005); // boot cuff
      const foot = add(kn, new THREE.BoxGeometry(0.1, 0.07, 0.24), type === 'hero' ? M.accent : M.dark, 0, -0.45, 0.05);
      foot.geometry.translate(0, 0, 0);
    };
    legSide(1, j.thL, j.knL);
    legSide(-1, j.thR, j.knR);

    if (scale !== 1) this.root.scale.setScalar(scale);
    this.headMesh = head;

    this._target = {};
    this._q = new THREE.Quaternion();
    this._e = new THREE.Euler();
    this.aim = { L: null, R: null };
    this.hipsOffset = new THREE.Vector3();
    this._hipsTarget = new THREE.Vector3();
  }

  /** pose: {jointName: [x,y,z]}, hipsY offset optional. */
  setPose(pose) {
    this._target = pose;
  }

  /** Point an arm (side 'L'|'R') toward a world-space direction. weight 0..1 */
  setAim(side, worldDir, weight = 1) {
    this.aim[side] = worldDir ? { dir: worldDir.clone(), w: weight } : null;
  }

  update(dt, rate = 14) {
    const k = 1 - Math.exp(-rate * dt);
    const t = this._target;
    for (const n of JOINTS) {
      const e = t[n] || ZERO;
      this._e.set(e[0], e[1], e[2]);
      this._q.setFromEuler(this._e);
      this.j[n].quaternion.slerp(this._q, k);
    }
    this._hipsTarget.set(0, t.hipsY || 0, t.hipsZ || 0);
    this.hipsOffset.lerp(this._hipsTarget, k);
    this.j.hips.position.set(0, 0.95 + this.hipsOffset.y, this.hipsOffset.z);
    // aim overrides (after blending)
    for (const side of ['L', 'R']) {
      const a = this.aim[side];
      if (!a) continue;
      const sh = side === 'L' ? this.j.shL : this.j.shR;
      const el = side === 'L' ? this.j.elL : this.j.elR;
      sh.parent.updateWorldMatrix(true, false);
      const parentQ = new THREE.Quaternion();
      sh.parent.getWorldQuaternion(parentQ);
      const local = a.dir.clone().applyQuaternion(parentQ.invert()).normalize();
      const q = new THREE.Quaternion().setFromUnitVectors(DOWN, local);
      sh.quaternion.slerp(q, Math.min(1, a.w));
      el.quaternion.slerp(IDENTITY, Math.min(1, a.w));
    }
  }

  handWorld(side, out) {
    const h = side === 'L' ? this.handL : this.handR;
    return h.getWorldPosition(out);
  }
}

const ZERO = [0, 0, 0];
const DOWN = new THREE.Vector3(0, -1, 0);
const IDENTITY = new THREE.Quaternion();

// ------------------------------------------------------------------ poses
const S = Math.sin;
export const Poses = {
  idle(t) {
    const b = S(t * 2) * 0.03;
    return {
      spine: [b, 0, 0], chest: [b * 0.5, 0, 0], neck: [0, 0, 0], head: [-0.05, 0, 0],
      shL: [0.05, 0, 0.12], shR: [0.05, 0, -0.12], elL: [-0.25, 0, 0], elR: [-0.25, 0, 0],
      thL: [-0.06, 0, 0.04], thR: [0.04, 0, -0.06], knL: [0.1, 0, 0], knR: [0.08, 0, 0],
      hipsY: -0.02,
    };
  },
  heroIdle(t) {
    // confident stance
    const b = S(t * 1.8) * 0.025;
    return {
      spine: [0.02 + b, 0, 0], chest: [-0.05, 0.1, 0], head: [-0.05, -0.15, 0],
      shL: [0.1, 0, 0.25], shR: [0.0, 0, -0.18], elL: [-0.5, 0, 0], elR: [-0.35, 0, 0],
      thL: [-0.1, 0, 0.12], thR: [0.05, 0, -0.12], knL: [0.15, 0, 0], knR: [0.1, 0, 0],
      hipsY: -0.03,
    };
  },
  run(phase, amt = 1, sprint = 0) {
    const s = S(phase), c = Math.cos(phase);
    const A = 0.85 * amt + sprint * 0.25;
    const lean = 0.12 * amt + sprint * 0.35;
    return {
      spine: [lean, s * 0.08, 0], chest: [lean * 0.4, -s * 0.25 * amt, 0], head: [-lean * 0.8, s * 0.1, 0],
      shL: [s * A * (sprint ? 0.6 : 1) + sprint * 0.6, 0, 0.12 + sprint * 0.2], shR: [-s * A * (sprint ? 0.6 : 1) + sprint * 0.6, 0, -0.12 - sprint * 0.2],
      elL: [-0.9 - sprint * 0.4, 0, 0], elR: [-0.9 - sprint * 0.4, 0, 0],
      thL: [-s * A, 0, 0], thR: [s * A, 0, 0],
      knL: [Math.max(0, c) * 1.4 * amt + 0.2, 0, 0], knR: [Math.max(0, -c) * 1.4 * amt + 0.2, 0, 0],
      hipsY: -0.04 - Math.abs(c) * 0.05 * amt,
    };
  },
  jump() {
    return {
      spine: [0.2, 0, 0], chest: [0.1, 0, 0], head: [-0.2, 0, 0],
      shL: [-0.6, 0, 0.9], shR: [-0.6, 0, -0.9], elL: [-1.2, 0, 0], elR: [-1.2, 0, 0],
      thL: [-1.4, 0, 0.15], thR: [-1.0, 0, -0.15], knL: [2.2, 0, 0], knR: [1.8, 0, 0],
      hipsY: 0,
    };
  },
  fall(t) {
    const f = S(t * 9) * 0.15;
    return {
      spine: [-0.1, 0, 0], chest: [-0.1, 0, 0], head: [0.15, 0, 0],
      shL: [-0.4 + f, 0, 1.6], shR: [-0.4 - f, 0, -1.6], elL: [-0.4, 0, 0], elR: [-0.4, 0, 0],
      thL: [-0.5, 0, 0.25], thR: [0.2, 0, -0.25], knL: [0.9, 0, 0], knR: [0.5, 0, 0],
    };
  },
  dive(t) {
    const f = S(t * 14) * 0.04;
    return {
      spine: [0, 0, 0], chest: [0.1, 0, 0], head: [-0.9, 0, 0],
      shL: [2.6 + f, 0, 0.35], shR: [2.6 - f, 0, -0.35], elL: [0, 0, 0], elR: [0, 0, 0],
      thL: [0.1, 0, 0.05], thR: [0.15, 0, -0.05], knL: [0.2, 0, 0], knR: [0.3, 0, 0],
    };
  },
  swing(swingT, side) {
    // swingT: -1 (back of arc) .. 1 (front of arc). Legs tuck on downswing, extend on upswing.
    const tuck = Math.max(0, -swingT);
    const ext = Math.max(0, swingT);
    const free = side === 'R' ? 'L' : 'R';
    const p = {
      spine: [0.25 * tuck - 0.3 * ext, 0, 0], chest: [0.1, 0, 0], head: [-0.2 - 0.2 * tuck + 0.3 * ext, 0, 0],
      thL: [-1.1 * tuck - 0.6 * ext + 0.2, 0, 0.1], thR: [-1.4 * tuck - 0.2 * ext + 0.1, 0, -0.1],
      knL: [1.9 * tuck + 0.4, 0, 0], knR: [2.1 * tuck + 0.1 + 0.3 * ext, 0, 0],
      hipsY: 0,
    };
    p['sh' + free] = [-0.3 - 0.6 * ext, 0, free === 'L' ? 1.0 : -1.0];
    p['el' + free] = [-0.6, 0, 0];
    return p;
  },
  wallRun(phase) {
    const r = Poses.run(phase, 1, 0.6);
    r.spine[0] += 0.15;
    return r;
  },
  perch(t) {
    const b = S(t * 2) * 0.02;
    return {
      spine: [0.7 + b, 0, 0], chest: [0.3, 0, 0], head: [-0.9, 0, 0],
      shL: [-0.6, 0, 0.35], shR: [-1.2, 0, -0.1], elL: [-0.6, 0, 0], elR: [-0.2, 0, 0],
      thL: [-2.0, 0, 0.35], thR: [-1.4, 0, -0.3], knL: [2.5, 0, 0], knR: [2.4, 0, 0],
      hipsY: -0.48,
    };
  },
  crouchLand() {
    return {
      spine: [0.6, 0, 0], chest: [0.2, 0, 0], head: [-0.6, 0, 0],
      shL: [-0.3, 0, 0.6], shR: [-1.0, 0, -0.2], elL: [-0.4, 0, 0], elR: [-0.2, 0, 0],
      thL: [-1.6, 0, 0.3], thR: [-0.9, 0, -0.3], knL: [2.3, 0, 0], knR: [1.8, 0, 0],
      hipsY: -0.42,
    };
  },
  zip() {
    return {
      spine: [0.1, 0, 0], chest: [0, 0, 0], head: [-0.1, 0, 0],
      shL: [-2.7, 0, 0.15], shR: [-2.7, 0, -0.15], elL: [-0.1, 0, 0], elR: [-0.1, 0, 0],
      thL: [0.3, 0, 0.1], thR: [0.6, 0, -0.1], knL: [0.6, 0, 0], knR: [1.0, 0, 0],
    };
  },
  punch(n, t) {
    // n = combo index 0..3, t = 0..1 progress
    const hit = Math.min(1, t * 3);
    switch (n % 4) {
      case 0:
        return {
          spine: [0.15, -0.5 * hit, 0], chest: [0, -0.3 * hit, 0], head: [-0.1, 0.4 * hit, 0],
          shR: [-1.55 * hit, 0, -0.1], elR: [-0.2 * (1 - hit), 0, 0], shL: [-0.6, 0, 0.4], elL: [-1.8, 0, 0],
          thL: [-0.5, 0, 0.1], thR: [0.3, 0, -0.1], knL: [0.5, 0, 0], knR: [0.3, 0, 0], hipsY: -0.1,
        };
      case 1:
        return {
          spine: [0.15, 0.6 * hit, 0], chest: [0, 0.35 * hit, 0], head: [-0.1, -0.4 * hit, 0],
          shL: [-1.4 * hit, 0, 0.5], elL: [-0.6, 0, 0], shR: [-0.5, 0, -0.4], elR: [-1.8, 0, 0],
          thL: [0.2, 0, 0.1], thR: [-0.5, 0, -0.1], knL: [0.3, 0, 0], knR: [0.5, 0, 0], hipsY: -0.1,
        };
      case 2:
        return {
          spine: [-0.25, -0.2, 0], chest: [-0.1, 0, 0], head: [0.2, 0, 0],
          shL: [-0.3, 0, 1.0], shR: [-0.3, 0, -1.0], elL: [-0.5, 0, 0], elR: [-0.5, 0, 0],
          thR: [-1.9 * hit, 0, -0.1], knR: [0.2, 0, 0], thL: [0.25, 0, 0.1], knL: [0.3, 0, 0], hipsY: 0.02,
        };
      default:
        return {
          spine: [0.1, 0, 0.3], chest: [0, 0, 0], head: [-0.1, 0, 0],
          shL: [-0.4, 0, 1.5], shR: [-0.4, 0, -1.5], elL: [-0.2, 0, 0], elR: [-0.2, 0, 0],
          thL: [-1.6 * hit, 0, 0.6 * hit], knL: [0.1, 0, 0], thR: [0.3, 0, -0.2], knR: [0.4, 0, 0], hipsY: 0,
        };
    }
  },
  webShoot(side = 'R') {
    const p = Poses.heroIdle(0);
    p['sh' + side] = [-1.55, 0, side === 'R' ? -0.1 : 0.1];
    p['el' + side] = [0, 0, 0];
    p.chest = [0, side === 'R' ? -0.3 : 0.3, 0];
    return p;
  },
  flyKick() {
    return {
      spine: [-0.2, 0, 0], chest: [0, 0, 0], head: [0.2, 0, 0],
      shL: [0.6, 0, 0.8], shR: [0.6, 0, -0.8], elL: [-0.3, 0, 0], elR: [-0.3, 0, 0],
      thL: [-1.6, 0, 0], knL: [0.0, 0, 0], thR: [-0.6, 0, 0], knR: [1.8, 0, 0],
    };
  },
  hurt(t) {
    return {
      spine: [-0.35, 0, 0.1], chest: [-0.2, 0, 0], head: [0.4, 0, 0],
      shL: [-0.8, 0, 0.8], shR: [-0.8, 0, -0.8], elL: [-1.5, 0, 0], elR: [-1.5, 0, 0],
      thL: [-0.3, 0, 0], thR: [0.2, 0, 0], knL: [0.5, 0, 0], knR: [0.3, 0, 0], hipsY: -0.05 - t * 0,
    };
  },
  windup(t) {
    return {
      spine: [-0.1, 0.5, 0], chest: [0, 0.4, 0], head: [0, -0.5, 0],
      shR: [0.9, 0, -0.5], elR: [-1.6, 0, 0], shL: [-0.7, 0, 0.3], elL: [-1.2, 0, 0],
      thL: [-0.4, 0, 0.1], thR: [0.3, 0, -0.1], knL: [0.4, 0, 0], knR: [0.4, 0, 0], hipsY: -0.06 + S(t * 30) * 0.01,
    };
  },
  aimGun() {
    return {
      spine: [0, 0.2, 0], chest: [0, 0.2, 0], head: [0, -0.3, 0],
      shR: [-1.5, 0, 0.1], elR: [0, 0, 0], shL: [-1.4, 0, -0.4], elL: [-0.3, 0, 0],
      thL: [-0.2, 0, 0.1], thR: [0.2, 0, -0.1], knL: [0.2, 0, 0], knR: [0.2, 0, 0],
    };
  },
  knockedDown() {
    return {
      spine: [-0.1, 0, 0], chest: [0, 0, 0], head: [0.2, 0.3, 0],
      shL: [-0.3, 0, 1.4], shR: [-2.8, 0, -0.4], elL: [-0.5, 0, 0], elR: [-0.2, 0, 0],
      thL: [-0.2, 0, 0.2], thR: [-0.6, 0, -0.1], knL: [0.6, 0, 0], knR: [0.9, 0, 0],
    };
  },
  cheer(t) {
    const w = S(t * 10) * 0.4;
    return {
      spine: [-0.1, 0, 0], head: [0.2, 0, 0],
      shL: [-0.2, 0, 2.6 + w], shR: [-0.2, 0, -2.6 + w], elL: [-0.3, 0, 0], elR: [-0.3, 0, 0],
      hipsY: Math.abs(S(t * 8)) * 0.05,
    };
  },
  trick(n, t) {
    const v = n % 3;
    if (v === 0) return { ...Poses.fall(t), shL: [0, 0, 2.9], shR: [0, 0, -2.9], thL: [0, 0, 0.9], thR: [0, 0, -0.9], knL: [0, 0, 0], knR: [0, 0, 0] };
    if (v === 1) return { ...Poses.jump(), shL: [-2.8, 0, 0.2], shR: [0.6, 0, -0.4] };
    return { ...Poses.flyKick(), thR: [-1.6, 0, 0], knR: [0, 0, 0], thL: [0.8, 0, 0], knL: [1.2, 0, 0] };
  },
};

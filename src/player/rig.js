import * as THREE from 'three/webgpu';
import { worldUniforms } from '../world/materials.js';
import { materialEmissive, mix } from 'three/tsl';
import { buildBodyGeometry, buildHeadGeometry, buildLensGeometry, createBodyMaterial } from './bodyMesh.js';

// Procedural articulated humanoid. Faces +Z. Limbs hang along -Y.
// Rotations: thigh/shoulder.x < 0 swings the limb forward. Left side is +X.

const JOINTS = ['hips', 'spine', 'chest', 'neck', 'head', 'shL', 'elL', 'shR', 'elR', 'thL', 'knL', 'thR', 'knR'];

function nightBoost(mat, day, night) {
  mat.emissiveNode = materialEmissive.mul(mix(day, night, worldUniforms.uNight));
  return mat;
}

export function heroMaterials() {
  return {
    suit: createBodyMaterial('hero'),
    accent: new THREE.MeshStandardMaterial({ color: 0xd4621f, roughness: 0.32, metalness: 0.45 }),
    dark: new THREE.MeshStandardMaterial({ color: 0x0b0f1a, roughness: 0.35, metalness: 0.55 }),
    lens: nightBoost(new THREE.MeshStandardNodeMaterial({ color: 0xffffff, emissive: 0xcffaff, emissiveIntensity: 1, roughness: 0.08, metalness: 0.2 }), 0.7, 1.8),
    glow: nightBoost(new THREE.MeshStandardNodeMaterial({ color: 0x0a1a1a, emissive: 0x38f5e2, emissiveIntensity: 1, roughness: 0.3 }), 1.6, 3.5),
  };
}

export function thugMaterials(rng) {
  const jackets = [0x3a3f47, 0x5a2a2a, 0x2a3a2a, 0x4a3a28, 0x222222, 0x39304a, 0x6a5a2a, 0x2c3e55];
  const pants = [0x23262c, 0x2e3440, 0x3b3328, 0x1a1a1d, 0x41464f];
  const skins = [0xc89a7a, 0x8a5a3c, 0x5a3a28, 0xe0b090, 0xa87050];
  const pick = (a) => a[Math.floor(rng() * a.length)];
  const skin = pick(skins);
  return {
    suit: createBodyMaterial('thug', { jacket: pick(jackets), pants: pick(pants), skin }),
    accent: new THREE.MeshStandardMaterial({ color: 0x1b1d22, roughness: 0.9 }),
    dark: new THREE.MeshStandardMaterial({ color: 0x15161a, roughness: 0.8 }),
    skin: new THREE.MeshStandardMaterial({ color: skin, roughness: 0.65 }),
    mask: new THREE.MeshStandardMaterial({ color: pick([0x111111, 0x7a1f1f, 0x1f2f5a, 0x333333]), roughness: 0.85 }),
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
    for (const n of JOINTS) {
      this.j[n] = new THREE.Bone();
      this.j[n].name = n;
    }
    const j = this.j;
    const hero = type === 'hero';
    const M = hero ? heroMaterials() : thugMaterials(rng);
    this.mats = M;
    const add = (parent, geo, mat, x = 0, y = 0, z = 0, sx = 1, sy = 1, sz = 1) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.scale.set(sx, sy, sz);
      m.castShadow = true;
      parent.add(m);
      return m;
    };

    this.body.add(j.hips);
    j.hips.position.y = 0.95;
    j.hips.add(j.spine);
    j.spine.add(j.chest);
    j.chest.position.y = 0.22;
    j.chest.add(j.neck);
    j.neck.position.y = 0.3;
    j.neck.add(j.head);
    j.head.position.y = 0.08;
    for (const [s, sh, el] of [[1, j.shL, j.elL], [-1, j.shR, j.elR]]) {
      j.chest.add(sh);
      sh.position.set(s * (type === 'hero' ? 0.232 : 0.215), 0.19, 0);
      sh.add(el);
      el.position.y = -0.29;
    }
    for (const [s, th, kn] of [[1, j.thL, j.knL], [-1, j.thR, j.knR]]) {
      j.hips.add(th);
      th.position.set(s * 0.1, -0.02, 0);
      th.add(kn);
      kn.position.y = -0.43;
    }

    // continuous skinned body
    const bodyGeo = buildBodyGeometry(hero ? { bulk: 1, belly: 0, heroic: true } : { bulk: 1.06, belly: 0.012 + rng() * 0.02 });
    const skinned = new THREE.SkinnedMesh(bodyGeo, M.suit);
    skinned.castShadow = true;
    skinned.receiveShadow = true;
    skinned.frustumCulled = false;
    this.body.add(skinned);
    this.root.updateMatrixWorld(true);
    skinned.bind(new THREE.Skeleton(JOINTS.map((n) => j[n])));
    this.skinned = skinned;

    // head
    const head = add(j.head, buildHeadGeometry(), hero ? M.suit : M.skin, 0, 0, 0);
    if (hero) {
      for (const s of [1, -1]) {
        const rim = add(j.head, buildLensGeometry(s, 0.42), M.dark, 0, 0.122, 0.111);
        rim.rotation.set(-0.08, s * 0.32, 0);
        rim.castShadow = false;
        const l = add(j.head, buildLensGeometry(s, 0.2), M.lens, 0, 0.122, 0.115);
        l.rotation.copy(rim.rotation);
        l.castShadow = false;
      }
      // head crest fin
      const crest = add(j.head, new THREE.BoxGeometry(0.008, 0.012, 0.17), M.glow, 0, 0.236, 0.005);
      crest.rotation.x = -0.15;
      crest.castShadow = false;
    } else {
      // beanie / balaclava
      add(j.head, new THREE.SphereGeometry(0.118, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2), M.mask, 0, 0.13, 0.004, 0.94, 1.08, 1.06);
      add(j.head, new THREE.TorusGeometry(0.104, 0.014, 6, 20), M.mask, 0, 0.13, 0.004, 1, 1.05, 1).rotation.x = Math.PI / 2;
      add(j.head, capsule(0.012, 0.02, 6), M.skin, 0, 0.09, 0.105); // nose
    }

    // hands (gloved mitt + thumb) and boots
    const handSide = (s, el) => {
      const handMat = hero ? M.dark : M.skin;
      // palm block + four slightly curled fingers + thumb
      const palm = add(el, capsule(0.03, 0.035, 8), handMat, 0, -0.318, 0.004, 1.3, 1, 0.62);
      palm.rotation.z = s * 0.05;
      for (let f = 0; f < 4; f++) {
        const fx = (f - 1.5) * 0.017 * -s;
        const len = f === 0 || f === 3 ? 0.03 : 0.038;
        const prox = add(el, capsule(0.0085, len * 0.55, 6), handMat, fx, -0.372, 0.008);
        prox.rotation.x = 0.35;
        const dist = add(el, capsule(0.0078, len * 0.4, 6), handMat, fx, -0.402 + (f === 0 || f === 3 ? 0.006 : 0), 0.024);
        dist.rotation.x = 0.95;
        prox.castShadow = dist.castShadow = false;
      }
      const thumb = add(el, capsule(0.011, 0.03, 6), handMat, s * -0.034, -0.33, 0.02);
      thumb.rotation.set(0.5, 0, s * 0.55);
      if (hero) {
        const shooter = add(el, new THREE.CylinderGeometry(0.02, 0.022, 0.026, 12), M.accent, 0, -0.255, 0.035);
        shooter.rotation.x = Math.PI / 2;
        add(el, new THREE.CylinderGeometry(0.009, 0.009, 0.004, 10), M.glow, 0, -0.255, 0.05).rotation.x = Math.PI / 2;
      }
      const hand = new THREE.Object3D();
      hand.position.y = -0.36;
      el.add(hand);
      return hand;
    };
    this.handL = handSide(1, j.elL);
    this.handR = handSide(-1, j.elR);
    for (const kn of [j.knL, j.knR]) {
      const bootMat = hero ? M.accent : M.dark;
      const foot = add(kn, capsule(0.043, 0.13, 10), bootMat, 0, -0.455, 0.04, 1.1, 1, 0.8);
      foot.rotation.x = Math.PI / 2;
      const sole = add(kn, new THREE.BoxGeometry(0.09, 0.018, 0.23), M.dark, 0, -0.493, 0.04);
      sole.castShadow = false;
    }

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
    // confident stance: breathing, slow weight shift, scanning the city, an occasional wrist flex
    const br = S(t * 1.6) * 0.022;
    const sway = S(t * 0.45);
    const look = S(t * 0.23) * 0.35 + S(t * 0.71) * 0.08;
    const flex = Math.pow(Math.max(0, S(t * 0.9 + 1.3)), 6);
    return {
      spine: [0.02 + br, sway * 0.04, sway * 0.03], chest: [-0.05 - br * 0.6, 0.1 + sway * 0.05, 0], neck: [0, look * 0.4, 0],
      head: [-0.05 + S(t * 0.37) * 0.04, -0.15 + look * 0.6, 0],
      shL: [0.1, 0, 0.25 + br * 0.5], shR: [-flex * 0.25, 0, -0.18 - br * 0.5 - flex * 0.1], elL: [-0.5, 0, 0], elR: [-0.35 - flex * 0.6, 0, 0],
      thL: [-0.1 - sway * 0.04, 0, 0.12 + sway * 0.03], thR: [0.05 + sway * 0.04, 0, -0.12 + sway * 0.03],
      knL: [0.15 + Math.max(0, -sway) * 0.12, 0, 0], knR: [0.1 + Math.max(0, sway) * 0.12, 0, 0],
      hipsY: -0.03 - Math.abs(sway) * 0.012,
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
  glide(t) {
    // arms spread wide, legs trailing slightly apart: a web-wing glide
    const f = S(t * 3) * 0.05;
    return {
      spine: [-0.05, 0, 0], chest: [-0.1, 0, 0], head: [-0.7, 0, 0],
      shL: [0.1 + f, 0, 1.45], shR: [0.1 - f, 0, -1.45], elL: [-0.15, 0, 0], elR: [-0.15, 0, 0],
      thL: [0.05, 0, 0.32], thR: [0.05, 0, -0.32], knL: [0.25 + f, 0, 0], knR: [0.25 - f, 0, 0],
      hipsY: 0,
    };
  },
  slingshot(k) {
    // pulled back into a deep crouch, both hands gripping the webs ahead
    return {
      spine: [0.5 + 0.25 * k, 0, 0], chest: [0.2, 0, 0], head: [-0.6 - 0.2 * k, 0, 0],
      shL: [-1.3, 0, 0.25], shR: [-1.3, 0, -0.25], elL: [-0.5 - 0.6 * k, 0, 0], elR: [-0.5 - 0.6 * k, 0, 0],
      thL: [-1.5 - 0.4 * k, 0, 0.3], thR: [-0.7 - 0.3 * k, 0, -0.3], knL: [2.0 + 0.4 * k, 0, 0], knR: [1.5 + 0.5 * k, 0, 0],
      hipsY: -0.3 - 0.15 * k,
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

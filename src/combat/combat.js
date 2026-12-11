import * as THREE from 'three/webgpu';
import { Rig, Poses } from '../player/rig.js';
import { clamp, damp, dampAngle, mulberry32 } from '../core/utils.js';
import { glowTexture } from '../world/materials.js';

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
let enemySeed = 1;
// strung-up guard: arms dangling, legs together
// pinned to a wall: arms and legs splayed
const PINNED_POSE = {
  spine: [0, 0, 0], chest: [0, 0, 0], neck: [0.1, 0, 0], head: [0.25, 0.3, 0],
  shL: [0, 0, 2.2], shR: [0, 0, -2.2], elL: [0, 0, 0.3], elR: [0, 0, -0.3],
  thL: [0, 0, 0.35], thR: [0, 0, -0.35], knL: [0.15, 0, 0], knR: [0.15, 0, 0], hipsY: 0,
};
// the Static's crew wear glowing violet bands (and are easier to read at night)
let crewGlow = null;
const crewMat = () => (crewGlow ||= new THREE.MeshStandardMaterial({ color: 0x1a0828, emissive: 0xb070ff, emissiveIntensity: 3.2, roughness: 0.4 }));
let shieldMats = null;
const getShieldMats = () =>
  (shieldMats ||= {
    plate: new THREE.MeshStandardMaterial({ color: 0x5d6f86, metalness: 0.35, roughness: 0.22, emissive: 0x141024, emissiveIntensity: 1 }),
    rim: new THREE.MeshStandardMaterial({ color: 0x0c0f14, emissive: 0xa45cff, emissiveIntensity: 1.2, roughness: 0.4 }),
    pack: new THREE.MeshStandardMaterial({ color: 0x2a2f38, metalness: 0.85, roughness: 0.35 }),
  });
let webSplatTex = null;
function splatTexture() {
  if (webSplatTex) return webSplatTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.strokeStyle = 'rgba(240,252,255,0.95)';
  g.lineWidth = 2.2;
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 + Math.random() * 0.2;
    g.beginPath();
    g.moveTo(64, 64);
    g.lineTo(64 + Math.cos(a) * 60, 64 + Math.sin(a) * 60);
    g.stroke();
  }
  for (let r = 14; r < 64; r += 12) {
    g.beginPath();
    for (let i = 0; i <= 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const rr = r * (0.85 + Math.random() * 0.25);
      if (i === 0) g.moveTo(64 + Math.cos(a) * rr, 64 + Math.sin(a) * rr);
      else g.lineTo(64 + Math.cos(a) * rr, 64 + Math.sin(a) * rr);
    }
    g.stroke();
  }
  webSplatTex = new THREE.CanvasTexture(c);
  webSplatTex.colorSpace = THREE.SRGBColorSpace;
  return webSplatTex;
}

const HUNG_POSE = {
  spine: [0.05, 0, 0], chest: [0.05, 0, 0], neck: [0.1, 0, 0], head: [0.2, 0, 0],
  shL: [-0.2, 0, 2.8], shR: [-0.2, 0, -2.8], elL: [-0.2, 0, 0], elR: [-0.2, 0, 0],
  thL: [0, 0, 0.03], thR: [0, 0, -0.03], knL: [0.05, 0, 0], knR: [0.05, 0, 0], hipsY: 0,
};

class Enemy {
  constructor(game, pos, type, opts = {}) {
    this.game = game;
    this.type = type; // 'melee' | 'gun' | 'brute' | 'shield' | 'jet'
    const rng = mulberry32(enemySeed++ * 7919);
    this.scale = opts.scale ?? (type === 'brute' ? 1.25 : 1);
    this.boss = !!opts.boss;
    this.ranged = type === 'gun' || type === 'jet';
    this.name = opts.name || null;
    this.rig = new Rig({ type: 'thug', rng, scale: this.scale });
    this.rig.body.position.y = 0;
    game.scene.add(this.rig.root);
    this.pos = pos.clone();
    this.vel = new THREE.Vector3();
    this.yaw = rng() * Math.PI * 2;
    this.maxHp = opts.hp ?? (type === 'brute' ? 220 : type === 'gun' ? 60 : type === 'shield' ? 100 : type === 'jet' ? 70 : 80);
    this.hp = this.maxHp;
    this.state = 'idle';
    this.t = 0;
    this.cooldown = 1 + rng() * 2;
    this.alive = true; // false once knocked out
    this.webHits = 0;
    this.webbedT = 0;
    this.animT = rng() * 10;
    this.circleDir = rng() < 0.5 ? 1 : -1;
    this.hasToken = false;
    this.group = null;
    this.flash = 0;
    this.removeT = -1;
    // telegraph indicator
    this.tele = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0xff7a2a, transparent: true, depthTest: false, blending: THREE.AdditiveBlending }));
    this.tele.scale.setScalar(0.9);
    this.tele.visible = false;
    this.rig.root.add(this.tele);
    this.tele.position.y = 2.3;
    // web cocoon
    this.cocoon = new THREE.Mesh(new THREE.SphereGeometry(0.5, 10, 8), new THREE.MeshStandardMaterial({ color: 0xf4fbff, roughness: 0.6, emissive: 0x38f5e2, emissiveIntensity: 0.15 }));
    this.cocoon.scale.set(0.9, 1.6, 0.9);
    this.cocoon.position.y = 0.8;
    this.cocoon.visible = false;
    this.rig.root.add(this.cocoon);
    // crew markings: a glowing band round the mask and the left arm
    if (!this.boss) {
      const band = new THREE.Mesh(new THREE.TorusGeometry(0.108, 0.015, 6, 24), crewMat());
      band.position.set(0, 0.13, 0.004);
      band.rotation.x = Math.PI / 2;
      band.scale.set(1, 1.05, 1);
      this.rig.j.head.add(band);
      for (const sh of [this.rig.j.shL, this.rig.j.shR]) {
        const arm = new THREE.Mesh(new THREE.TorusGeometry(0.066, 0.02, 6, 16), crewMat());
        arm.position.y = -0.11;
        arm.rotation.x = Math.PI / 2;
        sh.add(arm);
      }
      // a glowing sash across the chest and back
      for (const z of [0.142, -0.112]) {
        const sash = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.46, 0.02), crewMat());
        sash.position.set(0, 0.06, z);
        sash.rotation.z = 0.62;
        this.rig.j.chest.add(sash);
      }
    }
    if (type === 'shield') {
      // riot shield held in front of the chest
      const M = getShieldMats();
      const sh = new THREE.Group();
      const plate = new THREE.Mesh(new THREE.BoxGeometry(0.62, 1.05, 0.04), M.plate);
      sh.add(plate);
      for (const [w, h, x, y] of [[0.66, 0.04, 0, 0.53], [0.66, 0.04, 0, -0.53], [0.04, 1.1, 0.33, 0], [0.04, 1.1, -0.33, 0]]) {
        const r = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.05), M.rim);
        r.position.set(x, y, 0);
        sh.add(r);
      }
      const slit = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.05, 0.05), M.rim);
      slit.position.set(0, 0.3, 0.005);
      sh.add(slit);
      sh.position.set(0.04, -0.12, 0.42);
      this.rig.j.chest.add(sh);
      this.shieldObj = sh;
      this.hasShield = true;
      const baton = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.6, 6), new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.5 }));
      baton.position.set(0, -0.3, 0.25);
      baton.rotation.x = Math.PI / 2.4;
      this.rig.j.elR.add(baton);
    }
    if (type === 'jet') {
      // jetpack with twin thrusters
      const M = getShieldMats();
      const pack = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.42, 0.16), M.pack);
      pack.position.set(0, 0.02, -0.21);
      this.rig.j.chest.add(pack);
      this.flames = [];
      for (const sx of [-0.1, 0.1]) {
        const noz = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.07, 0.14, 10), M.pack);
        noz.position.set(sx, -0.26, -0.22);
        this.rig.j.chest.add(noz);
        const fl = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0xff9a40, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
        fl.position.set(sx, -0.5, -0.22);
        fl.scale.set(0.35, 0.8, 1);
        this.rig.j.chest.add(fl);
        this.flames.push(fl);
      }
      const light = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.03, 0.01), crewMat());
      light.position.set(0, 0.12, -0.13);
      pack.add(light);
      this.jetOn = true;
      this.hoverH = 4.6 + rng() * 1.6;
      game.post?.protect?.(this.rig.root);
    }
    if (type === 'gun' || type === 'jet') {
      const gun = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.1, 0.32), new THREE.MeshStandardMaterial({ color: 0x111111, metalness: 0.6, roughness: 0.4 }));
      gun.position.set(0, -0.32, 0.12);
      this.rig.j.elR.add(gun);
    }
    if (this.boss) {
      // power-armoured enforcer: glowing core, shoulder coils and an aura
      const glowM = new THREE.MeshStandardMaterial({ color: 0x150a22, emissive: 0xb070ff, emissiveIntensity: 2.2, roughness: 0.3 });
      const armor = new THREE.MeshStandardMaterial({ color: 0x23262e, roughness: 0.35, metalness: 0.85 });
      const core = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.05, 16), glowM);
      core.rotation.x = Math.PI / 2;
      core.position.set(0, 0.15, 0.2);
      this.rig.j.chest.add(core);
      for (const [j, sx] of [[this.rig.j.shL, 1], [this.rig.j.shR, -1]]) {
        const pad = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.12, 0.26), armor);
        pad.position.set(0.03 * sx, 0.06, 0);
        j.add(pad);
        const coil = new THREE.Mesh(new THREE.TorusGeometry(0.08, 0.02, 6, 16), glowM);
        coil.position.set(0.03 * sx, 0.15, 0);
        coil.rotation.x = Math.PI / 2;
        j.add(coil);
      }
      for (const el of [this.rig.j.elL, this.rig.j.elR]) {
        const g = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.065, 0.2, 10), armor);
        g.position.y = -0.22;
        el.add(g);
      }
      this.aura = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0x9a5cff, transparent: true, opacity: 0.35, depthWrite: false, blending: THREE.AdditiveBlending }));
      this.aura.scale.setScalar(4.5);
      this.aura.position.y = 1.3;
      this.rig.root.add(this.aura);
      this.shieldMesh = new THREE.Mesh(new THREE.IcosahedronGeometry(1.7, 2), new THREE.MeshBasicMaterial({ color: 0xa070ff, wireframe: true, transparent: true, opacity: 0.45, blending: THREE.AdditiveBlending, depthWrite: false }));
      this.shieldMesh.position.y = 1.3;
      this.shieldMesh.visible = false;
      this.rig.root.add(this.shieldMesh);
      this.slamRing = new THREE.Mesh(new THREE.RingGeometry(0.92, 1, 48), new THREE.MeshBasicMaterial({ color: 0xff3a5a, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
      this.slamRing.rotation.x = -Math.PI / 2;
      this.slamRing.visible = false;
      game.scene.add(this.slamRing);
      this.slamCD = 5;
      this.shield = false;
      this.phase = 0;
    }
    if (type === 'brute' && !this.boss) {
      const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.0, 6), new THREE.MeshStandardMaterial({ color: 0x6a6a6a, metalness: 0.8, roughness: 0.3 }));
      pipe.position.set(0, -0.32, 0.4);
      pipe.rotation.x = Math.PI / 2;
      this.rig.j.elR.add(pipe);
    }
  }

  chestPos(out = new THREE.Vector3()) {
    return out.set(this.pos.x, this.pos.y + 1.25 * this.scale, this.pos.z);
  }

  dispose() {
    this.game.scene.remove(this.rig.root);
    if (this.laser) this.game.scene.remove(this.laser);
    if (this.splat) this.game.scene.remove(this.splat);
    if (this.slamRing) this.game.scene.remove(this.slamRing);
    this.rig.root.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
    });
  }
}

export class Combat {
  constructor(game) {
    this.game = game;
    this.enemies = [];
    this.projectiles = [];
    this.tokens = 0;
    const tracerGeo = new THREE.CylinderGeometry(0.03, 0.03, 1, 4, 1, true);
    tracerGeo.translate(0, 0.5, 0);
    tracerGeo.rotateX(Math.PI / 2);
    this.tracerGeo = tracerGeo;
    this.tracerMat = new THREE.MeshBasicMaterial({ color: 0xffd27a, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
    this.laserMat = new THREE.MeshBasicMaterial({ color: 0xff2a2a, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false });
    this.webMat = new THREE.MeshBasicMaterial({ color: 0xeefcff });
    this.webGeo = new THREE.SphereGeometry(0.12, 6, 5);
    this.bombGeo = new THREE.IcosahedronGeometry(0.22, 1);
    this.bombMat = new THREE.MeshStandardMaterial({ color: 0xeefcff, emissive: 0x38f5e2, emissiveIntensity: 1.4, roughness: 0.4 });
    // expanding web dome for blasts
    this.domeGeo = new THREE.IcosahedronGeometry(1, 2);
    this.blasts = [];
    this.debris = [];
    this.splatGeo = new THREE.PlaneGeometry(2.3, 2.3);
    this.splatMat = new THREE.MeshBasicMaterial({ map: splatTexture(), transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2 });
  }

  throwBomb(from, to) {
    const m = new THREE.Mesh(this.bombGeo, this.bombMat);
    m.position.copy(from);
    this.game.scene.add(m);
    const T = clamp(from.distanceTo(to) / 34, 0.25, 0.7);
    const g = 26;
    const vel = new THREE.Vector3().subVectors(to, from).divideScalar(T);
    vel.y += 0.5 * g * T;
    this.projectiles.push({ kind: 'bomb', mesh: m, pos: m.position, vel, g, life: T + 0.6 });
  }

  /** Web-bomb blast: everything in range is webbed (and knocked down with Shockweb). */
  bombBurst(pos) {
    const game = this.game;
    const st = game.player.stats;
    const R = st.bombRadius;
    let n = 0;
    for (const e of this.enemies) {
      if (!e.alive) continue;
      const d = e.pos.distanceTo(pos);
      if (d > R) continue;
      n++;
      const dir = _v.subVectors(e.pos, pos).setY(0);
      if (dir.lengthSq() < 0.01) dir.set(1, 0, 0);
      dir.normalize();
      if (e.state === 'windup') {
        e.tele.visible = false;
        if (e.laser) e.laser.visible = false;
      }
      this._releaseToken(e);
      if (st.bombKnock) {
        this.damageEnemy(e, 14, dir, 'launch');
        if (!e.alive) continue;
      } else {
        e.hp -= 8;
        e.state = 'approach';
      }
      e.webbedT = Math.max(e.webbedT, e.boss ? 1.2 : e.type === 'brute' ? 3 : 4.5);
      e.webHits = 0;
      if (e.jetOn) this.breakJet(e);
    }
    game.fx.burst(pos, 60, { speed: R * 1.6, up: 2, gravity: 4, color: [0.92, 1, 1], size: 0.45, life: 0.6, drag: 4 });
    game.fx.burst(pos, 20, { speed: 5, color: [0.3, 1, 0.9], size: 0.9, life: 0.4, drag: 4 });
    game.audio.hit(true);
    game.audio.whoosh?.(1.2);
    game.cam.shake(0.45);
    game.input.rumble(0.6, 0.6, 160);
    const dome = new THREE.Mesh(this.domeGeo, new THREE.MeshBasicMaterial({ color: 0xdffcff, wireframe: true, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false }));
    dome.position.copy(pos);
    game.scene.add(dome);
    this.blasts.push({ mesh: dome, t: 0, R });
    game.trophies?.note('maxBomb', n);
    if (n > 0) game.trophies?.note('g_bomb');
    if (n >= 2) game.onStyle?.(n >= 4 ? 'Web Bomb ×' + n : 'Web Bomb', 4 + n * 3);
    else if (n === 1) game.onStyle?.('Web Bomb', 4, true);
    return n;
  }

  /** Storm Breaker perfect-dodge shock: stuns everything close. */
  shockwave(pos, R) {
    const game = this.game;
    for (const e of this.enemies) {
      if (!e.alive || e.pos.distanceTo(pos) > R) continue;
      const dir = _v.subVectors(e.pos, pos).setY(0).normalize();
      this.damageEnemy(e, 12, dir, 'hit');
    }
    game.fx.burst(pos.clone().setY(pos.y + 1), 40, { speed: 10, color: [0.7, 0.5, 1], size: 0.4, life: 0.35, drag: 5 });
  }

  /** Electric web: shocks and stuns; knocks shields loose and grounds jetpacks. */
  stun(e, dur, dir) {
    if (!e.alive) return;
    if (e.hasShield) this.dropShield(e, dir, false);
    this.damageEnemy(e, 10, dir, 'shock');
    if (!e.alive || e.boss) return;
    this._releaseToken(e);
    if (e.type === 'jet' && e.jetOn) return this.breakJet(e);
    if (e.state === 'patrol' && e.guard) e.guard.aware = 1;
    e.state = 'stun';
    e.t = 0;
    e.stunDur = e.type === 'brute' ? dur * 0.6 : dur;
    e.vel.set(0, 0, 0);
  }

  /** Impact web: blasts an enemy back; slamming into a wall pins them there. */
  impact(e, dir) {
    if (e.hasShield) this.dropShield(e, dir, false);
    this.damageEnemy(e, 22, dir, 'impact');
    if (e.boss) return;
    if (e.type === 'jet' && e.jetOn) this.breakJet(e, true);
    if (e.type === 'brute' && e.alive) {
      e.webbedT = Math.max(e.webbedT, 3);
      e.vel.addScaledVector(dir, 4);
      return;
    }
    if (e.alive) e.state = 'air';
    e.t = 0;
    e.vel.set(dir.x * 17, 3.5, dir.z * 17);
    e.impactT = 1.2;
  }

  /** Trip-mine tether grabs an enemy (positions are driven by the gadget). */
  tetherStart(e) {
    this._releaseToken(e);
    if (e.state === 'patrol') {
      // silent in stealth: the guard is out before they can shout
      e.alive = false;
      e.stealthMine = true;
    }
    e.state = 'tethered';
    e.t = 0;
    e.vel.set(0, 0, 0);
  }
  tetherEnd(e, stealth) {
    const game = this.game;
    if (stealth || e.stealthMine) {
      e.state = 'down';
      e.webbedT = 1e6;
      if (e.guard) game.hideouts?._takenDown(e, 'Trip Mine');
      return;
    }
    if (e.type === 'jet' && e.jetOn) this.breakJet(e);
    const dir = _v.set(Math.random() - 0.5, 0, Math.random() - 0.5).normalize();
    this.damageEnemy(e, 12, dir, 'hit');
    if (!e.alive) return;
    e.state = 'approach';
    e.webbedT = Math.max(e.webbedT, e.type === 'brute' ? 3.5 : 6);
    e.webHits = 0;
  }

  /** Riot shield comes off: yanked towards the hero by a web, or knocked loose. */
  dropShield(e, dir, yank) {
    const game = this.game;
    if (!e.hasShield) return;
    e.hasShield = false;
    const obj = e.shieldObj;
    obj.updateWorldMatrix(true, false);
    const wp = new THREE.Vector3(), wq = new THREE.Quaternion(), ws = new THREE.Vector3();
    obj.matrixWorld.decompose(wp, wq, ws);
    obj.removeFromParent();
    obj.position.copy(wp);
    obj.quaternion.copy(wq);
    game.scene.add(obj);
    const vel = yank
      ? _v2.subVectors(game.player.pos, wp).setY(0).normalize().multiplyScalar(11).setY(5).clone()
      : new THREE.Vector3(dir.x * 5, 5, dir.z * 5);
    this.debris.push({ obj, vel, spin: new THREE.Vector3(Math.random() * 6 - 3, Math.random() * 8 - 4, Math.random() * 6 - 3), life: 3 });
    game.audio.clang?.();
    game.fx.burst(wp, 14, { speed: 6, color: [0.75, 0.55, 1], size: 0.35, life: 0.3 });
    game.trophies?.note('shields');
    game.onStyle?.(yank ? 'Shield Yank' : 'Shield Break', 6);
    if (e.alive && e.state !== 'patrol') {
      e.state = 'stagger';
      e.t = 0;
      e.vel.set(dir.x * 3, 0, dir.z * 3);
    }
  }

  /** Jetpack sputters out: the trooper drops out of the sky. */
  breakJet(e, launched = false) {
    const game = this.game;
    if (!e.jetOn) return;
    e.jetOn = false;
    for (const f of e.flames) f.visible = false;
    if (e.state !== 'down') e.state = 'air';
    e.t = 0;
    if (!launched) e.vel.set(e.vel.x * 0.3, Math.min(e.vel.y, 1), e.vel.z * 0.3);
    game.fx.burst(e.chestPos(_v2), 24, { speed: 4, up: 1, gravity: -1, color: [0.35, 0.33, 0.32], size: 0.9, life: 1.0, drag: 2 });
    game.fx.burst(e.chestPos(_v2), 14, { speed: 6, color: [1, 0.6, 0.25], size: 0.35, life: 0.3 });
    game.audio.hit(true);
    game.trophies?.note('jets');
    game.onStyle?.('Grounded', 6);
  }

  /** Stuck to a wall in a web splat (knocked out). */
  pin(e, nx, nz) {
    const game = this.game;
    const wasAlive = e.alive;
    e.state = 'pinned';
    e.t = 0;
    e.vel.set(0, 0, 0);
    e.yaw = Math.atan2(nx, nz);
    e.impactT = 0;
    e.webbedT = 0;
    e.cocoon.visible = false;
    if (e.jetOn) this.breakJet(e, true);
    const gy = game.city.groundHeight(e.pos.x, e.pos.z, e.pos.y + 0.5);
    e.pos.y = clamp(e.pos.y, gy + 0.35, gy + 4.5);
    e.pos.x += nx * 0.05;
    e.pos.z += nz * 0.05;
    const splat = new THREE.Mesh(this.splatGeo, this.splatMat);
    splat.position.set(e.pos.x - nx * 0.3, e.pos.y + 1.1 * e.scale, e.pos.z - nz * 0.3);
    splat.lookAt(splat.position.x + nx, splat.position.y, splat.position.z + nz);
    splat.rotation.z = Math.random() * Math.PI;
    game.scene.add(splat);
    e.splat = splat;
    game.post?.protect?.(splat);
    game.fx.burst(splat.position, 30, { speed: 7, color: [0.92, 1, 1], size: 0.45, life: 0.5, drag: 4 });
    game.audio.impact?.();
    game.cam.shake(0.35);
    game.trophies?.note('pins');
    game.onStyle?.('Wall Pin', 8);
    if (wasAlive) {
      e.alive = false;
      e.hp = 0;
      e.tele.visible = false;
      this._releaseToken(e);
      game.onEnemyDown?.(e, 'pin');
    }
  }

  spawn(pos, type, group, opts) {
    const e = new Enemy(this.game, pos, type, opts);
    e.group = group;
    e.pos.y = this.game.city.groundHeight(pos.x, pos.z, pos.y + 1);
    this.enemies.push(e);
    return e;
  }

  get active() {
    return this.enemies.filter((e) => e.alive);
  }

  nearestEnemy(pos, r) {
    let best = null, bd = r * r;
    for (const e of this.enemies) {
      if (!e.alive) continue;
      const d = e.pos.distanceToSquared(pos);
      if (d < bd) {
        bd = d;
        best = e;
      }
    }
    return best;
  }

  findTarget(pos, dir, range) {
    let best = null, bestScore = 1e9;
    const dl = Math.hypot(dir.x, dir.z) || 1;
    for (const e of this.enemies) {
      if (!e.alive) continue;
      _v.subVectors(e.pos, pos);
      const vy = Math.abs(_v.y);
      _v.y = 0;
      const d = _v.length();
      if (d > range || vy > 12) continue;
      const dot = d > 0.1 ? (_v.x * dir.x + _v.z * dir.z) / (d * dl) : 1;
      const score = d * (1.6 - dot) + (e.state === 'down' ? 50 : 0) + (e.webbedT > 0 ? 3 : 0);
      if (score < bestScore) {
        bestScore = score;
        best = e;
      }
    }
    return best;
  }

  isThreatened(pos, window) {
    for (const e of this.enemies) {
      if (!e.alive || e.state !== 'windup') continue;
      const remain = e.windupDur - e.t;
      if (remain < window && e.pos.distanceTo(pos) < (e.ranged ? 40 : 4)) return true;
    }
    for (const e of this.enemies) if (e.alive && e.state === 'slam' && 1.1 - e.t < window + 0.15 && e.pos.distanceTo(pos) < 9.5) return true;
    for (const p of this.projectiles) if (p.kind === 'bullet' && p.pos.distanceTo(pos) < 12) return true;
    return false;
  }

  vehicleTarget(pos, r) {
    return this.game.activities?.chaseTargetNear(pos, r);
  }
  webVehicle(player) {
    this.game.activities?.webChaseCar(player);
  }

  damageEnemy(e, dmg, dir, kind = 'hit') {
    const game = this.game;
    if (!e.alive) return;
    if (e.shield) {
      game.fx.burst(e.chestPos(_v2), 10, { speed: 6, color: [0.7, 0.5, 1], size: 0.4, life: 0.3 });
      game.audio.hit(false);
      if (!this._shieldMsgT || performance.now() - this._shieldMsgT > 2500) {
        this._shieldMsgT = performance.now();
        game.hud.toast('Shielded! Take out the crew powering it');
      }
      return;
    }
    // riot shields stop blows from the front (unless the hero comes from above)
    if (e.hasShield && e.webbedT <= 0 && e.state !== 'stun' && (kind === 'hit' || kind === 'launch')) {
      const fx = Math.sin(e.yaw), fz = Math.cos(e.yaw);
      const above = game.player.pos.y - e.pos.y > 1.3;
      if (!above && fx * dir.x + fz * dir.z < -0.15) {
        this.block(e, dir);
        return;
      }
    }
    if (e.webbedT > 0) dmg *= e.boss ? 1.25 : 1.6;
    dmg *= game.difficulty?.dealt ?? 1;
    if (e.boss && kind === 'finisher') dmg = 160;
    game.hud.damageNumber?.(e, dmg, kind);
    e.hp -= dmg;
    e.flash = 0.12;
    const heavy = kind !== 'hit';
    game.audio.hit(heavy);
    game.hitstop(heavy ? 0.08 : 0.045);
    game.cam.shake(heavy ? 0.5 : 0.25);
    game.input.rumble(heavy ? 0.7 : 0.35, 0.5, heavy ? 140 : 70);
    const cp = e.chestPos(_v2);
    game.fx.burst(cp, heavy ? 22 : 12, { speed: heavy ? 9 : 6, color: [1, 0.85, 0.55], size: 0.35, life: 0.35, drag: 5 });
    game.fx.burst(cp, 6, { speed: 3, color: [0.25, 1, 0.9], size: 0.6, life: 0.3, drag: 5 });
    game.onCombatHit?.(e, kind);
    if (e.hp <= 0) {
      e.alive = false;
      e.state = 'down';
      e.t = 0;
      e.vel.set(dir.x * (heavy ? 12 : 6), heavy ? 7 : 4, dir.z * (heavy ? 12 : 6));
      e.tele.visible = false;
      this._releaseToken(e);
      game.onEnemyDown?.(e, kind);
      if (e.slamRing) e.slamRing.visible = false;
      if (kind === 'finisher') game.fx.burst(cp, 50, { speed: 12, color: [0.3, 1, 0.95], size: 0.5, life: 0.6 });
      return;
    }
    if (e.state === 'windup' && (kind !== 'hit' || e.type !== 'brute')) {
      this._releaseToken(e);
    }
    if (e.boss) {
      // bosses only flinch from heavy blows, and never get launched
      game.onBossHit?.(e);
      if (kind !== 'hit' && e.state !== 'slam') {
        e.state = 'stagger';
        e.t = 0.2;
        e.vel.set(dir.x * 2, 0, dir.z * 2);
      }
      return;
    }
    if (e.jetOn && (kind === 'launch' || kind === 'finisher' || e.hp < e.maxHp * 0.45)) this.breakJet(e, true);
    if (e.type === 'brute' && kind === 'hit' && e.webbedT <= 0) {
      e.vel.addScaledVector(dir, 1.5);
      return;
    }
    if (e.webbedT > 0) return;
    if (kind === 'launch' || kind === 'finisher') {
      e.state = 'air';
      e.vel.set(dir.x * 9, 8, dir.z * 9);
    } else {
      e.state = 'stagger';
      e.vel.set(dir.x * 3.5, 0, dir.z * 3.5);
    }
    e.t = 0;
  }

  /** A blow (or web) glances off a riot shield. */
  block(e, dir) {
    const game = this.game;
    const sp = e.chestPos(_v2).addScaledVector(_v3.set(Math.sin(e.yaw), 0, Math.cos(e.yaw)), 0.5);
    game.fx.burst(sp, 18, { speed: 7, color: [1, 0.85, 0.5], size: 0.3, life: 0.25, drag: 4 });
    game.fx.burst(sp, 8, { speed: 3, color: [0.7, 0.5, 1], size: 0.5, life: 0.3 });
    game.audio.clang?.();
    game.hitstop(0.05);
    game.cam.shake(0.3);
    game.hud.damageNumber?.(e, 'BLOCKED', 'block');
    const p = game.player;
    if (p.state === 'ground') {
      p.vel.x -= dir.x * 7;
      p.vel.z -= dir.z * 7;
    }
    e.yaw = Math.atan2(-dir.x, -dir.z);
    if (!this._blockMsgT || performance.now() - this._blockMsgT > 9000) {
      this._blockMsgT = performance.now();
      game.hud.toast(`Riot shield! ${game.input.glyph('strike')} Web Strike yanks it away, or hit from behind or above`);
    }
  }

  shootWeb(player, e) {
    const from = player.rig.handWorld('R', new THREE.Vector3());
    const m = new THREE.Mesh(this.webGeo, this.webMat);
    m.position.copy(from);
    this.game.scene.add(m);
    this.projectiles.push({ kind: 'web', mesh: m, pos: m.position, target: e, speed: 70, life: 1 });
  }

  _bullet(e, player) {
    const from = e.rig.handWorld('R', new THREE.Vector3());
    const to = player.pos.clone();
    to.y += 1.2;
    const dir = to.clone().sub(from).normalize();
    // slight inaccuracy
    dir.x += (Math.random() - 0.5) * 0.04;
    dir.y += (Math.random() - 0.5) * 0.04;
    dir.normalize();
    const m = new THREE.Mesh(this.tracerGeo, this.tracerMat);
    m.scale.set(1, 1, 2.5);
    m.position.copy(from);
    m.lookAt(from.clone().add(dir));
    this.game.scene.add(m);
    this.projectiles.push({ kind: 'bullet', mesh: m, pos: m.position, dir, speed: 70, life: 0.8, owner: e });
    this.game.audio.gunshot();
    this.game.fx.burst(from, 6, { speed: 3, color: [1, 0.8, 0.4], size: 0.4, life: 0.12 });
  }

  _releaseToken(e) {
    if (e.hasToken) {
      e.hasToken = false;
      this.tokens = Math.max(0, this.tokens - 1);
    }
  }

  clearGroup(group) {
    for (const e of this.enemies) if (e.group === group && e.removeT < 0) e.removeT = 6;
  }

  update(dt) {
    const game = this.game;
    const player = game.player;
    const city = game.city;
    let activeNear = 0;
    const focus = new THREE.Vector3();
    let senseLevel = 0;
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      e.t += dt;
      e.animT += dt;
      if (e.removeT >= 0) {
        e.removeT -= dt;
        if (e.removeT <= 0) {
          e.dispose();
          this.enemies.splice(i, 1);
          continue;
        }
      }
      const toP = _v.subVectors(player.pos, e.pos);
      const dy = toP.y;
      toP.y = 0;
      const dist = toP.length();
      if (e.alive && e.state !== 'patrol' && dist < 30 && Math.abs(dy) < 15) {
        activeNear++;
        focus.add(e.pos);
      }
      let pose;
      let rate = 12;
      if (e.webbedT > 0) {
        e.webbedT -= dt;
        e.cocoon.visible = e.state !== 'pinned';
        if (e.webbedT <= 0) {
          e.cocoon.visible = false;
          e.webHits = 0;
        }
      }
      const groundY = city.groundHeight(e.pos.x, e.pos.z, e.pos.y + 0.5);
      if (e.state !== 'windup') {
        e.tele.visible = false;
        if (e.laser) e.laser.visible = false;
        if (e.hasToken && e.state !== 'attack') this._releaseToken(e);
      }
      switch (e.state) {
        case 'patrol': {
          // stealth guard in a crew hideout (AI lives in Hideouts)
          pose = game.hideouts.updateGuard(e, dt);
          if (e.state === 'patrol' && e.webbedT > 0) e.vel.set(0, 0, 0);
          break;
        }
        case 'takedown': {
          pose = Poses.hurt(e.t);
          rate = 20;
          break;
        }
        case 'hung': {
          pose = HUNG_POSE;
          e.vel.set(0, 0, 0);
          break;
        }
        case 'pinned': {
          pose = PINNED_POSE;
          e.vel.set(0, 0, 0);
          break;
        }
        case 'tethered': {
          pose = Poses.hurt(e.t);
          rate = 20;
          e.vel.set(0, 0, 0);
          break;
        }
        case 'stun': {
          // electrified: twitching on the spot
          const j = Math.sin(e.t * 47) * 0.25;
          pose = { ...Poses.hurt(0), head: [0.4, j, 0], shL: [-0.6, 0, 1.2 + j], shR: [-0.6, 0, -1.2 - j] };
          rate = 30;
          e.vel.multiplyScalar(Math.exp(-8 * dt));
          if (Math.random() < dt * 14) game.fx.burst(e.chestPos(_v2).add(_v3.set(Math.random() - 0.5, Math.random() - 0.4, Math.random() - 0.5)), 3, { speed: 4, color: [0.6, 0.9, 1], size: 0.25, life: 0.12 });
          if (e.t > e.stunDur) e.state = 'approach';
          break;
        }
        case 'idle': {
          pose = Poses.idle(e.animT);
          if (dist < 45 && Math.abs(dy) < 15) e.state = 'approach';
          break;
        }
        case 'approach':
        case 'circle': {
          if (e.webbedT > 0) {
            pose = Poses.idle(0);
            e.vel.set(0, 0, 0);
            break;
          }
          const want = e.ranged ? 13 : e.type === 'brute' ? 2.6 : 2.2;
          const dirX = dist > 0.01 ? toP.x / dist : 0, dirZ = dist > 0.01 ? toP.z / dist : 0;
          let sp = 0;
          let mvx = 0, mvz = 0;
          if (dist > want + 1.5) {
            sp = e.boss ? 5.2 : e.type === 'brute' ? 4.2 : 5.5;
            mvx = dirX;
            mvz = dirZ;
          } else if (dist < want - 2 && e.ranged) {
            sp = 4;
            mvx = -dirX;
            mvz = -dirZ;
          } else {
            // circle strafe while waiting for an attack token
            sp = 1.8;
            mvx = -dirZ * e.circleDir;
            mvz = dirX * e.circleDir;
          }
          // separation from other enemies
          for (const o of this.enemies) {
            if (o === e || !o.alive) continue;
            const dx = e.pos.x - o.pos.x, dz = e.pos.z - o.pos.z;
            const d2 = dx * dx + dz * dz;
            if (d2 < 2.5 && d2 > 0.0001) {
              mvx += (dx / Math.sqrt(d2)) * 0.8;
              mvz += (dz / Math.sqrt(d2)) * 0.8;
            }
          }
          e.vel.x = damp(e.vel.x, mvx * sp, 8, dt);
          e.vel.z = damp(e.vel.z, mvz * sp, 8, dt);
          e.yaw = dampAngle(e.yaw, Math.atan2(toP.x, toP.z), 8, dt);
          const hsp = Math.hypot(e.vel.x, e.vel.z);
          pose = hsp > 0.5 ? Poses.run(e.animT * (4 + hsp), Math.min(1, hsp / 5)) : e.ranged ? Poses.aimGun() : Poses.idle(e.animT);
          e.cooldown -= dt;
          if (e.boss) {
            e.slamCD -= dt;
            if (e.slamCD <= 0 && dist < 14 && Math.abs(dy) < 4 && player.respawnT <= 0) {
              e.state = 'slam';
              e.t = 0;
              e.vel.set(0, 0, 0);
              e.slamCD = 6 + Math.random() * 3 - e.phase;
              game.audio.sense();
              break;
            }
          }
          const inRange = e.ranged ? dist < 30 && player.state !== 'swing' || dist < 20 : dist < want + 1.2;
          if (e.cooldown <= 0 && inRange && Math.abs(dy) < (e.type === 'jet' ? 11 : 6) && player.respawnT <= 0) {
            const maxTokens = e.ranged ? 3 : 2;
            if (this.tokens < maxTokens) {
              this.tokens++;
              e.hasToken = true;
              e.state = 'windup';
              e.t = 0;
              e.windupDur = e.ranged ? 1.0 : e.type === 'brute' ? 0.85 : 0.6;
              e.vel.set(0, 0, 0);
              game.audio.sense();
            } else e.cooldown = 0.5 + Math.random();
          }
          break;
        }
        case 'windup': {
          e.yaw = dampAngle(e.yaw, Math.atan2(toP.x, toP.z), 10, dt);
          pose = e.ranged ? Poses.aimGun() : Poses.windup(e.t);
          const remain = e.windupDur - e.t;
          e.tele.visible = true;
          const pulse = 0.7 + 0.5 * Math.sin(e.t * 30);
          e.tele.scale.setScalar(0.6 + pulse * 0.5);
          e.tele.material.color.setHex(remain < 0.42 ? 0xff3322 : 0xffaa33);
          senseLevel = Math.max(senseLevel, remain < 0.42 ? 1 : 0.5);
          if (e.ranged) {
            if (!e.laser) {
              e.laser = new THREE.Mesh(this.tracerGeo, this.laserMat);
              game.scene.add(e.laser);
            }
            const from = e.rig.handWorld('R', _v2);
            e.laser.position.copy(from);
            const tgt = player.pos.clone();
            tgt.y += 1.2;
            e.laser.lookAt(tgt);
            e.laser.scale.set(0.5, 0.5, from.distanceTo(tgt));
            e.laser.visible = true;
          }
          if (e.t >= e.windupDur) {
            e.tele.visible = false;
            if (e.laser) e.laser.visible = false;
            if (e.ranged) {
              this._bullet(e, player);
              e.state = 'approach';
            } else {
              e.state = 'attack';
              e.vel.set((toP.x / Math.max(dist, 0.1)) * 6, 0, (toP.z / Math.max(dist, 0.1)) * 6);
              game.audio.swish();
            }
            e.t = 0;
            e.cooldown = 1.6 + Math.random() * 2;
            this._releaseToken(e);
          }
          break;
        }
        case 'slam': {
          // telegraphed ground slam: ring grows, jump or dodge out before it lands
          const W = 1.1;
          const k = Math.min(1, e.t / W);
          pose = e.t < W ? Poses.windup(e.t * 0.6) : Poses.punch(3, (e.t - W) / 0.3);
          rate = 18;
          e.slamRing.visible = e.t < W + 0.25;
          e.slamRing.position.set(e.pos.x, e.pos.y + 0.12, e.pos.z);
          e.slamRing.scale.setScalar(1 + 8 * (e.t < W ? k : 1 + (e.t - W) * 2));
          e.slamRing.material.color.setHex(e.t < W - 0.42 ? 0xff9a3a : 0xff2a4a);
          e.slamRing.material.opacity = e.t < W ? 0.4 + 0.5 * k : Math.max(0, 0.9 - (e.t - W) * 4);
          senseLevel = Math.max(senseLevel, e.t > W - 0.45 ? 1 : 0.5);
          if (!e.didSlam && e.t >= W) {
            e.didSlam = true;
            game.audio.bossSlam();
            game.cam.shake(1);
            game.input.rumble(1, 0.8, 300);
            game.fx.burst(_v2.copy(e.pos).setY(e.pos.y + 0.3), 70, { speed: 16, up: 2, gravity: 8, color: [0.7, 0.45, 1], size: 0.6, life: 0.6, drag: 3 });
            game.fx.burst(_v2.copy(e.pos).setY(e.pos.y + 0.3), 40, { speed: 10, up: 1, gravity: 4, color: [0.45, 0.42, 0.4], size: 1.2, life: 0.9, drag: 3 });
            const airborne = player.pos.y - e.pos.y > 1.6;
            if (dist < 9 && !airborne) player.takeHit(28, _v2.set(toP.x, 0, toP.z).normalize());
          }
          if (e.t > W + 0.5) {
            e.state = 'approach';
            e.didSlam = false;
            e.t = 0;
          }
          break;
        }
        case 'attack': {
          pose = Poses.punch(e.type === 'brute' ? 3 : 0, e.t / 0.3);
          rate = 24;
          e.vel.multiplyScalar(Math.exp(-8 * dt));
          if (!e.didHit && e.t > 0.1) {
            e.didHit = true;
            if (dist < (e.type === 'brute' ? 3.2 : 2.6) && Math.abs(dy) < 2) {
              const dir = _v2.set(toP.x, 0, toP.z).normalize();
              player.takeHit(e.boss ? 26 : e.type === 'brute' ? 22 : 11, dir);
            }
          }
          if (e.t > 0.4) {
            e.state = 'approach';
            e.didHit = false;
          }
          break;
        }
        case 'stagger': {
          pose = Poses.hurt(e.t);
          rate = 22;
          e.vel.multiplyScalar(Math.exp(-6 * dt));
          if (e.t > 0.45) e.state = 'approach';
          break;
        }
        case 'air': {
          pose = Poses.fall(e.animT);
          e.vel.y -= 24 * dt;
          if (e.pos.y <= groundY + 0.01 && e.vel.y < 0 && e.t > 0.1) {
            e.state = e.alive ? 'approach' : 'down';
            e.vel.set(0, 0, 0);
            if (e.impactT > 0 && e.alive) {
              e.webbedT = Math.max(e.webbedT, 5);
              e.impactT = 0;
            }
            game.audio.land(0.6);
          }
          break;
        }
        case 'down': {
          pose = Poses.knockedDown();
          if (e.pos.y > groundY + 0.05) e.vel.y -= 24 * dt;
          else {
            e.vel.x *= Math.exp(-6 * dt);
            e.vel.z *= Math.exp(-6 * dt);
            e.vel.y = 0;
          }
          break;
        }
      }
      // integrate
      e.pos.addScaledVector(e.vel, dt);
      // push out of buildings (remembering which wall we hit)
      let wallX = 0, wallZ = 0;
      const pinnable = e.state === 'pinned' || e.state === 'hung' || e.state === 'tethered' ? false : true;
      if (e.impactT > 0) e.impactT -= dt;
      if (pinnable) city.forBoxesNear(e.pos.x, e.pos.z, 1, (b) => {
        if (b.kind === 'walk') return;
        const r = 0.35;
        if (e.pos.x + r <= b.minX || e.pos.x - r >= b.maxX || e.pos.z + r <= b.minZ || e.pos.z - r >= b.maxZ) return;
        if (e.pos.y >= b.maxY - 0.6 || e.pos.y + 1.8 <= b.minY) return;
        const px1 = e.pos.x + r - b.minX, px2 = b.maxX - (e.pos.x - r);
        const pz1 = e.pos.z + r - b.minZ, pz2 = b.maxZ - (e.pos.z - r);
        const m = Math.min(px1, px2, pz1, pz2);
        if (m === px1) { e.pos.x -= px1; wallX = -1; wallZ = 0; } else if (m === px2) { e.pos.x += px2; wallX = 1; wallZ = 0; } else if (m === pz1) { e.pos.z -= pz1; wallX = 0; wallZ = -1; } else { e.pos.z += pz2; wallX = 0; wallZ = 1; }
      });
      // knocked hard into a wall: webbed to it (Impact Web pins anyone, otherwise only the beaten)
      if ((wallX || wallZ) && !e.boss && (e.state === 'air' || e.state === 'down')) {
        const hsp = Math.hypot(e.vel.x, e.vel.z);
        const into = -(e.vel.x * wallX + e.vel.z * wallZ);
        if (into > 4 && hsp > 5 && (e.impactT > 0 || !e.alive || (e.hp < e.maxHp * 0.35 && e.type !== 'brute'))) this.pin(e, wallX, wallZ);
      }
      const gy = city.groundHeight(e.pos.x, e.pos.z, e.pos.y + 0.6);
      if (e.state === 'hung' || e.state === 'takedown' || e.state === 'pinned' || e.state === 'tethered') {
        // held by a web line
      } else if (e.jetOn && e.state !== 'air') {
        // jetpack trooper hovers above the street
        e.pos.y = damp(e.pos.y, gy + e.hoverH + Math.sin(e.animT * 1.7) * 0.35, 2.5, dt);
      } else if (e.state !== 'air' && e.state !== 'down') e.pos.y = gy;
      else if (e.pos.y < gy) e.pos.y = gy;
      if (e.pos.y < -50) {
        e.alive = false;
        e.removeT = 0.01;
      }

      if (e.boss) {
        e.shieldMesh.visible = e.shield && e.alive;
        e.shieldMesh.rotation.y += dt * 1.5;
        e.shieldMesh.material.opacity = 0.3 + 0.15 * Math.sin(e.animT * 9);
        e.aura.material.opacity = e.alive ? 0.25 + 0.15 * Math.sin(e.animT * 13) + (e.state === 'slam' ? 0.35 : 0) : 0;
        if (e.alive && Math.random() < dt * 6) game.fx.burst(e.chestPos(_v2).add(_v3.set(Math.random() - 0.5, Math.random() - 0.3, Math.random() - 0.5)), 3, { speed: 5, color: [0.75, 0.55, 1], size: 0.25, life: 0.15 });
        if (e.state !== 'slam' && e.slamRing.visible) e.slamRing.visible = false;
      }
      if (e.jetOn) {
        for (const f of e.flames) {
          const k = 0.75 + Math.random() * 0.5;
          f.scale.set(0.3 * k, 0.75 * k, 1);
        }
        if (Math.random() < dt * 10) game.fx.burst(_v2.set(e.pos.x, e.pos.y + 0.55, e.pos.z), 1, { speed: 1, up: -3, color: [1, 0.6, 0.3], size: 0.3, life: 0.25 });
      }
      // visual
      const r = e.rig;
      r.setPose(pose || Poses.idle(e.animT));
      r.root.position.copy(e.pos);
      if (e.state === 'down') {
        // lie on the back
        r.root.rotation.set(0, e.yaw, 0);
        r.body.rotation.x = damp(r.body.rotation.x, -Math.PI / 2, 10, dt);
        r.body.position.y = damp(r.body.position.y, 0.25, 10, dt);
        if (e.webbedT > 0) {
          // cocoon lies with the body, webbed to the floor
          e.cocoon.rotation.x = -Math.PI / 2;
          e.cocoon.position.set(0, 0.32, -0.75);
        }
      } else if (e.state === 'hung') {
        // strung up by the ankles
        r.root.rotation.set(Math.PI, e.yaw, r.root.rotation.z);
        r.body.rotation.x = 0;
        r.body.position.y = 0;
        // cocoon binds the legs and hips; torso and arms dangle free
        e.cocoon.rotation.x = 0;
        e.cocoon.position.set(0, 0.62, 0);
        e.cocoon.scale.set(0.72, 1.2, 0.72);
      } else if (e.state === 'pinned') {
        r.root.rotation.set(0, e.yaw, 0);
        r.body.rotation.x = 0;
        r.body.position.y = 0;
      } else if (e.state === 'air') {
        r.root.rotation.set(0, e.yaw, 0);
        r.body.rotation.x = damp(r.body.rotation.x, -0.9, 6, dt);
      } else {
        r.root.rotation.set(0, e.yaw, 0);
        r.body.rotation.x = damp(r.body.rotation.x, 0, 12, dt);
        r.body.position.y = damp(r.body.position.y, 0, 12, dt);
      }
      r.update(dt, rate);
      if (e.flash > 0) {
        e.flash -= dt;
        r.mats.suit.emissive?.setHex(e.flash > 0 ? 0x664422 : 0x000000);
      }
    }

    // projectiles
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.life -= dt;
      let dead = p.life <= 0;
      if (p.kind === 'web') {
        const tp = p.target.chestPos(_v2);
        const to = _v.subVectors(tp, p.pos);
        const d = to.length();
        if (d < p.speed * dt + 0.3) {
          dead = true;
          const e = p.target;
          const fromP = _v3.subVectors(e.pos, player.pos).setY(0).normalize();
          if (e.alive && e.hasShield && e.webbedT <= 0 && e.state !== 'stun' && Math.sin(e.yaw) * fromP.x + Math.cos(e.yaw) * fromP.z < -0.15) {
            this.block(e, fromP);
          } else if (e.alive) {
            e.webHits++;
            game.fx.burst(tp, 10, { speed: 4, color: [0.9, 1, 1], size: 0.4, life: 0.4 });
            game.audio.hit(false);
            if (e.state === 'windup') {
              e.state = 'approach';
              e.tele.visible = false;
              if (e.laser) e.laser.visible = false;
              this._releaseToken(e);
            }
            if (!e.boss && e.webHits >= (e.type === 'brute' ? 5 : 3) - (player.stats.webHits || 0)) {
              e.webbedT = 7;
              e.state = 'approach';
              game.onStyle?.('Webbed Up', 5);
              if (e.jetOn) this.breakJet(e);
            }
          }
        } else p.pos.addScaledVector(to.divideScalar(d), p.speed * dt);
      } else if (p.kind === 'bomb') {
        p.vel.y -= p.g * dt;
        p.pos.addScaledVector(p.vel, dt);
        p.mesh.rotation.x += dt * 8;
        let hit = p.life <= 0;
        if (p.pos.y <= city.groundHeight(p.pos.x, p.pos.z, p.pos.y + 1) + 0.1) hit = true;
        for (const e of this.enemies) if (e.alive && e.chestPos(_v2).distanceTo(p.pos) < 1.3) hit = true;
        if (hit) {
          dead = true;
          this.bombBurst(p.pos.clone());
        }
      } else if (p.kind === 'bullet') {
        p.pos.addScaledVector(p.dir, p.speed * dt);
        const pc = _v.copy(player.pos);
        pc.y += 1.0;
        if (p.pos.distanceTo(pc) < 1.0) {
          dead = true;
          if (player.takeHit(9, p.dir.clone().setY(0).normalize())) game.fx.burst(p.pos, 8, { speed: 4, color: [1, 0.4, 0.3], size: 0.4, life: 0.3 });
        }
      }
      if (dead) {
        game.scene.remove(p.mesh);
        this.projectiles.splice(i, 1);
      }
    }

    for (let i = this.blasts.length - 1; i >= 0; i--) {
      const b = this.blasts[i];
      b.t += dt;
      const k = Math.min(1, b.t / 0.35);
      b.mesh.scale.setScalar(b.R * (1 - Math.pow(1 - k, 3)));
      b.mesh.material.opacity = 0.8 * (1 - clamp((b.t - 0.15) / 0.45, 0, 1));
      b.mesh.rotation.y += dt;
      if (b.t > 0.6) {
        game.scene.remove(b.mesh);
        b.mesh.material.dispose();
        this.blasts.splice(i, 1);
      }
    }

    // loose shields tumbling away
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i];
      d.life -= dt;
      d.vel.y -= 22 * dt;
      d.obj.position.addScaledVector(d.vel, dt);
      const gy = city.groundHeight(d.obj.position.x, d.obj.position.z, d.obj.position.y + 0.5) + 0.05;
      if (d.obj.position.y < gy) {
        d.obj.position.y = gy;
        d.vel.multiplyScalar(0.4);
        d.vel.y = Math.abs(d.vel.y) * 0.3;
        d.spin.multiplyScalar(0.5);
      }
      d.obj.rotation.x += d.spin.x * dt;
      d.obj.rotation.y += d.spin.y * dt;
      d.obj.rotation.z += d.spin.z * dt;
      if (d.life < 0.5) d.obj.scale.setScalar(Math.max(0.01, d.life / 0.5));
      if (d.life <= 0) {
        game.scene.remove(d.obj);
        this.debris.splice(i, 1);
      }
    }

    player.inCombat = activeNear > 0;
    game.cam.combatFocus = activeNear > 0 ? focus.divideScalar(activeNear) : null;
    this.senseLevel = senseLevel;
  }
}

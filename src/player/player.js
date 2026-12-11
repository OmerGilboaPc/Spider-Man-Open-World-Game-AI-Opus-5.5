import * as THREE from 'three/webgpu';
import { Rig, Poses } from './rig.js';
import { WebLine } from '../core/fx.js';
import { clamp, damp, dampAngle, lerp, UP } from '../core/utils.js';
import { ISLAND } from '../world/city.js';
import { uv, uniform, float, vec4, pow, abs } from 'three/tsl';

const HW = 0.35; // half width
const H = 1.8; // height
const G = 27; // gravity
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3();
const _fwd = new THREE.Vector3();

export class Player {
  constructor(game, start) {
    this.game = game;
    this.rig = new Rig({ type: 'hero' });
    this.rig.body.position.y = -0.95;
    game.scene.add(this.rig.root);
    this.pos = start.clone();
    this.vel = new THREE.Vector3();
    this.yaw = 0;
    this.state = 'air';
    this.stateT = 0;
    this.animT = 0;
    this.runPhase = 0;
    this.grounded = false;
    this.anchor = new THREE.Vector3();
    this.ropeLen = 0;
    this.swingSide = 1;
    this.swingCD = 0;
    this.swingCount = 0;
    this.webL = new WebLine(game.scene);
    this.webR = new WebLine(game.scene);
    this.zipCharges = 3;
    this.zipCD = 0;
    this.zipTarget = null;
    this.highlightPerch = null;
    this._perchScanT = 0;
    this.wall = null;
    this.maxHp = 100;
    this.hp = 100;
    this.focus = 0; // 0..3
    this.lastHurtT = 100;
    this.action = null;
    this.flip = null;
    this.combo = 0;
    this.lastAttackT = 10;
    this.lastSafe = start.clone();
    this.diving = false;
    this.inCombat = false;
    this.invuln = 0;
    this.jumpHold = 0;
    this.airTime = 0;
    this.trickCount = 0;
    this.lastTrickT = 0;
    this.webShootCD = 0;
    // base stats; Game.applyStats() fills these from level, skills and suit
    this.stats = {
      swingSpeed: 1, zipCharges: 3, damage: 1, pump: 1, cap: 1, glideSink: 1, glideCruise: 1, sling: 1, flowGrace: 0.6, flowRate: 1,
      regen: 9, dodgeWindow: 0.42, slowmo: 0.6, webHits: 0, focusMul: 1, bombMax: 2, bombReload: 12, bombRadius: 6, bombKnock: false,
      comboWindow: 3.5, comboXP: 1, xpMul: 1, helpXP: 1, shockDodge: false,
    };
    this.bombs = 2;
    this.bombT = 0; // recharge progress (s)
    this.gadgetCD = 0;
    this.quat = new THREE.Quaternion();
    this.landT = 10;
    this.moveDir = new THREE.Vector3();
    this.heading = new THREE.Vector3(0, 0, 1);
    this.respawnT = 0;
    this.speedLines = 0;
    this.gliding = false;
    this.glideT = 0;
    this.flow = 0; // chained perfect moves: swing speed bonus
    this.groundT = 0;
    this.sling = null; // slingshot charge { t }
    this.wings = new WebWings(game.scene);
    this.trails = [new SpeedTrail(game.scene), new SpeedTrail(game.scene)];
  }

  /** 0..1 bonus from chained perfect moves, lost after touching the ground for a moment. */
  get flowBonus() {
    return Math.min(this.flow, 6) / 6;
  }

  gainFocus(n) {
    this.focus = Math.min(3, this.focus + n * this.stats.focusMul);
  }

  _addFlow(n = 1) {
    const before = Math.floor(this.flow);
    this.flow = Math.min(6, this.flow + n * this.stats.flowRate);
    if (Math.floor(this.flow) > before && this.flow >= 3) this.game.hud.flow?.(Math.floor(this.flow));
  }

  get speed() {
    return this.vel.length();
  }

  setState(s) {
    if (this.state === s) return;
    const prev = this.state;
    this.state = s;
    this.stateT = 0;
    if (prev === 'swing') this.webR.release(), this.webL.release();
    if (s !== 'air') this.diving = false, this.gliding = false;
    this.glideArmed = false;
    if (s === 'ground' || s === 'perch' || s === 'wall') this.zipCharges = this.stats.zipCharges;
  }

  // ---------------------------------------------------------------- update
  update(dt) {
    const game = this.game;
    const input = game.input;
    this.stateT += dt;
    this.animT += dt;
    this.lastAttackT += dt;
    this.lastHurtT += dt;
    this.swingCD -= dt;
    this.zipCD -= dt;
    this.webShootCD -= dt;
    this.invuln -= dt;
    this.landT += dt;

    if (this.respawnT > 0) {
      this.respawnT -= dt;
      if (this.respawnT <= 0) this._respawn();
      this._updateVisual(dt);
      return;
    }

    // camera-relative input
    const cam = game.cam;
    const f = cam.forward(_v);
    const rx = -f.z, rz = f.x;
    const mx = input.move.x, my = input.move.y;
    this.moveDir.set(f.x * my + rx * mx, 0, f.z * my + rz * mx);
    const moveMag = Math.min(1, this.moveDir.length());
    if (moveMag > 0.01) this.moveDir.divideScalar(Math.max(1e-6, this.moveDir.length()));

    // regen
    if (this.lastHurtT > 4) this.hp = Math.min(this.maxHp, this.hp + dt * this.stats.regen);
    // web bomb recharge
    this.gadgetCD -= dt;
    if (this.bombs < this.stats.bombMax) {
      this.bombT += dt;
      if (this.bombT >= this.stats.bombReload) {
        this.bombT = 0;
        this.bombs++;
      }
    } else this.bombT = 0;

    this._scanPerch(dt);
    this._combatInput(dt, moveMag);
    this._updateSling(dt);
    this.groundT = this.state === 'ground' ? this.groundT + dt : 0;
    if (this.groundT > this.stats.flowGrace && this.flow > 0) this.flow = 0;

    const busy = this.action && this.action.lock;
    if (!busy) {
      switch (this.state) {
        case 'ground': this._ground(dt, moveMag); break;
        case 'air': this._air(dt, moveMag); break;
        case 'swing': this._swing(dt, moveMag); break;
        case 'wall': this._wall(dt, moveMag); break;
        case 'zip': this._zip(dt); break;
        case 'perch': this._perch(dt, moveMag); break;
      }
    } else {
      this._updateAction(dt);
    }
    if (this.action && !busy) this._updateAction(dt);

    // water / out of bounds
    if (this.pos.y < -1.0 && !this.game.city.isOnIsland(this.pos.x, this.pos.z)) {
      this.game.fx.burst(this.pos.clone().setY(-1), 40, { speed: 9, up: 8, gravity: 18, color: [0.6, 0.75, 0.85], size: 0.6, life: 1 });
      this.game.audio.land(1.5);
      this.respawnT = 0.9;
      this.vel.set(0, 0, 0);
      this.game.hud.fade(0.9);
      this.setState('air');
      return;
    }
    if (this.pos.y > 2 && (this.state === 'ground' || this.state === 'perch')) {
      if (this.game.city.isOnIsland(this.pos.x, this.pos.z)) this.lastSafe.copy(this.pos);
    } else if (this.state === 'ground' && this.game.city.isOnIsland(this.pos.x, this.pos.z)) this.lastSafe.copy(this.pos);

    this._updateVisual(dt);
  }

  _respawn() {
    this.pos.copy(this.lastSafe);
    this.pos.y += 0.5;
    this.vel.set(0, 0, 0);
    this.setState('air');
    this.hp = Math.max(this.hp, this.maxHp * 0.6);
  }

  // ---------------------------------------------------------------- ground
  _ground(dt, moveMag) {
    const input = this.game.input;
    if (this.sling) {
      this.vel.x = damp(this.vel.x, 0, 12, dt);
      this.vel.z = damp(this.vel.z, 0, 12, dt);
      this.vel.y -= G * dt;
      this._move(dt);
      return;
    }
    const sprint = input.held('swing');
    const maxSpeed = sprint ? 17 : 9.5;
    const tx = this.moveDir.x * maxSpeed * moveMag, tz = this.moveDir.z * maxSpeed * moveMag;
    const accel = moveMag > 0.1 ? (sprint ? 9 : 12) : 14;
    this.vel.x = damp(this.vel.x, tx, accel, dt);
    this.vel.z = damp(this.vel.z, tz, accel, dt);
    this.vel.y -= G * dt;
    if (moveMag > 0.1) this.yaw = dampAngle(this.yaw, Math.atan2(this.moveDir.x, this.moveDir.z), 14, dt);

    if (input.pressed('jump')) {
      const sp = Math.hypot(this.vel.x, this.vel.z);
      this.vel.y = 12 + sp * 0.25;
      this.jumpHold = 0.3;
      this.setState('air');
      this.game.audio.jump();
      if (sp > 12) this._startFlip(-1, 0.6);
      this._move(dt);
      return;
    }
    const res = this._move(dt);
    if (res.wall && sprint && res.wall.box.kind === 'bld' && moveMag > 0.3) {
      this._enterWall(res.wall);
      return;
    }
    if (res.wall && sprint && res.wall.box.kind === 'prop') {
      // parkour vault over small obstacles
      this.vel.y = 8;
      this.setState('air');
      this._startFlip(-1, 0.5);
      return;
    }
    if (!res.landed) {
      this.setState('air');
      this.airTime = 0;
    }
  }

  // ---------------------------------------------------------------- air
  _air(dt, moveMag) {
    const input = this.game.input;
    this.airTime += dt;
    // variable jump height
    if (this.jumpHold > 0) {
      this.jumpHold -= dt;
      if (input.held('jump') && this.vel.y > 0) this.vel.y += 22 * dt;
    }
    // web wings: hold jump while falling to glide
    const gy0 = Math.max(0, this.game.city.groundHeight(this.pos.x, this.pos.z, this.pos.y));
    const canGlide = this.jumpHold <= 0 && !this.diving && !this.action && this.pos.y - gy0 > 5;
    if (input.pressed('jump')) this.glideArmed = true;
    if (!this.gliding && canGlide && this.glideArmed && input.held('jump') && this.vel.y < -2) {
      this.gliding = true;
      this.glideT = 0;
      // trade some of the fall for forward speed
      const down = Math.min(-this.vel.y, 40);
      const hx = Math.hypot(this.vel.x, this.vel.z);
      const dir = hx > 1 ? _v3.set(this.vel.x / hx, 0, this.vel.z / hx) : _v3.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
      this.vel.x += dir.x * down * 0.45;
      this.vel.z += dir.z * down * 0.45;
      this.vel.y *= 0.4;
      this.game.audio.whoosh(0.7);
      this.game.onStyle?.('Web Wings', 2, true);
    }
    if (this.gliding && (!input.held('jump') || !canGlide)) this.gliding = false;
    if (this.gliding) {
      this.glideT += dt;
      this.game.counters.glides = (this.game.counters.glides || 0) + dt;
      // slow sink, steer the horizontal velocity, hold a cruising speed
      this.vel.y = damp(this.vel.y, -4.2 * this.stats.glideSink, 2.5, dt);
      let hx = Math.hypot(this.vel.x, this.vel.z);
      let ang = Math.atan2(this.vel.x, this.vel.z);
      if (moveMag > 0.1) {
        const want = Math.atan2(this.moveDir.x, this.moveDir.z);
        let da = want - ang;
        da = Math.atan2(Math.sin(da), Math.cos(da));
        ang += clamp(da, -1.9 * dt, 1.9 * dt) * moveMag;
      }
      hx = clamp(damp(hx, Math.max(hx * 0.985, 24 * this.stats.glideCruise), 0.8, dt), 0, 46 * this.stats.glideCruise);
      this.vel.x = Math.sin(ang) * hx;
      this.vel.z = Math.cos(ang) * hx;
    } else {
      const g = this.diving ? G * 1.9 : G;
      this.vel.y -= g * dt;
      const term = this.diving ? -85 : -58;
      if (this.vel.y < term) this.vel.y = damp(this.vel.y, term, 3, dt);
      // air control
      const ac = this.diving ? 6 : 11;
      this.vel.x += this.moveDir.x * moveMag * ac * dt;
      this.vel.z += this.moveDir.z * moveMag * ac * dt;
    }
    const sh = Math.hypot(this.vel.x, this.vel.z);
    if (sh > 4) this.yaw = dampAngle(this.yaw, Math.atan2(this.vel.x, this.vel.z), 6, dt);
    else if (moveMag > 0.1) this.yaw = dampAngle(this.yaw, Math.atan2(this.moveDir.x, this.moveDir.z), 8, dt);


    // swing
    if (input.swingValue > 0.3 && this.swingCD <= 0 && !this.action) {
      if (this._tryAttach()) return;
    }
    // web zip
    if (input.pressed('zip') && this.zipCharges > 0 && this.zipCD <= 0) {
      this._webZip();
    }
    const res = this._move(dt);
    if (res.wall && res.wall.box.kind !== 'walk' && (input.held('swing') || Math.hypot(this.vel.x, this.vel.z) > 6 || res.wall.speed > 6)) {
      if (res.wall.box.maxY - this.pos.y > 2.2) {
        this._enterWall(res.wall);
        return;
      }
      // ledge: vault up
      this.pos.y = res.wall.box.maxY + 0.05;
      this.vel.y = Math.max(this.vel.y, 4);
    }
    if (res.landed) this._land();
  }

  _land() {
    const vy = this.lastVy || 0;
    this.setState('ground');
    this.airTime = 0;
    this.flip = null;
    const game = this.game;
    if (vy < -24) {
      this.landT = 0;
      game.cam.shake(clamp(-vy / 60, 0.3, 1.2));
      game.audio.land(1.2);
      game.input.rumble(0.8, 0.5, 180);
      game.fx.burst(this.pos.clone().setY(this.pos.y + 0.2), 30, { speed: 10, up: 1, gravity: 4, color: [0.45, 0.42, 0.38], size: 0.9, life: 0.8, drag: 3 });
      this.vel.x *= 0.35;
      this.vel.z *= 0.35;
      game.onHeroLanding?.(this.pos, -vy);
    } else if (vy < -8) {
      game.audio.land(0.5);
    }
  }

  // ---------------------------------------------------------------- swinging
  _findAnchor() {
    const city = this.game.city;
    const p = this.pos;
    const sh = Math.hypot(this.vel.x, this.vel.z);
    const velDir = _v2.set(this.vel.x, 0, this.vel.z);
    if (sh > 0.1) velDir.divideScalar(sh);
    let heading;
    if (this.moveDir.lengthSq() > 0.04) heading = sh > 8 ? velDir.clone().lerp(this.moveDir, 0.6).normalize() : this.moveDir.clone();
    else heading = sh > 3 ? velDir.clone() : this.game.cam.forward(new THREE.Vector3());
    this.heading.copy(heading);
    const right = new THREE.Vector3(-heading.z, 0, heading.x);
    const fwdDist = clamp(14 + sh * 0.5, 15, 36);
    const upDist = clamp(20 + sh * 0.25, 20, 34);
    const ideal = new THREE.Vector3(p.x + heading.x * fwdDist, p.y + upDist, p.z + heading.z * fwdDist);
    const side = this.swingSide;
    ideal.addScaledVector(right, side * 7);
    let best = null, bestScore = 1e9;
    const consider = (cp) => {
      const dx = cp.x - p.x, dy = cp.y - p.y, dz = cp.z - p.z;
      if (dy < 6) return;
      const ahead = dx * heading.x + dz * heading.z;
      if (ahead < 1) return;
      const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (len < 9 || len > 80) return;
      const sideAmt = (dx * right.x + dz * right.z) * side;
      const score = cp.distanceTo(ideal) - Math.min(sideAmt, 8) * 0.4 + (dy > 60 ? (dy - 60) * 0.5 : 0);
      if (score < bestScore) {
        bestScore = score;
        best = cp.clone();
      }
    };
    const cp = new THREE.Vector3();
    city.forBoxesNear(ideal.x, ideal.z, 48, (b) => {
      if (b.kind === 'walk' || b.maxY < p.y + 6) return;
      if (b.maxX - b.minX < 2 && b.maxZ - b.minZ < 2 && b.maxY - b.minY < 8) return;
      cp.set(clamp(ideal.x, b.minX, b.maxX), clamp(ideal.y, b.minY, b.maxY), clamp(ideal.z, b.minZ, b.maxZ));
      // if the ideal point is inside the footprint, attach to the nearest vertical face
      if (ideal.x > b.minX && ideal.x < b.maxX && ideal.z > b.minZ && ideal.z < b.maxZ) {
        const dxa = ideal.x - b.minX, dxb = b.maxX - ideal.x, dza = ideal.z - b.minZ, dzb = b.maxZ - ideal.z;
        const m = Math.min(dxa, dxb, dza, dzb);
        if (m === dxa) cp.x = b.minX; else if (m === dxb) cp.x = b.maxX; else if (m === dza) cp.z = b.minZ; else cp.z = b.maxZ;
      }
      consider(cp);
    });
    city.forAnchorsNear(ideal.x, ideal.z, 48, (a) => consider(a));
    if (!best || best.y - p.y < 11) {
      // Among tall buildings but no good attach point in reach: allow a generous
      // "skyline" anchor so swinging stays fluid (not over open water/parks).
      let tallNear = false;
      city.forBoxesNear(p.x, p.z, 90, (b) => {
        if (b.kind === 'bld' && b.maxY > p.y + 4) {
          tallNear = true;
          return false;
        }
      });
      if (tallNear) {
        const sky = new THREE.Vector3(p.x + heading.x * fwdDist * 0.85, p.y + 24, p.z + heading.z * fwdDist * 0.85).addScaledVector(right, side * 5);
        if (!best || sky.y - p.y > best.y - p.y + 6) best = sky;
      }
    }
    if (!best) return null;
    // line of sight: the web sticks to the first surface it meets
    const dir = _v3.subVectors(best, p).add(_v.set(0, -1.4, 0)).normalize();
    const origin = new THREE.Vector3(p.x, p.y + 1.4, p.z);
    const dist = origin.distanceTo(best);
    const hit = city.raycast(origin, dir, dist - 0.5, true);
    if (hit && Math.abs(hit.normal.y) < 0.5) {
      const hp = origin.clone().addScaledVector(dir, hit.t);
      if (hp.y > p.y + 5) best = hp;
      else return null;
    }
    return best;
  }

  _tryAttach() {
    const groundY = this.game.city.groundHeight(this.pos.x, this.pos.z, this.pos.y);
    if (this.pos.y - groundY < 1.5 && this.vel.y < 0) return false;
    const a = this._findAnchor();
    if (!a) return false;
    this.anchor.copy(a);
    this.ropeLen = this.pos.distanceTo(a);
    this.swingSide *= -1;
    this.swingCount++;
    this.game.counters.swings++;
    this.diving = false;
    this.flip = null;
    // keep momentum when catching a fall: convert downward speed to forward (a dive pays off)
    if (this.vel.y < -5) {
      const down = -this.vel.y;
      const h = this.heading;
      const k = this.diving || down > 30 ? 0.42 : 0.25;
      this.vel.x += h.x * Math.min(down * k, 26);
      this.vel.z += h.z * Math.min(down * k, 26);
      if (down > 32) {
        this.game.onStyle?.('Dive Swing', 8);
        this._addFlow(1);
      }
    }
    this.gliding = false;
    this.setState('swing');
    this.swingArm = _v.subVectors(a, this.pos).dot(_v2.set(-this.heading.z, 0, this.heading.x)) > 0 ? 'R' : 'L';
    const web = this.swingArm === 'R' ? this.webR : this.webL;
    this.rig.handWorld(this.swingArm, _v3);
    web.attach(_v3, a);
    this.game.audio.thwip();
    this.game.input.rumble(0.0, 0.25, 60);
    this.game.fx.burst(a, 8, { speed: 3, color: [0.7, 1, 0.97], size: 0.5, life: 0.4 });
    return true;
  }

  _swing(dt, moveMag) {
    const input = this.game.input;
    const A = this.anchor;
    const p = this.pos, v = this.vel;
    // release
    if (input.swingValue < 0.2) {
      this._releaseSwing(false);
      return;
    }
    if (input.pressed('jump')) {
      this._releaseSwing(true);
      return;
    }
    if (input.pressed('zip') && this.zipCharges > 0) {
      this.setState('air');
      this._webZip();
      return;
    }
    v.y -= G * 1.05 * dt;
    // steering
    v.x += this.moveDir.x * moveMag * 10 * dt;
    v.z += this.moveDir.z * moveMag * 10 * dt;
    const d = _v.subVectors(p, A);
    const len = d.length();
    const n = d.divideScalar(len);
    const below = -n.y;
    // pump: accelerate along the tangent of motion near the bottom of the arc
    const vr = v.dot(n);
    const tang = _v2.copy(v).addScaledVector(n, -vr);
    const tl = tang.length();
    if (tl > 0.5 && below > 0.2) {
      tang.divideScalar(tl);
      const pump = 13 * this.stats.swingSpeed * this.stats.pump * (1 + this.flowBonus * 0.18) * below * (0.6 + 0.4 * moveMag);
      v.addScaledVector(tang, pump * dt);
    }
    // forward assist toward heading
    const h = this.heading;
    if (moveMag > 0.1) h.lerp(this.moveDir, 1 - Math.exp(-2 * dt)).normalize();
    v.x += h.x * 3.5 * dt;
    v.z += h.z * 3.5 * dt;
    // speed cap
    const sp = v.length();
    const cap = 58 * this.stats.swingSpeed * this.stats.cap * (1 + this.flowBonus * 0.14);
    if (sp > cap) v.multiplyScalar(cap / sp);

    // reel in & ground clearance
    const groundY = Math.max(0, this.game.city.groundHeight(p.x, p.z, p.y));
    this.ropeLen = Math.max(8, this.ropeLen - dt * 2.5);
    this.ropeLen = Math.min(this.ropeLen, A.y - groundY - 2.2);
    if (this.ropeLen < 4) {
      this._releaseSwing(false);
      return;
    }
    const res = this._move(dt);
    // constraint
    const d2 = _v.subVectors(p, A);
    const l2 = d2.length();
    if (l2 > this.ropeLen) {
      d2.divideScalar(l2);
      p.copy(A).addScaledVector(d2, this.ropeLen);
      const vr2 = v.dot(d2);
      if (vr2 > 0) v.addScaledVector(d2, -vr2);
    }
    // auto release when swinging high past the anchor
    if (p.y > A.y - 1.5 && this.stateT > 0.4) {
      this._releaseSwing(false);
      return;
    }
    if (res.wall && res.wall.box.kind !== 'walk') {
      if (res.wall.box.maxY - p.y > 2.2) this._enterWall(res.wall);
      return;
    }
    if (res.landed) {
      this._land();
      return;
    }
    if (sp > 3) this.yaw = dampAngle(this.yaw, Math.atan2(v.x, v.z), 8, dt);
  }

  _releaseSwing(jump) {
    const v = this.vel;
    const sh = Math.hypot(v.x, v.z);
    this.swingCD = 0.12;
    if (jump) {
      // swing jump: big upward + forward boost with a flip
      const h = sh > 0.1 ? _v.set(v.x / sh, 0, v.z / sh) : this.heading;
      const timing = clamp(v.y / 15, 0, 1);
      v.y = Math.max(v.y, 0) * 0.5 + 13 + timing * 5;
      v.x += h.x * (5 + timing * 4);
      v.z += h.z * (5 + timing * 4);
      this._startFlip(-1, 0.55, timing > 0.6 ? 2 : 1);
      this.game.counters.swingJumps++;
      this.game.audio.whoosh(1);
      if (timing > 0.6) {
        this.game.onStyle?.('Perfect Swing Jump', 15);
        this._addFlow(1);
      } else this.game.onStyle?.('Swing Jump', 4, true);
    } else if (v.y > 0) {
      // releasing on the rising part of the arc carries the most speed
      const perfect = this.stateT > 0.45 && v.y > 5 && v.y < 18 && sh > 14;
      const k = perfect ? 1.13 : 1.06;
      v.y += perfect ? 5 : 3.5;
      v.x *= k;
      v.z *= k;
      if (perfect) {
        this.game.onStyle?.('Perfect Release', 6);
        this._addFlow(1);
        this.game.fx.burst(this.pos.clone().setY(this.pos.y + 1), 12, { speed: 4, color: [0.5, 1, 0.95], size: 0.35, life: 0.4 });
        this._startFlip(-1, 0.6);
      } else if (sh > 25 && Math.random() < 0.5) this._startFlip(-1, 0.6);
      this.game.audio.whoosh(perfect ? 0.9 : 0.6);
    }
    this.setState('air');
  }

  // ---------------------------------------------------------------- web zip & point launch
  _webZip() {
    const cam = this.game.cam;
    const f = cam.forward(new THREE.Vector3());
    const dir = this.moveDir.lengthSq() > 0.04 ? this.moveDir.clone() : f;
    dir.y = 0;
    dir.normalize();
    const sh = Math.hypot(this.vel.x, this.vel.z);
    const sp = Math.max(sh * 0.9, 30);
    this.vel.set(dir.x * sp, Math.max(this.vel.y * 0.3, 0) + 7, dir.z * sp);
    this.zipCharges--;
    this.zipCD = 0.35;
    this.game.counters.zips++;
    this.yaw = Math.atan2(dir.x, dir.z);
    const target = this.pos.clone().addScaledVector(dir, 26);
    target.y += 8;
    this.rig.handWorld('R', _v3);
    this.webR.attach(_v3, target);
    setTimeout(() => this.webR.release(), 160);
    this.rig.handWorld('L', _v3);
    this.webL.attach(_v3, target.clone().addScaledVector(new THREE.Vector3(-dir.z, 0, dir.x), 3));
    setTimeout(() => this.webL.release(), 160);
    this.zipPoseT = 0.3;
    this.game.onStyle?.('Web Zip', 2, true);
    this.game.audio.zip();
    this.game.cam.shake(0.25);
    this.game.input.rumble(0.2, 0.4, 90);
  }

  // ---------------------------------------------------------------- slingshot
  _updateSling(dt) {
    const sl = this.sling;
    if (!sl) return;
    const input = this.game.input;
    if (this.state !== 'ground' && this.state !== 'perch') {
      this.sling = null;
      this.webL.release();
      this.webR.release();
      this.game.hud.progress(null);
      return;
    }
    sl.t = Math.min(1.2, sl.t + dt * (this.stats.sling > 1 ? 1.35 : 1));
    const f = this.game.cam.forward(_v).setY(0).normalize();
    this.yaw = dampAngle(this.yaw, Math.atan2(f.x, f.z), 10, dt);
    const r = _v2.set(-f.z, 0, f.x);
    // two anchor webs ahead, stretched like a slingshot band
    const a = this.pos.clone().addScaledVector(f, 7).addScaledVector(r, 3.2).setY(this.pos.y + 3.5);
    const b = this.pos.clone().addScaledVector(f, 7).addScaledVector(r, -3.2).setY(this.pos.y + 3.5);
    this.rig.handWorld('R', _v3);
    if (!this.webR.active) this.webR.attach(_v3, a);
    this.rig.handWorld('L', _v3);
    if (!this.webL.active) this.webL.attach(_v3, b);
    this._slingA = a;
    this._slingB = b;
    const k = sl.t / 1.2;
    this.game.hud.progress(k >= 1 ? 'Slingshot ready — release!' : 'Charging slingshot…', k);
    if (k > 0.2) this.game.input.rumble(0.05 * k, 0.15 * k, 40);
    if (!input.held('launch')) {
      this.sling = null;
      this.webL.release();
      this.webR.release();
      this.game.hud.progress(null);
      if (sl.t < 0.25) return;
      const sm = this.stats.sling;
      const up = (15 + 22 * k) * Math.sqrt(sm), fw = (16 + 26 * k) * sm;
      this.vel.set(f.x * fw, up, f.z * fw);
      this.setState('air');
      this.jumpHold = 0;
      this._startFlip(-1, 0.8, k > 0.95 ? 2 : 1);
      this.game.audio.whoosh(1.5);
      this.game.audio.zip();
      this.game.cam.shake(0.5);
      this.game.input.rumble(0.6, 0.8, 200);
      this.game.fx.burst(this.pos.clone().setY(this.pos.y + 0.3), 30, { speed: 8, up: 2, color: [0.6, 0.6, 0.62], size: 0.7, life: 0.7, drag: 3 });
      this.game.counters.slings = (this.game.counters.slings || 0) + 1;
      this.game.onStyle?.(k > 0.95 ? 'Max Slingshot' : 'Slingshot', k > 0.95 ? 12 : 5);
      if (k > 0.95) this._addFlow(1);
    }
  }

  _scanPerch(dt) {
    this._perchScanT -= dt;
    if (this._perchScanT > 0) return;
    this._perchScanT = 0.08;
    const cam = this.game.camera;
    const camPos = cam.position;
    const fwd = cam.getWorldDirection(new THREE.Vector3());
    let best = null, bestScore = 1e9;
    const cands = [];
    this.game.city.forPerchesNear(this.pos.x, this.pos.z, 75, (pp) => {
      const to = _v.subVectors(pp.pos, camPos);
      const dist = to.length();
      const dPlayer = pp.pos.distanceTo(this.pos);
      if (dPlayer < 5 || dPlayer > 75) return;
      to.divideScalar(dist);
      const ang = Math.acos(clamp(to.dot(fwd), -1, 1));
      if (ang > 0.42) return;
      const score = ang * 60 + dPlayer * 0.25;
      cands.push({ pp, score });
    });
    cands.sort((a, b) => a.score - b.score);
    for (let i = 0; i < Math.min(3, cands.length); i++) {
      const pp = cands[i].pp;
      const origin = _v2.set(this.pos.x, this.pos.y + 1.4, this.pos.z);
      const dir = _v3.subVectors(pp.pos, origin);
      const dd = dir.length();
      dir.divideScalar(dd);
      const hit = this.game.city.raycast(origin, dir, dd - 1.0);
      if (!hit) {
        best = pp;
        bestScore = cands[i].score;
        break;
      }
    }
    void bestScore;
    this.highlightPerch = this.state === 'zip' ? this.zipTarget : best;
  }

  _startZip(target) {
    this.zipTarget = target;
    this.setState('zip');
    this.zipFrom = this.pos.clone();
    this.launchBuffered = false;
    this.rig.handWorld('R', _v3);
    this.webR.attach(_v3, target.pos);
    this.rig.handWorld('L', _v3);
    this.webL.attach(_v3, target.pos);
    this.game.audio.zip();
    this.flip = null;
  }

  _zip(dt) {
    const input = this.game.input;
    const t = this.zipTarget.pos;
    const to = _v.subVectors(t, this.pos);
    const d = to.length();
    if (input.pressed('jump')) this.launchBuffered = true;
    const sp = clamp(25 + this.stateT * 80, 25, 60);
    if (d < Math.max(1.2, sp * dt * 1.2)) {
      this.pos.copy(t);
      this.vel.set(0, 0, 0);
      this.webR.release();
      this.webL.release();
      this.setState('perch');
      this.perchJustArrived = true;
      this.game.audio.land(0.4);
      if (this.launchBuffered) this._pointLaunch(true);
      return;
    }
    to.divideScalar(d);
    this.vel.copy(to).multiplyScalar(sp);
    this.pos.addScaledVector(this.vel, dt);
    this.yaw = dampAngle(this.yaw, Math.atan2(to.x, to.z), 12, dt);
    if (this.stateT > 3) this.setState('air');
  }

  _pointLaunch(perfect) {
    const f = this.game.cam.forward(new THREE.Vector3());
    const dir = this.moveDir.lengthSq() > 0.04 ? this.moveDir.clone() : f;
    const k = perfect ? 1.25 : 1;
    this.vel.set(dir.x * 17 * k, 21 * k, dir.z * 17 * k);
    this.yaw = Math.atan2(dir.x, dir.z);
    this.setState('air');
    this._startFlip(-1, 0.7, perfect ? 2 : 1);
    this.game.audio.whoosh(1.2);
    this.game.cam.shake(0.3);
    this.game.input.rumble(0.3, 0.5, 120);
    if (perfect) {
      this.game.onStyle?.('Perfect Point Launch', 20);
      this._addFlow(1);
    } else this.game.onStyle?.('Point Launch', 5, true);
    this.game.counters.launches++;
  }

  _perch(dt, moveMag) {
    const input = this.game.input;
    this.vel.set(0, 0, 0);
    const f = this.game.cam.forward(_v);
    this.yaw = dampAngle(this.yaw, Math.atan2(f.x, f.z), 6, dt);
    if (input.pressed('jump')) {
      this._pointLaunch(this.perchJustArrived && this.stateT < 0.3);
      return;
    }
    if (this.stateT > 0.3) this.perchJustArrived = false;
    if (input.held('swing') && this.stateT > 0.15) {
      this.vel.set(f.x * 8, 6, f.z * 8);
      this.setState('air');
      return;
    }
    if (moveMag > 0.5 && this.stateT > 0.25) {
      this.vel.set(this.moveDir.x * 6, 3, this.moveDir.z * 6);
      this.setState('air');
    }
  }

  // ---------------------------------------------------------------- wall running
  _enterWall(w) {
    this.wall = w;
    this.setState('wall');
    this.game.counters.wallruns++;
    if (this.vel.length() > 18) this.game.onStyle?.('Wall Run', 3, true);
    const n = w.n;
    // keep some of the incoming speed as upward momentum
    const sp = this.vel.length();
    this.wallSpeed = clamp(sp * 0.6, 10, 26);
    this.vel.set(0, 0, 0);
    this.flip = null;
    this.yaw = Math.atan2(-n.x, -n.z);
  }

  _wall(dt, moveMag) {
    const input = this.game.input;
    const w = this.wall;
    const n = w.n, b = w.box;
    // stick mapping on wall: pushing toward the wall (or "up" on the stick) climbs
    const into = -(this.moveDir.x * n.x + this.moveDir.z * n.z) * moveMag;
    const lat = _v.copy(this.moveDir).multiplyScalar(moveMag).addScaledVector(n, (this.moveDir.x * n.x + this.moveDir.z * n.z) * moveMag * -1);
    const sprint = input.held('swing');
    const upSpeed = (sprint ? 17 : 12.5) + this.wallSpeed * 0.3;
    this.wallSpeed = damp(this.wallSpeed, 0, 1.5, dt);
    let vy = 0;
    if (into > 0.2 || sprint) vy = upSpeed * Math.max(into, sprint ? 0.8 : 0);
    else if (into < -0.2) vy = -8 * -into;
    this.vel.set(lat.x * 9, vy, lat.z * 9);
    if (input.pressed('jump')) {
      // wall jump
      this.vel.set(n.x * 13 + this.moveDir.x * 6, 14, n.z * 13 + this.moveDir.z * 6);
      this.setState('air');
      this._startFlip(1, 0.6);
      this.game.onStyle?.('Wall Jump', 4, true);
      this.game.audio.jump();
      this.wall = null;
      return;
    }
    if (input.swingValue > 0.3 && !sprint) {
      // detached swing from wall: push off and attach
      this.vel.set(n.x * 6, 6, n.z * 6);
      this.setState('air');
      return;
    }
    this.pos.addScaledVector(this.vel, dt);
    // pin to face
    if (n.x) this.pos.x = (n.x > 0 ? b.maxX : b.minX) + n.x * (HW + 0.02);
    else this.pos.z = (n.z > 0 ? b.maxZ : b.minZ) + n.z * (HW + 0.02);
    // ground
    const gy = Math.max(0, this.game.city.groundHeight(this.pos.x, this.pos.z, this.pos.y));
    if (this.pos.y <= gy) {
      this.pos.y = gy;
      this.setState('ground');
      return;
    }
    // reached the top: vault onto the roof
    if (this.pos.y + 0.8 > b.maxY) {
      this.pos.y = b.maxY + 0.05;
      this.pos.addScaledVector(n, -(HW + 0.6));
      this.vel.set(-n.x * 5, 7.5, -n.z * 5);
      this.setState('air');
      this._startFlip(-1, 0.5);
      this.game.audio.jump();
      return;
    }
    // ran off the side
    const along = n.x ? this.pos.z : this.pos.x;
    const lo = n.x ? b.minZ : b.minX, hi = n.x ? b.maxZ : b.maxX;
    if (along < lo - 0.2 || along > hi + 0.2) {
      this.vel.addScaledVector(n, 3);
      this.setState('air');
      return;
    }
    if (this.stateT > 0.2 && moveMag < 0.1 && !sprint) {
      // cling
      this.vel.set(0, 0, 0);
    }
  }

  // ---------------------------------------------------------------- collision
  _move(dt) {
    const v = this.vel;
    const dist = v.length() * dt;
    const steps = clamp(Math.ceil(dist / 0.4), 1, 10);
    const sdt = dt / steps;
    let landed = false, wall = null;
    this.lastVy = v.y;
    for (let s = 0; s < steps; s++) {
      this.pos.addScaledVector(v, sdt);
      const r = this._collide();
      if (r.landed) landed = true;
      if (r.wall && !wall) wall = r.wall;
    }
    return { landed, wall };
  }

  _collide() {
    const p = this.pos, v = this.vel;
    let landed = false, wall = null;
    const preVy = v.y;
    this.game.city.forBoxesNear(p.x, p.z, 2, (b) => {
      const minX = p.x - HW, maxX = p.x + HW, minY = p.y, maxY = p.y + H, minZ = p.z - HW, maxZ = p.z + HW;
      if (maxX <= b.minX || minX >= b.maxX || maxY <= b.minY || minY >= b.maxY || maxZ <= b.minZ || minZ >= b.maxZ) return;
      const dxL = maxX - b.minX, dxR = b.maxX - minX;
      const dyD = maxY - b.minY, dyU = b.maxY - minY;
      const dzL = maxZ - b.minZ, dzR = b.maxZ - minZ;
      const px = Math.min(dxL, dxR), py = Math.min(dyD, dyU), pz = Math.min(dzL, dzR);
      if (dyU < 0.65 && preVy <= 4) {
        p.y = b.maxY;
        if (v.y < 0) v.y = 0;
        landed = true;
        return;
      }
      if (py <= px && py <= pz) {
        if (dyU < dyD) {
          p.y = b.maxY;
          if (v.y < 0) v.y = 0;
          landed = true;
        } else {
          p.y = b.minY - H;
          if (v.y > 0) v.y = 0;
        }
      } else if (px < pz) {
        const s = dxL < dxR ? -1 : 1;
        p.x += s * px;
        const vn = v.x * s;
        if (vn < 0) v.x = 0;
        wall = { n: new THREE.Vector3(s, 0, 0), box: b, speed: -vn };
      } else {
        const s = dzL < dzR ? -1 : 1;
        p.z += s * pz;
        const vn = v.z * s;
        if (vn < 0) v.z = 0;
        wall = { n: new THREE.Vector3(0, 0, s), box: b, speed: -vn };
      }
    });
    if (p.y < 0 && this.game.city.isOnIsland(p.x, p.z)) {
      p.y = 0;
      if (v.y < 0) v.y = 0;
      landed = true;
    }
    return { landed, wall };
  }

  // ---------------------------------------------------------------- combat & actions
  _combatInput(dt, moveMag) {
    const input = this.game.input;
    const combat = this.game.combat;
    if (input.pressed('heal') && this.focus >= 1 && this.hp < this.maxHp) {
      this.focus -= 1;
      this.hp = Math.min(this.maxHp, this.hp + this.maxHp * 0.5);
      this.game.fx.burst(this.pos.clone().setY(this.pos.y + 1), 30, { speed: 4, up: 3, color: [0.3, 1, 0.8], size: 0.5, life: 0.8 });
      this.game.audio.collect();
    }
    if (this.state === 'zip' || this.state === 'wall') return;
    // point launch (or start charging a slingshot when there is nothing to launch to)
    if (input.pressed('launch') && !this.action) {
      if (this.highlightPerch) {
        this._startZip(this.highlightPerch);
        return;
      }
      if ((this.state === 'ground' || this.state === 'perch') && !this.inCombat) this.sling = { t: 0 };
    }
    if ((input.pressed('finisherL') || (input.held('finisherL') && input.pressed('scan'))) && this.focus >= 1) {
      const tgt = combat.findTarget(this.pos, this._aimDir(), 8);
      if (tgt) {
        this.focus -= 1;
        this.action = { type: 'finisher', t: 0, dur: 1.1, target: tgt, lock: true };
        this.game.setSlowmo(0.35, 0.9);
        this.game.audio.whoosh(1.5);
        return;
      }
    }
    if (input.pressed('dodge')) {
      const air = this.state === 'air' || this.state === 'swing';
      const hasEnemyNear = combat.nearestEnemy(this.pos, 14);
      if (air && !hasEnemyNear) {
        if (this.state === 'swing') this._releaseSwing(false);
        const gy = this.game.city.groundHeight(this.pos.x, this.pos.z, this.pos.y);
        if (this.pos.y - gy > 10) {
          this.diving = true;
          this.game.counters.dives++;
          this.vel.y = Math.min(this.vel.y, -6);
          this.game.audio.whoosh(0.8);
        }
      } else if (!this.action || this.action.type !== 'dodge') {
        const perfect = combat.isThreatened(this.pos, this.stats.dodgeWindow);
        const dir = moveMag > 0.2 ? this.moveDir.clone() : new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
        this.action = { type: 'dodge', t: 0, dur: 0.42, dir, lock: false, perfect };
        this.invuln = 0.45;
        if (this.state === 'ground') {
          this.vel.x = dir.x * 15;
          this.vel.z = dir.z * 15;
          this.vel.y = 4;
          this.setState('air');
        } else {
          this.vel.x = dir.x * 13;
          this.vel.z = dir.z * 13;
          this.vel.y = Math.max(this.vel.y, 5);
        }
        this._startFlip(Math.random() < 0.5 ? 1 : -1, 0.42, 1, 'z');
        this.game.audio.swish();
        if (perfect) {
          this.game.setSlowmo(0.25, this.stats.slowmo);
          this.gainFocus(0.25);
          if (this.stats.shockDodge) combat.shockwave(this.pos, 5);
          this.game.onStyle?.('Perfect Dodge', 10);
          this.invuln = 0.9;
        }
      }
    }
    if (input.pressed('attack')) {
      if (this.action && this.action.type === 'attack' && this.action.t < this.action.dur * 0.75) {
        this.action.queued = true;
      } else this._attack();
    }
    if (input.pressed('strike') && !this._miniShot() && !this.game.tryInteract()) {
      const tgt = combat.findTarget(this.pos, this._aimDir(), 30);
      if (tgt) {
        // a web strike rips a riot shield away before the kick lands
        if (tgt.hasShield) combat.dropShield(tgt, _v3.subVectors(tgt.pos, this.pos).setY(0).normalize().clone(), true);
        this.action = { type: 'strike', t: 0, dur: 1.2, target: tgt, lock: true };
        if (this.state === 'swing') this.setState('air');
        this.rig.handWorld('R', _v3);
        this.webR.attach(_v3, tgt.chestPos());
        this.game.audio.zip();
      } else if (combat.vehicleTarget(this.pos, 30)) {
        combat.webVehicle(this);
      }
    }
    if (input.pressed('webShoot') && this.webShootCD <= 0 && this._miniShot()) this.webShootCD = 0.22;
    else if (input.pressed('webShoot') && this.webShootCD <= 0) {
      const tgt = combat.findTarget(this.pos, this._aimDir(), 32);
      this.webShootCD = 0.22;
      if (tgt) {
        combat.shootWeb(this, tgt);
        this.webPoseT = 0.25;
        this.game.audio.thwip();
      } else if (combat.vehicleTarget(this.pos, 30)) {
        combat.webVehicle(this);
      }
    }
  }

  /** Web bomb gadget: lobbed at the best target (or ahead), webs up everything in the blast. */
  throwBomb() {
    if (this.gadgetCD > 0 || this.respawnT > 0) return false;
    if (this.bombs <= 0) {
      this.game.hud.toast('Web bombs recharging…');
      this.game.audio.ui?.();
      return false;
    }
    this.bombs--;
    this.gadgetCD = 0.35;
    const tgt = this.game.combat.findTarget(this.pos, this._aimDir(), 28);
    let to;
    if (tgt) to = tgt.chestPos(new THREE.Vector3()).setY(tgt.pos.y + 0.4);
    else {
      const f = this.game.cam.forward(new THREE.Vector3());
      to = this.pos.clone().addScaledVector(f.setY(Math.min(f.y, 0.1)).normalize(), 16);
      to.y = Math.max(this.game.city.groundHeight(to.x, to.z, this.pos.y + 2), this.pos.y - 14);
    }
    this.rig.handWorld('R', _v3);
    this.game.combat.throwBomb(_v3.clone(), to);
    this.webPoseT = 0.3;
    this.game.audio.thwip();
    this.game.counters.bombs = (this.game.counters.bombs || 0) + 1;
    return true;
  }

  /** Web shot aimed at a mini-game target (drone, holo-targets). */
  _miniShot() {
    const aim = this._aimDir().normalize();
    const hit = this.game.story?.onWebShot(this.pos, aim) || this.game.minigames?.onWebShot(this.pos, aim);
    if (!hit) return false;
    this.game.audio.thwip();
    this.webPoseT = 0.25;
    if (this.state !== 'swing') {
      this.rig.handWorld('R', _v3);
      this.webR.attach(_v3, hit);
      this._miniWebT = 0.16;
    }
    return true;
  }

  _aimDir() {
    if (this.moveDir.lengthSq() > 0.04) return this.moveDir.clone();
    return this.game.cam.forward(new THREE.Vector3());
  }

  _attack() {
    const combat = this.game.combat;
    const tgt = combat.findTarget(this.pos, this._aimDir(), 10);
    const air = this.state === 'air' || this.state === 'swing';
    if (!tgt && air) {
      // air trick for style
      if (this.state === 'swing') return;
      if (this.animT - this.lastTrickT < 0.45) return;
      this.lastTrickT = this.animT;
      this.trickCount++;
      this.action = { type: 'trick', t: 0, dur: 0.6, n: this.trickCount, lock: false };
      this._startFlip(this.trickCount % 2 ? -1 : 1, 0.6, 1, this.trickCount % 3 === 0 ? 'y' : 'x');
      this.game.audio.whoosh(0.7);
      this.game.onStyle?.('Air Trick', 3);
      return;
    }
    this.combo = this.lastAttackT < 0.8 ? (this.combo + 1) % 4 : 0;
    this.lastAttackT = 0;
    this.action = { type: 'attack', t: 0, dur: this.combo === 3 ? 0.5 : 0.34, target: tgt, combo: this.combo, hit: false, lock: true };
    if (this.state === 'swing') this.setState('air');
    this.game.audio.swish();
  }

  _updateAction(dt) {
    const a = this.action;
    if (!a) return;
    a.t += dt;
    const combat = this.game.combat;
    const p = this.pos;
    if (a.type === 'attack') {
      const tgt = a.target;
      if (tgt && tgt.alive) {
        const to = _v.subVectors(tgt.pos, p);
        to.y = 0;
        const d = to.length();
        this.yaw = Math.atan2(to.x, to.z);
        const dy = tgt.pos.y - p.y;
        if (d > 1.5 && a.t < a.dur * 0.5) {
          // lunge to target
          const sp = Math.min(32, d / 0.1);
          this.vel.x = (to.x / d) * sp;
          this.vel.z = (to.z / d) * sp;
        } else {
          this.vel.x *= 0.5;
          this.vel.z *= 0.5;
        }
        // leap up at hovering targets (jetpack troopers)
        if (dy > 1.2 && a.t < a.dur * 0.6) {
          this.vel.y = Math.min(24, dy / 0.12);
          if (this.state === 'ground') this.setState('air');
          a.leap = true;
        }
        if (!a.hit && a.t > a.dur * 0.38 && d < 2.6 && Math.abs(tgt.pos.y - p.y) < 2.4) {
          a.hit = true;
          const heavy = a.combo === 3;
          combat.damageEnemy(tgt, (heavy ? 36 : 20) * this.stats.damage, _v2.copy(to).normalize(), heavy ? 'launch' : 'hit');
          this.gainFocus(0.12);
        }
      } else {
        this.vel.x *= 0.85;
        this.vel.z *= 0.85;
      }
      if (a.leap) this.vel.y -= G * 0.5 * dt;
      else if (this.state === 'air' || this.state === 'swing') this.vel.y = Math.max(this.vel.y, -2);
      else this.vel.y -= G * dt;
      const r = this._move(dt);
      if (r.landed && this.state !== 'ground') this.setState('ground');
      if (a.t >= a.dur) {
        this.action = null;
        if (a.queued) this._attack();
        else if (this.state !== 'ground') this.setState('air');
      }
    } else if (a.type === 'strike') {
      const tgt = a.target;
      if (!tgt || !tgt.alive) {
        this.action = null;
        this.webR.release();
        return;
      }
      const tp = tgt.pos;
      const to = _v.subVectors(tp, p);
      const d = to.length();
      this.yaw = Math.atan2(to.x, to.z);
      if (d < 1.6 || a.t > 0.9) {
        combat.damageEnemy(tgt, 30 * this.stats.damage, _v2.copy(to).setY(0).normalize(), 'launch');
        this.vel.set(-to.x / d * 6, 7, -to.z / d * 6);
        this.webR.release();
        this.action = null;
        this.setState('air');
        this._startFlip(1, 0.5);
        this.gainFocus(0.2);
        return;
      }
      to.divideScalar(d);
      this.vel.copy(to).multiplyScalar(36);
      this.pos.addScaledVector(this.vel, dt);
      this.rig.handWorld('R', _v3);
      this.webR.update(0, _v3, tgt.chestPos());
    } else if (a.type === 'dodge') {
      if (a.t >= a.dur) this.action = null;
    } else if (a.type === 'trick') {
      if (a.t >= a.dur || this.state !== 'air') this.action = null;
    } else if (a.type === 'finisher') {
      const tgt = a.target;
      if (tgt && tgt.alive) {
        const to = _v.subVectors(tgt.pos, p);
        to.y = 0;
        const d = to.length();
        this.yaw = Math.atan2(to.x, to.z);
        if (d > 1.4) {
          this.vel.x = (to.x / d) * 20;
          this.vel.z = (to.z / d) * 20;
        } else this.vel.x = this.vel.z = 0;
        this.vel.y -= G * dt;
        this._move(dt);
        if (!a.hit && a.t > 0.55) {
          a.hit = true;
          combat.damageEnemy(tgt, 999, to.normalize(), 'finisher');
          this.game.cam.shake(1);
        }
      }
      if (a.t >= a.dur) {
        this.action = null;
        this.setState('air');
      }
    } else if (a.type === 'takedown') {
      this.game.hideouts.updateTakedown(this, a, dt);
    } else if (a.type === 'hurt') {
      this.vel.y -= G * dt;
      const r = this._move(dt);
      if (r.landed) this.vel.x *= 0.8, this.vel.z *= 0.8;
      if (a.t >= a.dur) {
        this.action = null;
        this.setState(r.landed ? 'ground' : 'air');
      }
    }
  }

  takeHit(dmg, fromDir) {
    if (this.invuln > 0 || this.respawnT > 0) return false;
    dmg *= this.game.difficulty?.taken ?? 1;
    this.hp -= dmg;
    this.lastHurtT = 0;
    this.game.minigames?.onHeroHurt();
    this.game.story?.onHeroHurt();
    this.invuln = 0.5;
    this.game.audio.hurt();
    this.game.cam.shake(0.6);
    this.game.input.rumble(0.9, 0.6, 200);
    this.game.hud.damageFlash();
    if (this.state === 'swing' || this.state === 'perch' || this.state === 'wall' || this.state === 'zip') this.setState('air');
    this.action = { type: 'hurt', t: 0, dur: 0.4, lock: true };
    this.vel.x = fromDir.x * 7;
    this.vel.z = fromDir.z * 7;
    this.vel.y = 3;
    if (this.hp <= 0) {
      this.hp = 0;
      this.game.onHeroDown();
    }
    return true;
  }

  // ---------------------------------------------------------------- visuals
  _startFlip(dir, dur, turns = 1, axis = 'x') {
    this.flip = { t: 0, dur, dir, turns, axis };
  }

  _updateVisual(dt) {
    const rig = this.rig;
    const st = this.state;
    const v = this.vel;
    const sp = v.length();
    const sh = Math.hypot(v.x, v.z);
    let pose;
    let rate = 14;
    // body orientation target
    const up = _up.set(0, 1, 0);
    const fwd = _fwd.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    rig.setAim('L', null);
    rig.setAim('R', null);
    const a = this.action;
    if (this.respawnT > 0) {
      pose = Poses.fall(this.animT);
    } else if (a && a.type === 'attack') {
      pose = Poses.punch(a.combo, a.t / a.dur);
      rate = 26;
    } else if (a && a.type === 'strike') {
      pose = Poses.flyKick();
      rate = 20;
      fwd.subVectors(a.target.pos, this.pos).normalize();
    } else if (a && a.type === 'takedown') {
      if (a.kind === 'perch') {
        pose = this.state === 'perch' ? Poses.perch(this.animT) : Poses.jump();
        rig.setAim('R', _v.subVectors(a.target.chestPos(_v2), this.pos).normalize(), 1);
      } else pose = a.t < 0.5 ? Poses.flyKick() : Poses.punch(3, 0.6);
      rate = 20;
      fwd.subVectors(a.target.pos, this.pos).setY(0);
      if (fwd.lengthSq() < 0.01) fwd.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
      fwd.normalize();
    } else if (a && a.type === 'finisher') {
      pose = a.t < 0.5 ? Poses.jump() : Poses.punch(3, (a.t - 0.5) * 3);
      rate = 20;
    } else if (a && a.type === 'hurt') {
      pose = Poses.hurt(a.t);
      rate = 20;
    } else if (a && a.type === 'trick') {
      pose = Poses.trick(a.n, this.animT);
      rate = 16;
    } else if (a && a.type === 'dodge') {
      pose = Poses.jump();
      rate = 20;
    } else if (this.sling) {
      pose = Poses.slingshot(this.sling.t / 1.2);
      rate = 12;
    } else if (st === 'ground') {
      if (this.landT < 0.32) {
        pose = Poses.crouchLand();
        rate = 30;
      } else if (sh > 0.6) {
        const sprint = this.game.input.held('swing') && sh > 11;
        this.runPhase += dt * (4 + sh * 0.85);
        pose = Poses.run(this.runPhase, clamp(sh / 9, 0.3, 1), sprint ? 1 : 0);
        rate = 18;
      } else pose = Poses.heroIdle(this.animT);
    } else if (st === 'air' && this.gliding) {
      pose = Poses.glide(this.animT);
      // lie flat, head toward travel, chest to the ground; bank into turns
      const hv = _v3.set(v.x, 0, v.z);
      if (hv.lengthSq() > 0.5) up.copy(hv).normalize().multiplyScalar(0.94).setY(0.34).normalize();
      fwd.set(up.x * up.y, up.y * up.y - 1, up.z * up.y).normalize();
      rate = 8;
    } else if (st === 'air') {
      if (this.diving) {
        pose = Poses.dive(this.animT);
        if (sp > 1) up.copy(v).normalize();
        fwd.addScaledVector(up, -fwd.dot(up));
        if (fwd.lengthSq() < 0.01) fwd.set(0, 0, 1);
        fwd.normalize();
        rate = 8;
      } else if (this.zipPoseT > 0) {
        this.zipPoseT -= dt;
        pose = Poses.zip();
      } else if (v.y > 2) pose = Poses.jump();
      else pose = Poses.fall(this.animT);
    } else if (st === 'swing') {
      up.subVectors(this.anchor, this.pos).normalize();
      const vt = _v3.copy(v).addScaledVector(up, -v.dot(up));
      if (vt.lengthSq() > 0.5) fwd.copy(vt).normalize();
      else fwd.addScaledVector(up, -fwd.dot(up)).normalize();
      const rx = this.pos.x - this.anchor.x, rz = this.pos.z - this.anchor.z;
      const swingT = clamp(((rx * this.heading.x + rz * this.heading.z) / Math.max(4, this.ropeLen)) * 1.6, -1, 1);
      pose = Poses.swing(swingT, this.swingArm);
      rig.setAim(this.swingArm, up, 1);
      rate = 10;
    } else if (st === 'wall') {
      up.copy(this.wall.n);
      if (v.lengthSq() > 1) fwd.copy(v).normalize();
      else fwd.set(0, 1, 0);
      if (v.lengthSq() > 1) {
        this.runPhase += dt * (4 + sp * 0.8);
        pose = Poses.wallRun(this.runPhase);
      } else pose = Poses.perch(this.animT);
      rate = 16;
    } else if (st === 'zip') {
      pose = Poses.zip();
      const to = _v2.subVectors(this.zipTarget.pos, this.pos).normalize();
      fwd.set(to.x, 0, to.z);
      if (fwd.lengthSq() < 0.01) fwd.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
      fwd.normalize();
      rig.setAim('R', to, 1);
      rig.setAim('L', to, 1);
    } else if (st === 'perch') {
      pose = Poses.perch(this.animT);
    } else pose = Poses.idle(this.animT);
    if (this.webPoseT > 0) {
      this.webPoseT -= dt;
      rig.setAim('R', this.game.cam.forward(new THREE.Vector3()).setY(0.05).normalize(), 1);
    }
    rig.setPose(pose);

    // orientation
    if (Math.abs(fwd.dot(up)) > 0.98) fwd.set(up.y > 0.5 ? 0 : 1, 0, up.y > 0.5 ? 1 : 0);
    const x = new THREE.Vector3().crossVectors(up, fwd).normalize();
    const z = new THREE.Vector3().crossVectors(x, up).normalize();
    _m.makeBasis(x, up, z);
    _q.setFromRotationMatrix(_m);
    // lean into turns on ground at speed
    const orientRate = st === 'swing' ? 9 : st === 'ground' ? 16 : 10;
    this.quat.slerp(_q, 1 - Math.exp(-orientRate * dt));
    rig.root.quaternion.copy(this.quat);
    rig.root.position.set(this.pos.x, this.pos.y + 0.95, this.pos.z);

    // flips (applied to inner body)
    if (this.flip) {
      const fl = this.flip;
      fl.t += dt;
      const t = clamp(fl.t / fl.dur, 0, 1);
      const e = t < 1 ? 1 - Math.pow(1 - t, 2.2) : 1;
      const ang = e * Math.PI * 2 * fl.turns * fl.dir;
      rig.body.rotation.set(fl.axis === 'x' ? ang : 0, fl.axis === 'y' ? ang : 0, fl.axis === 'z' ? ang : 0);
      rig.body.position.set(0, -0.95, 0).applyEuler(rig.body.rotation);
      if (t >= 1) this.flip = null;
    } else {
      rig.body.rotation.set(0, 0, 0);
      rig.body.position.set(0, -0.95, 0);
    }
    rig.update(dt, rate);
    rig.root.updateMatrixWorld(true);
    if (this._miniWebT > 0 && (this._miniWebT -= dt) <= 0 && this.state !== 'swing') this.webR.release();
    this.wings.update(dt, this.gliding && st === 'air' && !this.flip, rig);
    // wind trails off the hands at speed
    const fast = st !== 'ground' && st !== 'perch' && st !== 'wall' && this.respawnT <= 0 ? clamp((sp - 24) / 26, 0, 1) : 0;
    const camPos = this.game.camera.position;
    this.trails[0].update(dt, rig.handWorld('L', _v3), fast, camPos);
    this.trails[1].update(dt, rig.handWorld('R', _v3), fast, camPos);

    // web lines follow hands
    const hR = rig.handWorld('R', new THREE.Vector3());
    const hL = rig.handWorld('L', new THREE.Vector3());
    if (st === 'swing') {
      (this.swingArm === 'R' ? this.webR : this.webL).update(dt, this.swingArm === 'R' ? hR : hL, this.anchor);
      (this.swingArm === 'R' ? this.webL : this.webR).update(dt, this.swingArm === 'R' ? hL : hR, null);
    } else if (st === 'zip') {
      this.webR.update(dt, hR, this.zipTarget.pos);
      this.webL.update(dt, hL, this.zipTarget.pos);
    } else if (this.sling && this._slingA) {
      this.webR.update(dt, hR, this._slingA);
      this.webL.update(dt, hL, this._slingB);
    } else if (!(this.action && this.action.type === 'strike')) {
      this.webR.update(dt, hR, null);
      this.webL.update(dt, hL, null);
    }
    void lerp;
  }

  get offIsland() {
    return Math.abs(this.pos.x) > ISLAND || Math.abs(this.pos.z) > ISLAND;
  }
}

// Thin camera-facing ribbon that follows a point (hands) while moving fast.
class SpeedTrail {
  constructor(scene, n = 22) {
    this.n = n;
    this.pts = Array.from({ length: n }, () => new THREE.Vector3());
    this.pos = new Float32Array(n * 2 * 3);
    const uvs = new Float32Array(n * 2 * 2);
    const idx = [];
    for (let i = 0; i < n; i++) {
      uvs.set([i / (n - 1), 0, i / (n - 1), 1], i * 4);
      if (i < n - 1) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(idx);
    this.strength = uniform(0);
    const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false });
    const age = uv().x;
    const across = abs(uv().y.mul(2).sub(1)).oneMinus();
    mat.colorNode = vec4(0.75, 0.92, 1.0, 1.0);
    mat.opacityNode = pow(age.oneMinus(), float(1.6)).mul(across).mul(this.strength).mul(0.22);
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 3;
    scene.add(this.mesh);
    this.k = 0;
    this.primed = false;
  }
  update(dt, p, k, camPos) {
    this.k = damp(this.k, k, k > this.k ? 6 : 3, dt);
    this.strength.value = this.k;
    if (this.k < 0.02) {
      this.mesh.visible = false;
      this.primed = false;
      return;
    }
    const P = this.pts;
    if (!this.primed) {
      for (const q of P) q.copy(p);
      this.primed = true;
    }
    for (let i = P.length - 1; i > 0; i--) P[i].copy(P[i - 1]);
    P[0].copy(p);
    const t = _tA, v = _tB, s = _tC;
    // cap the ribbon to a few metres and fade it out near the camera so it never smears across the view
    let len = 0;
    for (let i = 0; i < P.length; i++) {
      if (i > 0) {
        const seg = P[i].distanceTo(P[i - 1]);
        if (len + seg > 7) P[i].copy(P[i - 1]);
        else len += seg;
      }
      const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)];
      t.subVectors(a, b);
      v.subVectors(camPos, P[i]);
      const camD = v.length();
      s.crossVectors(t, v);
      const l = s.length();
      const w = 0.05 * (1 - i / P.length) * clamp((camD - 2.5) / 3, 0, 1);
      if (l > 1e-5) s.multiplyScalar(w / l);
      else s.set(0, 0, 0);
      this.pos.set([P[i].x - s.x, P[i].y - s.y, P[i].z - s.z, P[i].x + s.x, P[i].y + s.y, P[i].z + s.z], i * 6);
    }
    this.mesh.geometry.attributes.position.needsUpdate = true;
    this.mesh.visible = true;
  }
}
const _tA = new THREE.Vector3(), _tB = new THREE.Vector3(), _tC = new THREE.Vector3();

// Translucent web membranes between arms and body while gliding.
class WebWings {
  constructor(scene) {
    const geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(2 * 4 * 3);
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    const uv = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1]);
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6]);
    const mat = new THREE.MeshBasicMaterial({ color: 0x7ff9ee, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    scene.add(this.mesh);
    this.k = 0;
    this._a = new THREE.Vector3();
  }
  update(dt, on, rig) {
    this.k = damp(this.k, on ? 1 : 0, on ? 6 : 10, dt);
    this.mesh.material.opacity = this.k * 0.32;
    this.mesh.visible = this.k > 0.02;
    if (!this.mesh.visible) return;
    const j = rig.j, P = this.pos, a = this._a;
    const put = (i, v) => { P[i * 3] = v.x; P[i * 3 + 1] = v.y; P[i * 3 + 2] = v.z; };
    // per side: shoulder, hand, knee, hip
    const sides = [[j.shL, 'L', j.knL, j.thL], [j.shR, 'R', j.knR, j.thR]];
    sides.forEach(([sh, hs, kn, th], s) => {
      put(s * 4, sh.getWorldPosition(a));
      put(s * 4 + 1, rig.handWorld(hs, a));
      put(s * 4 + 2, kn.getWorldPosition(a));
      put(s * 4 + 3, th.getWorldPosition(a));
    });
    this.mesh.geometry.attributes.position.needsUpdate = true;
  }
}

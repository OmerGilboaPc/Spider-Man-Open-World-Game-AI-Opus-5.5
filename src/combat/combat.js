import * as THREE from 'three/webgpu';
import { Rig, Poses } from '../player/rig.js';
import { clamp, damp, dampAngle, mulberry32 } from '../core/utils.js';
import { glowTexture } from '../world/materials.js';

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
let enemySeed = 1;

class Enemy {
  constructor(game, pos, type) {
    this.game = game;
    this.type = type; // 'melee' | 'gun' | 'brute'
    const rng = mulberry32(enemySeed++ * 7919);
    this.rig = new Rig({ type: 'thug', rng, scale: type === 'brute' ? 1.25 : 1 });
    this.rig.body.position.y = 0;
    game.scene.add(this.rig.root);
    this.pos = pos.clone();
    this.vel = new THREE.Vector3();
    this.yaw = rng() * Math.PI * 2;
    this.maxHp = type === 'brute' ? 220 : type === 'gun' ? 60 : 80;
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
    if (type === 'gun') {
      const gun = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.1, 0.32), new THREE.MeshStandardMaterial({ color: 0x111111, metalness: 0.6, roughness: 0.4 }));
      gun.position.set(0, -0.32, 0.12);
      this.rig.j.elR.add(gun);
    }
    if (type === 'brute') {
      const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.0, 6), new THREE.MeshStandardMaterial({ color: 0x6a6a6a, metalness: 0.8, roughness: 0.3 }));
      pipe.position.set(0, -0.32, 0.4);
      pipe.rotation.x = Math.PI / 2;
      this.rig.j.elR.add(pipe);
    }
  }

  chestPos(out = new THREE.Vector3()) {
    return out.set(this.pos.x, this.pos.y + 1.25 * (this.type === 'brute' ? 1.25 : 1), this.pos.z);
  }

  dispose() {
    this.game.scene.remove(this.rig.root);
    if (this.laser) this.game.scene.remove(this.laser);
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
  }

  spawn(pos, type, group) {
    const e = new Enemy(this.game, pos, type);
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
      if (remain < window && e.pos.distanceTo(pos) < (e.type === 'gun' ? 40 : 4)) return true;
    }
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
    if (e.webbedT > 0) dmg *= 1.6;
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
      if (kind === 'finisher') game.fx.burst(cp, 50, { speed: 12, color: [0.3, 1, 0.95], size: 0.5, life: 0.6 });
      return;
    }
    if (e.state === 'windup' && (kind !== 'hit' || e.type !== 'brute')) {
      this._releaseToken(e);
    }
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
      if (e.alive && dist < 30 && Math.abs(dy) < 15) {
        activeNear++;
        focus.add(e.pos);
      }
      let pose;
      let rate = 12;
      if (e.webbedT > 0) {
        e.webbedT -= dt;
        e.cocoon.visible = true;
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
          const want = e.type === 'gun' ? 13 : e.type === 'brute' ? 2.6 : 2.2;
          const dirX = dist > 0.01 ? toP.x / dist : 0, dirZ = dist > 0.01 ? toP.z / dist : 0;
          let sp = 0;
          let mvx = 0, mvz = 0;
          if (dist > want + 1.5) {
            sp = e.type === 'brute' ? 4.2 : 5.5;
            mvx = dirX;
            mvz = dirZ;
          } else if (dist < want - 2 && e.type === 'gun') {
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
          pose = hsp > 0.5 ? Poses.run(e.animT * (4 + hsp), Math.min(1, hsp / 5)) : e.type === 'gun' ? Poses.aimGun() : Poses.idle(e.animT);
          e.cooldown -= dt;
          const inRange = e.type === 'gun' ? dist < 30 && player.state !== 'swing' || dist < 20 : dist < want + 1.2;
          if (e.cooldown <= 0 && inRange && Math.abs(dy) < 6 && player.respawnT <= 0) {
            const maxTokens = e.type === 'gun' ? 3 : 2;
            if (this.tokens < maxTokens) {
              this.tokens++;
              e.hasToken = true;
              e.state = 'windup';
              e.t = 0;
              e.windupDur = e.type === 'gun' ? 1.0 : e.type === 'brute' ? 0.85 : 0.6;
              e.vel.set(0, 0, 0);
              game.audio.sense();
            } else e.cooldown = 0.5 + Math.random();
          }
          break;
        }
        case 'windup': {
          e.yaw = dampAngle(e.yaw, Math.atan2(toP.x, toP.z), 10, dt);
          pose = e.type === 'gun' ? Poses.aimGun() : Poses.windup(e.t);
          const remain = e.windupDur - e.t;
          e.tele.visible = true;
          const pulse = 0.7 + 0.5 * Math.sin(e.t * 30);
          e.tele.scale.setScalar(0.6 + pulse * 0.5);
          e.tele.material.color.setHex(remain < 0.42 ? 0xff3322 : 0xffaa33);
          senseLevel = Math.max(senseLevel, remain < 0.42 ? 1 : 0.5);
          if (e.type === 'gun') {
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
            if (e.type === 'gun') {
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
        case 'attack': {
          pose = Poses.punch(e.type === 'brute' ? 3 : 0, e.t / 0.3);
          rate = 24;
          e.vel.multiplyScalar(Math.exp(-8 * dt));
          if (!e.didHit && e.t > 0.1) {
            e.didHit = true;
            if (dist < (e.type === 'brute' ? 3.2 : 2.6) && Math.abs(dy) < 2) {
              const dir = _v2.set(toP.x, 0, toP.z).normalize();
              player.takeHit(e.type === 'brute' ? 22 : 11, dir);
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
      // push out of buildings
      city.forBoxesNear(e.pos.x, e.pos.z, 1, (b) => {
        if (b.kind === 'walk') return;
        const r = 0.35;
        if (e.pos.x + r <= b.minX || e.pos.x - r >= b.maxX || e.pos.z + r <= b.minZ || e.pos.z - r >= b.maxZ) return;
        if (e.pos.y >= b.maxY - 0.6 || e.pos.y + 1.8 <= b.minY) return;
        const px1 = e.pos.x + r - b.minX, px2 = b.maxX - (e.pos.x - r);
        const pz1 = e.pos.z + r - b.minZ, pz2 = b.maxZ - (e.pos.z - r);
        const m = Math.min(px1, px2, pz1, pz2);
        if (m === px1) e.pos.x -= px1; else if (m === px2) e.pos.x += px2; else if (m === pz1) e.pos.z -= pz1; else e.pos.z += pz2;
      });
      const gy = city.groundHeight(e.pos.x, e.pos.z, e.pos.y + 0.6);
      if (e.state !== 'air' && e.state !== 'down') e.pos.y = gy;
      else if (e.pos.y < gy) e.pos.y = gy;
      if (e.pos.y < -50) {
        e.alive = false;
        e.removeT = 0.01;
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
          if (e.alive) {
            e.webHits++;
            game.fx.burst(tp, 10, { speed: 4, color: [0.9, 1, 1], size: 0.4, life: 0.4 });
            game.audio.hit(false);
            if (e.state === 'windup') {
              e.state = 'approach';
              e.tele.visible = false;
              if (e.laser) e.laser.visible = false;
              this._releaseToken(e);
            }
            if (e.webHits >= (e.type === 'brute' ? 5 : 3)) {
              e.webbedT = 7;
              e.state = 'approach';
              game.onStyle?.('Webbed Up', 5);
            }
          }
        } else p.pos.addScaledVector(to.divideScalar(d), p.speed * dt);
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

    player.inCombat = activeNear > 0;
    game.cam.combatFocus = activeNear > 0 ? focus.divideScalar(activeNear) : null;
    this.senseLevel = senseLevel;
  }
}

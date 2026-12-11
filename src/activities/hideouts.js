import * as THREE from 'three/webgpu';
import { DISTRICTS, Box } from '../world/city.js';
import { mulberry32, clamp, damp, dampAngle } from '../core/utils.js';
import { glowTexture } from '../world/materials.js';
import { Poses } from '../player/rig.js';
import { WebLine } from '../core/fx.js';

/**
 * Crew hideouts: rooftop bases run by the Static's crew, one per district.
 * Sneak in unseen and take guards down one at a time (perch takedowns from above,
 * web-strike takedowns from out of sight), or get spotted and fight off the reinforcements.
 * Guards patrol, build awareness when they see you and investigate what they saw.
 * Progress lives in save.hideouts = { id: { ghost } }.
 */

const NAMES = ['Rail Yard Roost', 'Cannery Roof', 'Greenhouse Den', 'Billboard Nest', 'Warehouse Loft', 'Penthouse Relay'];
const BARKS = {
  suspicious: ['Huh?', 'What was that?', 'Did something move?', 'Hello…?', 'Who’s there?'],
  search: ['I know I saw something.', 'Check the corners!', 'Come out, bug…', 'Keep your eyes open.'],
  body: ['Hey! Man down!', 'Who did this?!', 'He’s here somewhere!'],
  calm: ['Must’ve been a pigeon.', 'Nothing. Back to it.', 'Jumpy tonight…'],
  alarm: ['It’s Skyweaver! Hit the alarm!', 'Intruder! Get him!', 'He’s on the roof!'],
  idle: ['Static says the grid’s ours by Friday.', 'Cold up here.', 'Copper prices are insane.', 'Anyone got a light?', 'Shift change in ten.'],
};
const pick = (a) => a[Math.floor(Math.random() * a.length)];
let _fade = null;
/** Vertical alpha ramp: opaque at the lamp, clear at the far end of the beam. */
function fadeTexture() {
  if (_fade) return _fade;
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 64;
  const g = c.getContext('2d');
  const gr = g.createLinearGradient(0, 0, 0, 64);
  gr.addColorStop(0, '#fff');
  gr.addColorStop(0.35, '#777');
  gr.addColorStop(1, '#000');
  g.fillStyle = gr;
  g.fillRect(0, 0, 4, 64);
  _fade = new THREE.CanvasTexture(c);
  return _fade;
}
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _dir = new THREE.Vector3();

export class Hideouts {
  constructor(game) {
    this.game = game;
    const s = game.activities.save;
    this.save = s.hideouts ||= {};
    this.sites = [];
    this.takedown = null;
    this.hung = [];
    this.barks = [];
    this.time = 0;
    this.mats = {
      crate: new THREE.MeshStandardMaterial({ color: 0x6b5236, roughness: 0.85 }),
      crateDark: new THREE.MeshStandardMaterial({ color: 0x3a3f46, roughness: 0.6, metalness: 0.4 }),
      tarp: new THREE.MeshStandardMaterial({ color: 0x3b2a5c, roughness: 0.9 }),
      pole: new THREE.MeshStandardMaterial({ color: 0x2a2d33, roughness: 0.5, metalness: 0.7 }),
      lamp: new THREE.MeshStandardMaterial({ color: 0x222222, emissive: 0xfff1d0, emissiveIntensity: 3 }),
      crew: new THREE.MeshStandardMaterial({ color: 0x1a1024, emissive: 0xa060ff, emissiveIntensity: 2.4 }),
      cone: new THREE.MeshBasicMaterial({ color: 0xfff0cc, alphaMap: fadeTexture(), transparent: true, opacity: 0.06, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false }),
      pool: new THREE.MeshBasicMaterial({ color: 0xffe6b8, map: glowTexture(), transparent: true, opacity: 0.32, blending: THREE.AdditiveBlending, depthWrite: false }),
    };
    this._chooseSites();
  }

  // ---------------------------------------------------------------- setup
  _chooseSites() {
    const city = this.game.city;
    const act = this.game.activities;
    const rng = mulberry32(4242);
    const pass = (d, minW, maxH, gap) => city.buildings.filter((b) => {
      if (b.district !== d || b.landmark) return false;
      const t = b.top;
      const w = t.maxX - t.minX, dd = t.maxZ - t.minZ;
      if (w < minW || dd < minW || b.h < 14 || b.h > maxH) return false;
      for (const tw of act.towers) if (Math.hypot(tw.pos.x - b.cx, tw.pos.z - b.cz) < gap) return false;
      for (const sp of this.game.minigames?.spots || []) if (Math.hypot(sp.pos.x - b.cx, sp.pos.z - b.cz) < gap * 0.75) return false;
      return true;
    });
    for (let d = 0; d < DISTRICTS.length; d++) {
      let cands = pass(d, 24, 80, 90);
      if (!cands.length) cands = pass(d, 20, 130, 70);
      if (!cands.length) cands = pass(d, 16, 220, 50);
      if (!cands.length) continue;
      cands.sort((a, b) => (a.top.maxX - a.top.minX) * (a.top.maxZ - a.top.minZ) - (b.top.maxX - b.top.minX) * (b.top.maxZ - b.top.minZ));
      // one of the larger roofs, picked deterministically
      const b = cands[Math.floor(cands.length * (0.55 + rng() * 0.4))];
      const id = `h${d}`;
      const t = b.top;
      const site = {
        id, district: d, name: NAMES[d], level: 1 + (d % 3),
        rect: { x0: t.minX + 2.2, x1: t.maxX - 2.2, z0: t.minZ + 2.2, z1: t.maxZ - 2.2 },
        y: t.maxY,
        center: new THREE.Vector3((t.minX + t.maxX) / 2, t.maxY, (t.minZ + t.maxZ) / 2),
        state: 'dormant', guards: [], waves: 0, ghost: true, downs: 0, rng: mulberry32(900 + d * 77),
        group: `hideout-${id}`, lights: [], masts: [],
      };
      this._buildProps(site);
      this.sites.push(site);
    }
    this.game.post?.protect?.(this.game.scene);
  }

  _free(site, x, z, r) {
    let ok = true;
    this.game.city.forBoxesNear(x, z, r + 0.5, (b) => {
      if (b.kind === 'walk' || b.maxY <= site.y + 0.05 || b.minY > site.y + 8) return;
      if (x + r > b.minX && x - r < b.maxX && z + r > b.minZ && z - r < b.maxZ) ok = false;
    });
    return ok;
  }

  _buildProps(site) {
    const city = this.game.city;
    const rng = site.rng;
    const R = site.rect;
    const g = new THREE.Group();
    const M = this.mats;
    const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
    // crate stacks: cover from the guards' sight lines
    const n = 6 + Math.floor(rng() * 3);
    for (let k = 0, tries = 0; k < n && tries < 60; tries++) {
      const sx = 1.4 + rng() * 1.2, sz = 1.4 + rng() * 1.2;
      const x = R.x0 + 2 + rng() * (R.x1 - R.x0 - 4), z = R.z0 + 2 + rng() * (R.z1 - R.z0 - 4);
      if (!this._free(site, x, z, Math.max(sx, sz) * 0.7 + 0.6)) continue;
      const tall = rng() < 0.45;
      const h = tall ? 2.4 : 1.3 + rng() * 0.3;
      const m = new THREE.Mesh(box(sx, h, sz), rng() < 0.6 ? M.crate : M.crateDark);
      m.position.set(x, site.y + h / 2, z);
      m.rotation.y = 0;
      m.castShadow = m.receiveShadow = true;
      g.add(m);
      if (tall) {
        // a lid strap so stacked crates read as two
        const strap = new THREE.Mesh(box(sx + 0.04, 0.08, sz + 0.04), M.pole);
        strap.position.set(x, site.y + h / 2, z);
        g.add(strap);
      }
      city.addBox(new Box(x - sx / 2, site.y, z - sz / 2, x + sx / 2, site.y + h, z + sz / 2, 'prop'));
      k++;
    }
    // tarp shelter with a crew console
    {
      const x = (R.x0 + R.x1) / 2 + (rng() - 0.5) * 6, z = (R.z0 + R.z1) / 2 + (rng() - 0.5) * 6;
      if (this._free(site, x, z, 2.5)) {
        const tarp = new THREE.Mesh(box(4.2, 0.08, 3.2), M.tarp);
        tarp.position.set(x, site.y + 2.5, z);
        tarp.rotation.z = 0.08;
        g.add(tarp);
        for (const [ox, oz] of [[-2, -1.5], [2, -1.5], [-2, 1.5], [2, 1.5]]) {
          const p = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.5, 6), M.pole);
          p.position.set(x + ox, site.y + 1.25, z + oz);
          g.add(p);
        }
        const con = new THREE.Mesh(box(1.4, 1.0, 0.7), M.crateDark);
        con.position.set(x, site.y + 0.5, z);
        g.add(con);
        const scr = new THREE.Mesh(box(1.1, 0.5, 0.04), M.crew);
        scr.position.set(x, site.y + 1.25, z - 0.2);
        scr.rotation.x = -0.3;
        g.add(scr);
        city.addBox(new Box(x - 0.7, site.y, z - 0.35, x + 0.7, site.y + 1, z + 0.35, 'prop'));
      }
    }
    // floodlight masts at two corners: they light the roof and give a perch above the guards
    const corners = [[R.x0 + 0.8, R.z0 + 0.8], [R.x1 - 0.8, R.z1 - 0.8], [R.x1 - 0.8, R.z0 + 0.8], [R.x0 + 0.8, R.z1 - 0.8]];
    const picks = rng() < 0.5 ? [0, 1] : [2, 3];
    for (const i of picks) {
      const [x, z] = corners[i];
      const H = 8.5;
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.18, H, 8), M.pole);
      pole.position.set(x, site.y + H / 2, z);
      pole.castShadow = true;
      g.add(pole);
      const plat = new THREE.Mesh(box(1.4, 0.12, 1.4), M.pole);
      plat.position.set(x, site.y + H, z);
      g.add(plat);
      const cx = (R.x0 + R.x1) / 2, cz = (R.z0 + R.z1) / 2;
      const yaw = Math.atan2(cx - x, cz - z);
      const head = new THREE.Group();
      head.position.set(x, site.y + H - 0.5, z);
      head.rotation.y = yaw;
      const lampBox = new THREE.Mesh(box(0.9, 0.5, 0.3), M.pole);
      head.add(lampBox);
      const face = new THREE.Mesh(box(0.8, 0.4, 0.04), M.lamp);
      face.position.z = 0.17;
      head.add(face);
      // soft light cone toward the roof centre
      const coneGeo = new THREE.ConeGeometry(4.5, 11, 20, 1, true);
      coneGeo.translate(0, -5.5, 0);
      const cone = new THREE.Mesh(coneGeo, M.cone);
      cone.rotation.x = -1.05; // the cone's axis tilts from straight down toward the roof centre
      cone.position.z = 0.2;
      head.add(cone);
      const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0xfff0cc, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending }));
      glow.scale.setScalar(2.4);
      glow.position.z = 0.3;
      head.add(glow);
      g.add(head);
      // pool of light where the beam lands
      const pool = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), M.pool);
      pool.rotation.x = -Math.PI / 2;
      const land = Math.min(15, Math.hypot(cx - x, cz - z) * 0.7);
      pool.position.set(x + Math.sin(yaw) * land, site.y + 0.06, z + Math.cos(yaw) * land);
      pool.scale.set(11, 11, 1);
      g.add(pool);
      site.lights.push({ face, cone, glow, pool, head });
      city.addBox(new Box(x - 0.2, site.y, z - 0.2, x + 0.2, site.y + H, z + 0.2, 'prop'));
      city.addPerch(x, site.y + H + 0.1, z, 'mast');
      site.masts.push(new THREE.Vector3(x, site.y + H + 0.1, z));
    }
    // the Static's relay: a dish on a tripod with a pulsing violet beacon
    {
      const x = R.x0 + 3 + rng() * (R.x1 - R.x0 - 6), z = R.z0 + 3 + rng() * (R.z1 - R.z0 - 6);
      const dish = new THREE.Mesh(new THREE.SphereGeometry(0.9, 16, 8, 0, Math.PI * 2, 0, 0.9), M.crateDark);
      dish.position.set(x, site.y + 2.2, z);
      dish.rotation.x = -0.9;
      g.add(dish);
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 2.2, 6), M.pole);
      mast.position.set(x, site.y + 1.1, z);
      g.add(mast);
      const bea = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0xb070ff, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending }));
      bea.scale.setScalar(1.2);
      bea.position.set(x, site.y + 3.3, z);
      g.add(bea);
      site.beacon = bea;
    }
    g.visible = false;
    this.game.scene.add(g);
    site.props = g;
  }

  // ---------------------------------------------------------------- guards
  _spawnGuards(site) {
    const game = this.game;
    const rng = mulberry32(Math.floor(Math.random() * 1e9));
    const R = site.rect;
    // fewer guards on small roofs
    const area = (R.x1 - R.x0) * (R.z1 - R.z0);
    const n = Math.max(4, Math.min(5 + site.level, Math.round(area / 110)));
    const types = [];
    for (let i = 0; i < n; i++) types.push(i < 2 ? 'gun' : i === 2 && site.level >= 2 ? 'brute' : 'melee');
    const rndPt = () => {
      for (let k = 0; k < 30; k++) {
        const x = R.x0 + 1 + rng() * (R.x1 - R.x0 - 2), z = R.z0 + 1 + rng() * (R.z1 - R.z0 - 2);
        if (this._free(site, x, z, 0.7)) return new THREE.Vector3(x, site.y, z);
      }
      return site.center.clone();
    };
    site.guards = [];
    for (const type of types) {
      const start = rndPt();
      const path = [start];
      // patrol loops of 2–3 points; some guards stand watch instead
      const watch = rng() < 0.3;
      if (!watch) for (let k = 0, m = 1 + Math.floor(rng() * 2); k < m; k++) path.push(rndPt());
      const e = game.combat.spawn(start, type, site.group);
      e.pos.y = site.y;
      e.state = 'patrol';
      e.guard = { site, path, wp: path.length > 1 ? 1 : 0, wait: rng() * 2, aware: 0, canSee: false, seeT: 0, lastSeen: new THREE.Vector3(), investigate: null, invT: 0, look: rng() * Math.PI * 2, checkT: rng() * 0.12, barkT: 3 + rng() * 8, noticed: new Set() };
      e.yaw = e.guard.look;
      site.guards.push(e);
    }
    site.state = 'stealth';
    site.ghost = true;
    site.downs = 0;
    site.waves = 0;
    site.props.visible = true;
  }

  _despawn(site) {
    for (const e of site.guards) if (e.removeT < 0) e.removeT = 0.01;
    for (const e of this.game.combat.enemies) if (e.group === site.group && e.removeT < 0) e.removeT = 0.01;
    for (let i = this.hung.length - 1; i >= 0; i--) {
      const h = this.hung[i];
      if (h.site !== site) continue;
      h.line.release();
      h.line.update(1);
      this.game.scene.remove(h.line.core, h.line.glow);
      this.hung.splice(i, 1);
    }
    site.guards = [];
    site.state = this.save[site.id] ? 'cleared' : 'dormant';
  }

  _night() {
    return this.game.env.hours < 6.2 || this.game.env.hours > 19.6;
  }

  /** Can this guard see the hero right now? */
  _canSee(e, target = this.game.player.pos, chestY = 1.2) {
    const p = target;
    const dx = p.x - e.pos.x, dz = p.z - e.pos.z, dy = p.y - e.pos.y;
    const d = Math.hypot(dx, dz);
    const player = this.game.player;
    const range = (this._night() ? 18 : 24) * (e.guard.aware > 0.3 ? 1.2 : 1);
    if (d > range) return false;
    const airborne = player.state === 'air' || player.state === 'swing' || player.state === 'zip';
    // guards don't look up: perches and high ledges are safe unless you drop right next to them
    if (dy > 3.2 && !(airborne && d < 9 && dy < 8)) return false;
    if (dy < -3) return false;
    if (d > 2.2) {
      const c = (dx * Math.sin(e.yaw) + dz * Math.cos(e.yaw)) / d;
      if (c < (e.guard.aware > 0.3 ? 0.35 : 0.57)) return false;
    }
    // line of sight (crates, AC units and bulkheads block it)
    _v.set(e.pos.x, e.pos.y + 1.6 * e.scale, e.pos.z);
    _v2.set(p.x, p.y + chestY, p.z);
    _dir.subVectors(_v2, _v);
    const len = _dir.length();
    _dir.divideScalar(len);
    const hit = this.game.city.raycast(_v, _dir, len);
    return !hit || hit.t > len - 0.6;
  }

  _bark(e, text, kind = '') {
    this.game.hud.bark?.(e, text, kind);
  }

  /** Per-frame AI for a guard in a stealth hideout; returns its pose. Called from Combat.update. */
  updateGuard(e, dt) {
    const g = e.guard;
    const site = g.site;
    const player = this.game.player;
    g.checkT -= dt;
    if (g.checkT <= 0) {
      g.checkT = 0.1;
      g.canSee = player.respawnT <= 0 && this._canSee(e);
      // downed crew mates raise suspicion when spotted
      for (const o of site.guards) {
        if (o === e || o.alive || g.noticed.has(o) || o.state === 'takedown') continue;
        if (o.pos.distanceTo(e.pos) > 16) continue;
        if (!this._canSee(e, o.state === 'hung' ? _v3.copy(o.pos).setY(o.pos.y - 1.6) : o.pos, 0.4)) continue;
        g.noticed.add(o);
        g.aware = Math.max(g.aware, 0.75);
        g.investigate = o.state === 'hung' ? _v3.copy(o.pos).setY(site.y).clone() : o.pos.clone();
        g.invT = 7;
        this._bark(e, pick(BARKS.body), 'warn');
        this.game.audio.suspicious?.();
      }
    }
    if (g.canSee) {
      const d = Math.hypot(player.pos.x - e.pos.x, player.pos.z - e.pos.z);
      const range = this._night() ? 18 : 24;
      let rate = 0.35 + 1.15 * Math.pow(clamp(1 - d / range, 0, 1), 1.5);
      if (d < 5) rate *= 2.2;
      if (player.speed > 9 || player.state === 'air' || player.state === 'swing') rate *= 1.5;
      const before = g.aware;
      g.aware += rate * dt;
      g.lastSeen.copy(player.pos).setY(site.y);
      if (before < 0.3 && g.aware >= 0.3) {
        this._bark(e, pick(BARKS.suspicious), 'warn');
        this.game.audio.suspicious?.();
      }
      g.invT = 6;
      g.investigate = g.lastSeen.clone();
    } else if (g.aware > 0) {
      g.aware = Math.max(0, g.aware - (g.invT > 0 ? 0.08 : 0.22) * dt);
    }
    if (g.aware >= 1) {
      this.alarm(site, e);
      return Poses.aimGun();
    }
    // movement
    let tx = null, tz = null, sp = 1.25;
    if (g.invT > 0 && g.investigate) {
      g.invT -= dt;
      if (g.canSee || g.aware > 0.75) {
        // stop and stare
        e.yaw = dampAngle(e.yaw, Math.atan2(g.investigate.x - e.pos.x, g.investigate.z - e.pos.z), 5, dt);
      } else {
        tx = g.investigate.x;
        tz = g.investigate.z;
        sp = 1.9;
      }
      if (g.invT <= 0) {
        g.investigate = null;
        if (g.aware < 0.6) this._bark(e, pick(BARKS.calm));
      }
    } else if (g.path.length > 1) {
      if (g.wait > 0) {
        g.wait -= dt;
        e.yaw = dampAngle(e.yaw, g.look + Math.sin(this.time * 0.7 + e.animT) * 0.8, 2, dt);
      } else {
        const wp = g.path[g.wp];
        tx = wp.x;
        tz = wp.z;
      }
    } else {
      // sentry: slowly sweep the view
      e.yaw = dampAngle(e.yaw, g.look + Math.sin(this.time * 0.35 + e.animT * 0.3) * 1.1, 1.5, dt);
    }
    let moving = false;
    if (tx !== null) {
      const dx = tx - e.pos.x, dz = tz - e.pos.z;
      const d = Math.hypot(dx, dz);
      if (d < 0.6) {
        if (!g.investigate && g.path.length > 1) {
          g.wp = (g.wp + 1) % g.path.length;
          g.wait = 1.5 + Math.random() * 2.5;
          g.look = e.yaw;
        } else if (g.investigate) g.invT = Math.min(g.invT, 2.5);
        e.vel.x = e.vel.z = 0;
      } else {
        e.vel.x = damp(e.vel.x, (dx / d) * sp, 6, dt);
        e.vel.z = damp(e.vel.z, (dz / d) * sp, 6, dt);
        e.yaw = dampAngle(e.yaw, Math.atan2(dx, dz), 5, dt);
        moving = true;
      }
    } else {
      e.vel.x = damp(e.vel.x, 0, 8, dt);
      e.vel.z = damp(e.vel.z, 0, 8, dt);
    }
    // idle chatter
    g.barkT -= dt;
    if (g.barkT <= 0) {
      g.barkT = 10 + Math.random() * 14;
      if (g.aware < 0.1 && e.pos.distanceTo(player.pos) < 30) this._bark(e, pick(BARKS.idle));
    }
    if (moving) return Poses.run(e.animT * (sp > 1.5 ? 6 : 4.6), sp > 1.5 ? 0.45 : 0.32);
    return g.aware > 0.3 && e.type === 'gun' ? Poses.aimGun() : Poses.idle(e.animT);
  }

  /** The crew spots the hero: everyone fights and reinforcements drop in. */
  alarm(site, spotter) {
    if (site.state !== 'stealth') return;
    const game = this.game;
    site.state = 'alarm';
    site.ghost = false;
    site.waves = 1 + (site.level >= 2 ? 1 : 0);
    site.waveT = 2.5;
    for (const e of site.guards) {
      if (!e.alive) continue;
      e.guard.aware = 1;
      if (e.state === 'patrol') {
        e.state = 'approach';
        e.cooldown = 0.6 + Math.random();
      }
    }
    if (spotter) this._bark(spotter, pick(BARKS.alarm), 'alarm');
    game.hud.banner('SPOTTED', `${site.name} is on alert. Reinforcements incoming`, 'fail');
    game.audio.alarm?.();
    game.input.rumble(0.4, 0.4, 200);
    this.takedown = null;
  }

  _spawnWave(site) {
    const game = this.game;
    const R = site.rect;
    const n = 3 + site.level;
    for (let i = 0; i < n; i++) {
      const side = Math.floor(Math.random() * 4);
      const u = Math.random();
      const x = side === 0 ? R.x0 + 0.5 : side === 1 ? R.x1 - 0.5 : R.x0 + u * (R.x1 - R.x0);
      const z = side === 2 ? R.z0 + 0.5 : side === 3 ? R.z1 - 0.5 : R.z0 + u * (R.z1 - R.z0);
      const type = i === 0 && site.level >= 2 ? 'brute' : i === n - 1 && site.level >= 1 ? 'jet' : i % 4 === 2 ? 'shield' : i % 3 === 1 ? 'gun' : 'melee';
      const e = game.combat.spawn(new THREE.Vector3(x, site.y, z), type, site.group);
      // they zip-line in from above
      e.pos.y = site.y + 9 + Math.random() * 4;
      e.state = 'air';
      e.vel.set((site.center.x - x) * 0.15, -3, (site.center.z - z) * 0.15);
      e.cooldown = 1.5 + Math.random();
      e.guard = { site, aware: 1, reinforcement: true };
      site.guards.push(e);
      game.fx.burst(e.pos, 8, { speed: 3, color: [0.7, 0.5, 1], size: 0.4, life: 0.4 });
    }
    game.hud.toast(site.waves > 1 ? 'Reinforcements inbound!' : 'Final wave inbound!');
    game.audio.alert();
  }

  _clear(site) {
    const game = this.game;
    site.state = 'cleared';
    const prev = this.save[site.id];
    this.save[site.id] = { ghost: site.ghost || !!prev?.ghost };
    game.activities.persist();
    const xp = 350 + site.level * 50 + (site.ghost ? 250 : 0);
    if (site.ghost) game.hud.banner('GHOST', `${site.name} cleared without raising the alarm`, 'success');
    else game.hud.banner('HIDEOUT CLEARED', `${site.name} · the crew is out of business`, 'success');
    game.audio.success();
    game.activities.addXP(xp, site.ghost ? 'Ghost Hideout' : 'Hideout Cleared', true);
    game.feed?.event(site.ghost ? 'ghost' : 'hideout');
    for (const l of site.lights) {
      l.face.material = this.mats.pole;
      l.cone.visible = l.glow.visible = l.pool.visible = false;
      l.off = true;
    }
    site.beacon.visible = false;
    game.combat.clearGroup(site.group);
    game.trophies?.check();
    setTimeout(() => {
      for (let i = this.hung.length - 1; i >= 0; i--) {
        const h = this.hung[i];
        if (h.site !== site) continue;
        h.line.release();
        this.hung.splice(i, 1);
        setTimeout(() => game.scene.remove(h.line.core, h.line.glow), 400);
      }
    }, 6000);
  }

  // ---------------------------------------------------------------- takedowns
  _findTakedown() {
    const game = this.game;
    const player = game.player;
    if (player.action || player.respawnT > 0 || player.inCombat) return null;
    const camF = game.cam.forward(_v3);
    const fl = Math.hypot(camF.x, camF.z) || 1;
    let best = null, bestScore = 1e9;
    for (const site of this.sites) {
      if (site.state !== 'stealth') continue;
      if (site.center.distanceTo(player.pos) > 90) continue;
      for (const e of site.guards) {
        if (!e.alive || e.state !== 'patrol') continue;
        const dx = e.pos.x - player.pos.x, dz = e.pos.z - player.pos.z;
        const dy = player.pos.y - e.pos.y;
        const d = Math.hypot(dx, dz);
        let kind = null;
        if (dy >= 3.2 && dy < 32 && d < 20) kind = 'perch';
        else if (Math.abs(dy) < 3.2 && d < 16 && !e.guard.canSee && e.type !== 'brute') kind = 'strike';
        if (!kind) continue;
        const ang = d > 3 ? Math.acos(clamp((dx * camF.x + dz * camF.z) / (d * fl), -1, 1)) : 0;
        if (ang > 0.75) continue;
        const score = ang * 12 + d * 0.15 + (kind === 'perch' ? -0.5 : 0);
        if (score < bestScore) {
          bestScore = score;
          best = { e, kind };
        }
      }
    }
    if (!best) return null;
    // the web needs a clear line to the target
    _v.set(player.pos.x, player.pos.y + 1.2, player.pos.z);
    best.e.chestPos(_v2);
    _dir.subVectors(_v2, _v);
    const len = _dir.length();
    _dir.divideScalar(len);
    const hit = game.city.raycast(_v, _dir, len);
    if (hit && hit.t < len - 0.8) return null;
    return best;
  }

  /** Called from interact / web strike: starts the highlighted takedown. */
  tryTakedown() {
    const td = this.takedown;
    if (!td) return false;
    const game = this.game;
    const player = game.player;
    const e = td.e;
    e.alive = false;
    e.state = 'takedown';
    e.t = 0;
    e.vel.set(0, 0, 0);
    const a = { type: 'takedown', kind: td.kind, target: e, t: 0, lock: true, start: e.pos.clone(), anchor: player.pos.clone().setY(player.pos.y + 0.3), done: false };
    if (td.kind === 'perch') {
      // hang point: out from the perch toward the guard, low enough to dangle above the roof
      _dir.subVectors(e.pos, player.pos).setY(0);
      const hd = _dir.length();
      _dir.divideScalar(Math.max(hd, 0.01));
      const off = Math.min(hd, 3.2);
      // feet about 2.8 m up: the guard dangles head-down just above the roof
      a.hang = new THREE.Vector3(player.pos.x + _dir.x * off, Math.min(e.pos.y + 2.8, player.pos.y - 0.6), player.pos.z + _dir.z * off);
      player.vel.set(0, 0, 0);
    }
    player.action = a;
    if (player.state === 'swing') player.setState('air');
    game.setSlowmo(0.45, 0.55);
    game.audio.zip();
    this.takedown = null;
    return true;
  }

  /** Drives the hero (and the victim) through a takedown. Called from Player._updateAction. */
  updateTakedown(p, a, dt) {
    const game = this.game;
    const e = a.target;
    const hand = p.rig.handWorld('R', _v3);
    if (a.kind === 'perch') {
      p.vel.multiplyScalar(Math.exp(-10 * dt));
      if (p.state !== 'perch' && p.state !== 'ground' && p.state !== 'wall') p.pos.addScaledVector(p.vel, dt);
      p.yaw = dampAngle(p.yaw, Math.atan2(e.pos.x - p.pos.x, e.pos.z - p.pos.z), 12, dt);
      if (a.t < 0.12) {
        if (!a.shot) {
          a.shot = true;
          p.webR.attach(hand, e.chestPos(_v));
          game.audio.thwip();
        }
        p.webR.update(0, hand, e.chestPos(_v));
      } else if (a.t < 0.62) {
        const k = (a.t - 0.12) / 0.5;
        const s = k * k * (3 - 2 * k);
        e.pos.lerpVectors(a.start, a.hang, s);
        e.pos.y += Math.sin(k * Math.PI) * 1.2;
        e.yaw += dt * 8;
        p.webR.update(0, hand, e.chestPos(_v));
      } else if (!a.done) {
        a.done = true;
        e.pos.copy(a.hang);
        e.state = 'hung';
        e.webbedT = 1e6;
        p.webR.release();
        const line = new WebLine(game.scene);
        game.post?.protect?.(line.glow);
        line.attach(_v.copy(a.hang), _v2.set(a.hang.x, a.anchor.y + 0.2, a.hang.z));
        this.hung.push({ e, line, site: e.guard.site, top: _v2.clone(), sw: Math.random() * 6 });
        this._takenDown(e, 'Perch Takedown');
      }
      if (a.t > 0.8) {
        p.action = null;
        if (p.state !== 'perch' && p.state !== 'ground' && p.state !== 'wall') p.setState('air');
      }
      return;
    }
    // web-strike takedown: zip in, knock out, web them to the roof
    const to = _v.subVectors(e.pos, p.pos);
    const d = to.length();
    p.yaw = Math.atan2(to.x, to.z);
    if (!a.shot) {
      a.shot = true;
      p.webR.attach(hand, e.chestPos(_v2));
    }
    if (d < 1.5 || a.t > 0.9) {
      to.setY(0).normalize();
      e.state = 'down';
      e.webbedT = 1e6;
      e.vel.set(to.x * 4, 2.5, to.z * 4);
      e.t = 0;
      game.fx.burst(e.chestPos(_v2), 24, { speed: 5, color: [0.92, 1, 1], size: 0.45, life: 0.5, drag: 4 });
      p.webR.release();
      p.vel.set(-to.x * 5, 6, -to.z * 5);
      p.action = null;
      p.setState('air');
      p._startFlip(1, 0.5);
      this._takenDown(e, 'Stealth Takedown');
      return;
    }
    to.divideScalar(d);
    p.vel.copy(to).multiplyScalar(32);
    p.pos.addScaledVector(p.vel, dt);
    p.webR.update(0, hand, e.chestPos(_v2));
  }

  _takenDown(e, label) {
    const game = this.game;
    const site = e.guard.site;
    site.downs++;
    game.audio.takedown?.();
    game.audio.hit(true);
    game.cam.shake(0.3);
    game.input.rumble(0.5, 0.6, 120);
    game.onStyle?.(label, 12);
    game.player.gainFocus(0.35);
    game.counters.takedowns = (game.counters.takedowns || 0) + 1;
    this.save.takedowns = (this.save.takedowns || 0) + 1;
    // anyone who watched it happen gets suspicious
    for (const o of site.guards) {
      if (!o.alive || o === e || o.state !== 'patrol') continue;
      if (o.pos.distanceTo(e.pos) > 18) continue;
      if (this._canSee(o, e.pos, 1)) {
        o.guard.aware = Math.max(o.guard.aware, 0.7);
        o.guard.investigate = e.pos.clone().setY(site.y);
        o.guard.invT = 7;
        o.guard.noticed.add(e);
        this._bark(o, pick(BARKS.body), 'warn');
      }
    }
    const left = site.guards.filter((g) => g.alive).length;
    if (left > 0 && site.state === 'stealth') game.hud.toast(`${left} guard${left > 1 ? 's' : ''} left`);
  }

  // ---------------------------------------------------------------- update
  update(dt) {
    const game = this.game;
    const player = game.player;
    this.time += dt;
    const busy = game.story?.active || game.minigames?.active;
    for (const site of this.sites) {
      const d = Math.hypot(site.center.x - player.pos.x, site.center.z - player.pos.z);
      if (site.state === 'dormant' || site.state === 'cleared') {
        site.props.visible = d < 700;
        if (site.state === 'dormant' && d < 240 && !busy && game.activities.save.tutorial >= 6) this._spawnGuards(site);
        continue;
      }
      site.props.visible = true;
      if (site.beacon) site.beacon.material.opacity = 0.55 + 0.4 * Math.sin(this.time * 5);
      // a beam seen from inside is just a grey wash: fade the cones out near the camera
      for (const l of site.lights) if (!l.off) l.cone.visible = l.head.position.distanceTo(game.camera.position) > 9;
      if (site.state === 'stealth') {
        // open combat (hits, web shots, bombs) blows the cover
        const loud = site.guards.find((g) => g.alive && g.state !== 'patrol');
        if (loud) this.alarm(site, loud);
        if (d > 330) this._despawn(site);
        else if (site.guards.length && site.guards.every((g) => !g.alive && g.state !== 'takedown')) this._clear(site);
      } else if (site.state === 'alarm') {
        if (d > 220) {
          game.hud.toast(`${site.name}: the crew regrouped`);
          this._despawn(site);
          continue;
        }
        const alive = site.guards.filter((g) => g.alive).length;
        if (alive === 0) {
          if (site.waves > 0) {
            site.waveT -= dt;
            if (site.waveT <= 0) {
              this._spawnWave(site);
              site.waves--;
              site.waveT = 2.5;
            }
          } else this._clear(site);
        }
      }
    }
    // hung guards sway on their lines
    for (const h of this.hung) {
      h.sw += dt;
      h.e.rig.root.rotation.z = Math.sin(h.sw * 1.7) * 0.08;
      h.line.update(dt, _v.copy(h.e.pos), h.top);
    }
    this.takedown = this._findTakedown();
    // floating barks
    for (let i = this.barks.length - 1; i >= 0; i--) if ((this.barks[i].t -= dt) <= 0) this.barks.splice(i, 1);
  }

  // ---------------------------------------------------------------- queries
  near(pos, r = 150) {
    let best = null, bd = r;
    for (const s of this.sites) {
      if (s.state === 'cleared' || s.state === 'dormant') continue;
      const d = Math.hypot(s.center.x - pos.x, s.center.z - pos.z);
      if (d < bd) {
        bd = d;
        best = s;
      }
    }
    return best;
  }

  objective() {
    const s = this.near(this.game.player.pos, 140);
    if (!s) return null;
    const left = s.guards.filter((g) => g.alive || g.state === 'takedown').length;
    if (s.state === 'alarm') return { text: `Fight off the ${s.name} crew`, sub: `${left} left${s.waves ? ` · ${s.waves} wave${s.waves > 1 ? 's' : ''} incoming` : ''}`, target: s.center };
    const alerted = s.guards.some((g) => g.alive && g.guard?.aware > 0.3);
    return {
      text: `Clear the ${s.name} hideout`,
      sub: `${left} guards · ${alerted ? '<b class="warn">Suspicious</b>' : 'Undetected'} · Perch above guards or strike unseen for takedowns`,
      target: s.center,
    };
  }

  mapIcons(icons) {
    const act = this.game.activities;
    for (const s of this.sites) {
      const done = !!this.save[s.id];
      if (!done && !act.districtRevealed(s.district)) continue;
      icons.push({ x: s.center.x, z: s.center.z, type: 'hideout', got: done, ghost: this.save[s.id]?.ghost, label: `${s.name} (${DISTRICTS[s.district].name})` });
    }
  }

  journal() {
    return this.sites.map((s) => {
      const r = this.save[s.id];
      return {
        label: `${s.name} · ${DISTRICTS[s.district].name}`,
        right: r ? (r.ghost ? '<span class="medal GOLD">GHOST</span>' : '<span class="medal SILVER">CLEARED</span>') : '—',
        desc: `Crew hideout, threat level ${'●'.repeat(s.level)}${'○'.repeat(3 - s.level)}. Clear it without being spotted for a Ghost rating.`,
        waypoint: s.center,
        cls: r ? 'done' : '',
      };
    });
  }

  get cleared() {
    return Object.keys(this.save).filter((k) => k.startsWith('h')).length;
  }
  get ghosts() {
    return Object.entries(this.save).filter(([k, v]) => k.startsWith('h') && v.ghost).length;
  }
}

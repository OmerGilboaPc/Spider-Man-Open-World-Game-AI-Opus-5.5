import * as THREE from 'three/webgpu';
import { glowTexture } from '../world/materials.js';

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();

const ICONS = {
  bomb: '<circle cx="12" cy="12" r="5"/><path d="M12 2v5M12 17v5M2 12h5M17 12h5M5 5l3.5 3.5M15.5 15.5L19 19M19 5l-3.5 3.5M8.5 15.5L5 19"/>',
  shock: '<path d="M13.5 2L5 13.5h6L10 22l9-12h-6.2z"/>',
  mine: '<circle cx="12" cy="15" r="4.5"/><path d="M3 19.5h18M12 10.5V3M8 5l4-2.5L16 5"/>',
  impact: '<circle cx="8.5" cy="12" r="4.5"/><path d="M14 12h7.5M18 8.5l3.5 3.5-3.5 3.5M2.5 5v14"/>',
};

/** Gadget wheel slots: up, right, down, left. */
export const GADGETS = [
  { id: 'bomb', name: 'Web Bomb', level: 1, max: 2, reload: 12, desc: 'Lobbed web grenade. Webs up every enemy in the blast.' },
  { id: 'shock', name: 'Electric Web', level: 3, max: 2, reload: 10, desc: 'Shocks a target and arcs to three more. Stuns, knocks shields loose and grounds jetpacks.' },
  { id: 'mine', name: 'Trip Mine', level: 5, max: 2, reload: 14, desc: 'Place a mine. The first enemy to step close yanks everyone nearby together and webs them up. Silent in stealth.' },
  { id: 'impact', name: 'Impact Web', level: 7, max: 3, reload: 8, desc: 'Heavy web shot that blasts an enemy back and pins them to the nearest wall.' },
];
export const gadgetIcon = (id) => `<svg viewBox="0 0 24 24">${ICONS[id]}</svg>`;

export class Gadgets {
  constructor(game) {
    this.game = game;
    this.sel = 0;
    this.ch = { shock: 2, mine: 2, impact: 3 };
    this.rt = { shock: 0, mine: 0, impact: 0 };
    this.shots = [];
    this.mines = [];
    this.arcs = [];
    this.tethers = [];
    this.holdT = -1;
    this.wheelOpen = false;
    this.pick = { x: 0, y: 0 };
    this.hover = -1;
    this.cd = 0;

    this.shotGeo = new THREE.IcosahedronGeometry(0.2, 1);
    this.shockMat = new THREE.MeshBasicMaterial({ color: 0xbff4ff });
    this.impactMat = new THREE.MeshStandardMaterial({ color: 0xf4fbff, emissive: 0x38f5e2, emissiveIntensity: 0.8, roughness: 0.5 });
    this.mineGeo = new THREE.CylinderGeometry(0.2, 0.26, 0.1, 18);
    this.mineMat = new THREE.MeshStandardMaterial({ color: 0x1c2229, metalness: 0.8, roughness: 0.35 });
    this.mineLight = new THREE.MeshBasicMaterial({ color: 0x38f5e2 });
    this.segGeo = new THREE.BoxGeometry(1, 1, 1);
    this.segGeo.translate(0, 0, 0.5);
    this.arcMat = new THREE.MeshBasicMaterial({ color: 0x8fe4ff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
    this.tetherMat = new THREE.MeshBasicMaterial({ color: 0xeefcff });
    this.glowMat = new THREE.SpriteMaterial({ map: glowTexture(), color: 0x6fe8ff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
    this._buildWheel();
  }

  // ---------------------------------------------------------------- state
  get level() {
    return this.game.activities?.save.level || 1;
  }
  unlocked(i) {
    return this.level >= GADGETS[i].level;
  }
  max(id) {
    const st = this.game.player.stats;
    if (id === 'bomb') return st.bombMax;
    return GADGETS.find((g) => g.id === id).max + (st.bombMax - 2);
  }
  reload(id) {
    const st = this.game.player.stats;
    if (id === 'bomb') return st.bombReload;
    return GADGETS.find((g) => g.id === id).reload * (st.bombReload / 12);
  }
  charges(id) {
    return id === 'bomb' ? this.game.player.bombs : this.ch[id];
  }
  frac(id) {
    const p = this.game.player;
    if (this.charges(id) >= this.max(id)) return 1;
    return (id === 'bomb' ? p.bombT : this.rt[id]) / this.reload(id);
  }
  refill() {
    for (const id of Object.keys(this.ch)) this.ch[id] = this.max(id);
  }
  /** What the HUD widget shows. */
  hudState() {
    const g = GADGETS[this.sel];
    return { id: g.id, n: this.charges(g.id), max: this.max(g.id), frac: this.frac(g.id) };
  }

  // ---------------------------------------------------------------- input
  /** Called once per frame before the player update; may consume look/move input while the wheel is open. */
  input(dt) {
    const game = this.game;
    const input = game.input;
    const p = game.player;
    for (let k = 0; k < 4; k++) {
      if (input.pressed('g' + (k + 1))) this.select(k, true);
    }
    if (game.mode !== 'play' || p.respawnT > 0 || game.story?.cutscene) {
      if (this.wheelOpen) this._closeWheel(false);
      this.holdT = -1;
      return;
    }
    if (input.pressed('gadget')) {
      this.holdT = 0;
      this.pick.x = this.pick.y = 0;
    }
    if (this.holdT >= 0 && input.held('gadget')) {
      this.holdT += dt;
      if (!this.wheelOpen && this.holdT > 0.2) this._openWheel();
    }
    if (this.wheelOpen) {
      // aim the selector with the mouse, either stick or WASD
      const L = input.look;
      if (input.lookIsMouse) {
        this.pick.x += L.x * 3.2;
        this.pick.y -= L.y * 3.2;
      } else if (Math.hypot(L.x, L.y) > 0.6) {
        const m = Math.hypot(L.x, L.y);
        this.pick.x = L.x / m;
        this.pick.y = -L.y / m;
      }
      if (Math.hypot(input.move.x, input.move.y) > 0.5) {
        this.pick.x = input.move.x;
        this.pick.y = input.move.y;
      }
      const m = Math.hypot(this.pick.x, this.pick.y);
      if (m > 1.2) {
        this.pick.x *= 1.2 / m;
        this.pick.y *= 1.2 / m;
      }
      let hover = this.hover;
      if (m > 0.35) hover = ((Math.round(Math.atan2(this.pick.x, this.pick.y) / (Math.PI / 2)) % 4) + 4) % 4;
      if (hover !== this.hover) {
        this.hover = hover;
        if (hover >= 0) game.audio.ui?.();
        this._renderWheel();
      }
      game.setSlowmo(0.12, 0.12);
      L.x = L.y = 0;
      input.move.x = input.move.y = 0;
    }
    if (this.holdT >= 0 && !input.held('gadget')) {
      if (this.wheelOpen) this._closeWheel(true);
      else this.use();
      this.holdT = -1;
    }
  }

  select(i, announce) {
    if (!this.unlocked(i)) {
      if (announce) this.game.hud.toast(`${GADGETS[i].name} unlocks at level ${GADGETS[i].level}`);
      return false;
    }
    if (this.sel !== i && announce) this.game.hud.toast(`Gadget: ${GADGETS[i].name}`);
    this.sel = i;
    this.game.hud.gadgetPulse?.();
    return true;
  }

  // ---------------------------------------------------------------- firing
  use() {
    const game = this.game;
    const p = game.player;
    const g = GADGETS[this.sel];
    if (this.cd > 0 || p.respawnT > 0) return false;
    if (g.id === 'bomb') return p.throwBomb();
    if (this.ch[g.id] <= 0) {
      game.hud.toast(`${g.name} recharging…`);
      game.audio.ui?.();
      return false;
    }
    const tgt = game.combat.findTarget(p.pos, p._aimDir(), g.id === 'mine' ? 22 : 34);
    if (g.id !== 'mine' && !tgt) {
      game.hud.toast('No target in range');
      return false;
    }
    this.ch[g.id]--;
    this.cd = 0.3;
    const hand = p.rig.handWorld('R', new THREE.Vector3());
    p.webPoseT = 0.3;
    game.audio.thwip();
    game.counters.gadgets = (game.counters.gadgets || 0) + 1;
    if (g.id === 'mine') this._throwMine(hand, tgt);
    else {
      const mesh = new THREE.Mesh(this.shotGeo, g.id === 'shock' ? this.shockMat : this.impactMat);
      mesh.position.copy(hand);
      mesh.scale.setScalar(g.id === 'impact' ? 1.3 : 0.8);
      game.scene.add(mesh);
      if (g.id === 'shock') {
        const glow = new THREE.Sprite(this.glowMat);
        glow.scale.setScalar(1.6);
        mesh.add(glow);
        game.post?.protect?.(mesh);
      }
      this.shots.push({ kind: g.id, mesh, pos: mesh.position, target: tgt, speed: g.id === 'impact' ? 85 : 60, life: 1.2, from: hand.clone() });
    }
    return true;
  }

  _throwMine(hand, tgt) {
    const game = this.game;
    const p = game.player;
    let to;
    if (tgt) to = tgt.pos.clone();
    else {
      const f = game.cam.forward(new THREE.Vector3()).setY(0).normalize();
      to = p.pos.clone().addScaledVector(f, 7);
    }
    to.y = game.city.groundHeight(to.x, to.z, Math.max(p.pos.y, to.y) + 2);
    const mesh = new THREE.Group();
    const body = new THREE.Mesh(this.mineGeo, this.mineMat);
    mesh.add(body);
    const light = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), this.mineLight);
    light.position.y = 0.07;
    mesh.add(light);
    const glow = new THREE.Sprite(this.glowMat);
    glow.scale.setScalar(0.9);
    glow.position.y = 0.1;
    mesh.add(glow);
    mesh.position.copy(hand);
    game.scene.add(mesh);
    game.post?.protect?.(mesh);
    if (this.mines.length >= 2) this._removeMine(this.mines[0]);
    this.mines.push({ mesh, from: hand.clone(), to, t: 0, fly: Math.min(0.55, 0.15 + hand.distanceTo(to) / 40), armed: false, life: 45, glow, light });
  }

  _removeMine(m) {
    this.game.scene.remove(m.mesh);
    m.light.geometry.dispose();
    this.mines.splice(this.mines.indexOf(m), 1);
  }

  // ---------------------------------------------------------------- effects
  _shockHit(e0) {
    const game = this.game;
    const combat = game.combat;
    const chain = [e0];
    let last = e0;
    while (chain.length < 4) {
      let best = null, bd = 8 * 8;
      for (const o of combat.enemies) {
        if (!o.alive || chain.includes(o) || o.state === 'hung') continue;
        const d = o.pos.distanceToSquared(last.pos);
        if (d < bd) {
          bd = d;
          best = o;
        }
      }
      if (!best) break;
      chain.push(best);
      last = best;
    }
    let prev = game.player.rig.handWorld('R', new THREE.Vector3());
    for (const e of chain) {
      const cp = e.chestPos(new THREE.Vector3());
      this._arc(prev, cp, 0.35);
      combat.stun(e, 2.8, _v.subVectors(cp, prev).setY(0).normalize());
      game.fx.burst(cp, 16, { speed: 7, color: [0.6, 0.9, 1], size: 0.35, life: 0.3, drag: 5 });
      prev = cp;
    }
    game.audio.zap?.();
    game.cam.shake(0.35);
    game.input.rumble(0.4, 0.8, 160);
    game.onStyle?.(chain.length > 1 ? `Electric Web ×${chain.length}` : 'Electric Web', 4 + chain.length * 3);
    game.trophies?.note('g_shock');
  }

  _impactHit(e, dir) {
    const game = this.game;
    game.combat.impact(e, dir);
    game.audio.impact?.();
    game.fx.burst(e.chestPos(_v), 26, { speed: 9, color: [0.95, 1, 1], size: 0.45, life: 0.45, drag: 4 });
    game.trophies?.note('g_impact');
  }

  _trigger(m) {
    const game = this.game;
    const combat = game.combat;
    const pos = m.mesh.position;
    const caught = combat.enemies
      .filter((o) => o.alive && !o.boss && o.state !== 'hung' && o.pos.distanceTo(pos) < 7.5 && Math.abs(o.pos.y - pos.y) < 3)
      .sort((a, b) => a.pos.distanceTo(pos) - b.pos.distanceTo(pos))
      .slice(0, 4);
    if (!caught.length) return false;
    for (const e of caught) {
      const seg = new THREE.Mesh(this.segGeo, this.tetherMat);
      game.scene.add(seg);
      const stealth = e.state === 'patrol';
      combat.tetherStart(e);
      this.tethers.push({ e, seg, from: pos.clone().setY(pos.y + 0.1), t: 0, start: e.pos.clone(), stealth });
    }
    game.fx.burst(pos.clone().setY(pos.y + 0.3), 30, { speed: 6, up: 2, color: [0.9, 1, 1], size: 0.4, life: 0.4, drag: 4 });
    game.audio.tether?.();
    game.cam.shake(0.3);
    if (caught.length > 1) game.onStyle?.(`Trip Mine ×${caught.length}`, 5 + caught.length * 3);
    game.trophies?.note('g_mine');
    this._removeMine(m);
    return true;
  }

  /** Jagged lightning between two points, re-jittered every frame until it fades. */
  _arc(a, b, life) {
    const segs = [];
    for (let i = 0; i < 7; i++) {
      const s = new THREE.Mesh(this.segGeo, this.arcMat);
      this.game.scene.add(s);
      segs.push(s);
    }
    this.game.post?.protect?.(segs[0]);
    this.arcs.push({ a: a.clone(), b: b.clone(), segs, life, t: 0 });
  }

  _seg(mesh, a, b, w) {
    mesh.position.copy(a);
    const d = a.distanceTo(b);
    if (d < 1e-4) return;
    mesh.lookAt(b);
    mesh.scale.set(w, w, d);
  }

  // ---------------------------------------------------------------- update
  update(dt) {
    const game = this.game;
    const p = game.player;
    this.cd -= dt;
    // recharge
    for (const id of Object.keys(this.ch)) {
      const mx = this.max(id);
      if (this.ch[id] < mx) {
        this.rt[id] += dt;
        if (this.rt[id] >= this.reload(id)) {
          this.rt[id] = 0;
          this.ch[id]++;
        }
      } else {
        this.ch[id] = Math.min(this.ch[id], mx);
        this.rt[id] = 0;
      }
    }

    // shots home in on their targets
    for (let i = this.shots.length - 1; i >= 0; i--) {
      const s = this.shots[i];
      s.life -= dt;
      const e = s.target;
      let dead = s.life <= 0 || !e || (!e.alive && s.kind === 'shock');
      if (!dead) {
        const tp = e.chestPos(_v2);
        const to = _v.subVectors(tp, s.pos);
        const d = to.length();
        if (d < s.speed * dt + 0.35) {
          dead = true;
          const dir = to.setY(0).normalize();
          if (s.kind === 'shock') this._shockHit(e);
          else this._impactHit(e, dir.clone());
        } else s.pos.addScaledVector(to.divideScalar(d), s.speed * dt);
        s.mesh.rotation.x += dt * 12;
        if (s.kind === 'shock' && Math.random() < 0.5) game.fx.burst(s.pos, 2, { speed: 3, color: [0.6, 0.9, 1], size: 0.2, life: 0.1 });
      }
      if (dead) {
        game.scene.remove(s.mesh);
        this.shots.splice(i, 1);
      }
    }

    // mines: fly, stick, arm, wait
    for (let i = this.mines.length - 1; i >= 0; i--) {
      const m = this.mines[i];
      m.t += dt;
      if (m.t < m.fly) {
        const k = m.t / m.fly;
        m.mesh.position.lerpVectors(m.from, m.to, k);
        m.mesh.position.y += Math.sin(k * Math.PI) * 1.6;
        m.mesh.rotation.x += dt * 10;
        continue;
      }
      if (!m.landed) {
        m.landed = true;
        m.mesh.position.copy(m.to).setY(m.to.y + 0.05);
        m.mesh.rotation.set(0, 0, 0);
        game.audio.land?.(0.25);
      }
      if (!m.armed && m.t > m.fly + 0.5) {
        m.armed = true;
        game.audio.mineArm?.();
      }
      const blink = m.armed ? (Math.sin(m.t * 9) > 0.6 ? 1 : 0.25) : 0.1;
      m.glow.scale.setScalar(0.5 + blink * 0.9);
      m.life -= dt;
      if (m.life <= 0) {
        this._removeMine(m);
        continue;
      }
      if (m.armed) {
        const pos = m.mesh.position;
        if (game.combat.enemies.some((o) => o.alive && !o.boss && o.pos.distanceTo(pos) < 3 && Math.abs(o.pos.y - pos.y) < 2.5)) this._trigger(m);
      }
    }

    // tethers reel enemies into the mine
    for (let i = this.tethers.length - 1; i >= 0; i--) {
      const t = this.tethers[i];
      t.t += dt;
      const e = t.e;
      const pull = Math.min(1, t.t / 0.32);
      if (t.t < 0.32) {
        const target = _v3.copy(t.from).addScaledVector(_v.subVectors(t.start, t.from).setY(0).normalize(), 0.9);
        e.pos.lerpVectors(t.start, target, pull * pull);
        e.pos.y = t.start.y + Math.sin(pull * Math.PI) * 0.8;
      } else if (!t.done) {
        t.done = true;
        game.combat.tetherEnd(e, t.stealth);
      }
      this._seg(t.seg, t.from, e.chestPos(_v2), 0.035);
      if (t.t > 1.4) {
        game.scene.remove(t.seg);
        this.tethers.splice(i, 1);
      }
    }

    // lightning
    for (let i = this.arcs.length - 1; i >= 0; i--) {
      const a = this.arcs[i];
      a.t += dt;
      const n = a.segs.length;
      let prev = a.a;
      const fade = 1 - a.t / a.life;
      for (let k = 0; k < n; k++) {
        const u = (k + 1) / n;
        const pt = _v.lerpVectors(a.a, a.b, u);
        if (k < n - 1) pt.add(_v2.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(0.9 * Math.sin(u * Math.PI) + 0.15));
        const next = pt.clone();
        this._seg(a.segs[k], prev, next, 0.03 + 0.04 * fade);
        prev = next;
      }
      if (a.t >= a.life) {
        for (const s of a.segs) game.scene.remove(s);
        this.arcs.splice(i, 1);
      }
    }
    if (this.wheelOpen) this._updateWheelBars();
  }

  /** Drop everything in flight (respawn, mission restart). */
  clear() {
    for (const s of this.shots) this.game.scene.remove(s.mesh);
    for (const m of [...this.mines]) this._removeMine(m);
    for (const t of this.tethers) this.game.scene.remove(t.seg);
    for (const a of this.arcs) for (const s of a.segs) this.game.scene.remove(s);
    this.shots = [];
    this.tethers = [];
    this.arcs = [];
  }

  // ---------------------------------------------------------------- wheel UI
  _buildWheel() {
    const el = document.createElement('div');
    el.id = 'gwheel';
    el.innerHTML = `<div class="gw-ring"></div>${GADGETS.map((g, i) => `<div class="gw-slot s${i}" data-i="${i}"><div class="gw-ic">${gadgetIcon(g.id)}</div><div class="gw-name">${g.name}</div><div class="gw-pips"></div></div>`).join('')}<div class="gw-center"><b></b><p></p><span class="gw-hint"></span></div>`;
    document.getElementById('hud')?.appendChild(el);
    this.wheelEl = el;
    el.querySelectorAll('.gw-slot').forEach((s) => {
      s.addEventListener('mouseenter', () => {
        this.hover = +s.dataset.i;
        this._renderWheel();
      });
    });
  }
  _openWheel() {
    this.wheelOpen = true;
    this.hover = -1;
    this.game.audio.wheel?.();
    this.wheelEl.classList.add('show');
    this._renderWheel();
  }
  _closeWheel(apply) {
    this.wheelOpen = false;
    this.wheelEl.classList.remove('show');
    if (apply && this.hover >= 0) this.select(this.hover, true);
    this.game.slowmoT = Math.min(this.game.slowmoT, 0.05);
  }
  _renderWheel() {
    const i = this.hover >= 0 ? this.hover : this.sel;
    const g = GADGETS[i];
    this.wheelEl.querySelectorAll('.gw-slot').forEach((s, k) => {
      s.classList.toggle('on', k === this.sel);
      s.classList.toggle('hover', k === this.hover);
      s.classList.toggle('locked', !this.unlocked(k));
      s.querySelector('.gw-name').textContent = this.unlocked(k) ? GADGETS[k].name : `Level ${GADGETS[k].level}`;
    });
    this.wheelEl.querySelector('.gw-center b').textContent = g.name;
    this.wheelEl.querySelector('.gw-center p').textContent = this.unlocked(i) ? g.desc : `Unlocks at level ${g.level}.`;
    const inp = this.game.input;
    this.wheelEl.querySelector('.gw-hint').innerHTML = inp.device === 'keyboard' ? 'Mouse / WASD · keys 1–4' : `${inp.glyph('look')} to choose · release ${inp.glyph('gadget')}`;
    this._updateWheelBars();
  }
  _updateWheelBars() {
    this.wheelEl.querySelectorAll('.gw-slot').forEach((s, k) => {
      const id = GADGETS[k].id;
      const n = this.charges(id), mx = this.max(id);
      const f = this.frac(id);
      let h = '';
      for (let j = 0; j < mx; j++) h += `<i class="${j < n ? 'full' : j === n ? 'part' : ''}" style="${j === n ? `--f:${(f * 100).toFixed(0)}%` : ''}"></i>`;
      const pips = s.querySelector('.gw-pips');
      if (pips._h !== h) pips.innerHTML = pips._h = h;
    });
  }
}

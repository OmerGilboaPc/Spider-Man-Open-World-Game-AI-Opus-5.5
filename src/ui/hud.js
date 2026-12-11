import * as THREE from 'three/webgpu';
import { DISTRICTS, HALF, ISLAND, GRID, PITCH, STREET, blockRect, isPark, districtAt } from '../world/city.js';
import { clamp, formatTime } from '../core/utils.js';
import { xpForLevel } from '../activities/activities.js';
import { MINI_KINDS } from '../activities/minigames.js';
import { SKILLS, SKILL_TREES, SUITS, applySuitLook } from '../progression/progression.js';
import { gadgetIcon } from '../combat/gadgets.js';

const MAP_EXT = 2000; // map covers -MAP_EXT..MAP_EXT metres
const MAP_PX = 2000;
const m2p = (v) => ((v + MAP_EXT) / (2 * MAP_EXT)) * MAP_PX;

const $ = (id) => document.getElementById(id);

export class HUD {
  constructor(game) {
    this.game = game;
    this.root = $('hud');
    this.el = {
      hp: $('hp-fill'), hpLag: $('hp-lag'), focus: [$('f0'), $('f1'), $('f2')], level: $('level-num'), xpRing: $('xp-ring'),
      objective: $('objective'), objText: $('obj-text'), objSub: $('obj-sub'), notes: $('notes'), banner: $('banner'),
      bannerTitle: $('banner-title'), bannerSub: $('banner-sub'), alert: $('crime-alert'), prompts: $('prompts'),
      perch: $('perch-marker'), vignette: $('dmg-vignette'), sense: $('sense'), fade: $('fade'), flash: $('flash'),
      polaroid: $('polaroid'), race: $('race'), raceTime: $('race-time'), raceSub: $('race-sub'), progress: $('progress'),
      progressFill: $('progress-fill'), progressLabel: $('progress-label'), district: $('district-name'), clock: $('clock'),
      speedlines: $('speedlines'), map: $('map-screen'), pause: $('pause'), levelUp: $('levelup'), toast: $('toast'),
      offscreen: $('offscreen'), reticle: $('reticle'), zips: $('zips'),
      combo: $('combo'), comboRank: $('combo-rank'), comboPts: $('combo-pts'), comboMult: $('combo-mult'), comboFill: $('combo-fill'),
      comboLast: $('combo-last'), flow: $('flow-meter'),
      gadget: $('gadget'), gadgetN: $('gadget-n'), gadgetFill: $('gadget-fill'), gadgetKey: $('gadget-key'),
    };
    this.flowT = 0;
    this.minimal = false;
    this.subsOn = true;
    // pools for enemy health bars and floating damage numbers
    this.ebarRoot = $('ebars');
    this.ebars = [];
    this.dmgNums = [];
    // stealth: awareness indicators over guards, the takedown marker and floating barks
    this.stealthRoot = document.createElement('div');
    this.stealthRoot.id = 'stealth-layer';
    this.root.appendChild(this.stealthRoot);
    this.awPool = [];
    this.tdMark = document.createElement('div');
    this.tdMark.className = 'td-mark';
    this.tdMark.innerHTML = '<i></i><b></b>';
    this.stealthRoot.appendChild(this.tdMark);
    this.barkEls = [];
    this.compass = $('compass');
    this.cctx = this.compass.getContext('2d');
    this.minimap = $('minimap');
    this.mctx = this.minimap.getContext('2d');
    this.mapCanvas = $('map-canvas');
    this._buildMapImage();
    this.hpLag = 1;
    this.toastT = 0;
    this.bannerT = 0;
    this.alertT = 0;
    this.lastDistrict = -1;
    this.districtT = 0;
    this.mapOpen = false;
    this.pauseOpen = false;
    this.mapCursor = { x: 0, z: 0, zoom: 1 };
    this.pauseIndex = 0;
    this.speedCtx = this.el.speedlines.getContext('2d');
    this._speedLinesSeed = [];
    for (let i = 0; i < 70; i++) this._speedLinesSeed.push({ a: Math.random() * Math.PI * 2, r: 0.35 + Math.random() * 0.4, l: 0.08 + Math.random() * 0.2, w: 0.6 + Math.random() * 1.6 });
  }

  show(v) {
    this.root.style.display = v ? 'block' : 'none';
  }

  // ------------------------------------------------------------- map image
  _buildMapImage() {
    const city = this.game.city;
    const c = document.createElement('canvas');
    c.width = c.height = MAP_PX;
    const g = c.getContext('2d');
    g.fillStyle = '#0b1a24';
    g.fillRect(0, 0, MAP_PX, MAP_PX);
    // subtle water grid
    g.strokeStyle = 'rgba(80,140,170,0.06)';
    for (let i = 0; i < MAP_PX; i += 50) {
      g.beginPath(); g.moveTo(i, 0); g.lineTo(i, MAP_PX); g.stroke();
      g.beginPath(); g.moveTo(0, i); g.lineTo(MAP_PX, i); g.stroke();
    }
    // mainland
    g.fillStyle = '#1d2329';
    for (const s of city.mainland) g.fillRect(m2p(s.x0), m2p(s.z0), m2p(s.x1) - m2p(s.x0), m2p(s.z1) - m2p(s.z0));
    // island
    g.fillStyle = '#2a2e33';
    g.fillRect(m2p(-ISLAND), m2p(-ISLAND), m2p(ISLAND) - m2p(-ISLAND), m2p(ISLAND) - m2p(-ISLAND));
    // roads (lighter)
    g.fillStyle = '#3c4249';
    for (let k = 0; k <= GRID; k++) {
      const cpos = -HALF + k * PITCH;
      g.fillRect(m2p(cpos - STREET / 2), m2p(-HALF - 12), m2p(cpos + STREET / 2) - m2p(cpos - STREET / 2), m2p(HALF + 12) - m2p(-HALF - 12));
      g.fillRect(m2p(-HALF - 12), m2p(cpos - STREET / 2), m2p(HALF + 12) - m2p(-HALF - 12), m2p(cpos + STREET / 2) - m2p(cpos - STREET / 2));
    }
    // blocks
    for (let i = 0; i < GRID; i++)
      for (let j = 0; j < GRID; j++) {
        if (isPark(i, j)) continue;
        const r = blockRect(i, j);
        g.fillStyle = '#23272b';
        g.fillRect(m2p(r.x0), m2p(r.z0), m2p(r.x1) - m2p(r.x0), m2p(r.z1) - m2p(r.z0));
      }
    // park
    const p = city.parkRect;
    g.fillStyle = '#28452a';
    g.fillRect(m2p(p.x0), m2p(p.z0), m2p(p.x1) - m2p(p.x0), m2p(p.z1) - m2p(p.z0));
    g.fillStyle = '#1b3a48';
    g.beginPath();
    g.ellipse(m2p(city.pond.x), m2p(city.pond.z), city.pond.rx * (MAP_PX / (2 * MAP_EXT)), city.pond.rz * (MAP_PX / (2 * MAP_EXT)), 0, 0, Math.PI * 2);
    g.fill();
    // buildings by height
    for (const b of city.boxes) {
      if (b.kind !== 'bld') continue;
      const h = clamp(b.maxY / 300, 0, 1);
      const v = Math.round(70 + h * 110);
      g.fillStyle = `rgb(${v},${v + 6},${v + 14})`;
      g.fillRect(m2p(b.minX), m2p(b.minZ), Math.max(1, m2p(b.maxX) - m2p(b.minX)), Math.max(1, m2p(b.maxZ) - m2p(b.minZ)));
    }
    // bridge
    const B = city.bridge;
    g.fillStyle = '#6a3a33';
    g.fillRect(m2p(B.xStart), m2p(B.z - 16), m2p(Math.min(B.xEnd, MAP_EXT)) - m2p(B.xStart), m2p(B.z + 16) - m2p(B.z - 16));
    this.mapImage = c;
  }

  // ------------------------------------------------------------- per frame
  update(dt) {
    if (this.flowT > 0 && (this.flowT -= dt) <= 0) this.el.flow.classList.remove('on');
    const game = this.game;
    const player = game.player;
    const act = game.activities;
    const input = game.input;
    // health
    const hpF = player.hp / player.maxHp;
    this.el.hp.style.width = `${hpF * 100}%`;
    this.hpLag = Math.max(hpF, this.hpLag - dt * 0.4);
    this.el.hpLag.style.width = `${this.hpLag * 100}%`;
    this.el.hp.classList.toggle('low', hpF < 0.3);
    for (let i = 0; i < 3; i++) this.el.focus[i].style.setProperty('--f', clamp(player.focus - i, 0, 1));
    const s = act.save;
    this.el.level.textContent = s.level;
    const xpF = s.xp / xpForLevel(s.level);
    this.el.xpRing.style.setProperty('--p', xpF);
    // selected gadget
    const gs = this.game.gadgets?.hudState();
    if (gs) {
      if (gs.id !== this._gid) {
        this._gid = gs.id;
        this.el.gadget.querySelector('svg').outerHTML = gadgetIcon(gs.id);
      }
      this.el.gadgetN.textContent = gs.n;
      this.el.gadget.classList.toggle('empty', gs.n <= 0);
      this.el.gadgetFill.style.width = `${gs.frac * 100}%`;
    }
    const gk = input.glyph('gadget');
    if (gk !== this._gk) this.el.gadgetKey.innerHTML = this._gk = gk;
    this.el.zips.innerHTML = Array.from({ length: player.stats.zipCharges }, (_, i) => `<i class="${i < player.zipCharges ? 'on' : ''}"></i>`).join('');

    // objective
    const obj = act.currentObjective();
    if (obj) {
      this.el.objective.style.display = 'block';
      this.el.objText.innerHTML = this.fmt(obj.text);
      this.el.objSub.innerHTML = this.fmt(obj.sub || '');
    } else this.el.objective.style.display = 'none';

    // prompts
    const prompts = [];
    if (act.interactHint) prompts.push(`${input.glyph('interact')} ${act.interactHint}`);
    if (player.highlightPerch && player.state !== 'zip') prompts.push(`${input.glyph('launch')} Point Launch`);
    if (player.state === 'perch') prompts.push(`${input.glyph('jump')} Launch`);
    if (player.focus >= 1 && player.inCombat) prompts.push(`${input.glyph('finisherL')} Finisher`);
    if (player.focus >= 1 && player.hp < player.maxHp * 0.6) prompts.push(`${input.glyph('heal')} Heal`);
    if (act.chaseTargetNear(player.pos, 30)) prompts.push(`${input.glyph('strike')} Web the car`);
    const td = game.hideouts?.takedown;
    if (td) prompts.unshift(`${input.glyph('strike')} ${td.kind === 'perch' ? 'Perch Takedown' : 'Web-Strike Takedown'}`);
    const ph = prompts.join('<span class="sep"></span>');
    if (ph !== this._lastPrompts) {
      this.el.prompts.innerHTML = ph;
      this._lastPrompts = ph;
    }

    // perch marker
    const cam = game.camera;
    if (player.highlightPerch && player.state !== 'zip') {
      const v = player.highlightPerch.pos.clone().project(cam);
      this.el.perch.style.display = 'block';
      this.el.perch.style.transform = `translate(${(v.x * 0.5 + 0.5) * innerWidth}px, ${(-v.y * 0.5 + 0.5) * innerHeight}px) translate(-50%,-50%)`;
    } else this.el.perch.style.display = 'none';

    // offscreen objective indicator
    const target = obj?.target;
    if (target) {
      const v = target.clone().setY(target.y + 3).project(cam);
      const behind = v.z > 1;
      let x = v.x, y = v.y;
      if (behind) { x = -x; y = -y; }
      const on = !behind && Math.abs(x) < 0.95 && Math.abs(y) < 0.9;
      const tdist = target.distanceTo(player.pos);
      const m = Math.max(Math.abs(x) / 0.92, Math.abs(y) / 0.85, on ? 0 : 1);
      if (!on) { x /= m; y /= m; }
      this.el.offscreen.style.display = on && tdist < 18 ? 'none' : 'block';
      this.el.offscreen.classList.toggle('on', on);
      this.el.offscreen.style.transform = `translate(${(x * 0.5 + 0.5) * innerWidth}px, ${(-y * 0.5 + 0.5) * innerHeight}px) translate(-50%,-50%)`;
      this.el.offscreen.querySelector('span').textContent = `${Math.round(target.distanceTo(player.pos))}m`;
    } else this.el.offscreen.style.display = 'none';

    // sense
    const sense = game.combat.senseLevel || 0;
    this.el.sense.style.opacity = sense ? (sense > 0.9 ? 1 : 0.5) * (0.6 + 0.4 * Math.sin(performance.now() / 40)) : 0;
    this.el.sense.classList.toggle('danger', sense > 0.9);

    // damage vignette
    const low = 1 - hpF;
    this.el.vignette.style.opacity = Math.max(this._dmgFlash || 0, low > 0.6 ? (low - 0.6) * 1.5 : 0);
    this._dmgFlash = Math.max(0, (this._dmgFlash || 0) - dt * 2);

    // speed lines
    this._drawSpeedLines(player.speed, player.diving);

    // district
    const d = districtAt(player.pos.x, player.pos.z);
    const onIsland = Math.abs(player.pos.x) < ISLAND && Math.abs(player.pos.z) < ISLAND;
    if (onIsland && d !== this.lastDistrict) {
      this.lastDistrict = d;
      this.el.district.innerHTML = `<small>ENTERING</small>${DISTRICTS[d].name}`;
      this.el.district.style.setProperty('--c', DISTRICTS[d].color);
      this.el.district.classList.remove('show');
      void this.el.district.offsetWidth;
      this.el.district.classList.add('show');
    }
    this.el.clock.textContent = game.env.timeString();

    // timers
    if (this.toastT > 0 && (this.toastT -= dt) <= 0) this.el.toast.classList.remove('show');
    if (this.bannerT > 0 && (this.bannerT -= dt) <= 0) this.el.banner.classList.remove('show');
    if (this.alertT > 0 && (this.alertT -= dt) <= 0) this.el.alert.classList.remove('show');
    if (this.levelT > 0 && (this.levelT -= dt) <= 0) this.el.levelUp.classList.remove('show');
    if (this.polaroidT > 0 && (this.polaroidT -= dt) <= 0) this.el.polaroid.classList.remove('show');

    this._drawMinimap();
    this._drawCompass(obj);
    this._updateEnemyBars();
    this._updateStealth(dt);
    this._updateDamageNumbers(dt);
    if (this.hitT > 0 && (this.hitT -= dt) <= 0) this.el.reticle.classList.remove('hit');
    if (this.cardT > 0 && (this.cardT -= dt) <= 0) $('mission-card').classList.remove('show');
  }

  // ------------------------------------------------------------- combat feedback
  _project(v) {
    const p = v.clone().project(this.game.camera);
    if (p.z > 1 || p.z < -1) return null;
    return [(p.x * 0.5 + 0.5) * innerWidth, (-p.y * 0.5 + 0.5) * innerHeight];
  }
  _updateEnemyBars() {
    const game = this.game;
    const cam = game.camera.position;
    const list = game.combat.enemies.filter((e) => e.alive && !e.boss && e.pos.distanceToSquared(cam) < 45 * 45 && (e.hp < e.maxHp || e.webbedT > 0 || e.state === 'windup' || game.player.inCombat)).slice(0, 14);
    while (this.ebars.length < list.length) {
      const d = document.createElement('div');
      d.className = 'ebar';
      d.innerHTML = '<i class="lag"></i><i class="fill"></i><b></b>';
      this.ebarRoot.appendChild(d);
      this.ebars.push({ el: d, fill: d.children[1], lag: d.children[0], tag: d.children[2], lagF: 1 });
    }
    const v = new THREE.Vector3();
    this.ebars.forEach((b, i) => {
      const e = list[i];
      if (!e) {
        b.el.style.display = 'none';
        b.e = null;
        return;
      }
      if (b.e !== e) {
        b.e = e;
        b.lagF = e.hp / e.maxHp;
      }
      v.copy(e.pos).setY(e.pos.y + 2.25 * e.scale);
      const sp = this._project(v);
      if (!sp) {
        b.el.style.display = 'none';
        return;
      }
      const f = clamp(e.hp / e.maxHp, 0, 1);
      b.lagF = Math.max(f, b.lagF - 0.012);
      b.el.style.display = 'block';
      b.el.style.transform = `translate(${sp[0]}px, ${sp[1]}px) translate(-50%, -50%)`;
      b.fill.style.width = `${f * 100}%`;
      b.lag.style.width = `${b.lagF * 100}%`;
      const cls = `ebar${e.type === 'brute' ? ' brute' : ''}${e.webbedT > 0 ? ' webbed' : ''}${e.state === 'windup' ? ' warn' : ''}`;
      if (b.el.className !== cls) b.el.className = cls;
      const tag = e.webbedT > 0 ? 'WEBBED' : e.type === 'brute' ? 'BRUTE' : e.type === 'gun' ? 'GUNNER' : e.type === 'shield' ? (e.hasShield ? 'SHIELD' : '') : e.type === 'jet' ? (e.jetOn ? 'JETPACK' : '') : '';
      if (b.tag.textContent !== tag) b.tag.textContent = tag;
    });
  }
  _updateStealth(dt) {
    const game = this.game;
    const H = game.hideouts;
    const cam = game.camera.position;
    const list = [];
    if (H) for (const site of H.sites) {
      if (site.state !== 'stealth') continue;
      for (const e of site.guards) if (e.alive && e.guard && e.pos.distanceToSquared(cam) < 55 * 55) list.push(e);
    }
    while (this.awPool.length < list.length) {
      const d = document.createElement('div');
      d.className = 'aw';
      d.innerHTML = '<i></i><b></b>';
      this.stealthRoot.appendChild(d);
      this.awPool.push({ el: d, glyph: d.children[1] });
    }
    const v = new THREE.Vector3();
    this.awPool.forEach((a, i) => {
      const e = list[i];
      if (!e) {
        a.el.style.display = 'none';
        return;
      }
      v.copy(e.pos).setY(e.pos.y + 2.35 * e.scale);
      const sp = this._project(v);
      if (!sp) {
        a.el.style.display = 'none';
        return;
      }
      const aw = e.state === 'patrol' ? clamp(e.guard.aware, 0, 1) : 1;
      const cls = `aw ${aw >= 1 ? 'alert' : aw > 0.3 ? 'sus' : aw > 0.02 ? 'notice' : 'calm'}`;
      if (a.el.className !== cls) a.el.className = cls;
      a.el.style.display = 'block';
      a.el.style.transform = `translate(${sp[0]}px, ${sp[1]}px) translate(-50%, -50%)`;
      a.el.style.setProperty('--a', aw.toFixed(3));
      const g = aw >= 1 ? '!' : aw > 0.3 ? '?' : '';
      if (a.glyph.textContent !== g) a.glyph.textContent = g;
    });
    // takedown target marker
    const td = H?.takedown;
    if (td) {
      v.copy(td.e.pos).setY(td.e.pos.y + 1.3 * td.e.scale);
      const sp = this._project(v);
      if (sp) {
        this.tdMark.style.display = 'block';
        this.tdMark.style.transform = `translate(${sp[0]}px, ${sp[1]}px) translate(-50%, -50%)`;
        const label = `${this.game.input.glyph('strike')} ${td.kind === 'perch' ? 'PERCH' : 'STRIKE'}`;
        if (this._tdLabel !== label) this.tdMark.children[1].innerHTML = this._tdLabel = label;
      } else this.tdMark.style.display = 'none';
    } else this.tdMark.style.display = 'none';
    // barks
    for (let i = this.barkEls.length - 1; i >= 0; i--) {
      const b = this.barkEls[i];
      b.t += dt;
      if (b.t > 2.6 || !b.e.rig.root.parent) {
        b.el.remove();
        this.barkEls.splice(i, 1);
        continue;
      }
      v.copy(b.e.pos).setY(b.e.pos.y + (b.e.state === 'hung' ? -2.4 : 2.9 * b.e.scale));
      const sp = this._project(v);
      if (!sp || b.e.pos.distanceTo(cam) > 60) {
        b.el.style.display = 'none';
        continue;
      }
      b.el.style.display = 'block';
      b.el.style.opacity = String(Math.min(1, (2.6 - b.t) * 3));
      b.el.style.transform = `translate(${sp[0]}px, ${sp[1] - b.t * 6}px) translate(-50%, -100%)`;
    }
  }
  /** Letterbox bars for a cinematic moment. */
  cinematic(dur) {
    if (!this.cineEl) {
      this.cineEl = document.createElement('div');
      this.cineEl.id = 'cine-bars';
      this.cineEl.innerHTML = '<i></i><i></i>';
      this.root.appendChild(this.cineEl);
    }
    this.cineEl.classList.add('on');
    clearTimeout(this._cineTO);
    this._cineTO = setTimeout(() => this.cineEl.classList.remove('on'), dur * 1000 - 250);
  }
  /** Speech bubble over an enemy's head. */
  bark(e, text, kind = '') {
    if (!this.subsOn) return;
    for (const b of this.barkEls) if (b.e === e) b.t = 99;
    const d = document.createElement('div');
    d.className = `bark ${kind}`;
    d.textContent = text;
    this.stealthRoot.appendChild(d);
    this.barkEls.push({ el: d, e, t: 0 });
  }
  gadgetPulse() {
    this.el.gadget.classList.remove('pulse');
    void this.el.gadget.offsetWidth;
    this.el.gadget.classList.add('pulse');
  }
  damageNumber(e, dmg, kind) {
    if (this.minimal) return;
    const pos = e.chestPos(new THREE.Vector3());
    pos.y += 0.9 * e.scale;
    pos.x += (Math.random() - 0.5) * 0.6;
    const d = document.createElement('div');
    const big = kind !== 'hit';
    d.className = `dmg${big ? ' big' : ''}${kind === 'finisher' ? ' fin' : ''}`;
    if (kind === 'block') d.className = 'dmg blk';
    d.textContent = typeof dmg === 'string' ? dmg : Math.round(dmg);
    $('dmg-nums').appendChild(d);
    this.dmgNums.push({ el: d, pos, t: 0 });
    if (this.dmgNums.length > 24) this.dmgNums.shift().el.remove();
    this.el.reticle.classList.add('hit');
    this.hitT = 0.12;
  }
  _updateDamageNumbers(dt) {
    for (let i = this.dmgNums.length - 1; i >= 0; i--) {
      const n = this.dmgNums[i];
      n.t += dt;
      n.pos.y += dt * 1.6;
      const sp = this._project(n.pos);
      if (n.t > 0.9 || !sp) {
        n.el.remove();
        this.dmgNums.splice(i, 1);
        continue;
      }
      const s = n.t < 0.1 ? 1.4 - n.t * 4 : 1;
      n.el.style.transform = `translate(${sp[0]}px, ${sp[1]}px) translate(-50%, -50%) scale(${s})`;
      n.el.style.opacity = n.t > 0.6 ? 1 - (n.t - 0.6) / 0.3 : 1;
    }
  }
  bossBar(b) {
    const el = $('boss-bar');
    if (!b) {
      el.classList.remove('show');
      return;
    }
    el.classList.add('show');
    if (!this._bossLag || b.f > this._bossLag) this._bossLag = b.f;
    this._bossLag = Math.max(b.f, this._bossLag - 0.004);
    $('boss-name').textContent = b.name;
    $('boss-sub').textContent = b.sub || '';
    $('boss-fill').style.width = `${b.f * 100}%`;
    $('boss-lag').style.width = `${this._bossLag * 100}%`;
    el.classList.toggle('shield', !!b.shield);
  }
  subtitle(name, text, color) {
    const el = $('subtitle');
    if (!name || !this.subsOn) {
      el.classList.remove('show');
      return;
    }
    el.innerHTML = `<b style="color:${color}">${name}</b><span>${text}</span>`;
    el.classList.remove('show');
    void el.offsetWidth;
    el.classList.add('show');
  }
  missionCard(title, sub, blurb) {
    const el = $('mission-card');
    el.innerHTML = `<small>${sub}</small><b>${title}</b><span>${blurb}</span>`;
    el.classList.remove('show');
    void el.offsetWidth;
    el.classList.add('show');
    this.cardT = 4.5;
  }
  _drawCompass(obj) {
    const c = this.compass;
    const g = this.cctx;
    const W = c.width, H = c.height;
    g.clearRect(0, 0, W, H);
    const yaw = this.game.cam.yaw; // camera heading (0 = +Z)
    const fwd = this.game.cam.forward(new THREE.Vector3());
    const heading = Math.atan2(fwd.x, -fwd.z); // 0 = north (-Z), clockwise
    const span = Math.PI * 0.9;
    const toX = (ang) => {
      let d = ang - heading;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      return Math.abs(d) > span / 2 ? null : W / 2 + (d / span) * W;
    };
    const grad = g.createLinearGradient(0, 0, W, 0);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.15, 'rgba(255,255,255,0.55)');
    grad.addColorStop(0.85, 'rgba(255,255,255,0.55)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.strokeStyle = grad;
    g.font = '600 12px "Segoe UI", sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const labels = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };
    for (let a = 0; a < 360; a += 15) {
      const x = toX((a * Math.PI) / 180);
      if (x === null) continue;
      const lab = labels[a];
      const alpha = 1 - Math.abs(x - W / 2) / (W / 2);
      g.globalAlpha = alpha;
      if (lab) {
        g.fillStyle = lab === 'N' ? '#ff8a6a' : '#fff';
        g.fillText(lab, x, H / 2 - 2);
      } else {
        g.fillStyle = '#fff';
        g.fillRect(x - 0.5, H / 2 - 3, 1, 6);
      }
    }
    // objective marker
    const p = this.game.player.pos;
    const marks = [];
    if (obj?.target) marks.push({ v: obj.target, col: obj.story ? '#ffc23a' : '#ff5a4a' });
    const wp = this.game.activities.waypoint;
    if (wp) marks.push({ v: wp, col: '#5ab8ff' });
    for (const m of marks) {
      const ang = Math.atan2(m.v.x - p.x, -(m.v.z - p.z));
      let x = toX(ang);
      const clampd = x === null;
      if (clampd) {
        let d = ang - heading;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        x = d > 0 ? W - 8 : 8;
      }
      g.globalAlpha = 1;
      g.fillStyle = m.col;
      g.beginPath();
      g.moveTo(x, H - 2);
      g.lineTo(x - 5, H - 9);
      g.lineTo(x, H - 16);
      g.lineTo(x + 5, H - 9);
      g.closePath();
      g.fill();
    }
    g.globalAlpha = 1;
    void yaw;
  }

  fmt(text) {
    const inp = this.game.input;
    return text.replace(/\{(\w+)\}/g, (_, a) => inp.glyph(a));
  }

  _drawSpeedLines(speed, diving) {
    const c = this.el.speedlines;
    const w = (c.width = innerWidth >> 1), h = (c.height = innerHeight >> 1);
    const k = clamp((speed - 30) / 30, 0, 1) + (diving ? 0.3 : 0);
    if (k <= 0.01) return;
    const g = this.speedCtx;
    g.strokeStyle = `rgba(255,255,255,${0.18 * k})`;
    const cx = w / 2, cy = h / 2, R = Math.hypot(w, h) / 2;
    const t = performance.now() / 1000;
    for (const l of this._speedLinesSeed) {
      const jitter = ((t * 3 + l.a * 10) % 1);
      const r0 = (l.r + jitter * 0.25) * R;
      const r1 = r0 + l.l * R * k;
      g.lineWidth = l.w;
      g.beginPath();
      g.moveTo(cx + Math.cos(l.a) * r0, cy + Math.sin(l.a) * r0);
      g.lineTo(cx + Math.cos(l.a) * r1, cy + Math.sin(l.a) * r1);
      g.stroke();
    }
  }

  _icon(g, type, x, y, s, extra = {}) {
    g.save();
    g.translate(x, y);
    switch (type) {
      case 'player':
        g.rotate(extra.rot || 0);
        g.fillStyle = '#38f5e2';
        g.beginPath(); g.moveTo(0, -s * 1.3); g.lineTo(s * 0.8, s * 0.9); g.lineTo(0, s * 0.4); g.lineTo(-s * 0.8, s * 0.9); g.closePath(); g.fill();
        break;
      case 'tower':
        g.fillStyle = extra.active ? '#38f5e2' : '#ff8a2a';
        g.beginPath(); g.moveTo(0, -s); g.lineTo(s * 0.7, s); g.lineTo(-s * 0.7, s); g.closePath(); g.fill();
        g.strokeStyle = '#000'; g.lineWidth = 1; g.stroke();
        break;
      case 'cache':
        g.fillStyle = '#7ff9ee';
        g.rotate(Math.PI / 4); g.fillRect(-s * 0.45, -s * 0.45, s * 0.9, s * 0.9);
        break;
      case 'race':
        g.strokeStyle = '#ffc23a'; g.lineWidth = 2.5;
        g.beginPath(); g.arc(0, 0, s * 0.8, 0, Math.PI * 2); g.stroke();
        g.fillStyle = '#ffc23a'; g.fillRect(-1, -1, 2, 2);
        break;
      case 'landmark':
        g.fillStyle = extra.got ? '#9aa3ab' : '#ffffff';
        g.fillRect(-s * 0.7, -s * 0.5, s * 1.4, s);
        g.fillStyle = '#0b1a24'; g.beginPath(); g.arc(0, 0, s * 0.3, 0, Math.PI * 2); g.fill();
        break;
      case 'crime': {
        const pulse = 1 + Math.sin(performance.now() / 150) * 0.2;
        g.fillStyle = '#ff3a3a';
        g.beginPath(); g.arc(0, 0, s * pulse, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#fff'; g.fillRect(-1, -s * 0.6, 2, s * 0.8); g.fillRect(-1, s * 0.35, 2, 2);
        break;
      }
      case 'mini': {
        const col = extra.color || '#fff';
        g.fillStyle = 'rgba(8,16,22,0.85)';
        g.beginPath(); g.arc(0, 0, s * 0.95, 0, Math.PI * 2); g.fill();
        g.strokeStyle = extra.medal === 'GOLD' ? '#ffd23a' : extra.medal === 'SILVER' ? '#d8dde2' : extra.medal === 'BRONZE' ? '#d08a4a' : col;
        g.lineWidth = 2; g.stroke();
        g.fillStyle = col;
        g.font = `bold ${Math.round(s * 1.1)}px sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(extra.letter || '?', 0, s * 0.05);
        break;
      }
      case 'request': {
        const pulse = 1 + Math.sin(performance.now() / 200) * 0.15;
        g.fillStyle = '#7cff8a';
        g.beginPath(); g.arc(0, 0, s * 0.8 * pulse, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#0b1a24';
        g.font = `bold ${Math.round(s * 1.1)}px sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText('!', 0, s * 0.05);
        break;
      }
      case 'mission': {
        const pulse = 1 + Math.sin(performance.now() / 260) * 0.12;
        g.rotate(Math.PI / 4);
        g.fillStyle = 'rgba(20,14,0,0.9)';
        g.fillRect(-s * 0.85 * pulse, -s * 0.85 * pulse, s * 1.7 * pulse, s * 1.7 * pulse);
        g.strokeStyle = '#ffc23a';
        g.lineWidth = 2;
        g.strokeRect(-s * 0.85 * pulse, -s * 0.85 * pulse, s * 1.7 * pulse, s * 1.7 * pulse);
        g.rotate(-Math.PI / 4);
        g.fillStyle = '#ffc23a';
        g.font = `bold ${Math.round(s * 1.1)}px sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText('M', 0, s * 0.05);
        break;
      }
      case 'hideout': {
        // crew hideout: violet hexagon with a crossed-out eye once cleared
        g.fillStyle = extra.got ? 'rgba(40,30,60,0.85)' : 'rgba(30,10,50,0.92)';
        g.strokeStyle = extra.got ? (extra.ghost ? '#ffd23a' : '#9aa3ab') : '#b070ff';
        g.lineWidth = 2;
        g.beginPath();
        for (let k = 0; k < 6; k++) {
          const a = (k / 6) * Math.PI * 2 + Math.PI / 6;
          g[k ? 'lineTo' : 'moveTo'](Math.cos(a) * s, Math.sin(a) * s);
        }
        g.closePath(); g.fill(); g.stroke();
        g.strokeStyle = extra.got ? '#9aa3ab' : '#e0c8ff';
        g.lineWidth = 1.5;
        g.beginPath(); g.ellipse(0, 0, s * 0.55, s * 0.32, 0, 0, Math.PI * 2); g.stroke();
        g.fillStyle = g.strokeStyle;
        g.beginPath(); g.arc(0, 0, s * 0.16, 0, Math.PI * 2); g.fill();
        break;
      }
      case 'waypoint':
        g.fillStyle = '#5ab8ff';
        g.beginPath(); g.moveTo(0, s); g.lineTo(s * 0.7, -s * 0.3); g.arc(0, -s * 0.4, s * 0.7, 0, Math.PI, true); g.closePath(); g.fill();
        break;
    }
    g.restore();
  }

  _drawMinimap() {
    const c = this.minimap;
    const g = this.mctx;
    const W = c.width, H = c.height;
    const player = this.game.player;
    const yaw = this.game.cam.yaw;
    const scale = 1.6; // px per map px
    g.clearRect(0, 0, W, H);
    g.save();
    g.beginPath();
    g.arc(W / 2, H / 2, W / 2 - 2, 0, Math.PI * 2);
    g.clip();
    g.fillStyle = '#0b1a24';
    g.fillRect(0, 0, W, H);
    g.translate(W / 2, H / 2);
    // map up = camera forward
    g.rotate(Math.PI + yaw);
    g.scale(scale, scale);
    g.translate(-m2p(player.pos.x), -m2p(player.pos.z));
    g.drawImage(this.mapImage, 0, 0);
    g.restore();
    // icons (unrotated glyphs at rotated positions)
    const icons = this.game.activities.mapIcons();
    const toScreen = (x, z) => {
      const dx = (m2p(x) - m2p(player.pos.x)) * scale, dz = (m2p(z) - m2p(player.pos.z)) * scale;
      const a = Math.PI + yaw;
      const rx = dx * Math.cos(a) - dz * Math.sin(a);
      const ry = dx * Math.sin(a) + dz * Math.cos(a);
      return [rx, ry];
    };
    const R = W / 2 - 10;
    for (const ic of icons) {
      let [x, y] = toScreen(ic.x, ic.z);
      const d = Math.hypot(x, y);
      const important = ic.type === 'crime' || ic.type === 'request' || ic.type === 'mission' || ic.type === 'waypoint' || (ic.type === 'tower' && !ic.active);
      if (d > R) {
        if (!important) continue;
        x *= R / d;
        y *= R / d;
      }
      this._icon(g, ic.type, W / 2 + x, H / 2 + y, important ? 7 : 5, ic);
    }
    this._icon(g, 'player', W / 2, H / 2, 7, { rot: -(player.yaw - yaw) });
    // ring
    g.strokeStyle = 'rgba(255,255,255,0.35)';
    g.lineWidth = 2;
    g.beginPath();
    g.arc(W / 2, H / 2, W / 2 - 2, 0, Math.PI * 2);
    g.stroke();
    // north indicator
    const [nx, ny] = toScreen(player.pos.x, player.pos.z - 1000);
    const nd = Math.hypot(nx, ny);
    g.fillStyle = '#fff';
    g.font = 'bold 11px sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('N', W / 2 + (nx / nd) * (W / 2 - 9), H / 2 + (ny / nd) * (W / 2 - 9));
  }

  // ------------------------------------------------------------- full map
  openMap(open) {
    this.mapOpen = open;
    this.el.map.classList.toggle('show', open);
    if (open) {
      this.mapCursor.x = this.game.player.pos.x;
      this.mapCursor.z = this.game.player.pos.z;
      this._renderStats();
    }
  }

  _renderStats() {
    const st = this.game.activities.stats();
    $('map-stats').innerHTML = `
      <div><b>${st.towers}/${st.towersTotal}</b> Comm Towers</div>
      <div><b>${st.caches}/${st.cachesTotal}</b> Signal Caches</div>
      <div><b>${st.photos}/${st.photosTotal}</b> Landmarks</div>
      <div><b>${st.races}/${st.racesTotal}</b> Sky Races</div>
      <div><b>${st.crimes}</b> Crimes Stopped</div>
      <div><b>${st.minis}/${st.minisTotal}</b> Challenges</div>
      <div><b>${st.hideouts}/${st.hideoutsTotal}</b> Crew Hideouts</div>
      <div><b>${this.game.trophies?.count || 0}</b> Trophies</div>
      <div><b>${(this.game.feed?.followers || 0).toLocaleString()}</b> Feed Followers</div>
      <div><b>${st.helped}</b> Citizens Helped</div>
      <div><b>${st.bestCombo.toLocaleString()}</b> Best Style Combo</div>`;
  }

  updateMap(dt, input) {
    const mc = this.mapCursor;
    const speed = 500 / mc.zoom;
    mc.x = clamp(mc.x + input.move.x * speed * dt, -MAP_EXT, MAP_EXT);
    mc.z = clamp(mc.z - input.move.y * speed * dt, -MAP_EXT, MAP_EXT);
    if (input.held('webShoot') || input.held('right')) mc.zoom = clamp(mc.zoom * (1 + dt * 1.5), 0.6, 4);
    if (input.held('launch') || input.held('left')) mc.zoom = clamp(mc.zoom / (1 + dt * 1.5), 0.6, 4);
    const act = this.game.activities;
    const icons = act.mapIcons();
    // hovered icon
    let hover = null, hd = 60 / mc.zoom;
    for (const ic of icons) {
      const d = Math.hypot(ic.x - mc.x, ic.z - mc.z);
      if (d < hd) {
        hd = d;
        hover = ic;
      }
    }
    if (input.pressed('jump')) {
      if (act.waypoint && Math.hypot(act.waypoint.x - mc.x, act.waypoint.z - mc.z) < 40 / mc.zoom) act.setWaypoint(null);
      else act.setWaypoint(mc.x, mc.z);
      this.game.audio.ui();
    }
    if (input.pressed('attack') && hover && hover.type === 'tower' && hover.active) {
      this.game.fastTravel(hover.x, hover.z);
      this.openMap(false);
      return;
    }
    // draw
    const c = this.mapCanvas;
    const W = (c.width = innerWidth), H = (c.height = innerHeight);
    const g = c.getContext('2d');
    g.fillStyle = '#071219';
    g.fillRect(0, 0, W, H);
    const k = (Math.min(W, H) / MAP_PX) * 1.6 * mc.zoom;
    g.save();
    g.translate(W / 2, H / 2);
    g.scale(k, k);
    g.translate(-m2p(mc.x), -m2p(mc.z));
    g.drawImage(this.mapImage, 0, 0);
    // fog over unsynced districts
    for (let i = 0; i < GRID; i++)
      for (let j = 0; j < GRID; j++) {
        const r = blockRect(i, j);
        const d = districtAt((r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2);
        if (act.districtRevealed(d)) continue;
        g.fillStyle = 'rgba(7,18,25,0.55)';
        g.fillRect(m2p(r.x0 - STREET / 2), m2p(r.z0 - STREET / 2), (PITCH * MAP_PX) / (2 * MAP_EXT), (PITCH * MAP_PX) / (2 * MAP_EXT));
      }
    g.restore();
    const toS = (x, z) => [W / 2 + (m2p(x) - m2p(mc.x)) * k, H / 2 + (m2p(z) - m2p(mc.z)) * k];
    // district labels
    g.textAlign = 'center';
    g.font = '600 15px "Segoe UI", sans-serif';
    const centers = {};
    for (const b of this.game.city.buildings) {
      const c2 = (centers[b.district] ||= { x: 0, z: 0, n: 0 });
      c2.x += b.cx; c2.z += b.cz; c2.n++;
    }
    for (const [d, c2] of Object.entries(centers)) {
      const [sx, sy] = toS(c2.x / c2.n, c2.z / c2.n);
      g.fillStyle = DISTRICTS[d].color;
      g.globalAlpha = 0.85;
      g.fillText(DISTRICTS[d].name.toUpperCase(), sx, sy - 30);
      g.globalAlpha = 1;
    }
    for (const ic of icons) {
      const [sx, sy] = toS(ic.x, ic.z);
      this._icon(g, ic.type, sx, sy, 9, ic);
    }
    const [px, py] = toS(this.game.player.pos.x, this.game.player.pos.z);
    this._icon(g, 'player', px, py, 10, { rot: Math.PI - this.game.player.yaw });
    // cursor
    g.strokeStyle = '#fff';
    g.lineWidth = 2;
    g.beginPath();
    g.arc(W / 2, H / 2, 14, 0, Math.PI * 2);
    g.moveTo(W / 2 - 22, H / 2); g.lineTo(W / 2 - 8, H / 2);
    g.moveTo(W / 2 + 8, H / 2); g.lineTo(W / 2 + 22, H / 2);
    g.moveTo(W / 2, H / 2 - 22); g.lineTo(W / 2, H / 2 - 8);
    g.moveTo(W / 2, H / 2 + 8); g.lineTo(W / 2, H / 2 + 22);
    g.stroke();
    const inp = this.game.input;
    let label = hover?.label || '';
    if (hover?.type === 'race' && hover.best) label += ` · best ${formatTime(hover.best)}`;
    if (hover?.type === 'tower' && hover.active) label += ` — ${inp.glyph('attack')} Fast Travel`;
    $('map-hover').innerHTML = label;
    $('map-help').innerHTML = `${inp.glyph('move')} Move ${inp.glyph('jump')} Set/Clear Waypoint ${inp.glyph('launch')}/${inp.glyph('webShoot')} Zoom ${inp.glyph('dodge')} Close`;
  }

  // ------------------------------------------------------------- hero menu
  openHero(open, tab) {
    this.heroOpen = open;
    const el = $('hero-menu');
    el.classList.toggle('show', open);
    this.root.classList.toggle('dim', open);
    if (open) {
      this.heroTab = tab || this.heroTab || 'skills';
      this.heroCur ||= { skills: { c: 0, r: 0 }, suits: { i: 0 }, journal: { i: 0 } };
      const si = SUITS.findIndex((x) => x.id === this.game.progression.suit.id);
      this.heroCur.suits.i = Math.max(0, si);
      this.heroSpin = 0;
      this._renderHero();
    } else {
      // drop any suit preview
      this.game.progression.applySuit();
    }
  }
  _heroNav(input) {
    let dx = 0, dy = 0;
    if (input.pressed('left') || (input.device === 'keyboard' && input.keys.has('KeyA') && !this._navLatchX)) dx = -1;
    if (input.pressed('right') || (input.device === 'keyboard' && input.keys.has('KeyD') && !this._navLatchX)) dx = 1;
    if (input.pressed('up') || (input.device === 'keyboard' && input.keys.has('KeyW') && !this._navLatchY)) dy = -1;
    if (input.pressed('down') || (input.device === 'keyboard' && input.keys.has('KeyS') && !this._navLatchY)) dy = 1;
    if (input.device !== 'keyboard') {
      const mx = input.move.x, my = input.move.y;
      if (!this._navLatchX && Math.abs(mx) > 0.6) dx = Math.sign(mx);
      if (!this._navLatchY && Math.abs(my) > 0.6) dy = -Math.sign(my);
      this._navLatchX = Math.abs(mx) > 0.3;
      this._navLatchY = Math.abs(my) > 0.3;
    } else {
      this._navLatchX = input.keys.has('KeyA') || input.keys.has('KeyD');
      this._navLatchY = input.keys.has('KeyW') || input.keys.has('KeyS');
    }
    return [dx, dy];
  }
  updateHero(dt, input) {
    const g = this.game;
    if (input.pressed('back') || (input.pressed('menu') && input.device === 'keyboard')) {
      g.openHero(false);
      return;
    }
    const tabs = ['skills', 'suits', 'journal'];
    let ti = tabs.indexOf(this.heroTab);
    if (input.pressed('tabL') || input.pressed('tabR')) {
      ti = (ti + (input.pressed('tabR') ? 1 : -1) + tabs.length) % tabs.length;
      this.heroTab = tabs[ti];
      g.audio.ui();
      g.progression.applySuit();
      this._renderHero();
      return;
    }
    this.heroSpin = (this.heroSpin || 0) + (input.look.x || 0) * (input.lookIsMouse ? 1 : dt) * 0.6;
    const [dx, dy] = this._heroNav(input);
    const cur = this.heroCur[this.heroTab];
    let moved = false;
    if (this.heroTab === 'skills') {
      if (dx) (cur.c = clamp(cur.c + dx, 0, SKILL_TREES.length - 1)), (moved = true);
      if (dy) (cur.r = clamp(cur.r + dy, 0, 4)), (moved = true);
      if (input.pressed('confirm')) this._buySkill();
    } else if (this.heroTab === 'suits') {
      const n = SUITS.length;
      if (dx) (cur.i = (cur.i + dx + n) % n), (moved = true);
      if (dy) (cur.i = (cur.i + dy * 3 + n * 3) % n), (moved = true);
      if (input.pressed('confirm')) this._equipSuit();
    } else if (this.heroTab === 'journal') {
      const n = this._journalLen || 1;
      if (dy) (cur.i = (cur.i + dy + n) % n), (moved = true);
      if (input.pressed('confirm')) this._journalAct();
    }
    if (moved) {
      g.audio.ui();
      this._renderHero();
    }
  }
  _buySkill() {
    const g = this.game;
    const cur = this.heroCur.skills;
    const sk = SKILLS.find((x) => x.tree === SKILL_TREES[cur.c].id && x.tier === cur.r);
    if (!sk) return;
    const st = g.progression.skillState(sk);
    if (st === 'available' && g.progression.buy(sk.id)) {
      g.audio.levelUp();
      g.input.rumble(0.3, 0.6, 160);
      this._renderHero(sk.id);
    } else {
      g.audio.hurt?.();
      const el = $('hm-detail');
      el.classList.remove('deny');
      void el.offsetWidth;
      el.classList.add('deny');
    }
  }
  _equipSuit() {
    const g = this.game;
    const suit = SUITS[this.heroCur.suits.i];
    if (g.progression.equip(suit.id)) {
      g.audio.collect();
      g.input.rumble(0.3, 0.5, 120);
      g.fx.burst(g.player.pos.clone().setY(g.player.pos.y + 1.1), 40, { speed: 3, up: 2, color: [0.6, 1, 0.95], size: 0.35, life: 0.7, drag: 2 });
    } else g.audio.hurt?.();
    this._renderHero();
  }
  _journalAct() {
    const item = this._journalItems?.[this.heroCur.journal.i];
    if (item?.waypoint) {
      this.game.activities.setWaypoint(item.waypoint.x, item.waypoint.z);
      this.game.audio.ui();
      this.toast('Waypoint set');
    }
  }
  _renderHero(justBought) {
    const g = this.game;
    const pr = g.progression;
    const inp = g.input;
    const tabs = [['skills', 'SKILLS'], ['suits', 'SUITS'], ['journal', 'JOURNAL']];
    $('hm-tabs').innerHTML = `${inp.glyph('tabL')}` + tabs.map(([id, t]) => `<span class="tab ${id === this.heroTab ? 'sel' : ''}" data-tab="${id}">${t}</span>`).join('') + `${inp.glyph('tabR')}`;
    $('hm-tabs').querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => {
      this.heroTab = t.dataset.tab;
      g.progression.applySuit();
      this._renderHero();
    }));
    $('hm-points').innerHTML = `<b>${pr.points}</b> SKILL POINT${pr.points === 1 ? '' : 'S'}<small>Level ${g.activities.save.level} · ${pr.pointsSpent} spent</small>`;
    const body = $('hm-body'), det = $('hm-detail');
    det.classList.remove('deny');
    if (this.heroTab === 'skills') {
      const cur = this.heroCur.skills;
      body.className = 'skills';
      body.innerHTML = SKILL_TREES.map((tr, c) => {
        const nodes = SKILLS.filter((x) => x.tree === tr.id).sort((a, b) => a.tier - b.tier);
        return `<div class="tree" style="--c:${tr.color}"><h3>${tr.name.toUpperCase()}</h3>${nodes
          .map((sk) => {
            const st = pr.skillState(sk);
            const sel = cur.c === c && cur.r === sk.tier;
            return `<div class="node ${st}${sel ? ' sel' : ''}${justBought === sk.id ? ' bought' : ''}" data-c="${c}" data-r="${sk.tier}"><i></i><span>${sk.name}</span><em>${st === 'owned' ? '✓' : sk.cost}</em></div>`;
          })
          .join('<b class="link"></b>')}</div>`;
      }).join('');
      body.querySelectorAll('.node').forEach((n) => n.addEventListener('click', () => {
        const c = +n.dataset.c, r = +n.dataset.r;
        if (cur.c === c && cur.r === r) this._buySkill();
        else {
          cur.c = c;
          cur.r = r;
          g.audio.ui();
          this._renderHero();
        }
      }));
      const sk = SKILLS.find((x) => x.tree === SKILL_TREES[cur.c].id && x.tier === cur.r);
      const st = pr.skillState(sk);
      const stText = { owned: '<b class="ok">UNLOCKED</b>', available: `${inp.glyph('confirm')} Unlock · ${sk.cost} point${sk.cost > 1 ? 's' : ''}`, locked: 'Unlock the skill above first', poor: `Needs ${sk.cost} point${sk.cost > 1 ? 's' : ''} · earn more by levelling up and finishing story missions` }[st];
      det.innerHTML = `<h4>${sk.name}</h4><p>${sk.desc}</p><div class="st">${stText}</div>`;
    } else if (this.heroTab === 'suits') {
      const cur = this.heroCur.suits;
      body.className = 'suits';
      const hex = (c3) => `rgb(${c3.map((v) => Math.round(Math.min(1, Math.pow(v, 1 / 2.2)) * 255)).join(',')})`;
      body.innerHTML = SUITS.map((su, i) => {
        const prog = pr.suitProgress(su);
        const eq = pr.suit.id === su.id;
        const sw = `background: linear-gradient(135deg, ${hex(su.base2)} 0%, ${hex(su.lattice)} 45%, ${hex(su.accent)} 46%, ${hex(su.accent)} 62%, ${hex(su.base)} 63%); box-shadow: inset 0 0 0 1px rgba(255,255,255,.15), 0 0 16px #${su.glowHex.toString(16).padStart(6, '0')}55`;
        return `<div class="suit ${prog.done ? '' : 'locked'}${i === cur.i ? ' sel' : ''}${eq ? ' eq' : ''}" data-i="${i}"><div class="sw" style="${sw}"><i style="background:#${su.glowHex.toString(16).padStart(6, '0')}"></i></div><span>${su.name}</span>${
          prog.done ? `<em>${eq ? 'EQUIPPED' : su.perk}</em>` : `<em>🔒 ${prog.n}/${prog.of}</em><div class="bar"><i style="width:${(prog.n / prog.of) * 100}%"></i></div>`
        }</div>`;
      }).join('');
      body.querySelectorAll('.suit').forEach((n) => n.addEventListener('click', () => {
        const i = +n.dataset.i;
        if (cur.i === i) this._equipSuit();
        else {
          cur.i = i;
          g.audio.ui();
          this._renderHero();
        }
      }));
      const su = SUITS[cur.i];
      const prog = pr.suitProgress(su);
      applySuitLook(g.player.rig, su); // preview on the hero
      det.innerHTML = `<h4>${su.name}</h4><p>${su.desc}</p><div class="perk">SUIT PERK · ${su.perk}</div><div class="st">${
        pr.suit.id === su.id ? '<b class="ok">EQUIPPED</b>' : prog.done ? `${inp.glyph('confirm')} Equip` : `Locked · ${su.unlock.text} (${prog.n}/${prog.of})`
      }</div>`;
    } else {
      body.className = 'journal';
      const items = (this._journalItems = this._buildJournal());
      this._journalLen = items.length;
      const cur = this.heroCur.journal;
      cur.i = clamp(cur.i, 0, items.length - 1);
      body.innerHTML = items.map((it, i) => (it.header ? `<h3>${it.header}</h3>` : `<div class="jrow ${it.cls || ''}${i === cur.i ? ' sel' : ''}" data-i="${i}"><span>${it.label}</span><em>${it.right || ''}</em></div>`)).join('');
      body.querySelectorAll('.jrow').forEach((n) => n.addEventListener('click', () => {
        cur.i = +n.dataset.i;
        this._journalAct();
        this._renderHero();
      }));
      const it = items[cur.i];
      det.innerHTML = it && !it.header ? `<h4>${it.label}</h4><p>${it.desc || ''}</p><div class="st">${it.waypoint ? `${inp.glyph('confirm')} Set waypoint` : ''}</div>` : '';
      body.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
    }
    $('hm-help').innerHTML = `${inp.glyph('move')} Select ${inp.glyph('confirm')} ${this.heroTab === 'skills' ? 'Unlock' : this.heroTab === 'suits' ? 'Equip' : 'Waypoint'} ${inp.glyph('look')} Rotate ${inp.glyph('back')} Close`;
  }
  _buildJournal() {
    const g = this.game;
    const items = [];
    const story = g.story?.journal?.() || [];
    if (story.length) {
      items.push({ header: 'STORY · THE STATIC' });
      for (const m of story) items.push(m);
    }
    const hide = g.hideouts?.journal?.() || [];
    if (hide.length) {
      items.push({ header: 'CREW HIDEOUTS' });
      for (const h of hide) items.push(h);
    }
    items.push({ header: 'CHALLENGES' });
    for (const sp of g.minigames.spots) {
      const rec = g.activities.save.mini?.[sp.id];
      items.push({ label: sp.name, right: rec?.medal ? `<span class="medal ${rec.medal}">${rec.medal}</span>` : '—', desc: MINI_KINDS[sp.kind].blurb, waypoint: sp.pos, cls: rec ? 'done' : '' });
    }
    const st = g.activities.stats();
    items.push({ header: 'CITY PROGRESS' });
    items.push({ label: 'Comm Towers', right: `${st.towers}/${st.towersTotal}`, desc: 'Activate towers to reveal districts and unlock fast travel.' });
    items.push({ label: 'Signal Caches', right: `${st.caches}/${st.cachesTotal}`, desc: 'Hidden data caches across the city.' });
    items.push({ label: 'Landmarks Photographed', right: `${st.photos}/${st.photosTotal}`, desc: 'Take photos of New Harbor’s landmarks.' });
    items.push({ label: 'Sky Races', right: `${st.races}/${st.racesTotal}`, desc: 'Checkpoint races through the skyline.' });
    items.push({ label: 'Hideouts Cleared', right: `${st.hideouts}/${st.hideoutsTotal}`, desc: `Crew bases taken down (${st.ghosts} without raising the alarm).` });
    items.push({ label: 'Crimes Stopped', right: `${st.crimes}`, desc: 'Respond to police scanner alerts.' });
    items.push({ label: 'Citizens Helped', right: `${st.helped}`, desc: 'Answer requests and rescues.' });
    items.push({ label: 'Best Style Combo', right: st.bestCombo.toLocaleString(), desc: 'Chain moves without touching the ground.' });
    const posts = g.feed?.journal() || [];
    items.push({ header: `HARBOR FEED · ${(g.feed?.followers || 0).toLocaleString()} FOLLOWERS` });
    if (!posts.length) items.push({ label: 'No posts yet', right: '', desc: 'Help the city and New Harbor will start talking about you.' });
    for (const p of posts) items.push({ label: `${p.name} <span class="handle">@${p.handle}</span>`, right: `♥ ${p.likes.toLocaleString()}`, desc: p.text });
    const tro = g.trophies?.journal?.() || [];
    if (tro.length) {
      items.push({ header: `TROPHIES · ${g.trophies.count}/${tro.length}` });
      for (const t of tro) items.push(t);
    }
    return items;
  }

  // ------------------------------------------------------------- pause
  openPause(open) {
    this.pauseOpen = open;
    this.el.pause.classList.toggle('show', open);
    if (open) this._renderPause();
  }
  pauseItems() {
    const g = this.game;
    return [
      { label: 'Resume', act: () => g.togglePause(false) },
      { label: `Hero: Skills, Suits & Journal${g.progression.points > 0 ? ` <b class="pts">${g.progression.points}</b>` : ''}`, act: () => g.openHero(true) },
      { label: `Time of Day: ${g.env.timeString()}`, act: () => g.cycleTime() },
      { label: `Day/Night Cycle: ${g.env.paused ? 'Frozen' : 'Running'}`, act: () => (g.env.paused = !g.env.paused) },
      { label: `Weather: ${g.weather.kind[0].toUpperCase() + g.weather.kind.slice(1)}${g.weather.auto ? ' (dynamic)' : ''}`, act: () => { g.weather.cycle(); g.weather.auto = g.weather.kind === 'clear'; } },
      { label: `Music: ${g.audio.musicOn ? 'On' : 'Off'}`, act: () => (g.audio.musicOn = !g.audio.musicOn) },
      { label: `Invert Camera Y: ${g.input.invertY ? 'On' : 'Off'}`, act: () => (g.input.invertY = !g.input.invertY) },
      { label: `Camera Sensitivity: ${g.input.sensitivity.toFixed(1)}`, act: () => (g.input.sensitivity = g.input.sensitivity >= 2 ? 0.5 : +(g.input.sensitivity + 0.25).toFixed(2)) },
      { label: `Graphics: ${g.quality} (${g.backend})`, act: () => g.cycleQuality() },
      { label: `Difficulty: ${g.settings.difficulty || 'Normal'}`, act: () => { const L = ['Friendly', 'Normal', 'Spectacular']; g.settings.difficulty = L[(L.indexOf(g.settings.difficulty || 'Normal') + 1) % 3]; } },
      { label: `Field of View: ${g.settings.fov}°`, act: () => { g.settings.fov = g.settings.fov >= 84 ? 60 : g.settings.fov + 4; g._applyExtra(); } },
      { label: `Camera Shake: ${g.settings.shake === 1 ? 'Full' : g.settings.shake > 0 ? 'Reduced' : 'Off'}`, act: () => { g.settings.shake = g.settings.shake === 1 ? 0.5 : g.settings.shake > 0 ? 0 : 1; g._applyExtra(); } },
      { label: `Speed Blur: ${g.settings.blur ? 'On' : 'Off'}`, act: () => { g.settings.blur = g.settings.blur ? 0 : 1; } },
      { label: `Subtitles: ${g.settings.subs ? 'On' : 'Off'}`, act: () => { g.settings.subs = !g.settings.subs; g._applyExtra(); } },
      { label: `HUD: ${g.settings.minimal ? 'Minimal' : 'Full'}`, act: () => { g.settings.minimal = !g.settings.minimal; g._applyExtra(); } },
      ...(g.story.active ? [{ label: `Abandon Mission: ${g.story.mission.def.title}`, act: () => { g.story.abandon(); g.togglePause(false); } }] : []),
      { label: 'Reset Progress', act: () => confirm('Erase all progress?') && g.activities.resetProgress() },
    ];
  }
  _renderPause() {
    const items = this.pauseItems();
    $('pause-list').innerHTML = items.map((it, i) => `<li class="${i === this.pauseIndex ? 'sel' : ''}" data-i="${i}">${it.label}</li>`).join('');
    $('pause-list').querySelectorAll('li').forEach((li) =>
      li.addEventListener('click', () => {
        this.pauseIndex = +li.dataset.i;
        this.pauseItems()[this.pauseIndex].act();
        this._renderPause();
      })
    );
    $('controls-list').innerHTML = this.controlsHTML();
    const st = this.game.activities.stats();
    $('pause-stats').innerHTML = `Level ${this.game.activities.save.level} · Story ${this.game.story.save.done.length}/5 · ${st.crimes} crimes stopped · ${st.caches}/${st.cachesTotal} caches · ${st.towers}/${st.towersTotal} towers · ${st.minis}/${st.minisTotal} challenges · ${st.helped} citizens helped`;
  }
  updatePause(input) {
    const n = this.pauseItems().length;
    const nav = (input.pressed('down') || input.pressed('heal')) - (input.pressed('up') || input.pressed('photo'));
    if (!this._stickLatch && Math.abs(input.move.y) > 0.6) {
      this.pauseIndex = (this.pauseIndex + (input.move.y < 0 ? 1 : -1) + n) % n;
      this._stickLatch = true;
      this.game.audio.ui();
      this._renderPause();
    } else if (Math.abs(input.move.y) < 0.3) this._stickLatch = false;
    if (nav) {
      this.pauseIndex = (this.pauseIndex + nav + n) % n;
      this.game.audio.ui();
      this._renderPause();
    }
    if (input.pressed('jump')) {
      this.pauseItems()[this.pauseIndex].act();
      this.game.audio.ui();
      if (this.pauseOpen) this._renderPause();
    }
    if (input.pressed('dodge')) this.game.togglePause(false);
  }

  controlsHTML() {
    const i = this.game.input;
    const rows = [
      ['move', 'Move / steer'], ['look', 'Camera'], ['swing', 'Hold: web-swing (air) / parkour sprint & wall-run (ground)'],
      ['jump', 'Jump · swing-jump · launch from perch · wall-jump · hold while falling: web wings glide'], ['zip', 'Web zip (air)'],
      ['launch', 'Point launch to highlighted perch · hold with no perch: charge a slingshot'],
      ['dodge', 'Dodge (combat) · Dive (air)'], ['attack', 'Attack combo · air trick'], ['strike', 'Web strike · interact'],
      ['webShoot', 'Web shooter (3 hits webs enemies up)'], ['gadget', 'Use gadget (hold for the gadget wheel, or keys 1–4)'], ['finisherL', 'Finisher (1 focus bar)'], ['heal', 'Heal (1 focus bar)'],
      ['menu', 'Hero menu: skills, suits, journal'],
      ['photo', 'Photo mode'], ['scan', 'Recenter camera'], ['map', 'Map'], ['pause', 'Pause'],
    ];
    return rows.map(([a, t]) => `<div>${i.glyph(a)}<span>${t}</span></div>`).join('');
  }

  // ------------------------------------------------------------- notifications
  toast(text) {
    this.el.toast.innerHTML = this.fmt(text);
    this.el.toast.classList.add('show');
    this.toastT = 2;
  }
  banner(title, sub, kind = 'info') {
    this.el.bannerTitle.textContent = title;
    this.el.bannerSub.textContent = sub;
    this.el.banner.className = `show ${kind}`;
    this.bannerT = 3.6;
  }
  crimeAlert(name, district) {
    this.el.alert.innerHTML = `<b>POLICE SCANNER</b><span>${name} in progress · ${district}</span>`;
    this.el.alert.classList.remove('show');
    void this.el.alert.offsetWidth;
    this.el.alert.classList.add('show');
    this.alertT = 6;
  }
  xpPopup(n, reason) {
    const d = document.createElement('div');
    d.className = 'note';
    d.innerHTML = `<b>+${n} XP</b> ${reason || ''}`;
    this.el.notes.appendChild(d);
    setTimeout(() => d.classList.add('out'), 2200);
    setTimeout(() => d.remove(), 2800);
    while (this.el.notes.children.length > 5) this.el.notes.firstChild.remove();
  }
  style(text, xp) {
    const d = document.createElement('div');
    d.className = 'note style';
    d.innerHTML = `${text}${xp ? ` <b>+${xp}</b>` : ''}`;
    this.el.notes.appendChild(d);
    setTimeout(() => d.classList.add('out'), 1400);
    setTimeout(() => d.remove(), 2000);
  }
  /** Style combo meter: c = { pts, mult, t, window, last } or null to hide. */
  combo(c, banked) {
    const e = this.el;
    if (!c) {
      e.combo.classList.remove('on');
      if (banked) {
        e.combo.classList.remove('bank');
        void e.combo.offsetWidth;
        e.combo.classList.add('bank');
      }
      return;
    }
    e.combo.classList.add('on');
    const score = Math.round(c.pts * c.mult);
    const rank = score >= 600 ? 'SS' : score >= 300 ? 'S' : score >= 150 ? 'A' : score >= 60 ? 'B' : 'C';
    if (e.comboRank.textContent !== rank) {
      e.comboRank.textContent = rank;
      e.comboRank.className = rank;
    }
    e.comboPts.textContent = score.toLocaleString();
    e.comboMult.textContent = `×${c.mult.toFixed(1)} STYLE`;
    e.comboFill.style.width = `${clamp(1 - c.t / c.window, 0, 1) * 100}%`;
    e.comboLast.textContent = c.last || '';
  }
  flow(n) {
    this.el.flow.textContent = `FLOW ×${n}`;
    this.el.flow.classList.add('on');
    this.flowT = 1.6;
  }
  levelUp(level, perks) {
    // never stack on top of a banner: show it once the banner has gone
    if (this.bannerT > 0.3) {
      clearTimeout(this._lvlTO);
      this._lvlTO = setTimeout(() => this.levelUp(level, perks), (this.bannerT - 0.2) * 1000);
      return;
    }
    this.el.levelUp.innerHTML = `<small>LEVEL UP</small><b>${level}</b><span>${perks}</span>`;
    this.el.levelUp.classList.add('show');
    this.levelT = 3.5;
  }
  damageFlash() {
    this._dmgFlash = 0.8;
  }
  fade(dur) {
    const f = this.el.fade;
    f.style.transition = `opacity ${dur * 0.4}s`;
    f.style.opacity = 1;
    setTimeout(() => (f.style.opacity = 0), dur * 1000);
  }
  flash() {
    const f = this.el.flash;
    f.style.transition = 'none';
    f.style.opacity = 0.9;
    requestAnimationFrame(() => {
      f.style.transition = 'opacity 0.5s';
      f.style.opacity = 0;
    });
  }
  polaroid(dataUrl, name, isNew) {
    const p = this.el.polaroid;
    p.innerHTML = `<img src="${dataUrl}"><div>${name}${isNew ? ' <b>NEW LANDMARK</b>' : ''}</div>`;
    p.classList.add('show');
    this.polaroidT = 3.5;
  }
  raceStatus(time, sub, big) {
    if (time === null) {
      this.el.race.style.display = 'none';
      return;
    }
    this.el.race.style.display = 'block';
    this.el.race.classList.toggle('big', !!big);
    this.el.raceTime.textContent = time;
    this.el.raceSub.textContent = sub || '';
  }
  progress(label, f) {
    if (label === null) {
      this.el.progress.style.display = 'none';
      return;
    }
    this.el.progress.style.display = 'block';
    this.el.progressLabel.textContent = label;
    this.el.progressFill.style.width = `${f * 100}%`;
  }
}

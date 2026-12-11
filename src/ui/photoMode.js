import * as THREE from 'three/webgpu';
import { Poses } from '../player/rig.js';
import { SUITS, applySuitLook } from '../progression/progression.js';
import { DISTRICTS, districtAt } from '../world/city.js';
import { clamp } from '../core/utils.js';

/**
 * Photo mode: freezes the world and hands over a free camera around the hero, with
 * filters, frames, hero poses and scene controls. Shots are saved as PNG files, and a
 * landmark in frame counts for the Landmark Photos activity.
 */

export const FILTERS = ['Natural', 'Noir', 'Comic', 'Vintage', 'Neon Night', 'Sepia', 'Cool Steel', 'Golden Hour'];
const FRAMES = ['None', 'Cinematic', 'Viewfinder', 'Polaroid', 'Comic Panel', 'Front Page'];
const POSES = [
  ['As Is', null],
  ['Hero Stance', (t) => Poses.heroIdle(t)],
  ['Hero Landing', () => Poses.crouchLand()],
  ['Perched', (t) => Poses.perch(t)],
  ['Web Shot', () => Poses.webShoot('R')],
  ['Flying Kick', () => Poses.flyKick()],
  ['Glide', (t) => Poses.glide(t)],
  ['Celebrate', (t) => Poses.cheer(t)],
  ['Hidden', null],
];
const WEATHER = ['clear', 'overcast', 'rain'];
const _v = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

export class PhotoMode {
  constructor(game) {
    this.game = game;
    this.open = false;
    this.tab = 0;
    this.row = 0;
    this.uiHidden = false;
    this.s = { fov: 55, roll: 0, dist: 4.5, ev: 0, filter: 0, amount: 1, vignette: 0.55, grain: 0.25, ca: 0.2, frame: 0, logo: true, pose: 1, turn: 0, suit: 0, hour: 12, weather: 0, crowd: true };
    this.el = document.createElement('div');
    this.el.id = 'photo-mode';
    this.el.innerHTML = `
      <canvas id="pm-frame"></canvas>
      <div class="pm-panel"><div class="pm-title">PHOTO MODE</div><div class="pm-tabs"></div><div class="pm-rows"></div><div class="pm-help"></div></div>
      <div class="pm-flash"></div>
      <div class="pm-saved"><img alt=""><div><b>SAVED</b><span></span></div></div>`;
    document.getElementById('hud').parentElement.appendChild(this.el);
    this.frameCanvas = this.el.querySelector('#pm-frame');
    this.fctx = this.frameCanvas.getContext('2d');
    this.tabsEl = this.el.querySelector('.pm-tabs');
    this.rowsEl = this.el.querySelector('.pm-rows');
    this.helpEl = this.el.querySelector('.pm-help');
    this.savedEl = this.el.querySelector('.pm-saved');
    this.savedT = 0;
  }

  get tabs() {
    const g = this.game;
    const s = this.s;
    const unlocked = SUITS.filter((x) => g.progression.unlocked(x.id));
    const pct = (v) => `${Math.round(v * 100)}%`;
    return [
      { name: 'CAMERA', rows: [
        { label: 'Field of View', value: `${s.fov}°`, step: (d) => (s.fov = clamp(s.fov + d * 5, 20, 100)) },
        { label: 'Roll', value: `${s.roll}°`, step: (d) => (s.roll = clamp(s.roll + d * 5, -45, 45)) },
        { label: 'Distance', value: `${s.dist.toFixed(1)} m`, step: (d) => (s.dist = clamp(+(s.dist + d * 0.5).toFixed(1), 1.2, 14)) },
        { label: 'Exposure', value: `${s.ev > 0 ? '+' : ''}${s.ev.toFixed(1)} EV`, step: (d) => (s.ev = clamp(+(s.ev + d * 0.25).toFixed(2), -2, 2)) },
        { label: 'Reset Camera', value: '', act: () => this._resetCam() },
      ] },
      { name: 'FILTER', rows: [
        { label: 'Filter', value: FILTERS[s.filter], step: (d) => (s.filter = (s.filter + d + FILTERS.length) % FILTERS.length) },
        { label: 'Intensity', value: pct(s.amount), step: (d) => (s.amount = clamp(+(s.amount + d * 0.1).toFixed(1), 0, 1)) },
        { label: 'Vignette', value: pct(s.vignette), step: (d) => (s.vignette = clamp(+(s.vignette + d * 0.1).toFixed(2), 0, 1.2)) },
        { label: 'Film Grain', value: pct(s.grain), step: (d) => (s.grain = clamp(+(s.grain + d * 0.1).toFixed(1), 0, 1)) },
        { label: 'Lens Fringe', value: pct(s.ca), step: (d) => (s.ca = clamp(+(s.ca + d * 0.1).toFixed(1), 0, 1)) },
      ] },
      { name: 'FRAME', rows: [
        { label: 'Frame', value: FRAMES[s.frame], step: (d) => (s.frame = (s.frame + d + FRAMES.length) % FRAMES.length) },
        { label: 'Skyweaver Stamp', value: s.logo ? 'On' : 'Off', step: () => (s.logo = !s.logo) },
      ] },
      { name: 'HERO', rows: [
        { label: 'Pose', value: POSES[s.pose][0], step: (d) => (s.pose = (s.pose + d + POSES.length) % POSES.length) },
        { label: 'Turn', value: `${s.turn}°`, step: (d) => (s.turn = (s.turn + d * 15 + 360) % 360) },
        { label: 'Suit', value: unlocked[s.suit % unlocked.length]?.name || '', step: (d) => (s.suit = (s.suit + d + unlocked.length) % unlocked.length) },
      ] },
      { name: 'SCENE', rows: [
        { label: 'Time of Day', value: fmtHour(s.hour), step: (d) => (s.hour = (s.hour + d * 0.5 + 24) % 24) },
        { label: 'Weather', value: cap(WEATHER[s.weather]), step: (d) => (s.weather = (s.weather + d + WEATHER.length) % WEATHER.length) },
        { label: 'Crowds', value: s.crowd ? 'Visible' : 'Hidden', step: () => (s.crowd = !s.crowd) },
      ] },
    ];
  }

  // ---------------------------------------------------------------- open / close
  toggle(open) {
    const g = this.game;
    if (open === this.open) return;
    this.open = open;
    this.el.classList.toggle('show', open);
    g.hud.root.classList.toggle('photo-hidden', open);
    if (open) {
      const p = g.player;
      this.restore = { hour: g.env.hours, weather: g.weather.kind, auto: g.weather.auto, envPaused: g.env.paused, fov: g.camera.fov };
      const unlocked = SUITS.filter((x) => g.progression.unlocked(x.id));
      this.s.suit = Math.max(0, unlocked.findIndex((x) => x.id === g.progression.suit.id));
      this.s.hour = Math.round(g.env.hours * 2) / 2;
      this.s.weather = Math.max(0, WEATHER.indexOf(g.weather.kind));
      this.s.turn = 0;
      this.s.pose = p.state === 'ground' && p.speed < 2 ? 1 : 0;
      this.heroYaw = p.yaw;
      this.heroPos = p.pos.clone();
      this.pan = new THREE.Vector3();
      // start from the gameplay camera
      const cam = g.camera;
      const tgt = this._target(_v);
      const off = cam.position.clone().sub(tgt);
      this.s.dist = clamp(+off.length().toFixed(1), 1.2, 14);
      this.yaw = Math.atan2(off.x, off.z);
      this.pitch = Math.asin(clamp(off.y / Math.max(0.01, off.length()), -0.95, 0.95));
      this.s.fov = Math.round(cam.fov / 5) * 5;
      this.s.roll = 0;
      this.s.ev = 0;
      this.t = 0;
      this.p0 = this.s.pose;
      g.audio.ui();
      this._render();
    } else {
      const r = this.restore;
      g.env.setHour(r.hour);
      g.env.paused = r.envPaused;
      if (g.weather.kind !== r.weather) g.weather.set(r.weather);
      g.weather.auto = r.auto;
      this._crowd(true);
      g.player.rig.root.visible = true;
      g.progression.applySuit();
      const u = g.post.u;
      u.pfMode.value = 0;
      u.vignette.value = 0.55;
      u.grain.value = 0.025;
      u.ca.value = 0.0012;
      g.camera.up.set(0, 1, 0);
      g.audio.ui();
    }
  }

  _crowd(on) {
    const g = this.game;
    if (g.peds.mesh) g.peds.mesh.visible = on;
  }

  _target(out) {
    const p = this.game.player;
    out.copy(p.pos);
    out.y += 1.0;
    if (this.pan) out.add(this.pan);
    return out;
  }

  _resetCam() {
    this.pan.set(0, 0, 0);
    this.s.dist = 4.5;
    this.s.roll = 0;
    this.s.fov = 55;
    this.yaw = this.heroYaw + Math.PI + 0.5;
    this.pitch = 0.12;
  }

  // ---------------------------------------------------------------- per frame
  update(dt, input) {
    const g = this.game;
    this.t += dt;
    if (input.pressed('back') || input.pressed('pause')) {
      this.toggle(false);
      return;
    }
    if (input.pressed('scan')) {
      this.uiHidden = !this.uiHidden;
      this.el.classList.toggle('ui-off', this.uiHidden);
    }
    const tabs = this.tabs;
    if (input.pressed('tabL') || input.pressed('tabR')) {
      this.tab = (this.tab + (input.pressed('tabR') ? 1 : -1) + tabs.length) % tabs.length;
      this.row = 0;
      g.audio.ui();
      this._render();
    }
    const rows = tabs[this.tab].rows;
    const nav = (input.pressed('down') ? 1 : 0) - (input.pressed('up') ? 1 : 0);
    if (nav) {
      this.row = (this.row + nav + rows.length) % rows.length;
      g.audio.ui();
      this._render();
    }
    const dx = (input.pressed('right') ? 1 : 0) - (input.pressed('left') ? 1 : 0);
    const row = rows[this.row];
    if (dx && row) {
      if (row.step) row.step(dx);
      else if (row.act) row.act();
      g.audio.ui();
      this._render();
    }
    if (input.pressed('confirm')) {
      if (row?.act && !row.step) {
        row.act();
        this._render();
      } else this.capture();
    }

    // free camera: orbit with look, move with the stick / WASD (kept near the hero)
    const look = input.lookDelta(dt);
    this.yaw -= look.x;
    this.pitch = clamp(this.pitch + look.y, -1.35, 1.35);
    const s = this.s;
    const fwd = _v.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
    const mv = new THREE.Vector3().addScaledVector(fwd, input.move.y).addScaledVector(right, input.move.x).multiplyScalar(dt * 4);
    if (input.held('swing')) mv.y -= dt * 3;
    if (input.held('jump') && !input.pressed('confirm')) mv.y += dt * 3;
    this.pan.add(mv);
    if (this.pan.length() > 9) this.pan.setLength(9);

    // scene
    const env = g.env;
    env.paused = true;
    if (Math.abs(env.hours - s.hour) > 0.01) env.setHour(s.hour);
    const wk = WEATHER[s.weather];
    if (g.weather.kind !== wk) {
      g.weather.set(wk);
      g.weather.auto = false;
    }
    this._crowd(s.crowd);

    // hero pose
    const p = g.player;
    const rig = p.rig;
    rig.root.visible = POSES[s.pose][0] !== 'Hidden';
    const unlocked = SUITS.filter((x) => g.progression.unlocked(x.id));
    const suit = unlocked[s.suit % unlocked.length];
    if (suit && suit !== this._suitShown) {
      this._suitShown = suit;
      applySuitLook(rig, suit);
    }
    const poseFn = POSES[s.pose][1];
    if (poseFn) {
      rig.setPose(poseFn(this.t));
      rig.body.rotation.set(0, 0, 0);
      rig.body.position.set(0, -0.95, 0);
      rig.root.quaternion.setFromAxisAngle(_up, this.heroYaw + (s.turn * Math.PI) / 180);
      rig.root.position.set(p.pos.x, p.pos.y + 0.95, p.pos.z);
      rig.update(dt, 10);
      rig.root.updateMatrixWorld(true);
      p.wings.update(dt, POSES[s.pose][0] === 'Glide', rig);
      for (const t of p.trails) t.mesh.visible = false;
    } else if (s.pose !== this.p0) {
      // back to the frozen gameplay pose
      rig.root.visible = POSES[s.pose][0] !== 'Hidden';
    }

    // camera
    const cam = g.camera;
    const tgt = this._target(new THREE.Vector3());
    const cp = Math.cos(this.pitch);
    cam.position.set(tgt.x + Math.sin(this.yaw) * cp * s.dist, tgt.y + Math.sin(this.pitch) * s.dist, tgt.z + Math.cos(this.yaw) * cp * s.dist);
    const gy = g.city.groundHeight(cam.position.x, cam.position.z, cam.position.y + 1);
    if (cam.position.y < gy + 0.25) cam.position.y = gy + 0.25;
    cam.up.set(0, 1, 0);
    cam.lookAt(tgt);
    cam.rotateZ((s.roll * Math.PI) / 180);
    cam.fov = s.fov;
    cam.updateProjectionMatrix();

    if (this.savedT > 0 && (this.savedT -= dt) <= 0) this.savedEl.classList.remove('show');
  }

  /** Post-processing overrides, applied after the regular grade uniforms each frame. */
  applyPost() {
    const u = this.game.post.u;
    const s = this.s;
    u.pfMode.value = s.filter;
    u.pfAmt.value = s.amount;
    u.vignette.value = s.vignette;
    u.grain.value = 0.01 + s.grain * 0.12;
    u.ca.value = 0.0004 + s.ca * 0.008;
    u.exposure.value *= Math.pow(2, s.ev);
    u.speed.value = 0;
    u.desat.value = 0;
    this._drawFrame(this.fctx, this.frameCanvas, false);
  }

  _render() {
    const tabs = this.tabs;
    this.tabsEl.innerHTML = tabs.map((t, i) => `<span class="${i === this.tab ? 'on' : ''}">${t.name}</span>`).join('');
    this.rowsEl.innerHTML = tabs[this.tab].rows
      .map((r, i) => `<div class="pm-row ${i === this.row ? 'on' : ''}"><span>${r.label}</span><em>${r.step ? `<i>‹</i>${r.value}<i>›</i>` : r.value}</em></div>`)
      .join('');
    const inp = this.game.input;
    this.helpEl.innerHTML = [
      `${inp.glyph('tabL')}${inp.glyph('tabR')} Tabs`, `${inp.device === 'keyboard' ? '<span class="key">↑↓</span>' : inp.glyph('photo')} Select`,
      `${inp.device === 'keyboard' ? '<span class="key">←→</span>' : inp.glyph('left')} Adjust`, `${inp.glyph('move')} Move`, `${inp.glyph('look')} Orbit`,
      `${inp.glyph('confirm')} Take Photo`, `${inp.glyph('scan')} Hide UI`, `${inp.glyph('back')} Exit`,
    ].map((x) => `<span>${x}</span>`).join('');
  }

  // ---------------------------------------------------------------- frames
  _drawFrame(g, canvas, forExport, W0, H0) {
    const dpr = forExport ? 1 : Math.min(2, window.devicePixelRatio || 1);
    const W = W0 || Math.round(innerWidth * dpr), H = H0 || Math.round(innerHeight * dpr);
    if (!forExport && (canvas.width !== W || canvas.height !== H)) {
      canvas.width = W;
      canvas.height = H;
    }
    if (!forExport) g.clearRect(0, 0, W, H);
    const s = this.s;
    const k = H / 1080;
    const game = this.game;
    const district = DISTRICTS[districtAt(game.player.pos.x, game.player.pos.z)]?.name || 'New Harbor';
    const time = game.env.timeString();
    const font = (wt, px, fam = "'Inter', system-ui, sans-serif") => `${wt} ${Math.round(px * k)}px ${fam}`;
    switch (FRAMES[s.frame]) {
      case 'Cinematic': {
        const bh = Math.max(0, (H - W / 2.39) / 2);
        g.fillStyle = '#000';
        g.fillRect(0, 0, W, bh);
        g.fillRect(0, H - bh, W, bh);
        g.fillStyle = 'rgba(255,255,255,0.75)';
        g.font = font(500, 20);
        g.textAlign = 'right';
        g.textBaseline = 'middle';
        g.fillText(`${district.toUpperCase()}  ·  ${time}`, W - 60 * k, H - bh / 2);
        break;
      }
      case 'Viewfinder': {
        g.strokeStyle = 'rgba(255,255,255,0.85)';
        g.lineWidth = 3 * k;
        const m = 60 * k, L = 70 * k;
        for (const [x, y, sx, sy] of [[m, m, 1, 1], [W - m, m, -1, 1], [m, H - m, 1, -1], [W - m, H - m, -1, -1]]) {
          g.beginPath();
          g.moveTo(x, y + sy * L);
          g.lineTo(x, y);
          g.lineTo(x + sx * L, y);
          g.stroke();
        }
        g.lineWidth = 1.5 * k;
        g.beginPath();
        g.moveTo(W / 2 - 18 * k, H / 2); g.lineTo(W / 2 + 18 * k, H / 2);
        g.moveTo(W / 2, H / 2 - 18 * k); g.lineTo(W / 2, H / 2 + 18 * k);
        g.stroke();
        g.fillStyle = '#ff3b3b';
        g.beginPath(); g.arc(m + 30 * k, m + 34 * k, 9 * k, 0, Math.PI * 2); g.fill();
        g.fillStyle = 'rgba(255,255,255,0.9)';
        g.font = font(600, 22, 'ui-monospace, monospace');
        g.textAlign = 'left';
        g.textBaseline = 'middle';
        g.fillText('REC', m + 48 * k, m + 35 * k);
        g.textAlign = 'right';
        g.fillText(`ISO 800   1/250   f2.8   ${s.fov}°`, W - m - 20 * k, m + 35 * k);
        g.fillText(`${time}  ${district.toUpperCase()}`, W - m - 20 * k, H - m - 30 * k);
        break;
      }
      case 'Polaroid': {
        const side = 46 * k, top = 46 * k, bottom = 190 * k;
        g.fillStyle = '#f3efe6';
        g.fillRect(0, 0, W, top);
        g.fillRect(0, H - bottom, W, bottom);
        g.fillRect(0, 0, side, H);
        g.fillRect(W - side, 0, side, H);
        g.fillStyle = 'rgba(0,0,0,0.18)';
        g.fillRect(side, top, W - side * 2, 3 * k);
        g.fillStyle = '#2b2b30';
        g.font = font('italic 600', 46, "'Segoe Print', 'Bradley Hand', 'Comic Sans MS', cursive");
        g.textAlign = 'left';
        g.textBaseline = 'middle';
        g.fillText(`Skyweaver · ${district}`, side + 20 * k, H - bottom / 2);
        g.font = font(500, 24, "'Segoe Print', 'Bradley Hand', cursive");
        g.textAlign = 'right';
        g.fillText(time, W - side - 20 * k, H - bottom / 2 + 6 * k);
        break;
      }
      case 'Comic Panel': {
        const b = 34 * k;
        g.fillStyle = '#fbf7ea';
        g.fillRect(0, 0, W, b); g.fillRect(0, H - b, W, b); g.fillRect(0, 0, b, H); g.fillRect(W - b, 0, b, H);
        g.strokeStyle = '#111';
        g.lineWidth = 9 * k;
        g.strokeRect(b, b, W - 2 * b, H - 2 * b);
        // caption box
        const text = `MEANWHILE, IN ${district.toUpperCase()}…`;
        g.font = font(800, 34, "'Bangers', 'Impact', 'Arial Black', sans-serif");
        const tw = g.measureText(text).width;
        g.fillStyle = '#ffe14a';
        g.fillRect(b + 6 * k, b + 6 * k, tw + 48 * k, 70 * k);
        g.lineWidth = 5 * k;
        g.strokeRect(b + 6 * k, b + 6 * k, tw + 48 * k, 70 * k);
        g.fillStyle = '#111';
        g.textAlign = 'left';
        g.textBaseline = 'middle';
        g.fillText(text, b + 30 * k, b + 42 * k);
        // sound effect burst
        const cx = W - b - 190 * k, cy = H - b - 150 * k;
        g.save();
        g.translate(cx, cy);
        g.rotate(-0.12);
        g.beginPath();
        for (let i = 0; i < 28; i++) {
          const a = (i / 28) * Math.PI * 2;
          const r = (i % 2 ? 105 : 150) * k;
          g[i ? 'lineTo' : 'moveTo'](Math.cos(a) * r * 1.25, Math.sin(a) * r * 0.8);
        }
        g.closePath();
        g.fillStyle = '#ff4a3a';
        g.fill();
        g.lineWidth = 6 * k;
        g.stroke();
        g.font = font(900, 64, "'Bangers', 'Impact', 'Arial Black', sans-serif");
        g.textAlign = 'center';
        g.fillStyle = '#fff3a0';
        g.strokeStyle = '#111';
        g.lineWidth = 8 * k;
        g.strokeText('THWIP!', 0, 4 * k);
        g.fillText('THWIP!', 0, 4 * k);
        g.restore();
        break;
      }
      case 'Front Page': {
        const mh = 190 * k;
        g.fillStyle = '#f2eee4';
        g.fillRect(0, 0, W, mh);
        g.fillRect(0, H - 70 * k, W, 70 * k);
        g.fillStyle = '#121212';
        g.font = font(900, 92, "'Georgia', 'Times New Roman', serif");
        g.textAlign = 'center';
        g.textBaseline = 'alphabetic';
        g.fillText('THE HARBOR HERALD', W / 2, 100 * k);
        g.fillRect(40 * k, 120 * k, W - 80 * k, 3 * k);
        g.font = font(700, 40, "'Georgia', 'Times New Roman', serif");
        g.fillText('WHO IS SKYWEAVER?', W / 2, 172 * k);
        g.font = font(500, 18, "'Georgia', serif");
        g.textAlign = 'left';
        g.fillText(`NEW HARBOR · ${time} · LATE EDITION`, 40 * k, 145 * k);
        g.textAlign = 'right';
        g.fillText('ONE DOLLAR', W - 40 * k, 145 * k);
        g.textAlign = 'center';
        g.font = font('italic 500', 24, "'Georgia', serif");
        g.fillText(`Masked hero sighted over ${district} as crews go dark across the city`, W / 2, H - 26 * k);
        break;
      }
    }
    if (s.logo) {
      const fr = FRAMES[s.frame];
      const y = fr === 'Polaroid' ? H - 230 * k : fr === 'Front Page' ? H - 110 * k : fr === 'Cinematic' ? H - Math.max(0, (H - W / 2.39) / 2) - 40 * k : H - 60 * k;
      const x = fr === 'Polaroid' ? 70 * k : fr === 'Comic Panel' ? 60 * k : 50 * k;
      g.save();
      g.globalAlpha = 0.85;
      g.fillStyle = '#ffffff';
      g.shadowColor = 'rgba(0,0,0,0.6)';
      g.shadowBlur = 8 * k;
      g.font = font(800, 26);
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      g.fillText('SKYWEAVER', x + 34 * k, y);
      g.strokeStyle = '#38f5e2';
      g.lineWidth = 3 * k;
      g.beginPath();
      g.moveTo(x, y); g.lineTo(x + 12 * k, y - 12 * k); g.lineTo(x + 24 * k, y); g.lineTo(x + 12 * k, y + 12 * k); g.closePath();
      g.stroke();
      g.restore();
    }
  }

  // ---------------------------------------------------------------- capture
  capture() {
    const g = this.game;
    g.audio.shutter();
    const fl = this.el.querySelector('.pm-flash');
    fl.classList.remove('go');
    void fl.offsetWidth;
    fl.classList.add('go');
    // landmark credit
    let best = null;
    for (const l of g.city.landmarks) {
      if (l.pos.distanceTo(g.player.pos) > l.radius) continue;
      const ndc = l.pos.clone().project(g.camera);
      if (ndc.z > 1 || Math.abs(ndc.x) > 0.8 || Math.abs(ndc.y) > 0.85) continue;
      best = l;
      break;
    }
    g.wantPhoto = (url, src) => {
      let out = url;
      try {
        const c = document.createElement('canvas');
        c.width = src.width;
        c.height = src.height;
        const ctx = c.getContext('2d');
        ctx.drawImage(src, 0, 0);
        this._drawFrame(ctx, c, true, c.width, c.height);
        out = c.toDataURL('image/png');
        const a = document.createElement('a');
        const d = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        a.download = `skyweaver-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.png`;
        a.href = out;
        if (!g.noDownloads) a.click();
      } catch (e) {
        console.warn('photo export failed', e);
      }
      this.lastShot = out;
      const save = g.activities.save;
      save.photosTaken = (save.photosTaken || 0) + 1;
      let note = 'Saved to your downloads';
      if (best && !save.photos.includes(best.id)) {
        save.photos.push(best.id);
        g.activities.addXP(120, `Landmark: ${best.name}`);
        g.feed?.event('photo', { what: best.name });
        note = `New landmark: ${best.name}`;
      }
      g.activities.persist();
      this.savedEl.querySelector('img').src = out;
      this.savedEl.querySelector('span').textContent = note;
      this.savedEl.classList.add('show');
      this.savedT = 2.6;
      g.trophies?.check();
    };
  }
}

function fmtHour(h) {
  const hh = Math.floor(h), mm = Math.round((h - hh) * 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}
function cap(s) {
  return s[0].toUpperCase() + s.slice(1);
}

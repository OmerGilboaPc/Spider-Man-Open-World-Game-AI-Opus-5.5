import * as THREE from 'three/webgpu';
import { installAtmosphere } from './render/atmosphere.js';
import { FramePipeline } from './render/post.js';
import { Input } from './core/input.js';
import { Audio } from './core/audio.js';
import { Particles } from './core/fx.js';
import { worldUniforms } from './world/materials.js';
import { City, DISTRICTS } from './world/city.js';
import { loadProps } from './world/props.js';
import { loadFacadeTextures, loadGroundTextures, groundUniforms, facadeUniforms } from './world/facadeTextures.js';
import { Environment } from './world/environment.js';
import { Traffic } from './world/traffic.js';
import { Pedestrians } from './world/pedestrians.js';
import { Ambient } from './world/ambient.js';
import { Pigeons } from './world/wildlife.js';
import { Weather } from './world/weather.js';
import { Player } from './player/player.js';
import { CameraRig } from './player/cameraRig.js';
import { Combat } from './combat/combat.js';
import { Activities } from './activities/activities.js';
import { MiniGames } from './activities/minigames.js';
import { HUD } from './ui/hud.js';
import { clamp } from './core/utils.js';

const _shD = new THREE.Vector3(), _shF = new THREE.Vector3();
const QUALITY = {
  // gi: screen-space global illumination (bounce light + AO), ssr: screen-space reflections,
  // taa: temporal anti-aliasing, ao: GTAO when GI is off
  Ultra: { pr: 1.25, shadow: 4096, extent: 170, shadows: true, post: { gi: true, ssr: true, taa: true, bloom: true, ao: false, half: false } },
  High: { pr: 1, shadow: 4096, extent: 170, shadows: true, post: { gi: true, ssr: true, taa: true, bloom: true, ao: false, half: true } },
  Medium: { pr: 1, shadow: 2048, extent: 140, shadows: true, post: { gi: false, ssr: false, taa: true, bloom: true, ao: true, half: true } },
  Low: { pr: 0.75, shadow: 1024, extent: 110, shadows: false, post: { gi: false, ssr: false, taa: false, bloom: false, ao: false, half: true } },
};
const _sunP = new THREE.Vector3();
const _camF = new THREE.Vector3();
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

class Game {
  async init() {
    const setLoad = async (f, text) => {
      document.getElementById('load-fill').style.width = `${f * 100}%`;
      document.getElementById('load-text').textContent = text;
      await nextFrame();
    };
    await setLoad(0.05, 'Starting renderer…');
    const canvas = document.getElementById('game');
    this.canvas = canvas;
    // WebGPU where available, WebGL 2 otherwise (same node materials and effects)
    const forceWebGL = !navigator.gpu || new URLSearchParams(location.search).has('webgl');
    this.renderer = new THREE.WebGPURenderer({ canvas, antialias: false, powerPreference: 'high-performance', forceWebGL });
    await this.renderer.init();
    this.backend = this.renderer.backend.isWebGPUBackend ? 'WebGPU' : 'WebGL 2';
    this.renderer.setSize(innerWidth, innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // tone mapping and colour grading happen in the FinalPass
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.scene = new THREE.Scene();
    installAtmosphere(this.scene);
    this.camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.25, 9000);

    this.input = new Input(canvas);
    this.audio = new Audio();
    this.counters = { swings: 0, swingJumps: 0, zips: 0, launches: 0, dives: 0, wallruns: 0 };
    this.timeScale = 1;
    this.hitstopT = 0;
    this.slowmoT = 0;
    this.slowmoScale = 1;
    this.styleXP = 0;
    this.styleT = 0;
    this.paused = false;
    this.mode = 'loading';

    await setLoad(0.08, 'Loading facades…');
    const lowTex = (localStorage.getItem('skyweaver-quality') || 'High') === 'Low';
    try {
      await Promise.all([loadFacadeTextures(this.renderer, lowTex ? 512 : 1024), loadGroundTextures(this.renderer, lowTex ? 512 : 1024), loadProps(this.renderer)]);
    } catch (e) {
      console.warn('facade textures unavailable, using procedural facades', e);
    }
    this.texUniforms = { ground: groundUniforms, facade: facadeUniforms };
    await setLoad(0.15, 'Raising New Harbor…');
    this.city = new City(this.scene);
    await setLoad(0.5, 'Painting the sky…');
    this.env = new Environment(this.scene, this.renderer);
    this.fx = new Particles(this.scene);

    // start on a rooftop with a view of Aurora Tower
    const ap = this.city.auroraPos;
    let start = null, bestD = 1e9;
    for (const b of this.city.buildings) {
      if (b.district !== 3 || b.landmark || b.h < 45 || b.h > 110) continue;
      const d = Math.abs(Math.hypot(b.cx - ap.x, b.cz - ap.z) - 260);
      if (d < bestD) {
        bestD = d;
        start = b;
      }
    }
    const sp = start ? new THREE.Vector3(start.cx, start.h + 0.5, start.cz) : new THREE.Vector3(0, 60, 0);
    sp.y = this.city.groundHeight(sp.x, sp.z, sp.y + 30);
    this.startPos = sp;

    await setLoad(0.62, 'Suiting up…');
    this.player = new Player(this, sp);
    this.cam = new CameraRig(this.camera, this.city);
    const toTower = new THREE.Vector3().subVectors(ap, sp);
    this.player.yaw = Math.atan2(toTower.x, toTower.z);
    this.cam.snapBehind(this.player.yaw);
    this.player.state = 'ground';

    await setLoad(0.72, 'Filling the streets…');
    this.combat = new Combat(this);
    this.traffic = new Traffic(this);
    this.peds = new Pedestrians(this, (localStorage.getItem('skyweaver-quality') || 'High') === 'Low' ? 260 : 420);
    this.ambient = new Ambient(this);
    this.pigeons = new Pigeons(this);
    this.weather = new Weather(this);
    await setLoad(0.85, 'Wiring up the city…');
    this.hud = new HUD(this);
    this.activities = new Activities(this);
    this.minigames = new MiniGames(this);
    this._applyLevel(this.activities.save.level, true);
    this._applySettings();

    // scan pulse effect
    this.scanRing = new THREE.Mesh(
      new THREE.RingGeometry(0.96, 1, 96),
      new THREE.MeshBasicMaterial({ color: 0x38f5e2, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false })
    );
    this.scanRing.rotation.x = -Math.PI / 2;
    this.scene.add(this.scanRing);
    this.scanT = 10;

    // post-processing
    this.quality = localStorage.getItem('skyweaver-quality') || 'High';
    this._setupComposer();
    this.setQuality(this.quality);

    await setLoad(0.95, 'Compiling shaders…');
    this.renderer.setRenderTarget(null);
    await this.post.compile();
    await setLoad(1, 'Ready');

    window.addEventListener('resize', () => this._resize());
    this.input.onDeviceChange = () => this._updateStartText();
    this.input.onFirstGesture = () => {
      if (this.audio.ctx && this.audio.ctx.state === 'suspended') this.audio.ctx.resume();
    };
    document.getElementById('loading').style.display = 'none';
    document.getElementById('title').style.display = 'flex';
    document.getElementById('title').addEventListener('click', () => this.startGame());
    this._updateStartText();
    this.mode = 'title';
    this.titleT = 0;
    this.last = performance.now();
    this.renderer.setAnimationLoop(() => this.frame());
  }

  _updateStartText() {
    const el = document.getElementById('start-text');
    if (!el) return;
    el.innerHTML = this.input.device === 'keyboard' ? 'Click or press <b>SPACE</b> to begin' : `Press ${this.input.glyph('jump')} to begin`;
  }

  _setupComposer() {
    this.post = new FramePipeline(this.renderer, this.scene, this.camera);
  }

  setQuality(q) {
    this.quality = q;
    const Q = QUALITY[q];
    localStorage.setItem('skyweaver-quality', q);
    const pr = Math.min(window.devicePixelRatio || 1, Q.pr);
    this.renderer.setPixelRatio(pr);
    this.post.configure(Q.post);
    this.env.setShadowExtent(Q.extent);
    this._shExt = 0;
    this.renderer.shadowMap.enabled = Q.shadows;
    this.env.sun.castShadow = Q.shadows;
    // the node renderer resizes its shadow map from mapSize (disposing it here would leave the light unshadowed)
    this.env.sun.shadow.mapSize.set(Q.shadow, Q.shadow);
    this.scene.traverse((o) => {
      if (o.material) o.material.needsUpdate = true;
    });
    this._resize();
  }
  cycleQuality() {
    const order = ['Ultra', 'High', 'Medium', 'Low'];
    this.setQuality(order[(order.indexOf(this.quality) + 1) % order.length]);
  }

  _resize() {
    this.camera.aspect = innerWidth / innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(innerWidth, innerHeight);
    const pr = this.renderer.getPixelRatio();
    this.post.setSize(innerWidth * pr, innerHeight * pr);
  }

  _applySettings() {
    const st = this.activities.save.settings || {};
    if (st.invertY !== undefined) this.input.invertY = st.invertY;
    if (st.sensitivity) this.input.sensitivity = st.sensitivity;
    if (st.music !== undefined) this.audio.musicOn = st.music;
  }
  _saveSettings() {
    this.activities.save.settings = { invertY: this.input.invertY, sensitivity: this.input.sensitivity, music: this.audio.musicOn };
    this.activities.persist();
  }

  startGame() {
    if (this.mode !== 'title') return;
    this.audio.init();
    this.mode = 'play';
    document.getElementById('title').style.display = 'none';
    this.hud.show(true);
    this.input.wantPointerLock = true;
    if (this.input.device === 'keyboard') this.canvas.requestPointerLock?.();
    this.player.pos.copy(this.startPos);
    this.cam.snapBehind(this.player.yaw);
    this.cam.smoothTarget.copy(this.player.pos);
    this.hud.banner('NEW HARBOR', 'Your city. Your night. Swing.', 'info');
  }

  // ------------------------------------------------------------- game hooks
  tryInteract() {
    return this.minigames.tryInteract() || this.activities.tryInteract();
  }
  hitstop(t) {
    this.hitstopT = Math.max(this.hitstopT, t);
  }
  setSlowmo(scale, dur) {
    this.slowmoScale = scale;
    this.slowmoT = dur;
  }
  /** A stylish move. quiet moves add to the combo without a toast. */
  onStyle(name, xp, quiet = false) {
    if (!quiet) this.hud.style(name, xp);
    this.styleXP += xp * 0.5;
    if (name.startsWith('Perfect')) this.player.focus = Math.min(3, this.player.focus + 0.1);
    // combo: each move adds points and nudges the multiplier; the chain stays alive while you keep moving
    const c = (this.combo ||= { pts: 0, mult: 1, t: 0, window: 3.5, n: 0, last: '' });
    c.pts += xp * 10;
    c.n++;
    c.mult = Math.min(5, 1 + c.n * 0.12 + (name.startsWith('Perfect') ? 0.2 : 0));
    c.t = 0;
    c.last = name;
    this.minigames?.onStyle?.(name, xp);
  }
  _updateCombo(dt) {
    const c = this.combo;
    if (!c || c.n === 0) return this.hud.combo(null);
    const p = this.player;
    // airborne movement keeps the chain, standing still on the ground drains it fast
    const drain = p.state === 'ground' ? (p.vel.lengthSq() > 30 ? 1 : 2.5) : p.state === 'perch' ? 1.5 : 0.55;
    c.t += dt * drain;
    if (c.t >= c.window) {
      const score = Math.round(c.pts * c.mult);
      if (score >= 40) {
        const xp = Math.round(score / 20);
        this.activities.addXP(xp, 'Style Combo');
        this.activities.save.bestCombo = Math.max(this.activities.save.bestCombo || 0, score);
        this.minigames?.onComboBank?.(score);
      }
      this.combo = null;
      this.hud.combo(null, score >= 40);
      return;
    }
    this.hud.combo(c);
  }
  onCombatHit() {}
  onEnemyDown(e, kind) {
    this.styleXP += kind === 'finisher' ? 25 : 10;
  }
  onHeroLanding(pos, impact) {
    if (impact > 12) this.pigeons.scare(pos, 18);
    this.minigames.onLanding(impact);
    if (impact > 30) {
      const n = this.peds.react(pos, 18, 'cheer');
      if (n > 0) {
        this.audio.cheer();
        if (Math.random() < 0.5) {
          const lines = ["It's Skyweaver!", 'Whoa, did you see that?!', 'Skyweaver! Over here!', 'Best. Day. Ever.', 'Get a picture!', 'New Harbor loves you!'];
          this.hud.toast(`“${lines[Math.floor(Math.random() * lines.length)]}”`);
        }
      }
    }
  }
  onHeroDown() {
    this.hud.banner('DOWN BUT NOT OUT', 'Regrouping…', 'fail');
    this.hud.fade(1.4);
    setTimeout(() => {
      this.player.hp = this.player.maxHp;
      this.player.action = null;
      this.player.respawnT = 0.01;
      if (this.activities.crime) this.activities._endCrime(false);
    }, 900);
    this.minigames.onHeroDown();
  }
  onLevelUp(level) {
    this._applyLevel(level);
    this.audio.levelUp();
    this.input.rumble(0.5, 0.8, 300);
  }
  _applyLevel(level, silent = false) {
    const p = this.player;
    const prevZips = p.stats.zipCharges;
    p.maxHp = 100 + (level - 1) * 8;
    p.stats.swingSpeed = Math.min(1.25, 1 + (level - 1) * 0.025);
    p.stats.damage = 1 + (level - 1) * 0.06;
    p.stats.zipCharges = 3 + (level >= 4 ? 1 : 0) + (level >= 8 ? 1 : 0);
    p.hp = p.maxHp;
    if (!silent) {
      let perks = `+8 Health · +2.5% Swing Speed · +6% Damage`;
      if (p.stats.zipCharges > prevZips) perks += ' · +1 Web Zip charge';
      this.hud.levelUp(level, perks);
    }
  }
  pulseScan(pos, color) {
    this.scanRing.position.set(pos.x, pos.y + 2, pos.z);
    this.scanRing.material.color.setHex(color);
    this.scanT = 0;
  }
  fastTravel(x, z) {
    this.hud.fade(1.0);
    setTimeout(() => {
      const gy = this.city.groundHeight(x, z, 2000);
      this.player.pos.set(x + 4, gy + 0.2, z + 4);
      this.player.vel.set(0, 0, 0);
      this.player.setState('air');
      this.cam.smoothTarget.copy(this.player.pos);
    }, 450);
  }
  togglePause(open) {
    this.paused = open;
    this.hud.openPause(open);
    this.env.timeFrozenByPause = open;
    if (!open) this._saveSettings();
    if (open && document.pointerLockElement) document.exitPointerLock();
  }
  cycleTime() {
    const stops = [7, 12, 17.6, 19.4, 22, 2];
    const h = this.env.hours;
    const next = stops.find((s) => s > h + 0.1) ?? stops[0];
    this.env.setHour(next);
  }

  // ------------------------------------------------------------- frame
  frame() {
    const now = performance.now();
    let dt = (now - this.last) / 1000;
    this.last = now;
    dt = Math.min(dt, 1 / 20);
    const input = this.input;
    input.update();

    if (this.mode === 'title') {
      this.titleT += dt;
      if (input.pressed('jump') || input.pressed('pause')) this.startGame();
      const ap = this.city.auroraPos;
      const a = this.titleT * 0.04 + 0.6;
      this.camera.position.set(ap.x + Math.cos(a) * 420, 170 + Math.sin(this.titleT * 0.1) * 20, ap.z + Math.sin(a) * 420);
      this.camera.lookAt(ap.x, 160, ap.z);
      this.camera.fov = 60;
      this.camera.updateProjectionMatrix();
      this._worldUpdate(dt, false);
      this.post.render();
      return;
    }
    if (this.mode === 'debugcam') {
      // fixed camera for screenshots / photo comparisons (set from the console)
      this._worldUpdate(dt, false);
      this.post.render();
      return;
    }
    if (this.mode !== 'play') return;

    // menus
    if (input.pressed('pause') && !this.hud.mapOpen) this.togglePause(!this.paused);
    if (input.pressed('map') && !this.paused) {
      this.hud.openMap(!this.hud.mapOpen);
      this.audio.ui();
    }
    if (this.paused) {
      this.hud.updatePause(input);
      this.audio.update(dt, { paused: true });
      this.post.render();
      return;
    }
    if (this.hud.mapOpen) {
      if (input.pressed('dodge')) this.hud.openMap(false);
      else this.hud.updateMap(dt, input);
      this.audio.update(dt, { paused: true });
      return;
    }

    // time scaling: hit-stop and slow motion
    let ts = 1;
    if (this.hitstopT > 0) {
      this.hitstopT -= dt;
      ts = 0.06;
    } else if (this.slowmoT > 0) {
      this.slowmoT -= dt;
      ts = this.slowmoScale + (1 - this.slowmoScale) * clamp(1 - this.slowmoT / 0.3, 0, 1) * (this.slowmoT < 0.3 ? 1 : 0);
    }
    const gdt = dt * ts;

    if (input.pressed('photo')) this.activities.tryPhoto();
    if (input.pressed('scan') && !input.held('finisherL')) this.cam.recenter = true;

    this.player.update(gdt);
    this.combat.update(gdt);
    this.activities.update(gdt);
    this.minigames.update(gdt);
    this._worldUpdate(gdt, true);
    this.cam.update(Math.max(gdt, dt * 0.35), this.player, input);
    this.hud.update(dt);
    this._updateCombo(dt);

    // style xp trickle
    this.styleT += dt;
    if (this.styleT > 6 && this.styleXP >= 10) {
      this.activities.addXP(Math.round(this.styleXP), 'Style');
      this.styleXP = 0;
      this.styleT = 0;
    }

    // scan ring
    if (this.scanT < 3) {
      this.scanT += dt;
      const r = this.scanT * 450;
      this.scanRing.scale.set(r, r, r);
      this.scanRing.material.opacity = (1 - this.scanT / 3) * 0.8;
    } else this.scanRing.material.opacity = 0;

    this.audio.update(dt, {
      speed: this.player.state === 'ground' ? 0 : this.player.speed,
      siren: this.activities.crime && !this.activities.crime.done ? clamp(1 - this.activities.crime.pos.distanceTo(this.player.pos) / 500, 0, 1) : 0,
      combat: this.player.inCombat ? 0.9 : 0,
    });

    this.post.render();
    if (this.wantPhoto) {
      const cb = this.wantPhoto;
      this.wantPhoto = null;
      let url = '';
      try {
        url = this.renderer.domElement.toDataURL('image/jpeg', 0.8);
      } catch (e) {
        url = '';
      }
      cb(url);
    }
  }

  _worldUpdate(dt, playing) {
    worldUniforms.uTime.value += dt;
    const focus = playing ? this.player.pos : this.debugFocus || this.city.auroraPos;
    // shadows follow the view: pushed ahead of the camera and widened with altitude
    const cam = this.camera;
    cam.getWorldDirection(_shD);
    _shD.y = 0;
    if (_shD.lengthSq() < 1e-4) _shD.set(0, 0, -1);
    _shD.normalize();
    const base = QUALITY[this.quality || 'High'].extent;
    const ext = Math.min(base * 2.6, base * (1 + Math.max(0, cam.position.y - 25) / 140));
    if (Math.abs(ext - (this._shExt || 0)) > base * 0.06) {
      this._shExt = ext;
      this.env.setShadowExtent(ext);
    }
    _shF.set(cam.position.x, Math.min(focus.y, cam.position.y), cam.position.z).addScaledVector(_shD, ext * 0.55);
    if (!this.paused) {
      this.env.update(dt, focus, _shF);
      this.weather.update(dt, this.camera);
      this.weather.applyLighting(this.env);
    }
    this.city.update(dt, worldUniforms.uTime.value, this.env.hours);
    this.city.setNight(worldUniforms.uNight.value);
    this.traffic.update(dt);
    this.peds.update(dt);
    this.ambient.update(dt);
    this.pigeons.update(dt);
    this.fx.update(dt, this.renderer.domElement.height);
    this._updatePost(dt, playing);
  }

  _updatePost(dt, playing) {
    const n = worldUniforms.uNight.value;
    const env = this.env;
    this.post.setBloom(0.16 + 0.5 * n, 1.5 - 0.65 * n);
    const u = this.post.u;
    u.time.value = worldUniforms.uTime.value;
    u.exposure.value = env.exposure;
    // speed blur while swinging / diving fast
    let sp = 0;
    if (playing && this.player && this.player.state !== 'ground') sp = clamp((this.player.speed - 26) / 40, 0, 1) * 0.85;
    u.speed.value += (sp - u.speed.value) * Math.min(1, dt * 4);
    const slow = this.slowmoT > 0 ? 1 : 0;
    u.desat.value += (slow * 0.55 - u.desat.value) * Math.min(1, dt * 8);
    // sun position on screen for glare and lens flare
    const sd = env.sunDir;
    this.camera.getWorldDirection(_camF);
    _sunP.copy(this.camera.position).addScaledVector(sd, 1000).project(this.camera);
    const front = _camF.dot(sd) > 0.05 && Math.abs(_sunP.x) < 1.3 && Math.abs(_sunP.y) < 1.3;
    u.sun.value.set(_sunP.x * 0.5 + 0.5, _sunP.y * 0.5 + 0.5, front ? smoothstep01((sd.y + 0.03) / 0.12) : 0);
    u.sunCol.value.copy(env.k.sun).multiplyScalar(0.22 * Math.min(1.5, env.k.sunI));
    // colour grade: teal shadows / warm highlights by day, cool and crisp at night
    const g = 1 - n;
    u.lift.value.set(0.005 * n, 0.012 * g + 0.012 * n, 0.03 * g + 0.045 * n);
    u.gain.value.set(1.045 * g + 0.97 * n, 1.0 * g + 0.99 * n, 0.95 * g + 1.05 * n);
    u.gamma.value.set(1.0, 1.0, 1.0);
    u.sat.value = 1.14 * g + 1.12 * n;
    u.contrast.value = 1.12 * g + 1.1 * n;
  }
}

function smoothstep01(x) {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
}

const game = new Game();
window.__game = game;
game.init().catch((e) => {
  console.error(e);
  document.getElementById('load-text').textContent = `Error: ${e.message}`;
});
void DISTRICTS;

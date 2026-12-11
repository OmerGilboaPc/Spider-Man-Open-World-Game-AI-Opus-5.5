import * as THREE from 'three/webgpu';
import { DISTRICTS, districtAt, roadCenter, HALF, PITCH, GRID, blockIndexAt, isPark } from '../world/city.js';
import { mulberry32, clamp, formatTime, damp } from '../core/utils.js';
import { createNightGlowMaterial, glowTexture } from '../world/materials.js';

const SAVE_KEY = 'skyweaver-save-v1';
const CRIME_TYPES = [
  { id: 'brawl', name: 'Street Assault', weight: 3 },
  { id: 'robbery', name: 'Armed Robbery', weight: 2 },
  { id: 'rooftop', name: 'Rooftop Deal', weight: 2 },
  { id: 'chase', name: 'Getaway Car', weight: 2 },
];

const TUTORIAL = [
  { text: 'Hold {swing} in the air to web-swing', check: (g) => g.counters.swings >= 3 },
  { text: 'While swinging, press {jump} to swing-jump (time it at the top of the arc)', check: (g) => g.counters.swingJumps >= 1 },
  { text: 'Press {zip} in the air to web-zip forward', check: (g) => g.counters.zips >= 1 },
  { text: 'Look at a highlighted perch and press {launch} to point-launch, then {jump}', check: (g) => g.counters.launches >= 1 },
  { text: 'Press {dodge} high in the air to dive, then {swing} to pull out', check: (g) => g.counters.dives >= 1 },
  { text: 'Run into a wall holding {swing} to wall-run', check: (g) => g.counters.wallruns >= 1 },
];

export function xpForLevel(l) {
  return 300 + (l - 1) * 175;
}

export class Activities {
  constructor(game) {
    this.game = game;
    this.rng = mulberry32(2025);
    this.save = this._load();
    this.collectibles = [];
    this.towers = [];
    this.races = [];
    this.crime = null;
    this.crimeTimer = 35;
    this.race = null;
    this.photoCD = 0;
    this.interactHint = null;
    this.waypoint = this.save.waypoint ? new THREE.Vector3(...this.save.waypoint) : null;
    this.time = 0;
    this._buildTowers();
    this._buildCollectibles();
    this._buildRaces();
    this._buildMarkers();
  }

  // --------------------------------------------------------------- save
  _load() {
    const def = { xp: 0, level: 1, collected: [], towers: [], photos: [], races: {}, crimes: 0, tutorial: 0, waypoint: null, settings: {}, mini: {}, helped: 0, bestCombo: 0 };
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null');
      return s ? { ...def, ...s } : def;
    } catch (e) {
      return def;
    }
  }
  persist() {
    try {
      this.save.waypoint = this.waypoint ? this.waypoint.toArray() : null;
      localStorage.setItem(SAVE_KEY, JSON.stringify(this.save));
    } catch (e) {
      /* storage may be unavailable */
    }
  }
  resetProgress() {
    localStorage.removeItem(SAVE_KEY);
    location.reload();
  }

  // --------------------------------------------------------------- XP
  addXP(n, reason, help = false) {
    const s = this.save;
    const st = this.game.player?.stats;
    if (st) n = Math.round(n * st.xpMul * (help ? st.helpXP : 1));
    s.xp += n;
    this.game.hud.xpPopup(n, reason);
    while (s.xp >= xpForLevel(s.level)) {
      s.xp -= xpForLevel(s.level);
      s.level++;
      this.game.onLevelUp(s.level);
    }
    this.persist();
  }

  // --------------------------------------------------------------- towers
  _buildTowers() {
    const city = this.game.city;
    const steel = new THREE.MeshStandardMaterial({ color: 0x9aa3ab, roughness: 0.4, metalness: 0.8 });
    city.towerSpots.forEach((spot, d) => {
      if (!spot) return;
      const g = new THREE.Group();
      const H = 16;
      for (const [x, z] of [[-1.6, -1.6], [1.6, -1.6], [-1.6, 1.6], [1.6, 1.6]]) {
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.14, H, 5), steel);
        leg.position.set(x * 0.7, H / 2, z * 0.7);
        leg.rotation.set(z * -0.06, 0, x * 0.06);
        g.add(leg);
      }
      for (let y = 2; y < H; y += 2.5) {
        const w = 2.4 - (y / H) * 1.2;
        const ring = new THREE.Mesh(new THREE.TorusGeometry(w, 0.06, 4, 4), steel);
        ring.rotation.x = Math.PI / 2;
        ring.rotation.z = Math.PI / 4;
        ring.position.y = y;
        g.add(ring);
      }
      const dish = new THREE.Mesh(new THREE.SphereGeometry(1.4, 16, 8, 0, Math.PI * 2, 0, Math.PI / 3), steel);
      dish.position.set(0, H * 0.7, 1.2);
      dish.rotation.x = Math.PI / 2.4;
      g.add(dish);
      const console_ = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.1, 0.6), new THREE.MeshStandardMaterial({ color: 0x2a3038, roughness: 0.4, metalness: 0.6 }));
      console_.position.set(0, 0.55, 2.6);
      g.add(console_);
      const screenMat = createNightGlowMaterial(0x38f5e2, 1.5, 3);
      const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.5), screenMat);
      screen.position.set(0, 0.8, 2.91);
      g.add(screen);
      const beaconMat = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0xff8a2a, emissiveIntensity: 4 });
      const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.45, 10, 8), beaconMat);
      beacon.position.y = H + 0.5;
      g.add(beacon);
      // tall light beam to find it from afar
      const beamGeo = new THREE.CylinderGeometry(0.6, 1.6, 400, 12, 1, true);
      beamGeo.translate(0, 200 + H, 0);
      const beam = new THREE.Mesh(beamGeo, new THREE.MeshBasicMaterial({ color: 0xff8a2a, transparent: true, opacity: 0.12, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false }));
      g.add(beam);
      g.position.copy(spot.pos);
      g.traverse((o) => o.isMesh && (o.castShadow = true));
      this.game.scene.add(g);
      const consolePos = spot.pos.clone().add(new THREE.Vector3(0, 0, 3.4));
      city.addPerch(spot.pos.x, spot.pos.y + H + 1, spot.pos.z, 'spire');
      const t = { district: d, pos: spot.pos.clone(), console: consolePos, group: g, beacon, beam, active: this.save.towers.includes(d), activating: 0 };
      this._styleTower(t);
      this.towers.push(t);
    });
  }
  _styleTower(t) {
    const c = t.active ? 0x38f5e2 : 0xff8a2a;
    t.beacon.material.emissive.setHex(c);
    t.beam.material.color.setHex(c);
    t.beam.material.opacity = t.active ? 0.05 : 0.14;
  }
  districtRevealed(d) {
    return this.save.towers.includes(d);
  }

  // --------------------------------------------------------------- collectibles
  _buildCollectibles() {
    const city = this.game.city;
    const rng = mulberry32(31337);
    const geo = new THREE.OctahedronGeometry(0.6, 0);
    const mat = new THREE.MeshStandardMaterial({ color: 0x0a2a2a, emissive: 0x38f5e2, emissiveIntensity: 2.2, roughness: 0.2, metalness: 0.5 });
    const ringGeo = new THREE.TorusGeometry(1.0, 0.05, 6, 32);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0x9ffcf2, transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending });
    let id = 0;
    for (let d = 0; d < DISTRICTS.length; d++) {
      const blds = city.buildings.filter((b) => b.district === d && !b.landmark);
      for (let k = 0; k < 6; k++) {
        let pos;
        if (k < 4 && blds.length) {
          const b = blds[Math.floor(rng() * blds.length)];
          pos = new THREE.Vector3(b.cx + (rng() - 0.5) * 4, b.h + 1.3, b.cz + (rng() - 0.5) * 4);
          // avoid props: place above anything there
          const gh = city.groundHeight(pos.x, pos.z, pos.y + 20);
          pos.y = gh + 1.3;
        } else {
          let sp = null;
          for (let t = 0; t < 40 && !sp; t++) {
            const x = (rng() * 2 - 1) * HALF, z = (rng() * 2 - 1) * HALF;
            if (districtAt(x, z) !== d) continue;
            sp = city.randomSidewalkPoint(rng, x, z, 1);
          }
          if (!sp) sp = { x: city.towerSpots[d]?.pos.x || 0, z: city.towerSpots[d]?.pos.z || 0 };
          pos = new THREE.Vector3(sp.x, city.groundHeight(sp.x, sp.z, 5) + 1.3, sp.z);
          if (d === 2) {
            // park: hide them among the trees
            const p = city.parkRect;
            pos.set(p.x0 + 20 + rng() * (p.x1 - p.x0 - 40), 1.6, p.z0 + 20 + rng() * (p.z1 - p.z0 - 40));
          }
        }
        const mesh = new THREE.Mesh(geo, mat);
        const ring = new THREE.Mesh(ringGeo, ringMat);
        mesh.add(ring);
        mesh.position.copy(pos);
        const got = this.save.collected.includes(id);
        mesh.visible = !got;
        this.game.scene.add(mesh);
        this.collectibles.push({ id, district: d, pos, mesh, ring, got });
        id++;
      }
    }
  }

  // --------------------------------------------------------------- races
  _buildRaces() {
    const P = (kx, kz, y, ox = 0, oz = 0) => new THREE.Vector3(roadCenter(kx) + ox, y, roadCenter(kz) + oz);
    const mid = (kx, kz, y, axis) => (axis === 'x' ? P(kx, kz, y, PITCH / 2, 0) : P(kx, kz, y, 0, PITCH / 2));
    const courses = [
      {
        id: 'greenway', name: 'Greenway Loop', pts: [P(8, 5, 30), mid(8, 5, 34, 'x'), P(10, 4, 40), P(12, 5, 36), mid(12, 6, 30, 'z'), P(12, 8, 28), P(12, 10, 34), mid(11, 10, 40, 'x'), P(9, 10, 32), P(8, 9, 26), mid(8, 7, 30, 'z'), P(8, 5, 36)],
      },
      {
        id: 'financial', name: 'Financial Dash', pts: [P(6, 15, 45), mid(6, 15, 60, 'x'), P(8, 16, 70), P(8, 18, 55), mid(9, 18, 40, 'x'), P(11, 18, 50), P(12, 17, 80), P(14, 17, 65), P(14, 19, 45), mid(15, 19, 35, 'x'), P(17, 19, 50), P(17, 16, 60)],
      },
      {
        id: 'harbor', name: 'Harbor Run', pts: [P(4, 13, 25), P(3, 11, 30), mid(2, 10, 26, 'x'), P(1, 9, 28), P(0, 8, 24), P(0, 6, 30), P(1, 4, 22), P(1, 2, 26), P(0, 1, 30), new THREE.Vector3(-1250, 30, -1050)],
      },
      {
        id: 'bridge', name: 'Gate Bridge Sprint', pts: [P(17, 9, 30), P(18, 8, 40), P(20, 8, 45), new THREE.Vector3(1300, 60, roadCenter(8)), new THREE.Vector3(1450, 110, roadCenter(8)), new THREE.Vector3(1550, 182, roadCenter(8)), new THREE.Vector3(1750, 120, roadCenter(8)), new THREE.Vector3(1975, 70, roadCenter(8)), new THREE.Vector3(2200, 110, roadCenter(8)), new THREE.Vector3(2400, 182, roadCenter(8))],
      },
    ];
    const ringGeo = new THREE.TorusGeometry(4.5, 0.35, 8, 40);
    for (const c of courses) {
      let len = 0;
      for (let i = 1; i < c.pts.length; i++) len += c.pts[i].distanceTo(c.pts[i - 1]);
      c.gold = Math.round(len / 34);
      c.silver = Math.round(len / 28);
      c.bronze = Math.round(len / 22);
      c.district = districtAt(c.pts[0].x, c.pts[0].z);
      // start marker
      const mk = new THREE.Mesh(new THREE.TorusGeometry(5.5, 0.5, 8, 40), new THREE.MeshBasicMaterial({ color: 0xffc23a, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false }));
      mk.position.copy(c.pts[0]);
      const dir = c.pts[1].clone().sub(c.pts[0]);
      mk.lookAt(c.pts[0].clone().add(dir));
      this.game.scene.add(mk);
      c.marker = mk;
      c.rings = [];
      for (let i = 1; i < c.pts.length; i++) {
        const r = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0x38f5e2, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false }));
        r.position.copy(c.pts[i]);
        const nx = c.pts[Math.min(i + 1, c.pts.length - 1)].clone().sub(c.pts[i - 1]);
        r.lookAt(c.pts[i].clone().add(nx));
        r.visible = false;
        this.game.scene.add(r);
        c.rings.push(r);
      }
      this.races.push(c);
    }
  }

  _buildMarkers() {
    // world-space objective marker (crime / waypoint)
    const mat = new THREE.SpriteMaterial({ map: glowTexture(), color: 0xff3a3a, depthTest: false, transparent: true, blending: THREE.AdditiveBlending, fog: false });
    this.crimeMarker = new THREE.Sprite(mat);
    this.crimeMarker.scale.setScalar(8);
    this.crimeMarker.visible = false;
    this.crimeMarker.renderOrder = 10;
    this.game.scene.add(this.crimeMarker);
    const beamGeo = new THREE.CylinderGeometry(0.8, 0.8, 600, 10, 1, true);
    beamGeo.translate(0, 300, 0);
    this.waypointBeam = new THREE.Mesh(beamGeo, new THREE.MeshBasicMaterial({ color: 0x5ab8ff, transparent: true, opacity: 0.25, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    this.waypointBeam.visible = false;
    this.game.scene.add(this.waypointBeam);
    // police car
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.95, 0.85, 4.6), new THREE.MeshStandardMaterial({ color: 0xf0f0f0, roughness: 0.3, metalness: 0.5 }));
    body.position.y = 0.65;
    const doors = new THREE.Mesh(new THREE.BoxGeometry(1.97, 0.5, 2.0), new THREE.MeshStandardMaterial({ color: 0x101820, roughness: 0.3, metalness: 0.5 }));
    doors.position.y = 0.65;
    const cab = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.6, 2.3), new THREE.MeshStandardMaterial({ color: 0x101418, roughness: 0.1, metalness: 0.8 }));
    cab.position.set(0, 1.35, -0.2);
    this.policeRed = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.18, 0.3), new THREE.MeshStandardMaterial({ color: 0x220000, emissive: 0xff1010, emissiveIntensity: 0 }));
    this.policeRed.position.set(-0.35, 1.75, -0.2);
    this.policeBlue = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.18, 0.3), new THREE.MeshStandardMaterial({ color: 0x000022, emissive: 0x1040ff, emissiveIntensity: 0 }));
    this.policeBlue.position.set(0.35, 1.75, -0.2);
    g.add(body, doors, cab, this.policeRed, this.policeBlue);
    g.visible = false;
    g.traverse((o) => o.isMesh && (o.castShadow = true));
    this.policeCar = g;
    this.policeLight = new THREE.PointLight(0xff2020, 0, 30, 2);
    this.policeLight.position.y = 2.5;
    g.add(this.policeLight);
    this.game.scene.add(g);
  }

  // --------------------------------------------------------------- crimes
  activeCrimePos() {
    return this.crime && !this.crime.done ? this.crime.pos : null;
  }

  _spawnCrime() {
    const game = this.game;
    const city = game.city;
    const p = game.player.pos;
    const total = CRIME_TYPES.reduce((a, c) => a + c.weight, 0);
    let r = this.rng() * total;
    let type = CRIME_TYPES[0];
    for (const c of CRIME_TYPES) {
      if ((r -= c.weight) < 0) {
        type = c;
        break;
      }
    }
    const level = this.save.level;
    let pos = null;
    for (let t = 0; t < 30 && !pos; t++) {
      const ang = this.rng() * Math.PI * 2, dist = 140 + this.rng() * 170;
      const x = p.x + Math.cos(ang) * dist, z = p.z + Math.sin(ang) * dist;
      if (Math.abs(x) > HALF - 20 || Math.abs(z) > HALF - 20) continue;
      const [bi, bj] = blockIndexAt(x, z);
      if (isPark(bi, bj)) continue;
      if (type.id === 'rooftop') {
        const b = city.buildings.find((b) => Math.hypot(b.cx - x, b.cz - z) < 80 && b.h > 15 && b.h < 80 && b.top.maxX - b.top.minX > 16 && b.top.maxZ - b.top.minZ > 16 && !b.landmark);
        if (b) pos = new THREE.Vector3(b.cx, b.h, b.cz);
      } else {
        const sp = city.randomSidewalkPoint(this.rng, x, z, 10);
        if (sp) pos = new THREE.Vector3(sp.x, 0.25, sp.z);
      }
    }
    if (!pos) return;
    const crime = { type, pos, group: {}, enemies: [], done: false, t: 0, farT: 0, district: districtAt(pos.x, pos.z) };
    const combat = game.combat;
    const spawnAround = (n, kind, rad = 3) => {
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + this.rng();
        const ep = pos.clone().add(new THREE.Vector3(Math.cos(a) * rad, 0.5, Math.sin(a) * rad));
        crime.enemies.push(combat.spawn(ep, kind, crime.group));
      }
    };
    if (type.id === 'brawl') {
      spawnAround(3 + (level > 3 ? 1 : 0) - (level >= 4 ? 1 : 0), 'melee');
      if (level >= 4) spawnAround(1, 'shield', 4);
      if (level > 5) spawnAround(1, 'brute', 2);
    } else if (type.id === 'robbery') {
      spawnAround(2, 'melee');
      spawnAround(level >= 6 ? 1 : 2, 'gun', 6);
      if (level >= 6) spawnAround(1, 'jet', 8);
      if (level > 2) spawnAround(1, 'brute', 2);
      this._placePolice(pos);
    } else if (type.id === 'rooftop') {
      spawnAround(level >= 3 ? 2 : 3, 'melee', 4);
      if (level >= 3) spawnAround(1, 'jet', 7);
      spawnAround(1 + (level > 4 ? 1 : 0), 'gun', 8);
    } else if (type.id === 'chase') {
      const car = game.traffic.borrow();
      if (!car) return;
      // start the getaway car on the nearest N-S or E-W road
      const k = clamp(Math.round((pos.x + HALF) / PITCH), 0, GRID);
      const kk = [9, 10, 11].includes(k) ? 12 : k;
      car.axis = 'z';
      car.k = kk;
      car.dir = this.rng() < 0.5 ? 1 : -1;
      car.lane = 3;
      car.s = clamp(pos.z, -HALF + 40, HALF - 40);
      car.speed = 0;
      crime.car = car;
      crime.webs = 0;
      crime.pos = car.pos.clone();
      crime.chaseSpeed = 23 + Math.min(8, level);
      crime.nextTurn = 0;
    }
    this.crime = crime;
    game.hud.crimeAlert(type.name, DISTRICTS[crime.district].name);
    game.audio.alert();
    if (type.id !== 'chase') game.peds.react(pos, 25, 'flee');
  }

  _placePolice(pos) {
    const pc = this.policeCar;
    // park on the street next to the crime
    pc.position.set(pos.x + 6, 0, pos.z + 6);
    const [bi, bj] = blockIndexAt(pos.x, pos.z);
    void bi;
    void bj;
    pc.rotation.y = this.rng() * Math.PI;
    pc.visible = true;
    pc.userData.t = 60;
  }

  chaseTargetNear(pos, r) {
    const c = this.crime;
    if (!c || c.done || !c.car || c.stopped) return null;
    return c.car.pos.distanceTo(pos) < r ? c.car : null;
  }

  webChaseCar(player) {
    const c = this.crime;
    if (!c || !c.car || c.stopped) return;
    if (this._webCarCD > 0) return;
    this._webCarCD = 0.6;
    c.webs++;
    const target = c.car.pos.clone().setY(1.2);
    player.rig.handWorld('R', new THREE.Vector3());
    player.webR.attach(player.rig.handWorld('R', new THREE.Vector3()), target);
    setTimeout(() => player.webR.release(), 350);
    this.game.audio.zip();
    this.game.fx.burst(target, 20, { speed: 5, color: [0.9, 1, 1], size: 0.5, life: 0.5 });
    this.game.hud.toast(`Getaway car webbed ${c.webs}/3`);
    if (c.webs >= 3) {
      c.stopped = true;
      c.car.speed = 0;
      this.game.cam.shake(0.6);
      this.game.audio.land(1.5);
      // thugs bail out
      for (let i = 0; i < 2 + (this.save.level > 4 ? 1 : 0); i++) {
        const ep = c.car.pos.clone().add(new THREE.Vector3((i - 1) * 2.5, 0.5, 2.5));
        c.enemies.push(this.game.combat.spawn(ep, i === 2 ? 'gun' : 'melee', c.group));
      }
      for (const e of c.enemies) e.state = 'approach';
      c.pos = c.car.pos.clone();
    }
  }

  blocksTraffic(x, z) {
    const c = this.crime;
    if (!c || c.done || c.type.id === 'rooftop') return false;
    return Math.abs(x - c.pos.x) < 20 && Math.abs(z - c.pos.z) < 20;
  }

  _updateChase(dt) {
    const c = this.crime;
    const car = c.car;
    if (c.stopped) return;
    const target = c.chaseSpeed;
    car.speed = damp(car.speed, target, 1.2, dt);
    car.s += car.speed * car.dir * dt;
    // turn at intersections occasionally
    const along = car.s;
    const rel = (along + HALF) / PITCH;
    const nearK = Math.round(rel);
    const center = roadCenter(nearK);
    if (Math.abs(along - center) < car.speed * dt * 1.1 && c.nextTurn <= 0) {
      c.nextTurn = 1.5;
      const blocked = car.axis === 'z' ? [6, 7, 8, 9] : [9, 10, 11];
      if (this.rng() < 0.45 && !blocked.includes(nearK) && nearK > 0 && nearK < GRID) {
        const oldK = car.k;
        const crossAt = roadCenter(oldK);
        car.axis = car.axis === 'z' ? 'x' : 'z';
        car.k = nearK;
        car.s = crossAt;
        car.dir = this.rng() < 0.5 ? 1 : -1;
      }
    }
    c.nextTurn -= dt;
    if (car.s > HALF || car.s < -HALF) car.dir *= -1;
    const cx = car.axis === 'z' ? roadCenter(car.k) - car.dir * car.lane : car.s;
    const cz = car.axis === 'z' ? car.s : roadCenter(car.k) + car.dir * car.lane;
    car.pos.set(cx, 0, cz);
    car.yaw = Math.atan2(car.axis === 'x' ? car.dir : 0, car.axis === 'z' ? car.dir : 0);
    c.pos.copy(car.pos);
    // sparks/exhaust
    if (Math.random() < 0.5) this.game.fx.emit(car.pos.clone().setY(0.4), new THREE.Vector3(0, 1, 0), { life: 0.8, size: 0.8, color: [0.2, 0.2, 0.2] });
  }

  _updateCrime(dt) {
    const game = this.game;
    const c = this.crime;
    c.t += dt;
    const p = game.player.pos;
    if (c.type.id === 'chase' && !c.done) this._updateChase(dt);
    const dist = c.pos.distanceTo(p);
    if (!c.done) {
      // fail / abandon
      const maxD = c.type.id === 'chase' && !c.stopped ? 320 : 700;
      if (dist > maxD) c.farT += dt;
      else c.farT = 0;
      if (c.farT > (c.type.id === 'chase' ? 8 : 30)) {
        game.hud.banner('CRIME FAILED', c.type.id === 'chase' ? 'The getaway car escaped' : 'The criminals got away', 'fail');
        this._endCrime(false);
        return;
      }
      const remaining = c.enemies.filter((e) => e.alive).length;
      if ((c.type.id !== 'chase' || c.stopped) && c.enemies.length && remaining === 0) {
        c.done = true;
        this.save.crimes++;
        const xp = { brawl: 120, robbery: 200, rooftop: 180, chase: 220 }[c.type.id];
        game.hud.banner('CRIME STOPPED', c.type.name, 'success');
        game.audio.success();
        this.addXP(xp, c.type.name, true);
        game.feed?.event('crime', { what: c.type.name.toLowerCase() });
        game.peds.react(p, 40, 'cheer');
        game.audio.cheer();
        setTimeout(() => this._endCrime(true), 5000);
      }
    }
    // police lights
    if (this.policeCar.visible) {
      const ph = Math.floor(this.time * 6) % 2;
      this.policeRed.material.emissiveIntensity = ph ? 6 : 0;
      this.policeBlue.material.emissiveIntensity = ph ? 0 : 6;
      this.policeLight.color.setHex(ph ? 0xff2020 : 0x2040ff);
      this.policeLight.intensity = 40;
    }
  }

  _endCrime() {
    const c = this.crime;
    if (!c) return;
    this.game.combat.clearGroup(c.group);
    if (c.car) this.game.traffic.giveBack(c.car);
    this.policeCar.visible = false;
    this.policeLight.intensity = 0;
    this.crime = null;
    this.crimeTimer = 40 + this.rng() * 50;
  }

  // --------------------------------------------------------------- interaction
  /** Returns true if Y/interact was consumed. */
  tryInteract() {
    const p = this.game.player.pos;
    for (const t of this.towers) {
      if (t.active || t.activating > 0) continue;
      if (t.console.distanceTo(p) < 4.5) {
        t.activating = 0.001;
        this.game.audio.ui();
        return true;
      }
    }
    for (const r of this.races) {
      if (this.race || this.game.minigames?.busy) break;
      if (r.pts[0].distanceTo(p) < 9) {
        this._startRace(r);
        return true;
      }
    }
    return false;
  }

  _startRace(r) {
    this.race = { course: r, idx: 0, t: 0, countdown: 3 };
    r.marker.visible = false;
    r.rings.forEach((m) => (m.visible = true));
    this.game.hud.banner(r.name, 'Fly through the rings!', 'info');
    this.game.audio.alert();
  }

  _updateRace(dt) {
    const R = this.race;
    const c = R.course;
    const p = this.game.player.pos;
    if (R.countdown > 0) {
      R.countdown -= dt;
      this.game.hud.raceStatus(`${Math.ceil(R.countdown)}`, '', true);
      if (R.countdown <= 0) this.game.audio.ring();
      return;
    }
    R.t += dt;
    const ring = c.rings[R.idx];
    c.rings.forEach((m, i) => {
      m.material.opacity = i === R.idx ? 0.95 : i === R.idx + 1 ? 0.35 : i < R.idx ? 0 : 0.12;
      m.material.color.setHex(i === R.idx ? 0xffd23a : 0x38f5e2);
      m.scale.setScalar(i === R.idx ? 1 + Math.sin(this.time * 6) * 0.05 : 1);
    });
    if (ring.position.distanceTo(p.clone().setY(p.y + 1)) < 5.5) {
      R.idx++;
      this.game.audio.ring();
      this.game.fx.burst(ring.position, 30, { speed: 8, color: [1, 0.85, 0.3], size: 0.6, life: 0.5 });
      if (R.idx >= c.rings.length) {
        const t = R.t;
        const medal = t <= c.gold ? 'GOLD' : t <= c.silver ? 'SILVER' : t <= c.bronze ? 'BRONZE' : null;
        const prev = this.save.races[c.id];
        if (!prev || t < prev) this.save.races[c.id] = t;
        this.game.hud.banner(medal ? `${medal} MEDAL` : 'RACE COMPLETE', `${c.name} — ${formatTime(t)}`, medal ? 'success' : 'info');
        this.game.audio.success();
        this.addXP(medal === 'GOLD' ? 300 : medal === 'SILVER' ? 200 : medal === 'BRONZE' ? 140 : 80, c.name);
        this.game.feed?.event('race');
        this._endRace();
        return;
      }
    }
    this.game.hud.raceStatus(formatTime(R.t), `Ring ${R.idx + 1}/${c.rings.length} · Gold ${formatTime(c.gold)}`, false);
    if (R.t > c.bronze * 2.2) {
      this.game.hud.banner('RACE FAILED', 'Out of time', 'fail');
      this._endRace();
    }
  }
  _endRace() {
    const c = this.race.course;
    c.rings.forEach((m) => (m.visible = false));
    c.marker.visible = true;
    this.race = null;
    this.game.hud.raceStatus(null);
  }

  // --------------------------------------------------------------- photos
  tryPhoto() {
    if (this.photoCD > 0) return;
    this.photoCD = 1;
    const cam = this.game.camera;
    let best = null;
    for (const l of this.game.city.landmarks) {
      const d = l.pos.distanceTo(this.game.player.pos);
      if (d > l.radius) continue;
      const ndc = l.pos.clone().project(cam);
      if (ndc.z > 1 || Math.abs(ndc.x) > 0.7 || Math.abs(ndc.y) > 0.8) continue;
      best = l;
      break;
    }
    this.game.audio.photo();
    this.game.hud.flash();
    this.game.wantPhoto = (dataUrl) => {
      if (best && !this.save.photos.includes(best.id)) {
        this.save.photos.push(best.id);
        this.game.hud.polaroid(dataUrl, best.name, true);
        this.addXP(120, `Landmark: ${best.name}`);
      } else this.game.hud.polaroid(dataUrl, best ? best.name : 'New Harbor', false);
    };
  }

  // --------------------------------------------------------------- tutorial / objectives
  currentObjective() {
    const g = this.game;
    const step = this.save.tutorial;
    if (step < TUTORIAL.length) return { text: TUTORIAL[step].text, sub: `Tutorial ${step + 1}/${TUTORIAL.length}` };
    if (this.race) return null;
    const mini = this.game.minigames?.active ? this.game.minigames.objective() : null;
    if (mini) return mini;
    const story = this.game.story?.objective();
    if (story) return story;
    const hide = this.game.hideouts?.objective();
    if (hide) return hide;
    if (this.crime && !this.crime.done) {
      const c = this.crime;
      if (c.type.id === 'chase' && !c.stopped) return { text: `Catch the getaway car — web it with {strike} or {webShoot} (${c.webs}/3)`, sub: `${Math.round(c.pos.distanceTo(g.player.pos))} m`, target: c.pos };
      const left = c.enemies.filter((e) => e.alive).length;
      return { text: `Stop the ${c.type.name.toLowerCase()}`, sub: `${left} thugs left · ${Math.round(c.pos.distanceTo(g.player.pos))} m`, target: c.pos };
    }
    const req = this.game.minigames?.objective();
    if (req) return req;
    const storyIdle = this.game.story?.idleObjective();
    if (storyIdle) return storyIdle;
    const nextTower = this.towers.find((t) => !t.active);
    if (nextTower) {
      const d = Math.round(nextTower.pos.distanceTo(g.player.pos));
      return { text: `Sync the ${DISTRICTS[nextTower.district].name} Comm Tower`, sub: `${d} m · climb it and press {interact} at the console`, target: nextTower.pos };
    }
    return { text: 'Patrol New Harbor', sub: 'Stop crimes, find Signal Caches, race and snap landmarks' };
  }

  stats() {
    const s = this.save;
    return {
      caches: s.collected.length,
      cachesTotal: this.collectibles.length,
      towers: s.towers.length,
      towersTotal: this.towers.length,
      photos: s.photos.length,
      photosTotal: this.game.city.landmarks.length,
      races: Object.keys(s.races).length,
      racesTotal: this.races.length,
      crimes: s.crimes,
      minis: Object.keys(s.mini || {}).length,
      minisTotal: this.game.minigames?.spots.length || 0,
      helped: s.helped || 0,
      bestCombo: s.bestCombo || 0,
      hideouts: this.game.hideouts?.cleared || 0,
      hideoutsTotal: this.game.hideouts?.sites.length || 6,
      ghosts: this.game.hideouts?.ghosts || 0,
    };
  }

  mapIcons() {
    const icons = [];
    for (const t of this.towers) icons.push({ x: t.pos.x, z: t.pos.z, type: 'tower', active: t.active, label: `${DISTRICTS[t.district].name} Comm Tower` });
    for (const c of this.collectibles) if (!c.got && this.districtRevealed(c.district)) icons.push({ x: c.pos.x, z: c.pos.z, type: 'cache' });
    for (const r of this.races) if (this.districtRevealed(r.district) || this.save.races[r.id]) icons.push({ x: r.pts[0].x, z: r.pts[0].z, type: 'race', label: r.name, best: this.save.races[r.id] });
    for (const l of this.game.city.landmarks) if (this.districtRevealed(districtAt(l.pos.x, l.pos.z)) || this.save.photos.includes(l.id) || l.id === 'bridge') icons.push({ x: l.pos.x, z: l.pos.z, type: 'landmark', got: this.save.photos.includes(l.id), label: l.name });
    if (this.crime && !this.crime.done) icons.push({ x: this.crime.pos.x, z: this.crime.pos.z, type: 'crime', label: this.crime.type.name });
    if (this.waypoint) icons.push({ x: this.waypoint.x, z: this.waypoint.z, type: 'waypoint' });
    this.game.minigames?.mapIcons(icons);
    this.game.story?.mapIcons(icons);
    this.game.hideouts?.mapIcons(icons);
    return icons;
  }

  setWaypoint(x, z) {
    this.waypoint = x === null ? null : new THREE.Vector3(x, 0, z);
    this.persist();
  }

  // --------------------------------------------------------------- update
  update(dt) {
    const game = this.game;
    const player = game.player;
    const p = player.pos;
    this.time += dt;
    this.photoCD -= dt;
    this._webCarCD = (this._webCarCD || 0) - dt;

    // tutorial progression
    const step = this.save.tutorial;
    if (step < TUTORIAL.length && TUTORIAL[step].check(game)) {
      this.save.tutorial++;
      game.audio.ring();
      game.hud.toast('Nice!');
      this.addXP(25, 'Training');
      if (this.save.tutorial >= TUTORIAL.length) {
        game.hud.banner('TRAINING COMPLETE', 'New Harbor is yours. Sync the Comm Towers to reveal the city.', 'success');
        this.crimeTimer = 50;
      }
    }

    // towers
    for (const t of this.towers) {
      t.beacon.scale.setScalar(1 + Math.sin(this.time * 4) * 0.15);
      if (t.activating > 0) {
        t.activating += dt;
        game.hud.progress('Syncing tower…', Math.min(1, t.activating / 1.6));
        if (t.activating > 1.6) {
          t.active = true;
          t.activating = 0;
          this.save.towers.push(t.district);
          this._styleTower(t);
          game.hud.progress(null);
          game.hud.banner('DISTRICT SYNCED', `${DISTRICTS[t.district].name} activities revealed on your map`, 'success');
          game.audio.success();
          game.fx.burst(t.pos.clone().setY(t.pos.y + 16), 80, { speed: 20, color: [0.3, 1, 0.95], size: 1.2, life: 1.2, drag: 1 });
          game.pulseScan(t.pos, 0x38f5e2);
          this.addXP(150, 'Comm Tower');
        }
      }
    }
    // interact hint
    this.interactHint = null;
    for (const t of this.towers) if (!t.active && t.activating === 0 && t.console.distanceTo(p) < 4.5) this.interactHint = 'Sync Comm Tower';
    for (const r of this.races) if (!this.race && !game.minigames?.busy && r.pts[0].distanceTo(p) < 9) this.interactHint = `Start ${r.name}`;

    // collectibles
    for (const c of this.collectibles) {
      if (c.got) continue;
      const d2 = c.pos.distanceToSquared(p);
      if (d2 > 350 * 350) {
        c.mesh.visible = false;
        continue;
      }
      c.mesh.visible = true;
      c.mesh.rotation.y += dt * 1.5;
      c.ring.rotation.x = this.time * 2;
      c.mesh.position.y = c.pos.y + Math.sin(this.time * 2 + c.id) * 0.2;
      if (d2 < 2.6 * 2.6 || (d2 < 4 * 4 && player.state === 'swing')) {
        c.got = true;
        c.mesh.visible = false;
        this.save.collected.push(c.id);
        game.audio.collect();
        game.fx.burst(c.pos, 40, { speed: 7, color: [0.3, 1, 0.95], size: 0.6, life: 0.8 });
        const inD = this.collectibles.filter((x) => x.district === c.district && x.got).length;
        game.hud.banner('SIGNAL CACHE', `${DISTRICTS[c.district].name} ${inD}/6 · Total ${this.save.collected.length}/${this.collectibles.length}`, 'info');
        this.addXP(60, 'Signal Cache');
      }
    }

    // race start markers
    for (const r of this.races) {
      r.marker.visible = !this.race && r.pts[0].distanceTo(p) < 600;
      r.marker.rotation.z += dt;
    }
    if (this.race) this._updateRace(dt);

    // crimes
    if (this.save.tutorial >= TUTORIAL.length || this.time > 240) {
      if (!this.crime && !this.race && !game.minigames?.busy) {
        this.crimeTimer -= dt;
        if (this.crimeTimer <= 0) {
          this._spawnCrime();
          if (!this.crime) this.crimeTimer = 5;
        }
      }
    }
    if (this.crime) this._updateCrime(dt);
    if (this.policeCar.visible && !this.crime) this.policeCar.visible = false;
    // crime marker
    if (this.crime && !this.crime.done) {
      this.crimeMarker.visible = true;
      this.crimeMarker.position.copy(this.crime.pos).setY(this.crime.pos.y + 6 + Math.sin(this.time * 4) * 0.5);
      const d = this.crime.pos.distanceTo(p);
      this.crimeMarker.scale.setScalar(clamp(d * 0.04, 3, 14));
    } else this.crimeMarker.visible = false;
    // waypoint
    if (this.waypoint) {
      this.waypointBeam.visible = true;
      this.waypointBeam.position.set(this.waypoint.x, 0, this.waypoint.z);
      if (Math.hypot(this.waypoint.x - p.x, this.waypoint.z - p.z) < 25) {
        this.setWaypoint(null);
        game.hud.toast('Waypoint reached');
      }
    } else this.waypointBeam.visible = false;

    // persist occasionally
    this._saveT = (this._saveT || 0) + dt;
    if (this._saveT > 10) {
      this._saveT = 0;
      this.persist();
    }
  }
}

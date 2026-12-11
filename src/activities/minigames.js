import * as THREE from 'three/webgpu';
import { DISTRICTS, districtAt, roadCenter, HALF, PITCH, GRID } from '../world/city.js';
import { mulberry32, clamp, damp, formatTime } from '../core/utils.js';
import { glowTexture } from '../world/materials.js';
import { Rig, Poses } from '../player/rig.js';

const HANG_POSE = {
  spine: [-0.1, 0, 0], chest: [-0.1, 0, 0], head: [-0.35, 0, 0],
  shL: [-2.9, 0, 0.25], shR: [-0.4, 0, -0.9], elL: [-0.2, 0, 0], elR: [-0.9, 0, 0],
  thL: [-0.5, 0, 0.1], thR: [0.2, 0, -0.1], knL: [0.9, 0, 0], knR: [0.3, 0, 0], hipsY: 0,
};
const CARRIED_POSE = {
  spine: [0.4, 0, 0], chest: [0.2, 0, 0], head: [0.1, 0, 0],
  shL: [-0.6, 0, 0.5], shR: [-0.6, 0, -0.5], elL: [-1.3, 0, 0], elR: [-1.3, 0, 0],
  thL: [-1.5, 0, 0.1], thR: [-1.5, 0, -0.1], knL: [1.6, 0, 0], knR: [1.6, 0, 0], hipsY: 0,
};

/**
 * Side activities scattered across New Harbor: timed mini-games with medals,
 * plus small citizen requests that pop up while patrolling.
 */
export const MINI_KINDS = {
  drone: { name: 'Drone Pursuit', color: 0xff6a3a, css: '#ff6a3a', letter: 'D', blurb: 'A rogue camera drone is loose. Web it three times!' },
  targets: { name: 'Holo-Target Gallery', color: 0x38f5e2, css: '#38f5e2', letter: 'T', blurb: 'Hit all 10 holo-targets with web shots or by flying through them' },
  parcel: { name: 'Parcel Express', color: 0xffc23a, css: '#ffc23a', letter: 'P', blurb: 'Deliver the parcel on time. Hard landings damage it!' },
  trick: { name: 'Trick Attack', color: 0xc86bff, css: '#c86bff', letter: 'S', blurb: 'Score style points inside the zone. Chain perfect moves!' },
  gauntlet: { name: 'Rooftop Gauntlet', color: 0xff3a6a, css: '#ff3a6a', letter: 'G', blurb: 'Survive three waves of thugs as fast as you can' },
};
const ORDER = ['drone', 'targets', 'parcel', 'trick', 'gauntlet'];
const MEDAL_XP = { GOLD: 320, SILVER: 210, BRONZE: 150 };
const MEDAL_RANK = { GOLD: 3, SILVER: 2, BRONZE: 1 };

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();

const additive = (color, opacity = 0.8) =>
  new THREE.MeshBasicMaterial({ color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });

export class MiniGames {
  constructor(game) {
    this.game = game;
    this.rng = mulberry32(777);
    this.spots = [];
    this.active = null;
    this.request = null;
    this.requestTimer = 60;
    this.time = 0;
    this.save = (game.activities.save.mini ||= {});
    this._buildSpots();
    this._buildProps();
  }

  // --------------------------------------------------------------- world setup
  _intersectionNear(x, z) {
    const k = (v) => clamp(Math.round((v + HALF) / PITCH), 0, GRID);
    return new THREE.Vector3(roadCenter(k(x)), 0, roadCenter(k(z)));
  }

  _buildSpots() {
    const city = this.game.city;
    const tex = glowTexture();
    const beamGeo = new THREE.CylinderGeometry(0.6, 0.6, 60, 8, 1, true);
    beamGeo.translate(0, 30, 0);
    for (let d = 0; d < DISTRICTS.length; d++) {
      const blds = city.buildings.filter((b) => b.district === d && !b.landmark);
      if (!blds.length) continue;
      for (let n = 0; n < 2; n++) {
        const kind = ORDER[(d * 2 + n) % ORDER.length];
        let pos = null;
        for (let tries = 0; tries < 40 && !pos; tries++) {
          const b = blds[Math.floor(this.rng() * blds.length)];
          if (kind === 'gauntlet') {
            const w = b.top.maxX - b.top.minX, dd = b.top.maxZ - b.top.minZ;
            if (w < 22 || dd < 22 || b.h > 90) continue;
            pos = new THREE.Vector3(b.cx, b.h, b.cz);
            pos.building = b;
          } else {
            const p = this._intersectionNear(b.cx, b.cz);
            if (Math.abs(p.x) > HALF - 50 || Math.abs(p.z) > HALF - 50) continue;
            p.y = Math.max(0, city.groundHeight(p.x, p.z, 5));
            pos = p;
          }
          if (pos && this.spots.some((s) => s.pos.distanceTo(pos) < 160)) pos = null;
        }
        if (!pos) continue;
        const K = MINI_KINDS[kind];
        const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, color: K.color, depthTest: true, transparent: true, blending: THREE.AdditiveBlending, fog: false }));
        sprite.scale.setScalar(6);
        sprite.position.copy(pos).setY(pos.y + 3);
        const beam = new THREE.Mesh(beamGeo, additive(K.color, 0.18));
        beam.position.copy(pos);
        const ring = new THREE.Mesh(new THREE.RingGeometry(5, 5.6, 40), additive(K.color, 0.7));
        ring.rotation.x = -Math.PI / 2;
        ring.position.copy(pos).setY(pos.y + 0.15);
        const grp = new THREE.Group();
        grp.add(sprite, beam, ring);
        grp.visible = false;
        this.game.scene.add(grp);
        this.spots.push({ id: `${kind}-${d}`, kind, district: d, pos, marker: grp, ring, sprite, name: `${K.name}: ${DISTRICTS[d].name}` });
      }
    }
  }

  _buildProps() {
    const scene = this.game.scene;
    // --- drone
    const drone = new THREE.Group();
    const dark = new THREE.MeshStandardMaterial({ color: 0x1b1f24, roughness: 0.35, metalness: 0.7 });
    const shell = new THREE.MeshStandardMaterial({ color: 0xe6e8ea, roughness: 0.3, metalness: 0.2 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.35, 1.4), shell);
    const pod = new THREE.Mesh(new THREE.SphereGeometry(0.28, 12, 8), dark);
    pod.position.set(0, -0.3, 0.45);
    this.droneEye = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 6), new THREE.MeshBasicMaterial({ color: 0xff2a1a }));
    this.droneEye.position.set(0, -0.32, 0.7);
    drone.add(body, pod, this.droneEye);
    this.rotors = [];
    for (const [x, z] of [[-0.95, -0.95], [0.95, -0.95], [-0.95, 0.95], [0.95, 0.95]]) {
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.08, 1.2), dark);
      arm.position.set(x / 2, 0, z / 2);
      arm.lookAt(new THREE.Vector3(x, 0, z));
      const rotor = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.03, 16), new THREE.MeshBasicMaterial({ color: 0x9aa4ad, transparent: true, opacity: 0.35, depthWrite: false }));
      rotor.position.set(x, 0.18, z);
      drone.add(arm, rotor);
      this.rotors.push(rotor);
    }
    drone.traverse((o) => o.isMesh && (o.castShadow = true));
    drone.scale.setScalar(1.4);
    drone.visible = false;
    scene.add(drone);
    this.drone = drone;
    this.droneGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0xff3a1a, transparent: true, blending: THREE.AdditiveBlending, depthTest: false, fog: false }));
    this.droneGlow.scale.setScalar(3);
    this.droneGlow.renderOrder = 10;
    drone.add(this.droneGlow);

    // --- holo targets
    this.targetMeshes = [];
    const ringG = new THREE.TorusGeometry(1.6, 0.16, 8, 32);
    const discG = new THREE.CircleGeometry(1.1, 32);
    const dotG = new THREE.CircleGeometry(0.4, 24);
    for (let i = 0; i < 10; i++) {
      const g = new THREE.Group();
      g.add(new THREE.Mesh(ringG, additive(0x38f5e2, 0.9)));
      g.add(new THREE.Mesh(discG, additive(0x0e6b70, 0.45)));
      const dot = new THREE.Mesh(dotG, additive(0xffd23a, 0.95));
      dot.position.z = 0.02;
      g.add(dot);
      g.visible = false;
      scene.add(g);
      this.targetMeshes.push(g);
    }

    // --- parcel (carried in hand)
    const parcel = new THREE.Group();
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.36, 0.42), new THREE.MeshStandardMaterial({ color: 0xb98a55, roughness: 0.85 }));
    const tape = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.37, 0.08), new THREE.MeshStandardMaterial({ color: 0xffc23a, roughness: 0.5 }));
    parcel.add(box, tape);
    parcel.traverse((o) => o.isMesh && (o.castShadow = true));
    parcel.visible = false;
    scene.add(parcel);
    this.parcel = parcel;

    // --- destination / generic objective beacon
    const beamGeo = new THREE.CylinderGeometry(1.2, 1.2, 400, 12, 1, true);
    beamGeo.translate(0, 200, 0);
    this.beacon = new THREE.Mesh(beamGeo, additive(0xffc23a, 0.22));
    this.beacon.visible = false;
    scene.add(this.beacon);
    this.beaconRing = new THREE.Mesh(new THREE.RingGeometry(6, 7, 48), additive(0xffc23a, 0.8));
    this.beaconRing.rotation.x = -Math.PI / 2;
    this.beaconRing.visible = false;
    scene.add(this.beaconRing);

    // --- trick zone wall
    const zoneGeo = new THREE.CylinderGeometry(1, 1, 1, 64, 1, true);
    zoneGeo.translate(0, 0.5, 0);
    this.zone = new THREE.Mesh(zoneGeo, additive(0xc86bff, 0.1));
    this.zone.visible = false;
    scene.add(this.zone);

    // --- cat
    const cat = new THREE.Group();
    const fur = new THREE.MeshStandardMaterial({ color: 0xd8823a, roughness: 0.9 });
    const cb = new THREE.Mesh(new THREE.CapsuleGeometry(0.13, 0.32, 4, 8), fur);
    cb.rotation.x = Math.PI / 2;
    cb.position.y = 0.2;
    const ch = new THREE.Mesh(new THREE.SphereGeometry(0.12, 10, 8), fur);
    ch.position.set(0, 0.34, 0.26);
    const earG = new THREE.ConeGeometry(0.045, 0.1, 4);
    const e1 = new THREE.Mesh(earG, fur), e2 = new THREE.Mesh(earG, fur);
    e1.position.set(-0.06, 0.46, 0.26);
    e2.position.set(0.06, 0.46, 0.26);
    const tail = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.035, 0.38, 6), fur);
    tail.position.set(0, 0.36, -0.3);
    tail.rotation.x = -0.6;
    for (const [x, z] of [[-0.07, 0.14], [0.07, 0.14], [-0.07, -0.14], [0.07, -0.14]]) {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.16, 5), fur);
      leg.position.set(x, 0.08, z);
      cat.add(leg);
    }
    cat.add(cb, ch, e1, e2, tail);
    cat.traverse((o) => o.isMesh && (o.castShadow = true));
    cat.scale.setScalar(1.5);
    cat.visible = false;
    scene.add(cat);
    this.cat = cat;

    // --- balloon
    const balloon = new THREE.Group();
    const bm = new THREE.Mesh(new THREE.SphereGeometry(0.5, 16, 12), new THREE.MeshPhysicalMaterial({ color: 0xff3048, roughness: 0.15, clearcoat: 1, clearcoatRoughness: 0.1 }));
    bm.scale.y = 1.2;
    const str = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 1.6, 3), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    str.position.y = -1.4;
    balloon.add(bm, str);
    balloon.visible = false;
    scene.add(balloon);
    this.balloon = balloon;

    // --- requester (simple citizen figure)
    const citizen = new THREE.Group();
    const coat = new THREE.MeshStandardMaterial({ color: 0x3a6ea8, roughness: 0.8 });
    const skin = new THREE.MeshStandardMaterial({ color: 0xc89a78, roughness: 0.7 });
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.2, 0.55, 4, 10), coat);
    torso.position.y = 1.05;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.13, 12, 10), skin);
    head.position.y = 1.62;
    const legs = new THREE.Mesh(new THREE.CapsuleGeometry(0.15, 0.6, 4, 8), new THREE.MeshStandardMaterial({ color: 0x23262b, roughness: 0.9 }));
    legs.position.y = 0.45;
    this.citizenArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.05, 0.5, 4, 6), coat);
    this.citizenArm.position.set(0.25, 1.55, 0);
    citizen.add(torso, head, legs, this.citizenArm);
    citizen.traverse((o) => o.isMesh && (o.castShadow = true));
    citizen.visible = false;
    scene.add(citizen);
    this.citizen = citizen;

    // --- window washer (rescue): a hi-vis worker rig + hanging platform
    this.worker = new Rig({ type: 'thug', rng: mulberry32(99) });
    this.worker.mats.suit.userData.uni.uJacket.value.setHex(0xff7a14);
    this.worker.mats.suit.userData.uni.uPants.value.setHex(0x2c3e55);
    const hat = new THREE.Mesh(new THREE.SphereGeometry(0.15, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xffd21a, roughness: 0.4 }));
    hat.position.y = 0.13;
    this.worker.j.head.add(hat);
    this.worker.root.visible = false;
    scene.add(this.worker.root);
    const plat = new THREE.Group();
    const steel = new THREE.MeshStandardMaterial({ color: 0x8a9096, roughness: 0.45, metalness: 0.8 });
    const deck = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.12, 0.9), steel);
    const rail = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.05, 0.05), steel);
    rail.position.set(0, 1, 0.42);
    for (const x of [-1.65, 1.65]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.06, 1, 0.06), steel);
      post.position.set(x, 0.5, 0.42);
      plat.add(post);
    }
    const bucket = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.17, 0.35, 10), new THREE.MeshStandardMaterial({ color: 0x2a6ad8, roughness: 0.6 }));
    bucket.position.set(1, 0.24, 0);
    plat.add(deck, rail, bucket);
    plat.traverse((o) => o.isMesh && (o.castShadow = true));
    plat.visible = false;
    scene.add(plat);
    this.platform = plat;
    const cableGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 1, 0), new THREE.Vector3(), new THREE.Vector3(0, 1, 0)]);
    this.cables = new THREE.LineSegments(cableGeo, new THREE.LineBasicMaterial({ color: 0x222222 }));
    this.cables.frustumCulled = false;
    this.cables.visible = false;
    scene.add(this.cables);

    // --- crashed car (rescue)
    const wreck = new THREE.Group();
    const paint = new THREE.MeshStandardMaterial({ color: 0x8a1f24, roughness: 0.35, metalness: 0.6 });
    const glass = new THREE.MeshStandardMaterial({ color: 0x0c1218, roughness: 0.1, metalness: 0.9 });
    const tyre = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.9 });
    const bodyC = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.75, 4.4), paint);
    bodyC.position.y = 0.75;
    const cab = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.6, 2.2), glass);
    cab.position.set(0, 1.42, -0.2);
    const dent = new THREE.Mesh(new THREE.BoxGeometry(1.95, 0.5, 0.9), new THREE.MeshStandardMaterial({ color: 0x3a1214, roughness: 0.8, metalness: 0.3 }));
    dent.position.set(0, 0.7, 2.05);
    dent.rotation.x = 0.35;
    wreck.add(bodyC, cab, dent);
    for (const [x, z] of [[-0.95, 1.4], [0.95, 1.4], [-0.95, -1.4], [0.95, -1.4]]) {
      const w = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.26, 14), tyre);
      w.rotation.z = Math.PI / 2;
      w.position.set(x, 0.36, z);
      wreck.add(w);
    }
    // lies on its side
    wreck.rotation.z = Math.PI / 2 - 0.12;
    const wreckRoot = new THREE.Group();
    wreck.position.set(0.95, 0, 0);
    wreckRoot.add(wreck);
    wreckRoot.traverse((o) => o.isMesh && (o.castShadow = true));
    wreckRoot.visible = false;
    scene.add(wreckRoot);
    this.wreck = wreckRoot;
    this.fireGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0xff6a1a, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.fireGlow.scale.setScalar(5);
    this.fireGlow.visible = false;
    scene.add(this.fireGlow);
    this.reqMarker = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0x7cff8a, depthTest: false, transparent: true, blending: THREE.AdditiveBlending, fog: false }));
    this.reqMarker.renderOrder = 10;
    this.reqMarker.visible = false;
    scene.add(this.reqMarker);
  }

  // --------------------------------------------------------------- queries
  get busy() {
    return !!this.active || !!this.game.story?.active;
  }

  bestFor(id) {
    return this.save[id] || null;
  }

  stats() {
    const ids = Object.keys(this.save);
    return { done: ids.length, total: this.spots.length, gold: ids.filter((i) => this.save[i].medal === 'GOLD').length };
  }

  mapIcons(icons) {
    const act = this.game.activities;
    for (const s of this.spots) {
      if (!act.districtRevealed(s.district) && !this.save[s.id]) continue;
      const K = MINI_KINDS[s.kind];
      icons.push({ x: s.pos.x, z: s.pos.z, type: 'mini', color: K.css, letter: K.letter, label: s.name, medal: this.save[s.id]?.medal });
    }
    if (this.request) icons.push({ x: this.request.goal.x, z: this.request.goal.z, type: 'request', label: this.request.title });
    if (this.active?.dest) icons.push({ x: this.active.dest.x, z: this.active.dest.z, type: 'waypoint' });
  }

  objective() {
    const A = this.active;
    const p = this.game.player.pos;
    if (A) {
      const K = MINI_KINDS[A.kind];
      const dist = (v) => `${Math.round(v.distanceTo(p))} m`;
      switch (A.kind) {
        case 'drone':
          return { text: `Web the drone with {webShoot} (${A.hits}/3)`, sub: `${dist(this.drone.position)} · ${K.name}`, target: this.drone.position };
        case 'targets':
          return { text: `Hit the holo-targets (${A.hits}/10)`, sub: `${K.name} · {webShoot} to shoot, or fly through them` };
        case 'parcel':
          return { text: `Deliver the parcel — condition ${Math.round(A.condition)}%`, sub: `${dist(A.dest)} · land softly!`, target: A.dest };
        case 'trick':
          return { text: `Score style points in the zone: ${Math.round(A.score).toLocaleString()}`, sub: `Gold ${A.gold.toLocaleString()} · chain perfect swing jumps, launches and tricks` };
        case 'gauntlet':
          return { text: `Defeat wave ${A.wave + 1}/3`, sub: `${this._aliveIn('gauntlet')} thugs left`, target: A.spot.pos };
      }
    }
    if (this.request) {
      const R = this.request;
      const goal = R.carrying || R.kind === 'balloon' && R.caught ? R.home : R.goal;
      return { text: R.objective(), sub: `${Math.round(goal.distanceTo(p))} m · Citizen request`, target: goal };
    }
    return null;
  }

  _aliveIn(group) {
    return this.game.combat.enemies.filter((e) => e.group === group && e.alive).length;
  }

  // --------------------------------------------------------------- input hooks
  tryInteract() {
    const p = this.game.player.pos;
    if (this.active || this.game.story?.active) return false;
    const R = this.request;
    if (R && R.kind === 'cat' && !R.carrying && R.goal.distanceTo(p) < 4.5) {
      this._pickUpCat();
      return true;
    }
    if (R && R.kind === 'crash' && R.pry <= 0 && R.fire <= 0.6 && Math.hypot(p.x - R.home.x, p.z - R.home.z) < 5) {
      R.pry = 0.001;
      return true;
    }
    if (this.game.activities.race || (this.game.activities.crime && !this.game.activities.crime.done)) return false;
    for (const s of this.spots) {
      if (s.pos.distanceTo(p) < 8) {
        this._start(s);
        return true;
      }
    }
    return false;
  }

  /** Web shot during a mini-game. Returns the hit point (for the web line) or null. */
  onWebShot(from, aimDir) {
    const R = this.request;
    if (R && !this.active) {
      const camF = this.game.cam.forward(_v2);
      const aimAt = (pos, range, cosMin) => {
        _v.subVectors(pos, from);
        const d = _v.length();
        if (d > range) return false;
        _v.divideScalar(d || 1);
        return d < 6 || _v.dot(camF) > cosMin || _v.dot(aimDir) > cosMin;
      };
      if (R.kind === 'faller' && R.phase === 'fall' && aimAt(this.worker.root.position, 60, 0.8)) {
        R.phase = 'webbed';
        R.webT = 5;
        this.game.onStyle?.('Web Save', 8);
        this.game.hud.toast('Webbed! Now grab them!');
        return this.worker.root.position.clone().setY(this.worker.root.position.y + 1);
      }
      if (R.kind === 'crash' && R.fire > 0.05 && aimAt(this.fireGlow.position, 40, 0.8)) {
        R.webbedFire = 0.6;
        R.fire = Math.max(0, R.fire - 0.18);
        this.game.fx.burst(this.fireGlow.position, 16, { speed: 5, color: [0.92, 1, 1], size: 0.5, life: 0.5 });
        if (R.fire <= 0.05) this.game.hud.toast('Fire smothered!');
        return this.fireGlow.position.clone();
      }
    }
    const A = this.active;
    if (!A || A.countdown > 0) return null;
    const camF = this.game.cam.forward(_v2);
    const tryHit = (pos, range, cosMin) => {
      _v.subVectors(pos, from);
      const d = _v.length();
      if (d > range) return false;
      _v.divideScalar(d || 1);
      return d < 6 || _v.dot(camF) > cosMin || _v.dot(aimDir) > cosMin;
    };
    if (A.kind === 'drone' && !A.down && A.stun <= 0 && tryHit(this.drone.position, 48, 0.82)) {
      this._hitDrone();
      return this.drone.position.clone();
    }
    if (A.kind === 'targets') {
      let best = null, bd = 1e9;
      for (const t of A.targets) {
        if (!t.live) continue;
        const d = t.pos.distanceTo(from);
        if (d < bd && tryHit(t.pos, 70, 0.9)) {
          bd = d;
          best = t;
        }
      }
      if (best) {
        this._hitTarget(best);
        return best.pos.clone();
      }
    }
    return null;
  }

  onStyle(name, xp) {
    const A = this.active;
    if (A?.kind === 'trick' && A.countdown <= 0 && A.inZone) {
      const mult = this.game.combo?.mult || 1;
      const pts = xp * 10 * mult;
      A.score += pts;
      this.game.hud.xpPopup?.(Math.round(pts), name);
    }
  }

  onLanding(impact) {
    const A = this.active;
    if (A?.kind === 'parcel' && A.countdown <= 0 && impact > 24) {
      const dmg = Math.min(35, (impact - 24) * 1.4);
      A.condition -= dmg;
      this.game.hud.toast(`Parcel damaged! ${Math.max(0, Math.round(A.condition))}%`);
      this.game.input.rumble(0.4, 0.2, 120);
    }
  }

  onHeroHurt() {
    const A = this.active;
    if (A?.kind === 'parcel') A.condition -= 8;
  }

  onHeroDown() {
    if (this.active) this._end(false, 'You were taken down');
    if (this.request?.carrying) this._endRequest(false, 'The cat ran off');
  }

  // --------------------------------------------------------------- lifecycle
  _start(spot) {
    const game = this.game;
    const K = MINI_KINDS[spot.kind];
    const A = { kind: spot.kind, spot, t: 0, countdown: 3, hits: 0 };
    this.active = A;
    spot.marker.visible = false;
    game.audio.alert();
    game.hud.banner(K.name, K.blurb, 'info');
    if (spot.kind === 'drone') this._initDrone(A);
    else if (spot.kind === 'targets') this._initTargets(A);
    else if (spot.kind === 'parcel') this._initParcel(A);
    else if (spot.kind === 'trick') this._initTrick(A);
    else if (spot.kind === 'gauntlet') this._initGauntlet(A);
  }

  _end(success, sub, medal = null, scoreText = '') {
    const game = this.game;
    const A = this.active;
    if (!A) return;
    const K = MINI_KINDS[A.kind];
    this.active = null;
    this.drone.visible = false;
    this.parcel.visible = false;
    this.zone.visible = false;
    this.beacon.visible = this.beaconRing.visible = false;
    this.targetMeshes.forEach((m) => (m.visible = false));
    game.combat.clearGroup('gauntlet');
    game.hud.raceStatus(null);
    game.hud.progress(null);
    if (!success) {
      game.hud.banner(`${K.name.toUpperCase()} FAILED`, sub, 'fail');
      return;
    }
    const prev = this.save[A.spot.id];
    const better = !prev || (MEDAL_RANK[medal] || 0) > (MEDAL_RANK[prev.medal] || 0) || ((MEDAL_RANK[medal] || 0) === (MEDAL_RANK[prev.medal] || 0) && A.scoreVal !== undefined && (A.lowerIsBetter ? A.scoreVal < prev.score : A.scoreVal > prev.score));
    if (better) this.save[A.spot.id] = { medal, score: A.scoreVal, text: scoreText };
    game.hud.banner(medal ? `${medal} MEDAL` : `${K.name.toUpperCase()} COMPLETE`, `${K.name} — ${scoreText}${better && prev ? ' · NEW BEST' : ''}`, medal ? 'success' : 'info');
    game.audio.success();
    game.peds.react(game.player.pos, 40, 'cheer');
    game.activities.addXP(MEDAL_XP[medal] || 90, K.name);
    if (medal) game.feed?.event('medal');
  }

  // --------------------------------------------------------------- drone pursuit
  _initDrone(A) {
    // a looping flight path along the street grid starting from the spot
    const pts = [];
    let kx = Math.round((A.spot.pos.x + HALF) / PITCH), kz = Math.round((A.spot.pos.z + HALF) / PITCH);
    let dir = Math.floor(this.rng() * 4);
    const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
    for (let i = 0; i < 60; i++) {
      pts.push(new THREE.Vector3(roadCenter(kx), 24 + this.rng() * 22, roadCenter(kz)));
      const opts = [dir, dir, (dir + 1) % 4, (dir + 3) % 4].filter((o) => {
        const nx = kx + DIRS[o][0], nz = kz + DIRS[o][1];
        return nx >= 1 && nx <= GRID - 1 && nz >= 1 && nz <= GRID - 1;
      });
      dir = opts.length ? opts[Math.floor(this.rng() * opts.length)] : (dir + 2) % 4;
      const run = 1 + Math.floor(this.rng() * 2);
      kx = clamp(kx + DIRS[dir][0] * run, 1, GRID - 1);
      kz = clamp(kz + DIRS[dir][1] * run, 1, GRID - 1);
    }
    A.path = pts;
    A.seg = 0;
    A.segT = 0;
    A.speed = 20;
    A.stun = 0;
    A.down = false;
    A.farT = 0;
    this.drone.position.copy(pts[0]);
    this.drone.visible = true;
    A.lowerIsBetter = true;
  }

  _hitDrone() {
    const A = this.active;
    const game = this.game;
    A.hits++;
    A.stun = 1.4;
    game.audio.hit(true);
    game.cam.shake(0.25);
    game.fx.burst(this.drone.position, 30, { speed: 9, color: [1, 0.6, 0.25], size: 0.4, life: 0.5 });
    game.onStyle?.('Drone Hit', 6);
    if (A.hits >= 3) {
      A.down = true;
      A.fallV = 0;
      game.hud.toast('Drone disabled!');
    }
  }

  _updateDrone(dt, A) {
    const game = this.game;
    const d = this.drone;
    const p = game.player.pos;
    for (const r of this.rotors) r.rotation.y += dt * 60;
    this.droneEye.material.color.setHex(Math.floor(this.time * 6) % 2 ? 0xff2a1a : 0x330000);
    if (A.down) {
      A.fallV += 20 * dt;
      d.position.y -= A.fallV * dt;
      d.rotation.z += dt * 6;
      d.rotation.x += dt * 3;
      if (Math.random() < 0.6) game.fx.emit(d.position, _v.set(Math.random() - 0.5, 1.5, Math.random() - 0.5), { color: [0.25, 0.25, 0.27], size: 1.3, life: 0.9 });
      const gy = Math.max(0, game.city.groundHeight(d.position.x, d.position.z, d.position.y + 1));
      if (d.position.y <= gy + 0.5) {
        game.fx.burst(d.position, 60, { speed: 12, color: [1, 0.55, 0.2], size: 0.8, life: 0.8 });
        game.audio.hit(true);
        game.cam.shake(0.5);
        const t = A.t;
        A.scoreVal = t;
        const medal = t <= 40 ? 'GOLD' : t <= 60 ? 'SILVER' : t <= 90 ? 'BRONZE' : null;
        this._end(true, '', medal, formatTime(t));
      }
      return;
    }
    if (A.countdown > 0) return;
    // rubber-band speed: never too far ahead, never trivially caught
    const dist = d.position.distanceTo(p);
    const want = A.stun > 0 ? 4 : dist > 150 ? 13 : dist > 90 ? 19 : dist < 35 ? 33 : 26;
    A.speed = damp(A.speed, want, 2, dt);
    A.stun -= dt;
    let move = A.speed * dt;
    while (move > 0 && A.seg < A.path.length - 1) {
      const a = A.path[A.seg], b = A.path[A.seg + 1];
      const len = a.distanceTo(b);
      const left = len * (1 - A.segT);
      if (move < left) {
        A.segT += move / len;
        move = 0;
      } else {
        move -= left;
        A.seg++;
        A.segT = 0;
      }
    }
    if (A.seg >= A.path.length - 1) {
      A.path.reverse();
      A.seg = 0;
      A.segT = 0;
    }
    const a = A.path[A.seg], b = A.path[A.seg + 1];
    const prev = _v.copy(d.position);
    d.position.lerpVectors(a, b, A.segT);
    d.position.y += Math.sin(this.time * 2.3) * 1.2;
    if (A.stun > 0) d.position.x += Math.sin(this.time * 40) * 0.1;
    const vel = _v2.subVectors(d.position, prev);
    if (vel.lengthSq() > 1e-6) d.rotation.y = Math.atan2(vel.x, vel.z);
    d.rotation.x = damp(d.rotation.x, A.speed * 0.012, 4, dt);
    d.rotation.z = damp(d.rotation.z, A.stun > 0 ? Math.sin(this.time * 20) * 0.4 : 0, 6, dt);
    A.farT = dist > 380 ? A.farT + dt : 0;
    if (A.farT > 7) return this._end(false, 'The drone got away');
    if (A.t > 120) return this._end(false, 'Out of time');
    game.hud.raceStatus(formatTime(A.t), `Hits ${A.hits}/3 · Gold ${formatTime(40)}`, false);
  }

  // --------------------------------------------------------------- holo-target gallery
  _initTargets(A) {
    const c = A.spot.pos;
    A.targets = [];
    for (let i = 0; i < 10; i++) {
      const ang = (i / 10) * Math.PI * 2 + this.rng() * 0.5;
      const r = 22 + this.rng() * 45;
      const pos = new THREE.Vector3(c.x + Math.cos(ang) * r, c.y + 8 + this.rng() * 30, c.z + Math.sin(ang) * r);
      // keep targets out of buildings: pull them toward the street if inside
      for (let k = 0; k < 8 && this.game.city.groundHeight(pos.x, pos.z, 400) > pos.y - 2; k++) pos.lerp(_v.set(c.x, pos.y, c.z), 0.3);
      A.targets.push({ pos, live: false, mesh: this.targetMeshes[i], pop: 0 });
    }
    A.next = 0;
    A.lowerIsBetter = true;
  }

  _hitTarget(t) {
    const A = this.active;
    const game = this.game;
    t.live = false;
    t.mesh.visible = false;
    A.hits++;
    game.audio.ring();
    game.fx.burst(t.pos, 36, { speed: 8, color: [0.4, 1, 0.95], size: 0.5, life: 0.6 });
    game.onStyle?.('Bullseye', 3, true);
    if (A.hits >= 10) {
      const t2 = A.t;
      A.scoreVal = t2;
      const medal = t2 <= 25 ? 'GOLD' : t2 <= 35 ? 'SILVER' : t2 <= 45 ? 'BRONZE' : null;
      this._end(true, '', medal, formatTime(t2));
    }
  }

  _updateTargets(dt, A) {
    if (A.countdown > 0) return;
    const p = this.game.player.pos;
    const cam = this.game.camera.position;
    // three live at a time
    while (A.targets.filter((t) => t.live).length < 3 && A.next < A.targets.length) {
      const t = A.targets[A.next++];
      t.live = true;
      t.pop = 0;
      t.mesh.visible = true;
    }
    for (const t of A.targets) {
      if (!t.live) continue;
      t.pop = Math.min(1, t.pop + dt * 4);
      t.mesh.position.copy(t.pos);
      t.mesh.position.y += Math.sin(this.time * 2 + t.pos.x) * 0.4;
      t.mesh.lookAt(cam);
      t.mesh.scale.setScalar(t.pop * (1 + Math.sin(this.time * 5) * 0.05) * 1.3);
      if (t.pos.distanceTo(_v.copy(p).setY(p.y + 1)) < 3.2) {
        this._hitTarget(t);
        if (!this.active) return;
      }
    }
    if (A.t > 60) return this._end(false, 'Out of time');
    if (A.spot.pos.distanceTo(p) > 300) return this._end(false, 'You left the gallery');
    this.game.hud.raceStatus(formatTime(A.t), `Targets ${A.hits}/10 · Gold ${formatTime(25)}`, false);
  }

  // --------------------------------------------------------------- parcel express
  _initParcel(A) {
    const city = this.game.city;
    const from = A.spot.pos;
    let best = null;
    for (let i = 0; i < 80 && !best; i++) {
      const b = city.buildings[Math.floor(this.rng() * city.buildings.length)];
      const d = Math.hypot(b.cx - from.x, b.cz - from.z);
      if (d < 420 || d > 800 || b.h > 120 || b.landmark) continue;
      best = b;
    }
    if (!best) best = city.buildings[0];
    A.dest = new THREE.Vector3(best.cx, best.h, best.cz);
    A.condition = 100;
    A.limit = Math.round(A.dest.distanceTo(from) / 17 + 22);
    this.beacon.material.color.setHex(0xffc23a);
    this.beaconRing.material.color.setHex(0xffc23a);
    this.beacon.position.copy(A.dest);
    this.beaconRing.position.copy(A.dest).setY(A.dest.y + 0.2);
    this.beacon.visible = this.beaconRing.visible = true;
    this.parcel.visible = true;
    A.lowerIsBetter = false;
  }

  _updateParcel(dt, A) {
    const game = this.game;
    const p = game.player.pos;
    game.player.rig.handWorld('L', this.parcel.position);
    this.parcel.position.y -= 0.12;
    this.parcel.quaternion.copy(game.player.quat);
    this.beaconRing.scale.setScalar(1 + Math.sin(this.time * 4) * 0.08);
    if (A.countdown > 0) return;
    const left = A.limit - A.t;
    if (A.condition <= 0) return this._end(false, 'The parcel was destroyed');
    if (left <= 0) return this._end(false, 'Out of time');
    if (Math.hypot(p.x - A.dest.x, p.z - A.dest.z) < 9 && Math.abs(p.y - A.dest.y) < 6 && game.player.state !== 'swing') {
      const c = Math.round(A.condition);
      A.scoreVal = c;
      const medal = c >= 90 ? 'GOLD' : c >= 70 ? 'SILVER' : c >= 40 ? 'BRONZE' : null;
      return this._end(true, '', medal, `${c}% condition · ${formatTime(left)} to spare`);
    }
    game.hud.raceStatus(formatTime(Math.max(0, left)), `Condition ${Math.round(A.condition)}% · ${Math.round(A.dest.distanceTo(p))} m`, false);
  }

  // --------------------------------------------------------------- trick attack
  _initTrick(A) {
    A.score = 0;
    A.radius = 150;
    A.gold = 5000;
    A.inZone = true;
    A.outT = 0;
    this.zone.position.copy(A.spot.pos).setY(0);
    this.zone.scale.set(A.radius, 160, A.radius);
    this.zone.visible = true;
    A.lowerIsBetter = false;
  }

  _updateTrick(dt, A) {
    const game = this.game;
    const p = game.player.pos;
    this.zone.material.opacity = 0.07 + Math.sin(this.time * 3) * 0.03;
    if (A.countdown > 0) return;
    A.inZone = Math.hypot(p.x - A.spot.pos.x, p.z - A.spot.pos.z) < A.radius;
    A.outT = A.inZone ? 0 : A.outT + dt;
    if (A.outT > 8) return this._end(false, 'You left the zone');
    const left = 60 - A.t;
    if (left <= 0) {
      const s = Math.round(A.score);
      A.scoreVal = s;
      const medal = s >= 5000 ? 'GOLD' : s >= 3000 ? 'SILVER' : s >= 1500 ? 'BRONZE' : null;
      return this._end(true, '', medal, `${s.toLocaleString()} pts`);
    }
    game.hud.raceStatus(`${Math.round(A.score).toLocaleString()}`, `${formatTime(left)} left${A.inZone ? '' : ' · RETURN TO THE ZONE'} · Gold 5,000`, false);
  }

  // --------------------------------------------------------------- rooftop gauntlet
  _initGauntlet(A) {
    A.wave = -1;
    A.waveT = 0;
    A.farT = 0;
    A.lowerIsBetter = true;
    this.beaconRing.material.color.setHex(0xff3a6a);
    this.beaconRing.position.copy(A.spot.pos).setY(A.spot.pos.y + 0.2);
    this.beaconRing.scale.setScalar(2.2);
    this.beaconRing.visible = true;
  }

  _spawnWave(A) {
    const WAVES = [['melee', 'melee', 'melee'], ['melee', 'shield', 'gun', 'gun'], ['brute', 'melee', 'shield', 'gun', 'jet']];
    const b = A.spot.pos.building;
    const list = WAVES[A.wave];
    list.forEach((type, i) => {
      const ang = (i / list.length) * Math.PI * 2 + this.rng();
      const r = 6 + this.rng() * 3;
      const x = clamp(A.spot.pos.x + Math.cos(ang) * r, b.top.minX + 2, b.top.maxX - 2);
      const z = clamp(A.spot.pos.z + Math.sin(ang) * r, b.top.minZ + 2, b.top.maxZ - 2);
      const e = this.game.combat.spawn(new THREE.Vector3(x, A.spot.pos.y + 0.5, z), type, 'gauntlet');
      e.state = 'approach';
    });
    this.game.hud.banner(`WAVE ${A.wave + 1}`, A.wave === 2 ? 'Final wave — watch the brute!' : 'Take them down', 'info');
    this.game.audio.alert();
  }

  _updateGauntlet(dt, A) {
    const p = this.game.player.pos;
    if (A.countdown > 0) return;
    if (A.wave < 0 || (this._aliveIn('gauntlet') === 0 && (A.waveT += dt) > 1.5)) {
      A.wave++;
      A.waveT = 0;
      if (A.wave >= 3) {
        const t = A.t;
        A.scoreVal = t;
        const medal = t <= 70 ? 'GOLD' : t <= 100 ? 'SILVER' : t <= 140 ? 'BRONZE' : null;
        return this._end(true, '', medal, formatTime(t));
      }
      this._spawnWave(A);
    }
    A.farT = A.spot.pos.distanceTo(p) > 90 ? A.farT + dt : 0;
    if (A.farT > 6) return this._end(false, 'You fled the rooftop');
    this.game.hud.raceStatus(formatTime(A.t), `Wave ${Math.min(3, A.wave + 1)}/3 · Gold ${formatTime(70)}`, false);
  }

  // --------------------------------------------------------------- citizen requests
  _spawnRequest() {
    const game = this.game;
    const city = game.city;
    const p = game.player.pos;
    const KINDS = ['balloon', 'cat', 'faller', 'crash', 'faller', 'crash'];
    const kind = this._forceKind || KINDS[Math.floor(this.rng() * KINDS.length)];
    this._forceKind = null;
    if (kind === 'faller' && this._spawnFaller()) return;
    if (kind === 'crash' && this._spawnCrash()) return;
    if (kind === 'faller' || kind === 'crash') return;
    for (let tries = 0; tries < 30; tries++) {
      const ang = this.rng() * Math.PI * 2, dist = 120 + this.rng() * 160;
      const home = this._intersectionNear(p.x + Math.cos(ang) * dist, p.z + Math.sin(ang) * dist);
      if (Math.abs(home.x) > HALF - 30 || Math.abs(home.z) > HALF - 30) continue;
      // stand on the corner sidewalk
      home.x += 14;
      home.z += 14;
      home.y = Math.max(0, city.groundHeight(home.x, home.z, 5));
      if (home.y > 1) continue;
      if (kind === 'balloon') {
        const goal = home.clone().setY(home.y + 2.5);
        this.request = {
          kind, home, goal, title: 'Lost balloon', caught: false, vy: 2.4,
          objective: () => (this.request.caught ? 'Bring the balloon back to the kid' : 'Catch the floating balloon before it’s gone!'),
        };
        this.balloon.position.copy(goal);
        this.balloon.visible = true;
      } else {
        // a cat stranded on a nearby rooftop edge
        let roof = null, bd = 1e9;
        for (const b of city.buildings) {
          if (b.landmark || b.h < 18 || b.h > 70) continue;
          const d = Math.hypot(b.cx - home.x, b.cz - home.z);
          if (d < bd && d > 20) {
            bd = d;
            roof = b;
          }
        }
        if (!roof || bd > 150) continue;
        const goal = new THREE.Vector3(clamp(home.x, roof.top.minX + 1, roof.top.maxX - 1), roof.h, clamp(home.z, roof.top.minZ + 1, roof.top.maxZ - 1));
        this.request = { kind, home, goal, title: 'Stranded cat', carrying: false, objective: () => (this.request.carrying ? 'Return the cat to its owner' : 'Rescue the cat stuck on the rooftop — press {interact}') };
        this.cat.position.copy(goal);
        this.cat.visible = true;
      }
      this.citizen.position.copy(home);
      this.citizen.visible = true;
      this.request.t = 0;
      game.hud.toast(kind === 'balloon' ? '“My balloon! Somebody help!”' : '“Has anyone seen my cat? She’s stuck up there!”');
      game.audio.ui();
      return;
    }
  }

  _spawnFaller() {
    const game = this.game;
    const city = game.city;
    const p = game.player.pos;
    let best = null;
    for (const b of city.buildings) {
      if (b.landmark || b.h < 45 || b.h > 130) continue;
      const d = Math.hypot(b.cx - p.x, b.cz - p.z);
      if (d < 140 || d > 340) continue;
      if (Math.abs(b.cx) > HALF - 40 || Math.abs(b.cz) > HALF - 40) continue;
      if (!best || this.rng() < 0.15) best = b;
    }
    if (!best) return false;
    const b = best;
    // hang on the face looking toward the player
    const dx = p.x - b.cx, dz = p.z - b.cz;
    const f = b.footprint || b.top;
    let pos, yaw;
    if (Math.abs(dx) > Math.abs(dz)) {
      pos = new THREE.Vector3(dx > 0 ? f.maxX + 0.7 : f.minX - 0.7, b.h * 0.62, b.cz);
      yaw = dx > 0 ? Math.PI / 2 : -Math.PI / 2;
    } else {
      pos = new THREE.Vector3(b.cx, b.h * 0.62, dz > 0 ? f.maxZ + 0.7 : f.minZ - 0.7);
      yaw = dz > 0 ? 0 : Math.PI;
    }
    // facade may step back at this height: hug the real surface
    for (let k = 0; k < 30 && city.groundHeight(pos.x, pos.z, pos.y + 0.5) < pos.y - 1; k++) pos.addScaledVector(new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw)), -0.5);
    pos.addScaledVector(new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw)), 0.9);
    const roofY = b.h;
    this.request = {
      kind: 'faller', home: pos.clone().setY(0), goal: pos.clone(), title: 'Window washer rescue', phase: 'hang', t: 0, yaw, roofY, vel: new THREE.Vector3(), webT: 0,
      objective: () => {
        const R = this.request;
        if (R.phase === 'hang') return `Reach the window washer before the cable snaps! (${Math.max(0, Math.ceil(45 - R.t))}s)`;
        if (R.phase === 'fall') return 'Catch the falling worker! {webShoot} to web them';
        if (R.phase === 'webbed') return 'Grab the worker before the web gives out!';
        return 'Set the worker down safely on any roof or street';
      },
    };
    this.platform.position.copy(pos).setY(pos.y - 0.9);
    this.platform.rotation.set(0, yaw, 0.35);
    this.platform.visible = true;
    this.worker.root.position.copy(pos).setY(pos.y - 1.9);
    this.worker.root.rotation.set(0, yaw + Math.PI, 0);
    this.worker.root.visible = true;
    this.cables.visible = true;
    game.hud.toast('“Help! My platform cable is slipping!”');
    game.audio.alert();
    return true;
  }

  _spawnCrash() {
    const game = this.game;
    const city = game.city;
    const p = game.player.pos;
    for (let tries = 0; tries < 30; tries++) {
      const ang = this.rng() * Math.PI * 2, dist = 130 + this.rng() * 170;
      const c = this._intersectionNear(p.x + Math.cos(ang) * dist, p.z + Math.sin(ang) * dist);
      if (Math.abs(c.x) > HALF - 30 || Math.abs(c.z) > HALF - 30) continue;
      c.x += 6;
      c.y = Math.max(0, city.groundHeight(c.x, c.z, 5));
      if (c.y > 1) continue;
      this.request = {
        kind: 'crash', home: c.clone(), goal: c.clone(), title: 'Car crash rescue', t: 0, pry: 0, fire: 0.2, webbedFire: 0,
        objective: () => {
          const R = this.request;
          return R.fire > 0.6 ? 'The fire is spreading! Web it with {webShoot}, then free the driver' : 'Free the trapped driver: hold {interact} at the car';
        },
      };
      this.wreck.position.copy(c);
      this.wreck.rotation.y = this.rng() * Math.PI * 2;
      this.wreck.visible = true;
      this.fireGlow.visible = true;
      game.hud.crimeAlert('Vehicle collision, driver trapped', DISTRICTS[districtAt(c.x, c.z)].name);
      game.audio.alert();
      game.peds.react?.(c, 25, 'flee');
      return true;
    }
    return false;
  }

  _updateFaller(dt, R) {
    const game = this.game;
    const p = game.player.pos;
    const W = this.worker;
    const plat = this.platform;
    const cp = this.cables.geometry.attributes.position;
    const top = R.goal;
    if (R.phase === 'hang') {
      // swaying platform, worker hanging off the rail by one hand
      plat.rotation.z = 0.35 + Math.sin(this.time * 1.7) * 0.08;
      W.setPose(HANG_POSE);
      W.root.position.set(top.x + Math.sin(R.yaw) * 0.3, top.y - 2.3 + Math.sin(this.time * 1.7) * 0.1, top.z + Math.cos(R.yaw) * 0.3);
      W.update(dt, 8);
      cp.setXYZ(0, top.x - Math.cos(R.yaw) * 1.6, R.roofY, top.z + Math.sin(R.yaw) * 1.6);
      cp.setXYZ(1, plat.position.x - Math.cos(R.yaw) * 1.6, plat.position.y + 1, plat.position.z + Math.sin(R.yaw) * 1.6);
      cp.setXYZ(2, top.x + Math.cos(R.yaw) * 1.6, R.roofY, top.z - Math.sin(R.yaw) * 1.6);
      cp.setXYZ(3, plat.position.x + Math.cos(R.yaw) * 1.6, plat.position.y + 0.2, plat.position.z - Math.sin(R.yaw) * 1.6);
      cp.needsUpdate = true;
      if (p.distanceTo(W.root.position) < 30 || R.t > 45) {
        R.phase = 'fall';
        R.vel.set(0, -2, 0);
        this.cables.visible = false;
        game.audio.hurt();
        game.hud.toast('The cable snapped!');
        game.setSlowmo(0.35, 0.8);
        R.platV = 0;
      }
    } else if (R.phase === 'fall' || R.phase === 'webbed') {
      if (R.phase === 'fall') {
        R.vel.y -= 14 * dt;
        R.vel.y = Math.max(R.vel.y, -26);
        W.root.position.addScaledVector(R.vel, dt);
        W.setPose(Poses.fall(this.time * 2));
      } else {
        R.webT -= dt;
        W.setPose(HANG_POSE);
        if (R.webT <= 0) {
          R.phase = 'fall';
          R.vel.set(0, -1, 0);
          game.hud.toast('The web snapped!');
        }
      }
      W.update(dt, 10);
      const gy = Math.max(0, game.city.groundHeight(W.root.position.x, W.root.position.z, W.root.position.y + 1));
      if (W.root.position.distanceTo(_v.copy(p).setY(p.y + 0.6)) < 3.6) {
        const wasWebbed = R.phase === 'webbed';
        R.phase = 'carry';
        game.audio.collect();
        game.onStyle?.(wasWebbed ? 'Rescue Grab' : 'Mid-air Catch', 12);
        game.setSlowmo(0.4, 0.6);
        game.hud.toast('Got you! Hold on.');
      } else if (W.root.position.y < gy + 2.5) {
        W.root.position.y = gy + 1;
        return this._endRequest(false, 'Missed the catch, the worker hit an awning. Bruised, but alive.');
      }
    } else if (R.phase === 'carry') {
      const hand = game.player.rig.handWorld('L', _v);
      W.setPose(CARRIED_POSE);
      W.root.position.copy(hand).setY(hand.y - 0.9);
      W.root.quaternion.copy(game.player.quat);
      W.update(dt, 12);
      const st = game.player.state;
      if ((st === 'ground' || st === 'perch') && game.player.landT > 0.3) {
        W.root.position.copy(p).add(_v2.set(Math.sin(game.player.yaw + 1.2) * 1.2, 0, Math.cos(game.player.yaw + 1.2) * 1.2));
        W.root.rotation.set(0, game.player.yaw, 0);
        W.setPose(Poses.idle(0));
        W.update(0.1, 30);
        return this._endRequest(true, 'Window washer saved!');
      }
    }
    // falling platform
    if (R.phase !== 'hang' && plat.visible) {
      R.platV = (R.platV || 0) + 22 * dt;
      plat.position.y -= R.platV * dt;
      plat.rotation.z += dt * 1.5;
      if (plat.position.y < Math.max(0, game.city.groundHeight(plat.position.x, plat.position.z, plat.position.y + 1)) + 0.2) {
        plat.visible = false;
        game.fx.burst(plat.position, 30, { speed: 8, color: [0.6, 0.6, 0.62], size: 0.6, life: 0.6, drag: 3 });
        game.audio.land(1);
      }
    }
    const tgt = R.phase === 'hang' || R.phase === 'fall' || R.phase === 'webbed' ? W.root.position : null;
    if (tgt) this.reqMarker.position.copy(tgt).setY(tgt.y + 3 + Math.sin(this.time * 4) * 0.3);
    else this.reqMarker.position.copy(p).setY(p.y + 3.5);
    R.goal.copy(tgt || p);
  }

  _updateCrash(dt, R) {
    const game = this.game;
    const p = game.player.pos;
    const c = R.home;
    // fire grows over time; webbing it knocks it back
    R.fire = clamp(R.fire + dt * 0.012 - (R.webbedFire > 0 ? dt * 0.4 : 0), 0, 1);
    R.webbedFire -= dt;
    const fp = _v.copy(c).add(_v2.set(Math.sin(this.wreck.rotation.y) * 1.8, 1.2, Math.cos(this.wreck.rotation.y) * 1.8));
    this.fireGlow.position.copy(fp);
    this.fireGlow.scale.setScalar(2 + R.fire * 6 + Math.sin(this.time * 17) * 0.4);
    this.fireGlow.material.opacity = 0.35 + R.fire * 0.6;
    if (Math.random() < dt * (10 + R.fire * 40)) game.fx.emit(fp, _v2.set((Math.random() - 0.5) * 1.5, 3 + Math.random() * 3, (Math.random() - 0.5) * 1.5), { color: [1, 0.45 + Math.random() * 0.3, 0.1], size: 0.6 + R.fire, life: 0.5 });
    if (Math.random() < dt * (4 + R.fire * 12)) game.fx.emit(fp, _v2.set((Math.random() - 0.5), 4 + Math.random() * 2, (Math.random() - 0.5)), { color: [0.18, 0.18, 0.19], size: 2 + R.fire * 2.5, life: 2.2 });
    const d = Math.hypot(p.x - c.x, p.z - c.z);
    if (d < 5 && p.y - c.y < 3) {
      if (R.fire > 0.6) game.activities.interactHint = 'Too hot! Web the fire first';
      else if (R.pry <= 0) game.activities.interactHint = 'Free the driver';
    }
    if (R.pry > 0) {
      if (d > 6 || R.fire > 0.6) {
        R.pry = 0;
        game.hud.progress(null);
      } else {
        R.pry += dt;
        game.hud.progress('Prying the door open…', Math.min(1, R.pry / 2.2));
        if (Math.random() < dt * 8) game.audio.swish();
        if (R.pry >= 2.2) {
          game.hud.progress(null);
          this.citizen.position.copy(c).add(_v2.set(3, 0, 3));
          this.citizen.visible = true;
          return this._endRequest(true, 'Driver pulled out safe!');
        }
      }
    }
    this.reqMarker.position.copy(c).setY(c.y + 5 + Math.sin(this.time * 4) * 0.3);
    if (R.fire >= 1 && R.t > 20) return this._endRequest(false, 'Firefighters got there first. Driver safe, no thanks to you.');
  }

  _pickUpCat() {
    const R = this.request;
    R.carrying = true;
    this.game.audio.collect();
    this.game.hud.toast('Got her! Now back to the owner.');
  }

  _endRequest(success, msg) {
    const game = this.game;
    const R = this.request;
    this.request = null;
    this.cat.visible = this.balloon.visible = this.reqMarker.visible = false;
    if (!(success && R.kind === 'crash')) this.citizen.visible = false;
    else setTimeout(() => !this.request && (this.citizen.visible = false), 6000);
    this.platform.visible = this.cables.visible = this.fireGlow.visible = false;
    if (R.kind === 'faller') setTimeout(() => this.request?.kind !== 'faller' && (this.worker.root.visible = false), success ? 6000 : 3000);
    if (R.kind === 'crash') setTimeout(() => this.request?.kind !== 'crash' && (this.wreck.visible = false), 8000);
    game.hud.progress(null);
    this.requestTimer = 70 + this.rng() * 60;
    if (success) {
      game.hud.banner('CITIZEN HELPED', msg, 'success');
      game.audio.success();
      game.peds.react(R.home, 30, 'cheer');
      game.activities.addXP(100, R.title, true);
      game.feed?.event(R.kind);
      game.activities.save.helped = (game.activities.save.helped || 0) + 1;
    } else game.hud.toast(msg);
  }

  _updateRequest(dt) {
    const game = this.game;
    const R = this.request;
    const p = game.player.pos;
    R.t += dt;
    // citizen waves at the hero
    this.citizen.lookAt(p.x, this.citizen.position.y, p.z);
    this.citizenArm.rotation.z = 2.6 + Math.sin(this.time * 8) * 0.4;
    if (R.kind === 'faller' || R.kind === 'crash') {
      if (R.kind === 'faller') this._updateFaller(dt, R);
      else this._updateCrash(dt, R);
      if (!this.request) return;
      this.reqMarker.visible = true;
      this.reqMarker.scale.setScalar(clamp(this.reqMarker.position.distanceTo(p) * 0.035, 2.5, 10));
      if (R.t > 240 || Math.hypot(R.home.x - p.x, R.home.z - p.z) > 900) this._endRequest(false, 'The emergency was handled by others');
      return;
    }
    const hand = game.player.rig.handWorld('L', _v);
    if (R.kind === 'balloon') {
      if (!R.caught) {
        this.balloon.position.y += R.vy * dt;
        this.balloon.position.x += Math.sin(this.time * 0.7) * dt * 1.5;
        this.balloon.position.z += Math.cos(this.time * 0.5) * dt * 1.5;
        if (this.balloon.position.distanceTo(_v2.copy(p).setY(p.y + 1)) < 3.2) {
          R.caught = true;
          game.audio.collect();
          game.onStyle?.('Balloon Catch', 5);
          game.hud.toast('Caught it! Bring it back.');
        } else if (this.balloon.position.y > 230) return this._endRequest(false, 'The balloon drifted away…');
      } else {
        this.balloon.position.copy(hand).setY(hand.y + 1.6);
      }
      this.reqMarker.position.copy(R.caught ? R.home : this.balloon.position).setY((R.caught ? R.home.y + 4 : this.balloon.position.y + 2) + Math.sin(this.time * 4) * 0.3);
      if (R.caught && Math.hypot(p.x - R.home.x, p.z - R.home.z) < 6 && p.y - R.home.y < 4) return this._endRequest(true, 'Balloon returned. Big smiles!');
    } else {
      if (R.carrying) {
        this.cat.position.copy(hand).setY(hand.y - 0.25);
        this.cat.quaternion.copy(game.player.quat);
        if (Math.hypot(p.x - R.home.x, p.z - R.home.z) < 6 && p.y - R.home.y < 4) {
          this.cat.position.copy(R.home).add(_v2.set(0.8, 0, 0));
          return this._endRequest(true, 'Cat and owner reunited!');
        }
      } else {
        this.cat.rotation.y = Math.sin(this.time * 0.8) * 0.8;
        if (R.goal.distanceTo(p) < 4.5) game.activities.interactHint = 'Pick up the cat';
      }
      this.reqMarker.position.copy(R.carrying ? R.home : R.goal).setY((R.carrying ? R.home.y + 4 : R.goal.y + 2.5) + Math.sin(this.time * 4) * 0.3);
    }
    this.reqMarker.visible = true;
    const d = this.reqMarker.position.distanceTo(p);
    this.reqMarker.scale.setScalar(clamp(d * 0.035, 2.5, 10));
    if (R.t > 240 || Math.hypot(R.home.x - p.x, R.home.z - p.z) > 900) this._endRequest(false, 'The citizen request expired');
  }

  // --------------------------------------------------------------- update
  update(dt) {
    const game = this.game;
    const act = game.activities;
    const p = game.player.pos;
    this.time += dt;
    // start markers
    for (const s of this.spots) {
      const near = s.pos.distanceToSquared(p) < 520 * 520;
      s.marker.visible = !this.active && !game.story?.active && near;
      if (s.marker.visible) {
        s.ring.rotation.z += dt;
        s.sprite.position.y = s.pos.y + 3 + Math.sin(this.time * 2) * 0.3;
        if (!act.race && s.pos.distanceTo(p) < 8) {
          const best = this.save[s.id];
          act.interactHint = `Start ${MINI_KINDS[s.kind].name}${best ? ` (best: ${best.medal || best.text})` : ''}`;
        }
      }
    }
    const A = this.active;
    if (A) {
      if (A.countdown > 0) {
        A.countdown -= dt;
        game.hud.raceStatus(`${Math.max(1, Math.ceil(A.countdown))}`, '', true);
        if (A.countdown <= 0) game.audio.ring();
      } else A.t += dt;
      if (A.kind === 'drone') this._updateDrone(dt, A);
      else if (A.kind === 'targets') this._updateTargets(dt, A);
      else if (A.kind === 'parcel') this._updateParcel(dt, A);
      else if (A.kind === 'trick') this._updateTrick(dt, A);
      else if (A.kind === 'gauntlet') this._updateGauntlet(dt, A);
    }
    // citizen requests between other activities
    if (this.request) this._updateRequest(dt);
    else if (act.save.tutorial >= 6 && !this.active && !act.race && !game.story?.active) {
      this.requestTimer -= dt;
      if (this.requestTimer <= 0) {
        this._spawnRequest();
        if (!this.request) this.requestTimer = 10;
      }
    }
  }
}

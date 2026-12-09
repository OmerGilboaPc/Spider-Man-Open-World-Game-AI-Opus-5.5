import * as THREE from 'three';
import { HALF, ISLAND, PITCH, roadCenter, GRID } from './city.js';
import { mulberry32, clamp } from '../core/utils.js';
import { createNightGlowMaterial, glowTexture } from './materials.js';

function birdGeometry() {
  const g = new THREE.BufferGeometry();
  // body + two wings (wing tips flagged with aWing=1 for flapping)
  const v = [
    // body
    0, 0, 0.18, -0.05, 0, -0.15, 0.05, 0, -0.15,
    // left wing
    0, 0, 0.06, 0.32, 0, -0.04, 0, 0, -0.08,
    // right wing
    0, 0, 0.06, 0, 0, -0.08, -0.32, 0, -0.04,
  ];
  const w = [0, 0, 0, 0, 1, 0, 0, 0, 1];
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  g.setAttribute('aWing', new THREE.Float32BufferAttribute(w, 1));
  g.computeVertexNormals();
  return g;
}

export class Ambient {
  constructor(game) {
    this.game = game;
    this.rng = mulberry32(888);
    const scene = game.scene;
    this.t = 0;

    // ---------------- birds: pigeon flocks on streets/roofs + circling gulls
    this.birdCount = 260;
    const bmat = new THREE.MeshStandardMaterial({ color: 0x6a6e75, side: THREE.DoubleSide, roughness: 0.9 });
    bmat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aWing;\nattribute float aFlap;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed.y += aWing * sin(aFlap) * 0.22;');
    };
    bmat.customProgramCacheKey = () => 'bird';
    const bgeo = birdGeometry();
    this.flap = new Float32Array(this.birdCount);
    bgeo.setAttribute('aFlap', new THREE.InstancedBufferAttribute(this.flap, 1));
    this.birdMesh = new THREE.InstancedMesh(bgeo, bmat, this.birdCount);
    this.birdMesh.frustumCulled = false;
    scene.add(this.birdMesh);
    this.birds = [];
    this.flocks = [];
    const col = new THREE.Color();
    for (let i = 0; i < this.birdCount; i++) {
      const gull = i < 50;
      this.birds.push({ i, gull, pos: new THREE.Vector3(), vel: new THREE.Vector3(), state: gull ? 'circle' : 'ground', flock: -1, phase: this.rng() * 6, home: new THREE.Vector3(), r: 20 + this.rng() * 40, h: 25 + this.rng() * 40, speed: 0.3 + this.rng() * 0.3, scale: gull ? 2.2 : 1 });
      col.set(gull ? '#e8e8e4' : this.rng() < 0.5 ? '#5d636b' : '#7b7f86');
      this.birdMesh.setColorAt(i, col);
    }
    this._initFlocks();

    // ---------------- helicopters
    this.helis = [];
    for (let k = 0; k < 2; k++) this.helis.push(this._makeHeli(k));

    // ---------------- blimp
    this.blimp = this._makeBlimp();

    // ---------------- boats
    this.boats = [];
    for (let k = 0; k < 7; k++) this.boats.push(this._makeBoat(k));

    // ---------------- steam vents
    this.vents = [];
    for (let k = 0; k < 90; k++) {
      const ki = Math.floor(this.rng() * (GRID + 1));
      const s = -HALF + this.rng() * HALF * 2;
      const ns = this.rng() < 0.5;
      const x = ns ? roadCenter(ki) + (this.rng() - 0.5) * 8 : s;
      const z = ns ? s : roadCenter(ki) + (this.rng() - 0.5) * 8;
      this.vents.push(new THREE.Vector3(x, 0.1, z));
    }
    this._ventT = 0;
  }

  _initFlocks() {
    const city = this.game.city;
    const rng = this.rng;
    // pigeons: groups of 8-14 placed on rooftops and plazas
    let bi = 50;
    while (bi < this.birdCount) {
      const n = Math.min(this.birdCount - bi, 8 + Math.floor(rng() * 7));
      const b = city.buildings[Math.floor(rng() * city.buildings.length)];
      const onRoof = rng() < 0.6 && b.h < 120;
      const home = onRoof
        ? new THREE.Vector3(b.top.minX + 3 + rng() * Math.max(1, b.top.maxX - b.top.minX - 6), b.h, b.top.minZ + 3 + rng() * Math.max(1, b.top.maxZ - b.top.minZ - 6))
        : (() => {
            const sp = city.randomSidewalkPoint(rng, (rng() * 2 - 1) * HALF, (rng() * 2 - 1) * HALF, 50) || { x: 0, z: 0 };
            return new THREE.Vector3(sp.x, 0.25, sp.z);
          })();
      const flock = { home, members: [], scaredT: 0 };
      for (let k = 0; k < n; k++) {
        const bd = this.birds[bi++];
        bd.flock = this.flocks.length;
        bd.pos.set(home.x + (rng() - 0.5) * 5, home.y, home.z + (rng() - 0.5) * 5);
        bd.state = 'ground';
        flock.members.push(bd);
      }
      this.flocks.push(flock);
    }
    // gulls circle the harbor / waterfront
    for (let i = 0; i < 50; i++) {
      const b = this.birds[i];
      const ang = rng() * Math.PI * 2;
      const rr = ISLAND + 30 + rng() * 120;
      b.home.set(Math.cos(ang) * rr, 0, Math.sin(ang) * rr);
      b.phase = rng() * 6.28;
    }
  }

  _makeHeli(k) {
    const g = new THREE.Group();
    const bodyMat = new THREE.MeshStandardMaterial({ color: k === 0 ? 0x1d2a44 : 0xe8e8e8, roughness: 0.4, metalness: 0.5 });
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(1.2, 2.6, 4, 10), bodyMat);
    body.rotation.x = Math.PI / 2;
    g.add(body);
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.4, 5), bodyMat);
    tail.position.set(0, 0.3, -4);
    g.add(tail);
    const rotor = new THREE.Mesh(new THREE.BoxGeometry(11, 0.05, 0.3), new THREE.MeshStandardMaterial({ color: 0x222222 }));
    rotor.position.y = 1.4;
    g.add(rotor);
    const rotor2 = rotor.clone();
    rotor2.rotation.y = Math.PI / 2;
    rotor.add(rotor2);
    const blink = new THREE.Mesh(new THREE.SphereGeometry(0.2, 6, 4), createNightGlowMaterial(0xff2020, 2, 8, true));
    blink.position.set(0, -1.1, 0);
    g.add(blink);
    // searchlight cone
    const coneGeo = new THREE.ConeGeometry(9, 70, 20, 1, true);
    coneGeo.translate(0, -35, 0);
    const cone = new THREE.Mesh(coneGeo, new THREE.MeshBasicMaterial({ color: 0xdfeaff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
    cone.rotation.x = 0.5;
    g.add(cone);
    this.game.scene.add(g);
    return { g, rotor, cone, ang: k * Math.PI, r: 160 + k * 120, h: 170 + k * 40, center: new THREE.Vector3(), speed: 0.08 + k * 0.03, target: null };
  }

  _makeBlimp() {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), new THREE.MeshStandardMaterial({ color: 0xd9dde2, roughness: 0.5, metalness: 0.2 }));
    body.scale.set(9, 9, 30);
    g.add(body);
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 128;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#0d1b2a';
    ctx.fillRect(0, 0, 512, 128);
    ctx.fillStyle = '#38f5e2';
    ctx.font = 'bold 60px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('HARBOR NEWS 7', 256, 86);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const signMat = new THREE.MeshStandardMaterial({ map: tex, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.8 });
    for (const s of [-1, 1]) {
      const sign = new THREE.Mesh(new THREE.PlaneGeometry(30, 7.5), signMat);
      sign.position.set(s * 9.05, 0, 0);
      sign.rotation.y = s * Math.PI / 2;
      g.add(sign);
    }
    const gondola = new THREE.Mesh(new THREE.BoxGeometry(3, 2.5, 8), new THREE.MeshStandardMaterial({ color: 0x333a44 }));
    gondola.position.y = -9.5;
    g.add(gondola);
    for (const [x, y] of [[0, 7], [0, -7], [7, 0], [-7, 0]]) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(x ? 7 : 0.4, y ? 7 : 0.4, 6), body.material);
      fin.position.set(x * 0.6, y * 0.6, -26);
      g.add(fin);
    }
    this.game.scene.add(g);
    return { g, t: 0 };
  }

  _makeBoat(k) {
    const g = new THREE.Group();
    const big = k < 2;
    const hull = new THREE.Mesh(new THREE.BoxGeometry(big ? 12 : 4, big ? 4 : 1.6, big ? 40 : 11), new THREE.MeshStandardMaterial({ color: big ? 0xe0ddd5 : [0xb84a32, 0x2d4a6e, 0xf0f0f0][k % 3], roughness: 0.6 }));
    hull.position.y = big ? 1 : 0.2;
    g.add(hull);
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(big ? 9 : 2.5, big ? 4 : 1.5, big ? 18 : 3.5), new THREE.MeshStandardMaterial({ color: big ? 0xf3c13a : 0xdddddd, roughness: 0.5 }));
    cabin.position.set(0, big ? 5 : 1.6, big ? -2 : -1);
    g.add(cabin);
    const light = new THREE.Mesh(new THREE.SphereGeometry(0.3, 6, 4), createNightGlowMaterial(0xffe8b0, 0.5, 8));
    light.position.set(0, big ? 8 : 2.8, 0);
    g.add(light);
    g.traverse((o) => (o.castShadow = true));
    this.game.scene.add(g);
    const r = ISLAND + 120 + this.rng() * 500;
    return { g, ang: this.rng() * Math.PI * 2, r, speed: (big ? 0.008 : 0.02) * (this.rng() < 0.5 ? 1 : -1), big, wakeT: 0 };
  }

  scatterNear(pos, r) {
    for (const f of this.flocks) {
      if (f.scaredT > 0) continue;
      if (f.home.distanceTo(pos) < r) {
        f.scaredT = 12 + this.rng() * 6;
        for (const b of f.members) {
          b.state = 'fly';
          b.vel.set((this.rng() - 0.5) * 6, 6 + this.rng() * 4, (this.rng() - 0.5) * 6);
          b.vel.x += (b.pos.x - pos.x) * 0.5;
          b.vel.z += (b.pos.z - pos.z) * 0.5;
        }
      }
    }
  }

  update(dt) {
    this.t += dt;
    const t = this.t;
    const game = this.game;
    const player = game.player;
    const night = game.env.night;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const e = new THREE.Euler();

    // birds
    this.scatterNear(player.pos, 9 + Math.min(20, player.speed * 0.5));
    for (const f of this.flocks) {
      if (f.scaredT > 0) {
        f.scaredT -= dt;
        if (f.scaredT <= 0) for (const b of f.members) b.state = 'return';
      }
    }
    for (const b of this.birds) {
      if (b.gull) {
        b.phase += dt * b.speed;
        const cx = b.home.x, cz = b.home.z;
        b.pos.set(cx + Math.cos(b.phase) * b.r, b.h + Math.sin(b.phase * 2.3) * 4, cz + Math.sin(b.phase) * b.r);
        e.set(0, -b.phase, Math.sin(b.phase * 3) * 0.2);
        this.flap[b.i] = Math.sin(t * 2 + b.i) > 0.4 ? t * 9 + b.i : 0.4;
      } else if (b.state === 'ground') {
        b.phase += dt;
        // pecking hop
        const hop = Math.max(0, Math.sin(b.phase * 3 + b.i)) * 0.03;
        b.pos.y = this.flocks[b.flock].home.y + hop;
        e.set(Math.sin(b.phase * 5 + b.i) > 0.7 ? 0.5 : 0, b.i * 1.3 + Math.sin(b.phase * 0.3) * 0.5, 0);
        this.flap[b.i] = 0;
      } else if (b.state === 'fly') {
        b.vel.y += (2 - b.vel.y) * dt * 0.5;
        b.pos.addScaledVector(b.vel, dt);
        e.set(-0.3, Math.atan2(b.vel.x, b.vel.z), 0);
        this.flap[b.i] = t * 22 + b.i;
      } else if (b.state === 'return') {
        const home = this.flocks[b.flock].home;
        const to = new THREE.Vector3(home.x + Math.sin(b.i) * 2.5, home.y, home.z + Math.cos(b.i) * 2.5).sub(b.pos);
        const d = to.length();
        if (d < 0.4) {
          b.state = 'ground';
          b.pos.y = home.y;
        } else {
          b.pos.addScaledVector(to.normalize(), Math.min(d, 9 * dt));
          e.set(0.2, Math.atan2(to.x, to.z), 0);
          this.flap[b.i] = t * 18 + b.i;
        }
      }
      q.setFromEuler(e);
      s.setScalar(b.scale);
      m.compose(b.pos, q, s);
      this.birdMesh.setMatrixAt(b.i, m);
    }
    this.birdMesh.instanceMatrix.needsUpdate = true;
    this.birdMesh.geometry.attributes.aFlap.needsUpdate = true;

    // helicopters
    const crime = game.activities?.activeCrimePos();
    for (const [k, h] of this.helis.entries()) {
      const center = k === 0 && crime ? crime : k === 0 ? game.city.auroraPos : player.pos;
      h.center.lerp(center, 1 - Math.exp(-0.3 * dt));
      h.ang += dt * h.speed;
      const r = k === 0 && crime ? 90 : h.r;
      const hh = k === 0 && crime ? 110 : h.h + (k === 0 ? 260 : 0);
      const x = h.center.x + Math.cos(h.ang) * r, z = h.center.z + Math.sin(h.ang) * r;
      h.g.position.set(x, hh, z);
      h.g.rotation.set(0.12, -h.ang - Math.PI, 0.18);
      h.rotor.rotation.y = t * 40;
      h.cone.material.opacity = night * 0.06;
      h.cone.lookAt(h.center);
    }

    // blimp
    const B = this.blimp;
    B.t += dt;
    const ba = B.t * 0.006;
    B.g.position.set(Math.cos(ba) * 700, 290, Math.sin(ba) * 500);
    B.g.rotation.y = -ba;

    // boats
    for (const bt of this.boats) {
      bt.ang += bt.speed * dt;
      const x = Math.cos(bt.ang) * bt.r, z = Math.sin(bt.ang) * bt.r;
      // keep boats out of the bridge path
      bt.g.position.set(x, -1.2 + Math.sin(t * 1.2 + bt.r) * 0.15, z);
      bt.g.rotation.y = -bt.ang + (bt.speed > 0 ? Math.PI : 0);
      bt.g.rotation.z = Math.sin(t * 0.9 + bt.r) * 0.03;
      bt.wakeT -= dt;
      if (bt.wakeT <= 0 && bt.g.position.distanceTo(player.pos) < 600) {
        bt.wakeT = 0.08;
        const back = new THREE.Vector3(Math.sin(bt.g.rotation.y), 0, Math.cos(bt.g.rotation.y)).multiplyScalar(bt.big ? -20 : -6);
        game.fx.emit(bt.g.position.clone().add(back).setY(-1), new THREE.Vector3((Math.random() - 0.5) * 2, 0.5, (Math.random() - 0.5) * 2), { life: 2.5, size: bt.big ? 3 : 1.5, color: [0.35, 0.4, 0.42], drag: 0.5 });
      }
    }

    // steam vents near the player
    this._ventT -= dt;
    if (this._ventT <= 0) {
      this._ventT = 0.05;
      for (const v of this.vents) {
        if (Math.abs(v.x - player.pos.x) > 160 || Math.abs(v.z - player.pos.z) > 160) continue;
        if (Math.random() < 0.5) continue;
        game.fx.emit(v, new THREE.Vector3((Math.random() - 0.5) * 0.8, 2 + Math.random() * 2, (Math.random() - 0.5) * 0.8), { life: 2.2, size: 2.2, color: [0.16, 0.16, 0.17], drag: 0.6, gravity: -0.3 });
      }
    }
    void clamp;
    void PITCH;
    void glowTexture;
  }
}

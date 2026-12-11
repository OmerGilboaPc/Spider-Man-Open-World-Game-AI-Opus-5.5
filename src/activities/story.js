import * as THREE from 'three/webgpu';
import { DISTRICTS, roadCenter, HALF, PITCH, GRID } from '../world/city.js';
import { mulberry32, clamp, damp, formatTime } from '../core/utils.js';
import { glowTexture } from '../world/materials.js';

/**
 * Story campaign: five missions against the Static, a voice on the radio who has hijacked
 * New Harbor's grid. Missions are chains of steps (talk, goto, fight, hack, deliver, drones, boss)
 * with radio dialogue shown as subtitles. Progress lives in save.story.
 */

export const SPEAKERS = {
  MARA: { name: 'MARA', color: '#38f5e2', pitch: 520 },
  WEAVER: { name: 'SKYWEAVER', color: '#ffffff', pitch: 250 },
  STATIC: { name: 'THE STATIC', color: '#b98cff', pitch: 130, villain: true },
  REYES: { name: 'OFFICER REYES', color: '#7cb8ff', pitch: 200 },
  OVERCLOCK: { name: 'OVERCLOCK', color: '#ff6a8a', pitch: 95, villain: true },
  OKAFOR: { name: 'DR. OKAFOR', color: '#ffd88a', pitch: 330 },
};

const GOLD = 0xffc23a;
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();

const additive = (color, opacity = 0.8) =>
  new THREE.MeshBasicMaterial({ color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });

function letterTexture(letter, color) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.translate(64, 64);
  g.rotate(Math.PI / 4);
  g.fillStyle = 'rgba(10,14,20,0.85)';
  g.fillRect(-36, -36, 72, 72);
  g.strokeStyle = color;
  g.lineWidth = 7;
  g.strokeRect(-36, -36, 72, 72);
  g.rotate(-Math.PI / 4);
  g.fillStyle = color;
  g.font = 'bold 54px sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(letter, 0, 3);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ------------------------------------------------------------------ missions
// Each mission: start(S) returns the start marker position; steps(S) returns the step list.
const MISSIONS = [
  {
    id: 'm1', title: 'Wake-Up Call', district: 3, xp: 400,
    blurb: 'Someone is draining a Midtown power substation.',
    call: [['MARA', 'Weaver, you up? Grid monitors are going haywire in Midtown.'], ['MARA', 'I marked the spot. Swing by when you can.']],
    start: (S) => S.street(3, 11),
    steps: (S, M) => {
      const site = S.street(3, 12, M.startPos, 120);
      return [
        S.talk([
          ['MARA', 'Morning, Weaver. A Midtown substation just dropped forty percent of its load.'],
          ['WEAVER', 'Let me guess. Not the fun kind of power outage.'],
          ['MARA', 'Somebody is siphoning it. Marking the substation now.'],
        ]),
        S.goto(site, 'Reach the Midtown substation', 18),
        S.fight(site, ['melee', 'melee', 'melee', 'gun', 'gun', 'melee'], 'Stop the crew draining the substation', [['MARA', 'They are wearing copper-lined gear. Somebody paid for this.']]),
        S.talk([
          ['STATIC', 'Nice moves, bug. But this city runs on my current now.'],
          ['MARA', 'That came through our encrypted channel! Who is that?'],
          ['WEAVER', 'Someone who wants us to remember his name.'],
          ['STATIC', 'Call me the Static. You will be hearing a lot of me.'],
        ]),
      ];
    },
  },
  {
    id: 'm2', title: 'Ghost in the Wires', district: 1, xp: 500,
    blurb: 'Signal jammers have cut off emergency radio across Old Harbor.',
    call: [['REYES', 'Skyweaver, this is Officer Reyes. Our radios in Old Harbor are dead.'], ['MARA', 'I am seeing jammers on the rooftops. Meet me at the marker.']],
    start: (S) => S.street(1, 21),
    steps: (S, M) => {
      const roofs = [S.roof(1, 22, M.startPos), S.roof(1, 23, M.startPos), S.roof(1, 24, M.startPos)];
      return [
        S.talk([
          ['MARA', 'The Static planted signal jammers on three rooftops. Police and ambulances are flying blind.'],
          ['WEAVER', 'Then let us give them their ears back.'],
          ['MARA', 'Each one is guarded. Clear the roof, then hold the override.'],
        ]),
        S.hack(roofs, 'Disable the signal jammers'),
        S.talk([
          ['REYES', 'Dispatch is back online. Skyweaver, we owe you one.'],
          ['STATIC', 'Cute. You unplugged three of my toys. I have a city full of them.'],
        ]),
      ];
    },
  },
  {
    id: 'm3', title: 'Special Delivery', district: 4, xp: 550,
    blurb: 'St. Arden’s Hospital lost power. A replacement cell is waiting in Riverside.',
    call: [['OKAFOR', 'This is Dr. Okafor at St. Arden’s. Our backup generators just died.'], ['MARA', 'A depot in Riverside has a spare power cell. Marker is up.']],
    start: (S) => S.street(4, 31),
    steps: (S, M) => {
      const depot = M.startPos.clone();
      const hospital = S.street(5, 32, depot, 380);
      return [
        S.talk([
          ['MARA', 'The Static overloaded the hospital grid. Their generators are fried.'],
          ['OKAFOR', 'We have patients on ventilators running on batteries. Please hurry.'],
          ['MARA', 'Grab the power cell. Keep it steady, hard landings will crack it.'],
        ]),
        S.pickup(depot, 'Grab the power cell'),
        S.deliver(hospital, 'Deliver the power cell to St. Arden’s'),
        S.talk([
          ['OKAFOR', 'Generators are humming! Every light just came back on.'],
          ['WEAVER', 'Best delivery tip ever: nobody yelled at me.'],
          ['MARA', 'Don’t get comfortable. The Static wanted a distraction. I think he got one.'],
        ]),
      ];
    },
  },
  {
    id: 'm4', title: 'Swarm Protocol', district: 0, xp: 600,
    blurb: 'Data drones are scraping the city’s traffic network.',
    call: [['MARA', 'Weaver, drones are pinging the traffic grid over Northside. Lots of them.']],
    start: (S) => S.street(0, 41),
    steps: (S, M) => {
      const center = M.startPos.clone();
      return [
        S.talk([
          ['MARA', 'Those drones are copying the city’s traffic network. They’re his.'],
          ['STATIC', 'Swarm protocol engaged. Catch them if you can, bug.'],
        ]),
        S.drones(center, 3, 'Web down the data drones'),
        S.fightAtPlayer(['melee', 'melee', 'gun', 'gun', 'brute'], 'The Static’s crew wants their drones back', [['STATIC', 'Recover the cores! Leave the bug.']]),
        S.talk([
          ['MARA', 'Got a trace off the drone cores. The signal is coming from Aurora Tower.'],
          ['WEAVER', 'Of course it is. Biggest antenna in town.'],
        ]),
      ];
    },
  },
  {
    id: 'm5', title: 'Static Shock', district: 3, xp: 1000,
    blurb: 'Aurora Tower’s crown is charging. End this.',
    call: [['MARA', 'Aurora Tower’s crown is pulsing. Whatever he’s charging, it’s big.'], ['STATIC', 'Come up and see, Skyweaver. I built something just for you.']],
    start: (S) => S.auroraArena(),
    steps: (S, M) => {
      const arena = M.startPos.clone();
      return [
        S.talk([
          ['MARA', 'Tower power is spiking. There’s someone on the podium roof.'],
          ['OVERCLOCK', 'The boss says you like to fly. Let’s see you fly through ten thousand volts.'],
          ['WEAVER', 'Big guy, glowing suit. Mara, please tell me he’s friendly.'],
          ['MARA', 'Watch for the ground slams: jump or dodge out of the ring!'],
        ]),
        S.boss(arena),
        S.talk([
          ['STATIC', 'This... isn’t over. The grid remembers.'],
          ['MARA', 'His signal is gone. Aurora’s crown is going dark. You did it, Weaver.'],
          ['WEAVER', 'We did it. Now, is anyone else hungry?'],
        ]),
      ];
    },
  },
];

export class Story {
  constructor(game) {
    this.game = game;
    this.save = game.activities.save.story ||= { done: [], called: [] };
    this.save.called ||= [];
    this.mission = null;
    this.lines = [];
    this.lineT = 0;
    this.time = 0;
    this.callT = 0;
    this.rng = mulberry32(4242);
    this._buildProps();
    for (const M of MISSIONS) M.startPos = M.start(this);
  }

  get active() {
    return !!this.mission;
  }
  get next() {
    return MISSIONS.find((m) => !this.save.done.includes(m.id)) || null;
  }
  get missions() {
    return MISSIONS;
  }

  // ------------------------------------------------------------- locations
  _blds(d) {
    return this.game.city.buildings.filter((b) => b.district === d && !b.landmark);
  }
  street(d, seed, near = null, minDist = 0) {
    const rng = mulberry32(seed * 977);
    const city = this.game.city;
    const blds = this._blds(d);
    const k = (v) => clamp(Math.round((v + HALF) / PITCH), 1, GRID - 1);
    let best = null;
    for (let t = 0; t < 60; t++) {
      const b = blds[Math.floor(rng() * blds.length)];
      const p = new THREE.Vector3(roadCenter(k(b.cx)), 0, roadCenter(k(b.cz)));
      if (Math.abs(p.x) > HALF - 50 || Math.abs(p.z) > HALF - 50) continue;
      if (near && p.distanceTo(near) < minDist) continue;
      best = p;
      break;
    }
    best ||= new THREE.Vector3(blds[0].cx, 0, blds[0].cz);
    best.y = Math.max(0, city.groundHeight(best.x, best.z, 5));
    return best;
  }
  roof(d, seed, near = null) {
    const rng = mulberry32(seed * 131);
    const blds = this._blds(d).filter((b) => b.top.maxX - b.top.minX > 16 && b.top.maxZ - b.top.minZ > 16 && b.h < 80);
    for (let t = 0; t < 80; t++) {
      const b = blds[Math.floor(rng() * blds.length)];
      const p = new THREE.Vector3(b.cx, b.h, b.cz);
      if (near && (p.distanceTo(near) < 60 || p.distanceTo(near) > 520)) continue;
      if (this._used?.some((u) => u.distanceTo(p) < 90)) continue;
      (this._used ||= []).push(p);
      p.building = b;
      return p;
    }
    const b = blds[0];
    return new THREE.Vector3(b.cx, b.h, b.cz);
  }
  auroraArena() {
    const city = this.game.city;
    const tower = city.buildings.find((b) => b.landmark === 'aurora');
    if (tower) {
      const f = tower.footprint, cx = tower.cx, cz = tower.cz;
      const gaps = [
        { g: cz - 32 - f.minZ, p: [cx, (f.minZ + cz - 32) / 2] },
        { g: f.maxZ - (cz + 32), p: [cx, (f.maxZ + cz + 32) / 2] },
        { g: cx - 32 - f.minX, p: [(f.minX + cx - 32) / 2, cz] },
        { g: f.maxX - (cx + 32), p: [(f.maxX + cx + 32) / 2, cz] },
      ].sort((a, b) => b.g - a.g);
      if (gaps[0].g > 12) {
        const [x, z] = gaps[0].p;
        return new THREE.Vector3(x, city.groundHeight(x, z, 40), z);
      }
    }
    return this.street(3, 51, city.auroraPos, 40);
  }

  // ------------------------------------------------------------- step factories
  talk(lines) {
    return {
      type: 'talk',
      init: (S) => S.say(lines),
      update: (S) => S.lines.length === 0 && S.lineT <= 0,
    };
  }
  goto(pos, text, r = 14) {
    return {
      type: 'goto', text, target: pos,
      init: (S) => S.showBeacon(pos),
      update: (S) => S.game.player.pos.distanceTo(pos) < r || (Math.hypot(S.game.player.pos.x - pos.x, S.game.player.pos.z - pos.z) < r && Math.abs(S.game.player.pos.y - pos.y) < 30),
      cleanup: (S) => S.hideBeacon(),
    };
  }
  fight(pos, types, text, banter) {
    const st = {
      type: 'fight', text, target: pos,
      init: (S) => {
        S.spawnGroup(pos, types, 'story');
        if (banter) setTimeout(() => S.mission && S.say(banter), 3500);
      },
      update: (S) => S.alive('story') === 0,
      cleanup: (S) => S.game.combat.clearGroup('story'),
      sub: (S) => `${S.alive('story')} left`,
    };
    return st;
  }
  fightAtPlayer(types, text, banter) {
    const st = this.fight(new THREE.Vector3(), types, text, banter);
    const init = st.init;
    st.init = (S) => {
      const p = S.game.player.pos;
      const gy = Math.max(0, S.game.city.groundHeight(p.x, p.z, p.y + 1));
      st.target.set(p.x, gy, p.z);
      init(S);
    };
    return st;
  }
  hack(roofs, text) {
    const st = {
      type: 'hack', text, roofs,
      init: (S) => {
        st.items = roofs.map((pos, i) => ({ pos, done: false, guarded: false, hackT: 0, mesh: S.jammers[i] }));
        st.items.forEach((it) => {
          it.mesh.position.copy(it.pos);
          it.mesh.visible = true;
        });
      },
      update: (S, dt) => {
        const p = S.game.player.pos;
        for (const it of st.items) {
          if (it.done) continue;
          it.mesh.userData.light.material.color.setHex(Math.floor(S.time * 3) % 2 ? 0xff2a3a : 0x330006);
          it.mesh.userData.dish.rotation.y += dt * 1.5;
          const d = it.pos.distanceTo(p);
          if (!it.guarded && d < 70) {
            it.guarded = true;
            S.spawnGroup(it.pos, ['melee', 'gun', 'melee'], 'story', 7);
          }
          const clear = S.alive('story') === 0;
          if (d < 5 && clear) {
            if (!it.hackT) S.game.activities.interactHint = 'Override jammer';
          }
          if (it.hackT > 0) {
            if (d > 6) {
              it.hackT = 0;
              S.game.hud.progress(null);
            } else {
              it.hackT += dt;
              S.game.hud.progress('Overriding jammer…', Math.min(1, it.hackT / 2));
              if (Math.random() < dt * 20) S.game.fx.burst(_v.copy(it.pos).setY(it.pos.y + 2.2), 2, { speed: 3, color: [0.4, 1, 0.95], size: 0.25, life: 0.2 });
              if (it.hackT >= 2) {
                it.done = true;
                it.hackT = 0;
                it.mesh.visible = false;
                S.game.hud.progress(null);
                S.game.audio.success();
                S.game.fx.burst(_v.copy(it.pos).setY(it.pos.y + 2), 50, { speed: 10, color: [1, 0.5, 0.3], size: 0.6, life: 0.6 });
                const left = st.items.filter((x) => !x.done).length;
                S.game.hud.toast(left ? `Jammer down · ${left} to go` : 'All jammers down!');
                S.game.onStyle?.('Jammer Override', 8);
              }
            }
          }
        }
        return st.items.every((x) => x.done);
      },
      interact: (S) => {
        if (S.alive('story') > 0) return false;
        const p = S.game.player.pos;
        const it = st.items.find((x) => !x.done && x.pos.distanceTo(p) < 5);
        if (!it || it.hackT > 0) return false;
        it.hackT = 0.001;
        S.game.audio.ui();
        return true;
      },
      cleanup: (S) => {
        S.jammers.forEach((m) => (m.visible = false));
        S.game.combat.clearGroup('story');
        S.game.hud.progress(null);
      },
      targetFn: (S) => {
        const p = S.game.player.pos;
        let best = null, bd = 1e9;
        for (const it of st.items || []) if (!it.done && it.pos.distanceTo(p) < bd) (bd = it.pos.distanceTo(p)), (best = it.pos);
        return best;
      },
      sub: (S) => `${st.items.filter((x) => x.done).length}/${st.items.length} disabled${S.alive('story') ? ` · ${S.alive('story')} guards` : ''}`,
    };
    return st;
  }
  pickup(pos, text) {
    const st = {
      type: 'pickup', text, target: pos,
      init: (S) => {
        S.showBeacon(pos);
        S.cell.visible = true;
        S.cell.position.copy(pos).setY(pos.y + 1);
        st.got = false;
      },
      update: (S) => {
        S.cell.rotation.y += 0.03;
        if (S.game.player.pos.distanceTo(pos) < 5) S.game.activities.interactHint = 'Grab the power cell';
        return st.got;
      },
      interact: (S) => {
        if (S.game.player.pos.distanceTo(pos) > 5) return false;
        st.got = true;
        S.game.audio.collect();
        return true;
      },
      cleanup: (S) => S.hideBeacon(),
    };
    return st;
  }
  deliver(dest, text) {
    const st = {
      type: 'deliver', text, target: dest, retry: -1,
      init: (S) => {
        S.showBeacon(dest);
        const p = S.game.player;
        p.rig.j.chest.add(S.cell);
        S.cell.position.set(0, 0.1, -0.28);
        S.cell.rotation.set(0, 0, 0);
        S.cell.visible = true;
        st.t = 0;
        st.limit = Math.round(p.pos.distanceTo(dest) / 20 + 30);
        st.cond = 100;
      },
      update: (S, dt) => {
        st.t += dt;
        const left = st.limit - st.t;
        S.game.hud.raceStatus(formatTime(Math.max(0, left)), `Cell ${Math.round(st.cond)}%`, false);
        if (left <= 0) return S.failStep('The hospital ran out of time');
        if (st.cond <= 0) return S.failStep('The power cell cracked');
        const p = S.game.player.pos;
        return Math.hypot(p.x - dest.x, p.z - dest.z) < 14 && Math.abs(p.y - dest.y) < 25;
      },
      onLanding: (S, impact) => {
        if (impact > 24) {
          st.cond -= Math.min(35, (impact - 24) * 1.4);
          S.game.hud.toast(`Careful! Cell at ${Math.max(0, Math.round(st.cond))}%`);
        }
      },
      onHurt: () => (st.cond -= 8),
      cleanup: (S) => {
        S.hideBeacon();
        S.cell.removeFromParent();
        S.game.scene.add(S.cell);
        S.cell.visible = false;
        S.game.hud.raceStatus(null);
      },
      sub: (S) => `${Math.round(S.game.player.pos.distanceTo(dest))} m · land softly`,
    };
    return st;
  }
  drones(center, n, text) {
    const st = {
      type: 'drones', text,
      init: (S) => {
        st.list = [];
        for (let i = 0; i < n; i++) {
          const mesh = S.droneMeshes[i];
          const path = S.dronePath(center, 800 + i * 17);
          mesh.position.copy(path[0]);
          mesh.visible = true;
          mesh.rotation.set(0, 0, 0);
          st.list.push({ mesh, path, seg: 0, segT: 0, speed: 18, hits: 0, stun: 0, down: false, gone: false, fallV: 0 });
        }
        st.farT = 0;
      },
      update: (S, dt) => {
        const p = S.game.player.pos;
        let near = 1e9;
        for (const D of st.list) {
          if (D.gone) continue;
          S.updateDrone(D, dt);
          near = Math.min(near, D.mesh.position.distanceTo(p));
        }
        st.farT = near > 420 ? st.farT + dt : 0;
        if (st.farT > 8) return S.failStep('The drones got away');
        if (st.list.every((D) => D.gone)) {
          st.lastPos = st.list[st.list.length - 1].mesh.position.clone();
          return true;
        }
        return false;
      },
      webShot: (S, from, aim) => {
        const camF = S.game.cam.forward(_v2);
        for (const D of st.list) {
          if (D.down || D.stun > 0) continue;
          _v.subVectors(D.mesh.position, from);
          const d = _v.length();
          if (d > 50) continue;
          _v.divideScalar(d || 1);
          if (d < 6 || _v.dot(camF) > 0.8 || _v.dot(aim) > 0.8) {
            D.hits++;
            D.stun = 1.2;
            S.game.audio.hit(true);
            S.game.fx.burst(D.mesh.position, 26, { speed: 9, color: [1, 0.6, 0.25], size: 0.4, life: 0.5 });
            S.game.onStyle?.('Drone Hit', 6);
            if (D.hits >= 3) {
              D.down = true;
              S.game.hud.toast(`Drone down · ${st.list.filter((x) => !x.down).length} left`);
            }
            return D.mesh.position.clone();
          }
        }
        return null;
      },
      targetFn: (S) => {
        const p = S.game.player.pos;
        let best = null, bd = 1e9;
        for (const D of st.list || []) if (!D.down && D.mesh.position.distanceTo(p) < bd) (bd = D.mesh.position.distanceTo(p)), (best = D.mesh.position);
        return best;
      },
      cleanup: (S) => S.droneMeshes.forEach((m) => (m.visible = false)),
      sub: (S) => `${st.list.filter((x) => x.down).length}/${n} down · {webShoot} to web them`,
    };
    return st;
  }
  boss(pos) {
    const st = {
      type: 'boss', text: 'Defeat Overclock', target: pos,
      init: (S) => {
        const lv = S.game.activities.save.level;
        st.boss = S.game.combat.spawn(pos.clone(), 'brute', 'story', { boss: true, scale: 1.55, hp: 1100 + lv * 45, name: 'OVERCLOCK' });
        st.phase = 0;
        st.endT = 0;
        S.game.audio.alert();
      },
      update: (S, dt) => {
        const B = st.boss;
        const f = Math.max(0, B.hp / B.maxHp);
        S.game.hud.bossBar({ name: 'OVERCLOCK', sub: 'The Static’s enforcer', f, shield: B.shield });
        if (B.shield && S.alive('story-adds') === 0) {
          B.shield = false;
          S.game.hud.toast('Shield down! Hit him!');
          S.game.audio.ring();
        }
        if (B.alive && st.phase === 0 && f < 0.66) {
          st.phase = 1;
          B.phase = 1;
          B.shield = true;
          S.spawnGroup(B.pos, ['melee', 'melee', 'gun', 'melee'], 'story-adds', 9);
          S.say([['OVERCLOCK', 'Boys! Keep him busy while I recharge!'], ['MARA', 'He’s drawing power from his crew’s rigs. Take them out!']]);
        } else if (B.alive && st.phase === 1 && f < 0.33 && !B.shield) {
          st.phase = 2;
          B.phase = 2;
          B.shield = true;
          S.spawnGroup(B.pos, ['melee', 'gun', 'gun', 'brute'], 'story-adds', 10);
          S.say([['OVERCLOCK', 'Full overload! Nobody walks away from this!']]);
        }
        if (!B.alive) {
          if (st.endT === 0) {
            S.game.setSlowmo(0.2, 1.6);
            S.game.cam.shake(1);
            S.game.audio.bossSlam();
            S.game.combat.clearGroup('story-adds');
            for (const e of S.game.combat.enemies) if (e.group === 'story-adds' && e.alive) S.game.combat.damageEnemy(e, 999, _v.set(0, 0, 1), 'launch');
          }
          st.endT += dt;
          if (st.endT > 2) return true;
        }
        return false;
      },
      cleanup: (S) => {
        S.game.hud.bossBar(null);
        S.game.combat.clearGroup('story');
        S.game.combat.clearGroup('story-adds');
      },
      sub: (S) => (st.boss?.shield ? `Shielded · ${S.alive('story-adds')} crew powering it` : 'Dodge the ground slam rings'),
    };
    return st;
  }

  // ------------------------------------------------------------- helpers
  alive(group) {
    return this.game.combat.enemies.filter((e) => e.group === group && e.alive).length;
  }
  spawnGroup(center, types, group, radius = 8) {
    const city = this.game.city;
    types.forEach((type, i) => {
      const ang = (i / types.length) * Math.PI * 2 + this.rng() * 0.6;
      const r = radius * (0.6 + this.rng() * 0.5);
      const p = new THREE.Vector3(center.x + Math.cos(ang) * r, center.y + 2, center.z + Math.sin(ang) * r);
      // keep spawns on the same surface as the centre
      const gy = city.groundHeight(p.x, p.z, center.y + 2);
      if (Math.abs(gy - center.y) > 2.5) p.set(center.x + Math.cos(ang) * 2, center.y + 1, center.z + Math.sin(ang) * 2);
      this.game.combat.spawn(p, type, group);
    });
  }
  say(lines) {
    for (const [who, text] of lines) this.lines.push({ who, text });
  }
  showBeacon(pos) {
    this.beacon.position.copy(pos);
    this.beacon.visible = true;
  }
  hideBeacon() {
    this.beacon.visible = false;
  }
  failStep(why) {
    this._retry = { why, t: 0 };
    return false;
  }
  dronePath(center, seed) {
    const rng = mulberry32(seed);
    const pts = [];
    let kx = clamp(Math.round((center.x + HALF) / PITCH), 1, GRID - 1), kz = clamp(Math.round((center.z + HALF) / PITCH), 1, GRID - 1);
    let dir = Math.floor(rng() * 4);
    const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
    for (let i = 0; i < 50; i++) {
      pts.push(new THREE.Vector3(roadCenter(kx), 26 + rng() * 26, roadCenter(kz)));
      const opts = [dir, dir, (dir + 1) % 4, (dir + 3) % 4].filter((o) => {
        const nx = kx + DIRS[o][0], nz = kz + DIRS[o][1];
        return nx >= 1 && nx <= GRID - 1 && nz >= 1 && nz <= GRID - 1;
      });
      dir = opts.length ? opts[Math.floor(rng() * opts.length)] : (dir + 2) % 4;
      kx = clamp(kx + DIRS[dir][0], 1, GRID - 1);
      kz = clamp(kz + DIRS[dir][1], 1, GRID - 1);
    }
    return pts;
  }
  updateDrone(D, dt) {
    const game = this.game;
    const m = D.mesh;
    m.userData.rotors.forEach((r) => (r.rotation.y += dt * 60));
    m.userData.eye.material.color.setHex(Math.floor(this.time * 6) % 2 ? 0xb070ff : 0x200030);
    if (D.down) {
      D.fallV += 20 * dt;
      m.position.y -= D.fallV * dt;
      m.rotation.z += dt * 6;
      if (Math.random() < 0.5) game.fx.emit(m.position, _v.set(Math.random() - 0.5, 1.5, Math.random() - 0.5), { color: [0.25, 0.25, 0.27], size: 1.2, life: 0.8 });
      const gy = Math.max(0, game.city.groundHeight(m.position.x, m.position.z, m.position.y + 1));
      if (m.position.y <= gy + 0.5) {
        game.fx.burst(m.position, 50, { speed: 12, color: [0.8, 0.5, 1], size: 0.7, life: 0.7 });
        game.audio.hit(true);
        D.gone = true;
        m.visible = false;
      }
      return;
    }
    const dist = m.position.distanceTo(game.player.pos);
    const want = D.stun > 0 ? 4 : dist > 150 ? 12 : dist > 90 ? 18 : dist < 35 ? 30 : 24;
    D.speed = damp(D.speed, want, 2, dt);
    D.stun -= dt;
    let move = D.speed * dt;
    while (move > 0 && D.seg < D.path.length - 1) {
      const a = D.path[D.seg], b = D.path[D.seg + 1];
      const len = a.distanceTo(b);
      const left = len * (1 - D.segT);
      if (move < left) {
        D.segT += move / len;
        move = 0;
      } else {
        move -= left;
        D.seg++;
        D.segT = 0;
      }
    }
    if (D.seg >= D.path.length - 1) {
      D.path.reverse();
      D.seg = 0;
      D.segT = 0;
    }
    const prev = _v.copy(m.position);
    m.position.lerpVectors(D.path[D.seg], D.path[D.seg + 1], D.segT);
    m.position.y += Math.sin(this.time * 2.1 + D.path.length) * 1.1;
    const vel = _v2.subVectors(m.position, prev);
    if (vel.lengthSq() > 1e-6) m.rotation.y = Math.atan2(vel.x, vel.z);
    m.rotation.z = damp(m.rotation.z, D.stun > 0 ? Math.sin(this.time * 20) * 0.4 : 0, 6, dt);
  }

  // ------------------------------------------------------------- props
  _buildProps() {
    const scene = this.game.scene;
    const tex = glowTexture();
    // objective beacon
    const beamGeo = new THREE.CylinderGeometry(1.2, 1.2, 140, 12, 1, true);
    beamGeo.translate(0, 70, 0);
    this.beacon = new THREE.Group();
    this.beacon.add(new THREE.Mesh(beamGeo, additive(GOLD, 0.16)));
    const ring = new THREE.Mesh(new THREE.RingGeometry(6, 6.8, 48), additive(GOLD, 0.7));
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.2;
    this.beacon.add(ring);
    this.beacon.visible = false;
    scene.add(this.beacon);
    // mission start marker
    this.marker = new THREE.Group();
    const mb = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.8, 90, 10, 1, true).translate(0, 45, 0), additive(GOLD, 0.22));
    const mr = new THREE.Mesh(new THREE.RingGeometry(5, 5.8, 48), additive(GOLD, 0.8));
    mr.rotation.x = -Math.PI / 2;
    mr.position.y = 0.2;
    const ms = new THREE.Sprite(new THREE.SpriteMaterial({ map: letterTexture('M', '#ffc23a'), transparent: true, depthWrite: false, fog: false }));
    ms.scale.setScalar(4.5);
    ms.position.y = 4;
    const mg = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, color: GOLD, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    mg.scale.setScalar(9);
    mg.position.y = 4;
    this.marker.add(mb, mr, mg, ms);
    this.marker.userData = { ring: mr, sprite: ms, glow: mg };
    this.marker.visible = false;
    scene.add(this.marker);
    // signal jammers
    const metal = new THREE.MeshStandardMaterial({ color: 0x2a2e35, roughness: 0.4, metalness: 0.8 });
    const panel = new THREE.MeshStandardMaterial({ color: 0x15171c, roughness: 0.3, metalness: 0.5, emissive: 0x6a2aff, emissiveIntensity: 0.6 });
    this.jammers = [];
    for (let i = 0; i < 3; i++) {
      const g = new THREE.Group();
      const base = new THREE.Mesh(new THREE.BoxGeometry(1.6, 1.1, 1.2), metal);
      base.position.y = 0.55;
      const face = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.6, 0.05), panel);
      face.position.set(0, 0.6, 0.62);
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.08, 3.2, 6), metal);
      mast.position.y = 2.6;
      const dish = new THREE.Mesh(new THREE.SphereGeometry(0.6, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2.6), metal);
      dish.rotation.x = Math.PI;
      dish.position.y = 2.2;
      const dishG = new THREE.Group();
      dishG.add(dish);
      const light = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, color: 0xff2a3a, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
      light.scale.setScalar(2.2);
      light.position.y = 4.3;
      g.add(base, face, mast, dishG, light);
      g.userData = { light, dish: dishG };
      g.traverse((o) => (o.castShadow = !!o.isMesh));
      g.visible = false;
      scene.add(g);
      this.jammers.push(g);
    }
    // power cell
    const cell = new THREE.Group();
    const shell = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.6, 14), new THREE.MeshStandardMaterial({ color: 0xdfe3e8, roughness: 0.3, metalness: 0.6 }));
    const core = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.62, 14), new THREE.MeshStandardMaterial({ color: 0x0a1a1a, emissive: 0x38f5e2, emissiveIntensity: 2 }));
    core.scale.set(1, 1, 0.5);
    core.position.z = 0.1;
    cell.add(shell, core);
    cell.visible = false;
    scene.add(cell);
    this.cell = cell;
    // story drones
    const dark = new THREE.MeshStandardMaterial({ color: 0x14151a, roughness: 0.35, metalness: 0.7 });
    const shellM = new THREE.MeshStandardMaterial({ color: 0x3a3048, roughness: 0.3, metalness: 0.5 });
    this.droneMeshes = [];
    for (let i = 0; i < 3; i++) {
      const d = new THREE.Group();
      const body = new THREE.Mesh(new THREE.OctahedronGeometry(0.7, 0), shellM);
      body.scale.set(1, 0.45, 1.3);
      d.add(body);
      const rotors = [];
      for (const [x, z] of [[-0.9, -0.9], [0.9, -0.9], [-0.9, 0.9], [0.9, 0.9]]) {
        const arm = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.06, 0.9), dark);
        arm.position.set(x * 0.5, 0, z * 0.5);
        arm.rotation.y = Math.atan2(x, z);
        const r = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.02, 0.08), dark);
        r.position.set(x, 0.12, z);
        d.add(arm, r);
        rotors.push(r);
      }
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), new THREE.MeshBasicMaterial({ color: 0xb070ff }));
      eye.position.set(0, -0.15, 0.75);
      const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, color: 0x9a5cff, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false }));
      glow.scale.setScalar(2.5);
      d.add(eye, glow);
      d.userData = { rotors, eye };
      d.scale.setScalar(1.3);
      d.visible = false;
      scene.add(d);
      this.droneMeshes.push(d);
    }
  }

  // ------------------------------------------------------------- lifecycle
  _start(M) {
    const game = this.game;
    this.mission = { def: M, steps: M.steps(this, M), i: -1 };
    this.marker.visible = false;
    game.audio.alert();
    game.hud.missionCard(M.title, `Mission ${MISSIONS.indexOf(M) + 1} · ${DISTRICTS[M.district].name}`, M.blurb);
    this._advance();
  }
  _advance() {
    const m = this.mission;
    const cur = m.steps[m.i];
    cur?.cleanup?.(this);
    m.i++;
    if (m.i >= m.steps.length) return this._complete();
    const st = m.steps[m.i];
    st.init?.(this);
    if (st.type !== 'talk' && m.i > 0) this.game.audio.ring();
  }
  _restartStep(why) {
    const m = this.mission;
    if (!m) return;
    const st = m.steps[m.i];
    st.cleanup?.(this);
    if (st.retry) m.i += st.retry;
    m.steps[m.i].init?.(this);
    this.game.hud.banner('CHECKPOINT', `${why} · try again`, 'fail');
  }
  _complete() {
    const game = this.game;
    const M = this.mission.def;
    this.mission = null;
    if (!this.save.done.includes(M.id)) this.save.done.push(M.id);
    game.activities.save.storyPts = (game.activities.save.storyPts || 0) + 1;
    game.hud.banner('MISSION COMPLETE', `${M.title} · +1 Skill Point`, 'success');
    game.audio.success();
    game.peds.react(game.player.pos, 50, 'cheer');
    game.activities.addXP(M.xp, M.title);
    game.feed?.event('story');
    game.activities.persist();
    game.applyStats();
    this.callT = 0;
    if (!this.next) {
      setTimeout(() => {
        game.hud.banner('NEW HARBOR IS SAFE', 'For now. Storm Breaker suit unlocked · free roam continues', 'success');
        game.progression.checkUnlocks();
      }, 4200);
    }
  }
  /** Abandon the current mission (from the pause menu). */
  abandon() {
    if (!this.mission) return;
    const st = this.mission.steps[this.mission.i];
    st?.cleanup?.(this);
    this.mission = null;
    this.lines.length = 0;
    this.lineT = 0;
    this.game.hud.subtitle(null);
    this.game.hud.bossBar(null);
    this.game.hud.banner('MISSION ABANDONED', 'Restart it from the marker', 'info');
  }

  // ------------------------------------------------------------- hooks
  tryInteract() {
    const p = this.game.player.pos;
    if (this.mission) {
      const st = this.mission.steps[this.mission.i];
      return !!st?.interact?.(this);
    }
    const M = this.next;
    if (!M || !this._available()) return false;
    if (M.startPos.distanceTo(p) < 9) {
      this._start(M);
      return true;
    }
    return false;
  }
  onWebShot(from, aim) {
    const st = this.mission?.steps[this.mission.i];
    return st?.webShot?.(this, from, aim) || null;
  }
  onLanding(impact) {
    const st = this.mission?.steps[this.mission.i];
    st?.onLanding?.(this, impact);
  }
  onHeroHurt() {
    const st = this.mission?.steps[this.mission.i];
    st?.onHurt?.(this);
  }
  onHeroDown() {
    if (!this.mission) return;
    setTimeout(() => this.mission && this._restartStep('You were taken down'), 1300);
  }
  _available() {
    const g = this.game;
    return g.activities.save.tutorial >= 6 && !g.minigames.active && !g.activities.race && !(g.activities.crime && !g.activities.crime.done);
  }

  objective() {
    const p = this.game.player.pos;
    if (this.mission) {
      const st = this.mission.steps[this.mission.i];
      if (!st || st.type === 'talk') return { text: this.mission.def.title, sub: 'Mission · listen in', story: true };
      const target = st.targetFn ? st.targetFn(this) : st.target;
      const sub = st.sub ? this.game.hud.fmt(st.sub(this)) : target ? `${Math.round(target.distanceTo(p))} m` : '';
      return { text: st.text, sub: `${this.mission.def.title} · ${sub}`, target: target || undefined, story: true };
    }
    return null;
  }
  /** Objective shown during free roam when a mission is waiting. */
  idleObjective() {
    const M = this.next;
    if (!M || this.game.activities.save.tutorial < 6) return null;
    return { text: `Story: ${M.title}`, sub: `${Math.round(M.startPos.distanceTo(this.game.player.pos))} m · ${M.blurb}`, target: M.startPos, story: true };
  }
  mapIcons(icons) {
    const M = this.next;
    if (M && this.game.activities.save.tutorial >= 6 && !this.mission) icons.push({ x: M.startPos.x, z: M.startPos.z, type: 'mission', label: `Story: ${M.title}` });
    const st = this.mission?.steps[this.mission.i];
    const t = st && (st.targetFn ? st.targetFn(this) : st.target);
    if (t) icons.push({ x: t.x, z: t.z, type: 'mission', label: st.text });
  }
  journal() {
    return MISSIONS.map((M, i) => {
      const done = this.save.done.includes(M.id);
      const isNext = this.next === M;
      return {
        label: `${i + 1}. ${isNext || done ? M.title : '???'}`,
        right: done ? '✓' : isNext ? (this.mission ? 'ACTIVE' : 'NEXT') : '🔒',
        desc: done || isNext ? M.blurb : 'Complete the previous mission to unlock.',
        waypoint: isNext ? M.startPos : null,
        cls: done ? 'done' : isNext ? 'active' : 'locked',
      };
    });
  }

  // ------------------------------------------------------------- update
  update(dt) {
    const game = this.game;
    this.time += dt;
    this._updateLines(dt);
    const p = game.player.pos;
    // start marker for the next mission
    const M = this.next;
    const avail = M && !this.mission && this._available();
    this.marker.visible = !!avail && M.startPos.distanceToSquared(p) < 900 * 900;
    if (this.marker.visible) {
      this.marker.position.copy(M.startPos);
      const u = this.marker.userData;
      u.ring.rotation.z += dt;
      u.sprite.position.y = 4 + Math.sin(this.time * 2) * 0.3;
      u.glow.position.y = u.sprite.position.y;
      if (M.startPos.distanceTo(p) < 9) game.activities.interactHint = `Start mission: ${M.title}`;
    }
    // radio call introducing an available mission
    if (avail && !this.save.called.includes(M.id) && this.lines.length === 0) {
      this.callT += dt;
      if (this.callT > 6) {
        this.save.called.push(M.id);
        this.say(M.call);
        game.activities.persist();
      }
    }
    if (this.beacon.visible) this.beacon.children[1].rotation.z += dt;
    const m = this.mission;
    if (!m) return;
    if (this._retry) {
      const r = this._retry;
      this._retry = null;
      this._restartStep(r.why);
      return;
    }
    const st = m.steps[m.i];
    if (st && st.update(this, dt)) this._advance();
  }

  _updateLines(dt) {
    const hud = this.game.hud;
    if (this.lineT > 0) {
      this.lineT -= dt;
      if (this.lineT <= 0) hud.subtitle(null);
      return;
    }
    if (!this.lines.length) {
      if (this._shown) {
        this._shown = false;
        hud.subtitle(null);
      }
      return;
    }
    if (this._gap === undefined) this._gap = 0;
    this._gap -= dt;
    if (this._gap > 0) return;
    const L = this.lines.shift();
    const sp = SPEAKERS[L.who] || SPEAKERS.MARA;
    const words = L.text.split(/\s+/).length;
    this.lineT = 1.3 + words * 0.3;
    this._gap = 0.25;
    hud.subtitle(sp.name, L.text, sp.color);
    this._shown = true;
    if (L.who !== 'WEAVER') this.game.audio.radio(sp.villain);
    this.game.audio.voice(sp.pitch, Math.min(14, Math.round(words * 1.1)), sp.villain);
  }
}

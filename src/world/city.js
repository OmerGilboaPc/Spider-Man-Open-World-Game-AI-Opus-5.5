import * as THREE from 'three/webgpu';
import { mulberry32, valueNoise, pick, clamp } from '../core/utils.js';
import { createBuildingMaterial } from './buildingMaterial.js';
import { buildCityDetails } from './cityDetails.js';
import { buildRoofscape } from './roofscape.js';
import {
  createNightGlowMaterial,
  createFoliageMaterial,
  createRoadMaterial,
  createSidewalkMaterial,
  sidewalkTexture,
  glowTexture,
} from './materials.js';

export const GRID = 20;
export const BLOCK = 88;
export const STREET = 24;
export const PITCH = BLOCK + STREET; // 112
export const HALF = (GRID * PITCH) / 2; // 1120
export const ISLAND = HALF + 44; // island edge
export const SIDEWALK_H = 0.25;

export const DISTRICTS = [
  { id: 'northside', name: 'Northside', color: '#d88a5b' },
  { id: 'harbor', name: 'Old Harbor', color: '#5fa8c9' },
  { id: 'greenway', name: 'Greenway Park', color: '#7cc46a' },
  { id: 'midtown', name: 'Midtown', color: '#e3c25a' },
  { id: 'riverside', name: 'Riverside', color: '#b688d8' },
  { id: 'financial', name: 'Financial District', color: '#5fd0c0' },
];
export const PARK = { i0: 8, i1: 11, j0: 5, j1: 9 };

export function districtOf(i, j) {
  if (i >= 6 && i <= 13 && j >= 4 && j <= 10) return 2;
  if (j >= 15) return 5;
  if (i <= 3 && j <= 14) return 1;
  if (j <= 3) return 0;
  if (i >= 15) return 4;
  return 3;
}
export function blockIndexAt(x, z) {
  const i = Math.floor((x + HALF) / PITCH);
  const j = Math.floor((z + HALF) / PITCH);
  return [clamp(i, 0, GRID - 1), clamp(j, 0, GRID - 1)];
}
export function districtAt(x, z) {
  const [i, j] = blockIndexAt(x, z);
  return districtOf(i, j);
}
export function blockRect(i, j) {
  const x0 = -HALF + STREET / 2 + i * PITCH;
  const z0 = -HALF + STREET / 2 + j * PITCH;
  return { x0, z0, x1: x0 + BLOCK, z1: z0 + BLOCK };
}
export const roadCenter = (k) => -HALF + k * PITCH; // k = 0..GRID
export const isPark = (i, j) => i >= PARK.i0 && i <= PARK.i1 && j >= PARK.j0 && j <= PARK.j1;

const PALETTES = {
  glass: ['#56687a', '#3a4a59', '#7a8a95', '#2c3843', '#4d6470', '#6c7d78', '#5d6f86'],
  limestone: ['#cdbb98', '#b9a17c', '#dbcfb4', '#a9987d', '#c4b395', '#e2d8c2'],
  brick: ['#8e3f2e', '#7a3326', '#a1503a', '#6b3328', '#9c5f45', '#82483a', '#b0654a'],
  brown: ['#6a4938', '#5b3f33', '#74533f', '#80563e'],
  concrete: ['#9a9a95', '#85878a', '#b1afa7', '#76797c', '#a49a8c'],
  industrial: ['#7c6959', '#5c6165', '#897967', '#6a5a4c', '#5e6e6a'],
  modern: ['#dfe2e2', '#c8ccce', '#a9b1b6', '#ece6da', '#9aa3a8'],
};

/** Axis-aligned box used for both rendering and collision. */
// photographed facade layers per architectural kind (see public/tex/facades/meta.json)
const FACADE_FOR = {
  glass: [8, 10, 5, 9, 5],
  limestone: [1, 3, 3],
  modern: [6, 7, 9, 3],
  brick: [0, 2, 0],
  brown: [4, 11, 2],
  concrete: [7, 1, 6],
};
const PODIUM = ['#8a847b', '#9d968b', '#7b766f', '#a89f92', '#6e6c69', '#b3a894'];
// reflective curtain-wall tints for glass towers: blue, teal, green, silver, bronze, cobalt
const GLASS_TINT = ['#3f74a0', '#2f6f78', '#4b7c68', '#8e9ca8', '#7d6646', '#2f4f86', '#5f8da6', '#9aa6ae', '#46647e', '#6f8f88'];

class Box {
  constructor(minX, minY, minZ, maxX, maxY, maxZ, kind = 'bld') {
    this.minX = minX; this.minY = minY; this.minZ = minZ;
    this.maxX = maxX; this.maxY = maxY; this.maxZ = maxZ;
    this.kind = kind;
    this.stamp = 0;
  }
}

const CELL = 64;

export class City {
  constructor(scene, seed = 1337) {
    this.scene = scene;
    this.rng = mulberry32(seed);
    this.boxes = [];
    this.grid = new Map();
    this.stampId = 1;
    this.perches = []; // {pos: Vector3, normal}
    this.perchGrid = new Map();
    this.anchors = []; // extra swing anchors (trees, cables, cranes)
    this.anchorGrid = new Map();
    this.buildings = []; // {district, top: Box, h, cx, cz}
    this.lamps = []; // {x,z,dirX,dirZ}
    this.towerSpots = [];
    this.landmarks = [];
    this.group = new THREE.Group();
    scene.add(this.group);
    this.chunkSize = 448;

    this._renderBoxes = new Map(); // chunkKey -> [{box, color, style}]
    this._props = {
      ac: [], tank: [], tankLeg: [], antenna: [], warn: [], crown: [], vstrip: [], cap: [], wedge: [], fin: [],
      planter: [], deck: [], umbrella: [], lounger: [], pergola: [], sedum: [], cooler: [], string: [], roofTree: [],
      vent: [], duct: [], pipe: [], skylight: [], solar: [], feSlab: [], feRail: [], feStair: [], awning: [], board: [],
    };

    this.buildingMat = createBuildingMaterial();
    this._generate();
    this._buildMeshes();
  }

  // --------------------------------------------------------------- spatial
  _cellKey(cx, cz) {
    return cx * 100003 + cz;
  }
  _insert(grid, item, minX, minZ, maxX, maxZ) {
    const c0x = Math.floor(minX / CELL), c1x = Math.floor(maxX / CELL);
    const c0z = Math.floor(minZ / CELL), c1z = Math.floor(maxZ / CELL);
    for (let cx = c0x; cx <= c1x; cx++)
      for (let cz = c0z; cz <= c1z; cz++) {
        const k = this._cellKey(cx, cz);
        let arr = grid.get(k);
        if (!arr) grid.set(k, (arr = []));
        arr.push(item);
      }
  }
  addBox(box, render = null) {
    this.boxes.push(box);
    this._insert(this.grid, box, box.minX, box.minZ, box.maxX, box.maxZ);
    if (render) {
      const ck = this._chunkKey((box.minX + box.maxX) / 2, (box.minZ + box.maxZ) / 2);
      let arr = this._renderBoxes.get(ck);
      if (!arr) this._renderBoxes.set(ck, (arr = []));
      arr.push({ box, ...render });
    }
    return box;
  }
  _chunkKey(x, z) {
    return `${Math.floor(x / this.chunkSize)},${Math.floor(z / this.chunkSize)}`;
  }

  /** Calls fn(box) for each box whose footprint is within r of (x,z). */
  forBoxesNear(x, z, r, fn) {
    const stamp = ++this.stampId;
    const c0x = Math.floor((x - r) / CELL), c1x = Math.floor((x + r) / CELL);
    const c0z = Math.floor((z - r) / CELL), c1z = Math.floor((z + r) / CELL);
    for (let cx = c0x; cx <= c1x; cx++)
      for (let cz = c0z; cz <= c1z; cz++) {
        const arr = this.grid.get(this._cellKey(cx, cz));
        if (!arr) continue;
        for (const b of arr) {
          if (b.stamp === stamp) continue;
          b.stamp = stamp;
          if (b.maxX < x - r || b.minX > x + r || b.maxZ < z - r || b.minZ > z + r) continue;
          if (fn(b) === false) return;
        }
      }
  }
  _forGridItemsNear(grid, x, z, r, fn) {
    const c0x = Math.floor((x - r) / CELL), c1x = Math.floor((x + r) / CELL);
    const c0z = Math.floor((z - r) / CELL), c1z = Math.floor((z + r) / CELL);
    for (let cx = c0x; cx <= c1x; cx++)
      for (let cz = c0z; cz <= c1z; cz++) {
        const arr = grid.get(this._cellKey(cx, cz));
        if (arr) for (const it of arr) fn(it);
      }
  }
  forPerchesNear(x, z, r, fn) {
    this._forGridItemsNear(this.perchGrid, x, z, r, fn);
  }
  forAnchorsNear(x, z, r, fn) {
    this._forGridItemsNear(this.anchorGrid, x, z, r, fn);
  }
  addPerch(x, y, z, kind = 'corner') {
    const p = { pos: new THREE.Vector3(x, y, z), kind };
    this.perches.push(p);
    this._insert(this.perchGrid, p, x, z, x, z);
  }
  addAnchor(x, y, z) {
    const a = new THREE.Vector3(x, y, z);
    this.anchors.push(a);
    this._insert(this.anchorGrid, a, x, z, x, z);
  }

  /** Ray vs boxes. Returns {t, box, normal} or null. */
  raycast(origin, dir, maxDist, ignoreSmall = false) {
    let best = null;
    const stamp = ++this.stampId;
    const steps = Math.ceil(maxDist / (CELL * 0.5)) + 1;
    const inv = [1 / (dir.x || 1e-9), 1 / (dir.y || 1e-9), 1 / (dir.z || 1e-9)];
    for (let s = 0; s <= steps; s++) {
      const d = Math.min(maxDist, s * CELL * 0.5);
      const px = origin.x + dir.x * d, pz = origin.z + dir.z * d;
      const cx0 = Math.floor((px - 2) / CELL), cx1 = Math.floor((px + 2) / CELL);
      const cz0 = Math.floor((pz - 2) / CELL), cz1 = Math.floor((pz + 2) / CELL);
      for (let cx = cx0 - 1; cx <= cx1 + 1; cx++)
        for (let cz = cz0 - 1; cz <= cz1 + 1; cz++) {
          const arr = this.grid.get(this._cellKey(cx, cz));
          if (!arr) continue;
          for (const b of arr) {
            if (b.stamp === stamp) continue;
            b.stamp = stamp;
            if (ignoreSmall && b.kind !== 'bld') continue;
            const hit = rayBox(origin, inv, b, maxDist);
            if (hit && (!best || hit.t < best.t)) best = { ...hit, box: b };
          }
        }
      if (best && best.t < d - CELL) break;
    }
    return best;
  }

  /** Highest walkable surface at (x,z) at or below y. */
  groundHeight(x, z, y = 1e9) {
    let h = this.isOnIsland(x, z) ? 0 : -1000;
    this.forBoxesNear(x, z, 0.01, (b) => {
      if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ && b.maxY <= y + 0.6 && b.maxY > h) h = b.maxY;
    });
    return h;
  }
  isOnIsland(x, z) {
    if (Math.abs(x) < ISLAND && Math.abs(z) < ISLAND) return true;
    // piers & mainland shores also count as ground (handled with boxes)
    return false;
  }

  // ------------------------------------------------------------ generation
  _generate() {
    const rng = this.rng;
    // sidewalk slabs per block
    this.sidewalks = [];
    for (let i = 0; i < GRID; i++)
      for (let j = 0; j < GRID; j++) {
        if (isPark(i, j)) continue;
        const r = blockRect(i, j);
        const b = new Box(r.x0, 0, r.z0, r.x1, SIDEWALK_H, r.z1, 'walk');
        this.addBox(b);
        this.sidewalks.push(b);
      }
    // park slab (covers internal roads)
    const p0 = blockRect(PARK.i0, PARK.j0), p1 = blockRect(PARK.i1, PARK.j1);
    this.parkRect = { x0: p0.x0, z0: p0.z0, x1: p1.x1, z1: p1.z1 };
    this.addBox(new Box(p0.x0, 0, p0.z0, p1.x1, SIDEWALK_H, p1.z1, 'walk'));

    // promenade around island edge
    const e = HALF + STREET / 2;
    const proms = [
      [-ISLAND, -ISLAND, ISLAND, -e],
      [-ISLAND, e, ISLAND, ISLAND],
      [-ISLAND, -e, -e, e],
      [e, -e, ISLAND, e],
    ];
    for (const [x0, z0, x1, z1] of proms) {
      const b = new Box(x0, 0, z0, x1, SIDEWALK_H, z1, 'walk');
      this.addBox(b);
      this.sidewalks.push(b);
    }

    // landmark: Aurora Tower block
    this.auroraBlock = [10, 12];
    const ab = blockRect(10, 12);
    this._auroraXZ = { x: (ab.x0 + ab.x1) / 2, z: (ab.z0 + ab.z1) / 2 };
    for (let i = 0; i < GRID; i++)
      for (let j = 0; j < GRID; j++) {
        if (isPark(i, j)) continue;
        const d = districtOf(i, j);
        const r = blockRect(i, j);
        const inner = { x0: r.x0 + 5, z0: r.z0 + 5, x1: r.x1 - 5, z1: r.z1 - 5 };
        if (i === this.auroraBlock[0] && j === this.auroraBlock[1]) {
          this._auroraTower(inner);
          continue;
        }
        if (i === 6 && j === 2) {
          this._clockTower(inner);
          continue;
        }
        if (i === 9 && j === 17) {
          this._exchangeHall(inner);
          continue;
        }
        this._genBlock(i, j, d, inner, rng);
      }

    this._genStreetLamps();
    this._genPark();
    this._genDocks();
    this._genBridge();
    this._genFerrisWheel();
    this._genMainland();
    this._genAvenueTrees();
    this._chooseTowers();
  }

  _style(kind, rng, tall = false) {
    const st = this._styleBase(kind, rng);
    // most buildings use a photographed facade (layer index encoded as type 10 + layer)
    const L = FACADE_FOR[kind];
    const sd = st.style[3];
    const r1 = (sd * 7919.13) % 1, r2 = (sd * 104729.7) % 1, r3 = (sd * 1299.71) % 1;
    // skyscrapers: most glass towers (and some modern ones) get a tinted reflective curtain wall
    if ((kind === 'glass' && r1 < (tall ? 0.8 : 0.4)) || (kind === 'modern' && tall && r1 < 0.3)) {
      st.style = [3.9 + r3 * 0.4, 1.4 + r2 * 1.5, 1, sd];
      st.color = GLASS_TINT[Math.floor(r2 * 7.31 * GLASS_TINT.length) % GLASS_TINT.length];
      return st;
    }
    if (L && r1 < 0.88) {
      st.style = [3.55 + r3 * 0.35, st.style[1], 10 + L[Math.floor(r2 * L.length)], sd];
      // the kind's palette colour tints the scan (and the storefront walls below it)
      st.color = r3 < 0.3 ? PODIUM[Math.floor(r3 * 3.33 * PODIUM.length)] : st.color;
    }
    return st;
  }

  _styleBase(kind, rng) {
    switch (kind) {
      case 'glass':
        return { color: pick(rng, PALETTES.glass), style: [3.9 + rng() * 0.4, 1.4 + rng() * 1.6, 1, rng()] };
      case 'limestone':
        return { color: pick(rng, PALETTES.limestone), style: [3.6 + rng() * 0.4, 2.2 + rng() * 0.9, 0, rng()] };
      case 'modern':
        return { color: pick(rng, PALETTES.modern), style: [3.5 + rng() * 0.5, 2.5 + rng() * 2, 2, rng()] };
      case 'brick':
        return { color: pick(rng, PALETTES.brick), style: [3.1 + rng() * 0.4, 2.3 + rng() * 1.0, 3, rng()] };
      case 'brown':
        return { color: pick(rng, PALETTES.brown), style: [3.3 + rng() * 0.3, 2.2 + rng() * 0.6, 0, rng()] };
      case 'concrete':
        return { color: pick(rng, PALETTES.concrete), style: [3.4 + rng() * 0.4, 2.0 + rng() * 1.2, rng() < 0.5 ? 0 : 2, rng()] };
      case 'industrial':
        return { color: pick(rng, PALETTES.industrial), style: [6 + rng() * 1.5, 4 + rng() * 2, 5, rng()] };
      case 'plain':
        return { color: pick(rng, PALETTES.concrete), style: [4, 3, 4, rng()] };
      default:
        return { color: '#888888', style: [3.5, 2.5, 0, rng()] };
    }
  }

  _heightFor(d, i, j, rng) {
    const n = valueNoise(i * 0.35 + 11, j * 0.35 + 5);
    switch (d) {
      case 5: // financial
        return rng() < 0.2 ? 230 + rng() * 150 : 80 + n * 120 + rng() * 60;
      case 3: // midtown
        return rng() < 0.14 ? 190 + rng() * 120 : 55 + n * 110 + rng() * 50;
      case 2: // greenway ring
        return 45 + n * 90 + rng() * 40;
      case 4: // riverside
        return rng() < 0.1 ? 100 + rng() * 50 : 22 + n * 55 + rng() * 25;
      case 0: // northside
        return rng() < 0.08 ? 60 + rng() * 35 : 13 + n * 20 + rng() * 10;
      case 1: // harbor
        return rng() < 0.15 ? 32 + rng() * 26 : 10 + rng() * 14;
    }
    return 40;
  }

  _genBlock(i, j, d, r, rng) {
    const lots = [];
    const W = r.x1 - r.x0, D = r.z1 - r.z0;
    if (d === 0 || (d === 4 && rng() < 0.4)) {
      // perimeter row-houses with a courtyard
      const depth = 17 + rng() * 6;
      const row = (x0, z0, x1, z1, alongX) => {
        let s = alongX ? x0 : z0;
        const end = alongX ? x1 : z1;
        while (s < end - 6) {
          let w = 8 + rng() * 9;
          if (end - (s + w) < 7) w = end - s;
          if (alongX) lots.push({ x0: s, z0, x1: s + w, z1 });
          else lots.push({ x0, z0: s, x1, z1: s + w });
          s += w + (rng() < 0.15 ? 2.5 : 0);
        }
      };
      row(r.x0, r.z0, r.x1, r.z0 + depth, true);
      row(r.x0, r.z1 - depth, r.x1, r.z1, true);
      row(r.x0, r.z0 + depth, r.x0 + depth, r.z1 - depth, false);
      row(r.x1 - depth, r.z0 + depth, r.x1, r.z1 - depth, false);
      const base = this._heightFor(d, i, j, rng);
      for (const l of lots) {
        const h = Math.max(10, base * (0.75 + rng() * 0.5));
        this._building(l, h, d, rng, true);
      }
      return;
    }
    if (d === 1) {
      // harbor: warehouses and lofts
      const n = rng() < 0.5 ? 2 : 3;
      if (n === 2) {
        const s = r.x0 + W * (0.4 + rng() * 0.2);
        lots.push({ x0: r.x0, z0: r.z0, x1: s - 3, z1: r.z1 }, { x0: s + 3, z0: r.z0, x1: r.x1, z1: r.z1 });
      } else {
        const s1 = r.z0 + D * 0.33, s2 = r.z0 + D * 0.66;
        lots.push(
          { x0: r.x0, z0: r.z0, x1: r.x1, z1: s1 - 2 },
          { x0: r.x0, z0: s1 + 2, x1: r.x1, z1: s2 - 2 },
          { x0: r.x0, z0: s2 + 2, x1: r.x1, z1: r.z1 }
        );
      }
      for (const l of lots) this._building(l, this._heightFor(d, i, j, rng), d, rng, false);
      return;
    }
    // tall districts: 1, 2, or 4 lots
    const roll = rng();
    const gap = 2 + rng() * 3;
    if (roll < 0.25) lots.push({ ...r });
    else if (roll < 0.7) {
      const t = 0.4 + rng() * 0.2;
      if (rng() < 0.5) {
        const s = r.x0 + W * t;
        lots.push({ x0: r.x0, z0: r.z0, x1: s - gap, z1: r.z1 }, { x0: s + gap, z0: r.z0, x1: r.x1, z1: r.z1 });
      } else {
        const s = r.z0 + D * t;
        lots.push({ x0: r.x0, z0: r.z0, x1: r.x1, z1: s - gap }, { x0: r.x0, z0: s + gap, x1: r.x1, z1: r.z1 });
      }
    } else {
      const sx = r.x0 + W * (0.4 + rng() * 0.2), sz = r.z0 + D * (0.4 + rng() * 0.2);
      lots.push(
        { x0: r.x0, z0: r.z0, x1: sx - gap, z1: sz - gap },
        { x0: sx + gap, z0: r.z0, x1: r.x1, z1: sz - gap },
        { x0: r.x0, z0: sz + gap, x1: sx - gap, z1: r.z1 },
        { x0: sx + gap, z0: sz + gap, x1: r.x1, z1: r.z1 }
      );
    }
    for (const l of lots) {
      let h = this._heightFor(d, i, j, rng);
      if (lots.length === 4) h *= 0.7 + rng() * 0.4;
      this._building(l, h, d, rng, false);
    }
  }

  _materialKind(d, h, rng) {
    if (d === 0) return rng() < 0.6 ? 'brick' : rng() < 0.5 ? 'brown' : 'limestone';
    if (d === 1) return h < 26 ? 'industrial' : 'brick';
    if (d === 4) return pick(rng, ['concrete', 'modern', 'brick', 'glass', 'limestone']);
    if (d === 5) return h > 150 ? (rng() < 0.75 ? 'glass' : 'modern') : pick(rng, ['glass', 'limestone', 'modern', 'concrete']);
    if (d === 2) return pick(rng, ['limestone', 'limestone', 'glass', 'modern', 'brown']);
    return h > 140 ? (rng() < 0.6 ? 'glass' : 'modern') : pick(rng, ['limestone', 'glass', 'concrete', 'modern', 'brick']);
  }

  _addRenderBox(x0, y0, z0, x1, y1, z1, kindStyle, collide = true, kind = 'bld') {
    const box = new Box(x0, y0, z0, x1, y1, z1, kind);
    box.rs = kindStyle;
    if (collide) this.addBox(box, kindStyle);
    else {
      const ck = this._chunkKey((x0 + x1) / 2, (z0 + z1) / 2);
      let arr = this._renderBoxes.get(ck);
      if (!arr) this._renderBoxes.set(ck, (arr = []));
      arr.push({ box, ...kindStyle });
    }
    return box;
  }

  _building(lot, h, d, rng, rowHouse) {
    const W = lot.x1 - lot.x0, D = lot.z1 - lot.z0;
    if (W < 5 || D < 5) return;
    const kind = this._materialKind(d, h, rng);
    const st = this._style(kind, rng, h > 110 && !rowHouse);
    // local generator for architectural variety: leaves the city-wide random sequence untouched
    const lr = mulberry32((Math.floor(lot.x0 * 7.31) * 73856093) ^ (Math.floor(lot.z0 * 5.17) * 19349663) ^ 0x5bd1e995);
    let top;
    let capped = false; // a pitched or slanted cap covers the roof: not a place for rooftop gameplay
    const tiers = [];
    if (h > 75 && !rowHouse && W > 20 && D > 20) {
      // podium + tower + optional setbacks
      const podH = 12 + Math.floor(rng() * 3) * 4;
      const pst = this._style(rng() < 0.5 ? 'limestone' : kind, rng);
      tiers.push(this._addRenderBox(lot.x0, 0, lot.z0, lot.x1, podH, lot.z1, pst));
      let ins = 2 + rng() * 5;
      let x0 = lot.x0 + ins, x1 = lot.x1 - ins, z0 = lot.z0 + ins, z1 = lot.z1 - ins;
      if (rng() < 0.35) {
        // slender off-center tower
        const cw = Math.max(16, (x1 - x0) * (0.55 + rng() * 0.3));
        const cd = Math.max(16, (z1 - z0) * (0.55 + rng() * 0.3));
        const ox = x0 + rng() * (x1 - x0 - cw), oz = z0 + rng() * (z1 - z0 - cd);
        x0 = ox; x1 = ox + cw; z0 = oz; z1 = oz + cd;
      }
      let y = podH;
      const nTiers = h > 160 ? 2 + (rng() < 0.4 ? 1 : 0) : 1;
      for (let t = 0; t < nTiers; t++) {
        const yTop = t === nTiers - 1 ? h : y + (h - y) * (0.5 + rng() * 0.25);
        tiers.push(this._addRenderBox(x0, y, z0, x1, yTop, z1, st));
        y = yTop;
        const s = 2.5 + rng() * 3.5;
        if (x1 - x0 - 2 * s < 10 || z1 - z0 - 2 * s < 10) break;
        x0 += s; x1 -= s; z0 += s; z1 -= s;
      }
      top = tiers[tiers.length - 1];
      // mechanical crown (random draws kept in the same order as before)
      let mech = null;
      if (rng() < 0.7) {
        const cs = 3 + rng() * 3;
        const cx0 = top.minX + cs, cx1 = top.maxX - cs, cz0 = top.minZ + cs, cz1 = top.maxZ - cs;
        if (cx1 - cx0 > 6 && cz1 - cz0 > 6) mech = { cx0, cx1, cz0, cz1, ch: 4 + rng() * 6, sty: this._style('plain', rng) };
      }
      const crownType = this._crownType(kind, st, lr);
      const built = crownType !== 'mech' && this._crown(crownType, tiers, top, st, lr);
      if (built && (crownType === 'pyramid' || crownType === 'slant')) capped = true;
      if (!built) {
        if (mech) {
          const crown = this._addRenderBox(mech.cx0, top.maxY, mech.cz0, mech.cx1, top.maxY + mech.ch, mech.cz1, mech.sty);
          crown.isCrown = true;
          this._props.crown.push({ x0: top.minX, x1: top.maxX, z0: top.minZ, z1: top.maxZ, y: top.maxY });
          tiers.push(crown);
        }
      }
      // vertical light strips up the corners of some glass towers
      if (st.style[2] === 1 && lr() < 0.4) {
        for (const [x, z] of [[top.minX, top.minZ], [top.maxX, top.minZ], [top.minX, top.maxZ], [top.maxX, top.maxZ]])
          this._props.vstrip.push({ x, z, y0: tiers[1] ? tiers[1].minY + 2 : 14, y1: top.maxY - 0.4, warm: false });
      }
      // spire
      if (h > 220 && rng() < 0.45) {
        const tt = tiers[tiers.length - 1];
        const sx = (tt.minX + tt.maxX) / 2, sz = (tt.minZ + tt.maxZ) / 2;
        const sh = 25 + rng() * 45;
        this._props.antenna.push({ x: sx, z: sz, y: tt.maxY, h: sh, r: 0.9 });
        this.addAnchor(sx, tt.maxY + sh * 0.7, sz);
        this.addPerch(sx, tt.maxY + sh, sz, 'spire');
      }
    } else {
      const inset = rowHouse ? 0 : rng() * 2;
      top = this._addRenderBox(lot.x0 + inset, 0, lot.z0 + inset, lot.x1 - inset, h, lot.z1 - inset, st);
      tiers.push(top);
      if (h > 40 && rng() < 0.4 && W > 18 && D > 18) {
        const s = 3 + rng() * 4;
        const h2 = h * (0.15 + rng() * 0.25);
        top = this._addRenderBox(top.minX + s, h, top.minZ + s, top.maxX - s, h + h2, top.maxZ - s, st);
        tiers.push(top);
      } else if (!rowHouse && h > 34 && W > 22 && D > 22 && lr() < 0.35) {
        // mid-rise crowns: an Art Deco step or a copper hip roof
        const ct = kind === 'glass' ? (lr() < 0.5 ? 'slant' : 'deco') : lr() < 0.75 ? 'deco' : 'pyramid';
        if (this._crown(ct, tiers, top, st, lr, true) && ct !== 'deco') capped = true;
      }
    }
    const roofTop = tiers.reduce((m, b) => (b.maxY > m.maxY ? b : m), tiers[0]);
    this._buildingDetails(tiers, kind, d, rng, rowHouse);
    // perches on corners of each tier top (standing on the parapet)
    for (const t of tiers) {
      if (t.maxY < 12) continue;
      const k = 0.18;
      const py = t.maxY + (t.parapetH || 0);
      this.addPerch(t.minX + k, py, t.minZ + k);
      this.addPerch(t.maxX - k, py, t.minZ + k);
      this.addPerch(t.minX + k, py, t.maxZ - k);
      this.addPerch(t.maxX - k, py, t.maxZ - k);
    }
    // warning lights on tall buildings
    if (roofTop.maxY > 140) {
      for (const [x, z] of [[roofTop.minX, roofTop.minZ], [roofTop.maxX, roofTop.maxZ], [roofTop.minX, roofTop.maxZ], [roofTop.maxX, roofTop.minZ]])
        this._props.warn.push(new THREE.Vector3(x, roofTop.maxY + 0.6, z));
    }
    // rooftop props
    this._roofProps(tiers, d, rng, h);
    this.buildings.push({
      district: d,
      top: roofTop,
      h: roofTop.maxY,
      cx: (roofTop.minX + roofTop.maxX) / 2,
      cz: (roofTop.minZ + roofTop.maxZ) / 2,
      footprint: tiers[0],
      ...(capped ? { landmark: 'crown' } : {}),
    });
  }

  _crownType(kind, st, lr) {
    const r = lr();
    if (st.style[2] === 1) return r < 0.24 ? 'pyramid' : r < 0.5 ? 'slant' : r < 0.78 ? 'screen' : 'mech';
    if (kind === 'modern' || kind === 'glass') return r < 0.35 ? 'screen' : r < 0.55 ? 'deco' : r < 0.7 ? 'slant' : 'mech';
    return r < 0.55 ? 'deco' : r < 0.78 ? 'pyramid' : 'mech';
  }

  /**
   * Tower tops that shape the skyline: stepped Art Deco crowns, hip / pyramid caps, slanted glass
   * tops and open fin screens. Returns false when the top is too small for the chosen crown.
   */
  _crown(type, tiers, top, st, lr, small = false) {
    const P = this._props;
    const w = top.maxX - top.minX, d = top.maxZ - top.minZ;
    if (w < 12 || d < 12) return false;
    const cx = (top.minX + top.maxX) / 2, cz = (top.minZ + top.maxZ) / 2;
    const stoneC = ['#d8cdb4', '#c9bc9e', '#b8ad97', '#e0d6c0'][Math.floor(lr() * 4)];
    if (type === 'deco') {
      // stepped setbacks, each with a lit band, finished with a finial
      const n = small ? 2 : 3 + (lr() < 0.5 ? 1 : 0);
      let b = top;
      let hs = small ? 4 + lr() * 2 : 6 + lr() * 4;
      for (let k = 0; k < n; k++) {
        const s = Math.min(b.maxX - b.minX, b.maxZ - b.minZ) * (0.1 + lr() * 0.06) + 0.8;
        const x0 = b.minX + s, x1 = b.maxX - s, z0 = b.minZ + s, z1 = b.maxZ - s;
        if (x1 - x0 < 4 || z1 - z0 < 4) break;
        const sty = k < n - 1 || small ? st : { color: stoneC, style: [4, 3, 4, lr()] };
        const nb = this._addRenderBox(x0, b.maxY, z0, x1, b.maxY + hs, z1, sty);
        nb.isCrown = true;
        tiers.push(nb);
        // stone coping band at each step
        this._addRenderBox(x0 - 0.25, nb.maxY - 0.5, z0 - 0.25, x1 + 0.25, nb.maxY + 0.05, z1 + 0.25, { color: stoneC, style: [4, 3, 4, lr()] }, false);
        if (!small) P.crown.push({ x0, x1, z0, z1, y: nb.maxY - 0.6, warm: true });
        b = nb;
        hs *= 0.72;
      }
      if (b === top) return false;
      if (!small && lr() < 0.75) {
        const fh = 10 + lr() * 22;
        P.antenna.push({ x: cx, z: cz, y: b.maxY, h: fh, r: 0.7 });
        this.addPerch(cx, b.maxY + fh, cz, 'spire');
      }
      if (!small) P.vstrip.push(...this._cornerStrips(top, Math.max(top.minY, top.maxY - 18), top.maxY - 1.2, true));
      return true;
    }
    if (type === 'pyramid') {
      // hip roof / pyramid cap: copper verdigris on masonry, dark glass on curtain walls
      const glass = st.style[2] === 1;
      const ph = Math.min(w, d) * (small ? 0.3 + lr() * 0.15 : 0.45 + lr() * 0.45);
      const ridge = lr() < 0.4 ? Math.abs(w - d) * 0.5 : 0; // hip roof ridge on oblong tops
      top.capped = true;
      P.cap.push({ x0: top.minX + 0.1, x1: top.maxX - 0.1, z0: top.minZ + 0.1, z1: top.maxZ - 0.1, y: top.maxY + 0.95, h: ph, ridge, mat: glass ? 'glass' : lr() < 0.6 ? 'copper' : 'slate', tint: st.color });
      // collision: a stack of shrinking boxes under the slopes
      for (let k = 0; k < 4; k++) {
        const f = k / 4, f1 = (k + 1) / 4;
        const ix = (w / 2) * f1 * 0.9, iz = (d / 2) * f1 * 0.9;
        this.addBox(new Box(top.minX + ix, top.maxY + ph * f, top.minZ + iz, top.maxX - ix, top.maxY + ph * f1 * 0.92, top.maxZ - iz, 'prop'));
      }
      this.addPerch(cx, top.maxY + 0.95 + ph + 0.3, cz, 'spire');
      if (!small) {
        P.crown.push({ x0: top.minX, x1: top.maxX, z0: top.minZ, z1: top.maxZ, y: top.maxY - 0.2, warm: !glass });
        if (lr() < 0.5) {
          const fh = 6 + lr() * 14;
          P.antenna.push({ x: cx, z: cz, y: top.maxY + 0.95 + ph - 0.5, h: fh, r: 0.45 });
        }
      }
      return true;
    }
    if (type === 'slant') {
      // a glass roof sloping across the whole top: the high side faces one street
      const rise = Math.min(w, d) * (small ? 0.25 : 0.35 + lr() * 0.45);
      const dir = Math.floor(lr() * 4);
      top.capped = true;
      P.wedge.push({ x0: top.minX + 0.1, x1: top.maxX - 0.1, z0: top.minZ + 0.1, z1: top.maxZ - 0.1, y: top.maxY + 0.9, h: rise, dir, tint: st.color });
      const along = dir < 2 ? 'x' : 'z';
      for (let k = 0; k < 4; k++) {
        const f0 = k / 4, f1 = (k + 1) / 4;
        const hgt = rise * f0 + 0.2;
        const lo = dir % 2 === 0; // dir 0/2: rising toward +, 1/3: toward -
        const a0 = lo ? f0 : 1 - f1, a1 = lo ? f1 : 1 - f0;
        if (along === 'x') this.addBox(new Box(top.minX + w * a0, top.maxY, top.minZ, top.minX + w * a1, top.maxY + hgt, top.maxZ, 'prop'));
        else this.addBox(new Box(top.minX, top.maxY, top.minZ + d * a0, top.maxX, top.maxY + hgt, top.minZ + d * a1, 'prop'));
      }
      if (!small) P.crown.push({ x0: top.minX, x1: top.maxX, z0: top.minZ, z1: top.maxZ, y: top.maxY - 0.2 });
      return true;
    }
    if (type === 'screen') {
      // open crown: aluminium fins rising past the roof around a mechanical penthouse
      const sh = 7 + lr() * 9, step = 1.4 + lr() * 0.6, y = top.maxY;
      for (const [ax, fixed, a, b2] of [['x', top.minZ, top.minX, top.maxX], ['x', top.maxZ, top.minX, top.maxX], ['z', top.minX, top.minZ, top.maxZ], ['z', top.maxX, top.minZ, top.maxZ]]) {
        const n = Math.floor((b2 - a) / step);
        for (let k = 0; k <= n; k++) {
          const u = a + ((b2 - a) * k) / n;
          if (ax === 'x') P.fin.push({ x: u, z: fixed, y0: y - 3, y1: y + sh, sx: 0.12, sz: 0.7 });
          else P.fin.push({ x: fixed, z: u, y0: y - 3, y1: y + sh, sx: 0.7, sz: 0.12 });
        }
      }
      // a slim ring beam ties the fins together at the top
      for (const [x0, z0, x1, z1] of [[top.minX, top.minZ - 0.35, top.maxX, top.minZ + 0.35], [top.minX, top.maxZ - 0.35, top.maxX, top.maxZ + 0.35], [top.minX - 0.35, top.minZ, top.minX + 0.35, top.maxZ], [top.maxX - 0.35, top.minZ, top.maxX + 0.35, top.maxZ]])
        P.fin.push({ x: (x0 + x1) / 2, z: (z0 + z1) / 2, y0: y + sh - 0.5, y1: y + sh, sx: x1 - x0, sz: z1 - z0 });
      P.crown.push({ x0: top.minX + 0.4, x1: top.maxX - 0.4, z0: top.minZ + 0.4, z1: top.maxZ - 0.4, y: y + sh - 0.6 });
      const ins = Math.min(w, d) * 0.22;
      const pent = this._addRenderBox(top.minX + ins, y, top.minZ + ins, top.maxX - ins, y + sh * (0.55 + lr() * 0.3), top.maxZ - ins, { color: '#7f8487', style: [4, 3, 5, lr()] });
      pent.isCrown = true;
      tiers.push(pent);
      return true;
    }
    return false;
  }

  _cornerStrips(b, y0, y1, warm) {
    return [[b.minX, b.minZ], [b.maxX, b.minZ], [b.minX, b.maxZ], [b.maxX, b.maxZ]].map(([x, z]) => ({ x, z, y0, y1, warm }));
  }

  /** Which faces of a box look onto a street: returns [{n:[nx,nz], ...frame}] */
  _streetFaces(t, maxGap = 9) {
    const [i, j] = blockIndexAt((t.minX + t.maxX) / 2, (t.minZ + t.maxZ) / 2);
    const br = blockRect(i, j);
    const out = [];
    if (t.minZ - br.z0 < maxGap) out.push(faceFrame(t, 'nz'));
    if (br.z1 - t.maxZ < maxGap) out.push(faceFrame(t, 'pz'));
    if (t.minX - br.x0 < maxGap) out.push(faceFrame(t, 'nx'));
    if (br.x1 - t.maxX < maxGap) out.push(faceFrame(t, 'px'));
    return out;
  }

  _buildingDetails(tiers, kind, d, rng, rowHouse) {
    const P = this._props;
    const stoneLike = kind === 'limestone' || kind === 'brick' || kind === 'brown';
    const dark = (hex, k) => '#' + new THREE.Color(hex).multiplyScalar(k).getHexString();
    for (const t of tiers) {
      const w = t.maxX - t.minX, dd = t.maxZ - t.minZ;
      if (t.isCrown || !t.rs || t.maxY < 7 || w < 5 || dd < 5) continue;
      // parapet walls around the roof edge
      const ph = rowHouse ? 0.75 + rng() * 0.35 : 0.95 + rng() * 0.45;
      const th = 0.32;
      const y0 = t.maxY, y1 = t.maxY + ph;
      // glass towers: parapets are painted metal / concrete, never the glass tint
      const glassT = t.rs.style[2] === 1;
      const pst = { color: glassT ? '#6c7175' : dark(t.rs.color, 0.9), style: [4, 3, 4, rng()] };
      this._addRenderBox(t.minX, y0, t.minZ, t.maxX, y1, t.minZ + th, pst, false);
      this._addRenderBox(t.minX, y0, t.maxZ - th, t.maxX, y1, t.maxZ, pst, false);
      this._addRenderBox(t.minX, y0, t.minZ + th, t.minX + th, y1, t.maxZ - th, pst, false);
      this._addRenderBox(t.maxX - th, y0, t.minZ + th, t.maxX, y1, t.maxZ - th, pst, false);
      // coping cap on the parapet
      const cp = 0.06, cy = y1 + 0.09;
      const cst = { color: stoneLike ? '#b3ab9e' : glassT ? '#9aa0a4' : '#8b8f93', style: [4, 3, 4, rng()] };
      this._addRenderBox(t.minX - cp, y1, t.minZ - cp, t.maxX + cp, cy, t.minZ + th + cp, cst, false);
      this._addRenderBox(t.minX - cp, y1, t.maxZ - th - cp, t.maxX + cp, cy, t.maxZ + cp, cst, false);
      this._addRenderBox(t.minX - cp, y1, t.minZ + th + cp, t.minX + th + cp, cy, t.maxZ - th - cp, cst, false);
      this._addRenderBox(t.maxX - th - cp, y1, t.minZ + th + cp, t.maxX + cp, cy, t.maxZ - th - cp, cst, false);
      t.parapetH = ph + 0.09;
      // projecting cornice on masonry buildings and podiums
      if (stoneLike || t.rs.style[2] === 0 || (t === tiers[0] && tiers.length > 1)) {
        const o = 0.5, cy0 = t.maxY - 0.75, cy1 = t.maxY + 0.06;
        const cst = { color: glassT ? '#7b8083' : kind === 'brick' ? '#b0a796' : dark(t.rs.color, stoneLike ? 1.08 : 0.85), style: [4, 3, 4, rng()] };
        this._addRenderBox(t.minX - o, cy0, t.minZ - o, t.maxX + o, cy1, t.minZ + 0.2, cst, false);
        this._addRenderBox(t.minX - o, cy0, t.maxZ - 0.2, t.maxX + o, cy1, t.maxZ + o, cst, false);
        this._addRenderBox(t.minX - o, cy0, t.minZ + 0.2, t.minX + 0.2, cy1, t.maxZ - 0.2, cst, false);
        this._addRenderBox(t.maxX - 0.2, cy0, t.minZ + 0.2, t.maxX + o, cy1, t.maxZ - 0.2, cst, false);
      }
    }
    const base = tiers[0];
    if (!base.rs || base.minY > 0.5) return;
    const faces = this._streetFaces(base);
    const floorH = base.rs.style[0];
    // fire escapes on brick walk-ups and lofts
    if (kind === 'brick' && base.maxY > 12 && base.maxY < 55 && faces.length && rng() < 0.6) {
      const f = faces[Math.floor(rng() * faces.length)];
      if (f.width > 9) {
        const fw = Math.min(6.5, f.width - 3);
        const u0 = 1.5 + rng() * (f.width - fw - 3);
        const nF = Math.floor((base.maxY - 1.5) / floorH);
        const depth = 1.35;
        for (let k = 1; k < nF; k++) {
          const y = k * floorH + 0.02;
          const c = f.at(u0 + fw / 2, depth / 2);
          P.feSlab.push({ x: c[0], y, z: c[1], w: fw, d: depth, rot: f.rot });
          const r = f.at(u0 + fw / 2, depth);
          P.feRail.push({ x: r[0], y, z: r[1], w: fw, rot: f.rot });
          for (const su of [u0, u0 + fw]) {
            const sr = f.at(su, depth / 2);
            P.feRail.push({ x: sr[0], y, z: sr[1], w: depth, rot: f.rot + Math.PI / 2 });
          }
          if (k < nF - 1) {
            const dir = k % 2 ? 1 : -1;
            const sc = f.at(u0 + fw / 2, depth * 0.55);
            P.feStair.push({ x: sc[0], y: y + floorH / 2, z: sc[1], len: Math.hypot(fw * 0.62, floorH), pitch: Math.atan2(floorH, fw * 0.62) * dir, rot: f.rot });
          }
        }
      }
    }
    // storefront awnings
    if (kind !== 'glass' && kind !== 'industrial' && !(kind === 'modern' && rng() < 0.5)) {
      for (const f of faces) {
        if (f.width < 6) continue;
        const nb = Math.max(1, Math.floor(f.width / 4.2));
        const bw = f.width / nb;
        const pAw = d === 0 || d === 3 ? 0.45 : 0.3;
        const colorSeed = rng();
        for (let b = 0; b < nb; b++) {
          if (rng() > pAw) continue;
          const c = f.at((b + 0.5) * bw, 0);
          P.awning.push({ x: c[0], z: c[1], w: bw - 0.5, rot: f.rot, c: (colorSeed + rng() * 0.25) % 1 });
        }
      }
    }
    // billboards: on low/mid roofs, and screens on tall towers near Aurora
    const top = tiers.filter((t) => !t.isCrown).reduce((m, b) => (b.maxY > m.maxY ? b : m), tiers[0]);
    const tf = this._streetFaces(top, 14);
    if (tf.length && top.maxY > 12 && top.maxY < 75 && (d === 3 || d === 4 || d === 0 || d === 5) && rng() < (d === 3 ? 0.2 : 0.09)) {
      const f = tf[0];
      if (f.width > 9) {
        const bwid = Math.min(12, f.width - 2), bh = bwid * 0.5;
        const c = f.at(f.width / 2, -2.2);
        const y = top.maxY + (top.parapetH || 0) + 2.2;
        P.board.push({ x: c[0], y, z: c[1], w: bwid, h: bh, rot: f.rot, ad: Math.floor(rng() * 8), legs: true });
        this.addBox(new Box(c[0] - 0.6 - (f.rot % Math.PI ? 0 : bwid / 2), y, c[1] - 0.6 - (f.rot % Math.PI ? bwid / 2 : 0), c[0] + 0.6 + (f.rot % Math.PI ? 0 : bwid / 2), y + bh, c[1] + 0.6 + (f.rot % Math.PI ? bwid / 2 : 0), 'prop'));
        this.addPerch(c[0], y + bh + 0.2, c[1], 'tank');
      }
    }
    if (top.maxY > 45 && (d === 3 || d === 5)) {
      const cx = (top.minX + top.maxX) / 2, cz = (top.minZ + top.maxZ) / 2;
      const dA = Math.hypot(cx - this._auroraXZ.x, cz - this._auroraXZ.z);
      if (dA < 520 && rng() < 0.45) {
        const fs = this._streetFaces(base, 10);
        const f = fs[Math.floor(rng() * fs.length)];
        if (f && f.width > 16) {
          const bwid = Math.min(20, f.width - 4), bh = bwid * 0.5;
          const c = f.at(f.width * (0.3 + rng() * 0.4), 0.25);
          const y = Math.min(base.maxY - bh - 2, 9 + rng() * 18);
          if (y > 6) P.board.push({ x: c[0], y, z: c[1], w: bwid, h: bh, rot: f.rot, ad: Math.floor(rng() * 8), legs: false, screen: rng() < 0.5 });
        }
      }
    }
  }

  /**
   * Roof gardens: podium terraces around towers and some mid-rise roofs get decks, planters with
   * trees, umbrellas, loungers, pergolas and string lights; others get a planted sedum roof.
   * Returns the rectangles they occupy so the usual roof clutter keeps clear of them.
   */
  _roofGardens(tiers, d, h) {
    const used = [];
    const top = tiers.filter((t) => !t.isCrown).reduce((m, b) => (b.maxY > m.maxY ? b : m), tiers[0]);
    for (const t of tiers) {
      if (t.isCrown || t.capped || !t.rs || t.maxY < 9) continue;
      const w = t.maxX - t.minX, dd = t.maxZ - t.minZ;
      const lr = mulberry32((Math.floor(t.minX * 3.7) * 2654435761) ^ (Math.floor(t.minZ * 5.3) * 40503) ^ Math.floor(t.maxY * 11));
      const above = tiers.find((o) => o !== t && Math.abs(o.minY - t.maxY) < 0.2 && o.minX >= t.minX - 0.1 && o.maxX <= t.maxX + 0.1 && o.minZ >= t.minZ - 0.1 && o.maxZ <= t.maxZ + 0.1);
      const y = t.maxY;
      const m = 0.75; // keep clear of the parapet
      if (above && t.maxY < 45 && lr() < 0.8) {
        // podium terrace: the ring around the tower
        const strips = [
          { x0: t.minX + m, x1: t.maxX - m, z0: t.minZ + m, z1: above.minZ - 0.6, edge: 'minZ' },
          { x0: t.minX + m, x1: t.maxX - m, z0: above.maxZ + 0.6, z1: t.maxZ - m, edge: 'maxZ' },
          { x0: t.minX + m, x1: above.minX - 0.6, z0: above.minZ, z1: above.maxZ, edge: 'minX' },
          { x0: above.maxX + 0.6, x1: t.maxX - m, z0: above.minZ, z1: above.maxZ, edge: 'maxX' },
        ];
        for (const r of strips) {
          if (Math.min(r.x1 - r.x0, r.z1 - r.z0) < 3.2 || Math.max(r.x1 - r.x0, r.z1 - r.z0) < 8) continue;
          this._terrace({ ...r, y }, lr);
          used.push({ ...r, y });
        }
      } else if (t === top && !above && t.maxY < 140 && w * dd > 260 && w > 13 && dd > 13) {
        const r = lr();
        const big = w * dd > 700 ? 0.15 : 0;
        if (t.maxY < 75 && (r < 0.2 || (d === 2 && r < 0.4))) {
          // extensive green roof in patches with gravel paths between
          const px = 1.1, nx = w > 30 ? 3 : 2, nz = dd > 30 ? 3 : 2;
          const cw = (w - 2 * m - (nx - 1) * px) / nx, cd = (dd - 2 * m - (nz - 1) * px) / nz;
          for (let i = 0; i < nx; i++)
            for (let j = 0; j < nz; j++) {
              const x0 = t.minX + m + i * (cw + px), z0 = t.minZ + m + j * (cd + px);
              if (lr() < 0.12) continue;
              this._props.sedum.push({ x0, z0, x1: x0 + cw, z1: z0 + cd, y });
            }
          used.push({ x0: t.minX, z0: t.minZ, x1: t.maxX, z1: t.maxZ, y });
        } else if (r < 0.46 + big) {
          // roof terrace across half the roof, toward the street
          const alongX = w >= dd;
          const half = lr() < 0.5;
          const rr = alongX
            ? { x0: t.minX + m, x1: t.maxX - m, z0: half ? t.minZ + m : t.minZ + dd * 0.48, z1: half ? t.minZ + dd * 0.52 : t.maxZ - m, edge: half ? 'minZ' : 'maxZ' }
            : { z0: t.minZ + m, z1: t.maxZ - m, x0: half ? t.minX + m : t.minX + w * 0.48, x1: half ? t.minX + w * 0.52 : t.maxX - m, edge: half ? 'minX' : 'maxX' };
          this._terrace({ ...rr, y }, lr);
          used.push({ ...rr, y });
        }
      }
    }
    return used;
  }

  /** Furnish one rectangular terrace; r.edge is the side along the roof perimeter. */
  _terrace(r, lr) {
    const P = this._props;
    const alongX = r.edge === 'minZ' || r.edge === 'maxZ';
    const len = alongX ? r.x1 - r.x0 : r.z1 - r.z0;
    const dep = alongX ? r.z1 - r.z0 : r.x1 - r.x0;
    const outer = r.edge === 'minZ' || r.edge === 'minX' ? -1 : 1;
    // u along the strip, v from the perimeter edge inward -> world x, z
    const at = (u, v) => {
      const a0 = alongX ? r.x0 : r.z0;
      const b = alongX ? (outer < 0 ? r.z0 + v : r.z1 - v) : outer < 0 ? r.x0 + v : r.x1 - v;
      return alongX ? [a0 + u, b] : [b, a0 + u];
    };
    const y = r.y;
    const wood = lr() < 0.65;
    P.deck.push({ x0: r.x0 + 0.2, x1: r.x1 - 0.2, z0: r.z0 + 0.2, z1: r.z1 - 0.2, y, wood, rot: alongX ? 0 : 1 });
    const yd = y + 0.1;
    // planters along the perimeter, some with trees
    const pl = 3.2 + lr() * 1.6, pw = 1.1, ph = 0.7 + lr() * 0.25;
    const nP = Math.max(1, Math.floor(len / (pl + 2.4)));
    const gap = (len - nP * pl) / (nP + 1);
    const pStyle = lr() < 0.5 ? 0 : lr() < 0.5 ? 1 : 2;
    for (let k = 0; k < nP; k++) {
      const u = gap + k * (pl + gap) + pl / 2;
      const [x, z] = at(u, pw / 2 + 0.1);
      const sx = alongX ? pl : pw, sz = alongX ? pw : pl;
      P.planter.push({ x, z, y: yd, sx, sz, h: ph, style: pStyle });
      this.addBox(new Box(x - sx / 2, yd, z - sz / 2, x + sx / 2, yd + ph, z + sz / 2, 'prop'));
      if (lr() < 0.55) {
        const s = 0.42 + lr() * 0.2;
        P.roofTree.push({ x, z, y: yd + ph - 0.05, s });
      }
    }
    // inner planter row on deep terraces
    if (dep > 9) {
      for (let k = 0; k < nP; k += 2) {
        const u = gap + k * (pl + gap) + pl / 2;
        const [x, z] = at(u, dep - pw / 2 - 0.4);
        const sx = alongX ? pl : pw, sz = alongX ? pw : pl;
        P.planter.push({ x, z, y: yd, sx, sz, h: ph, style: pStyle });
        this.addBox(new Box(x - sx / 2, yd, z - sz / 2, x + sx / 2, yd + ph, z + sz / 2, 'prop'));
      }
    }
    // seating clusters: umbrella with loungers, or a pergola over a table
    const mid = Math.min(dep * 0.55, pw + 1.6 + (dep - pw - 1.6) / 2);
    const nC = Math.max(1, Math.floor(len / 9));
    const UMB = [0xe9e1cf, 0x223552, 0xa8342c, 0x2f7a78, 0xd9a441, 0x3b3f44];
    const uc = UMB[Math.floor(lr() * UMB.length)];
    for (let k = 0; k < nC; k++) {
      const u = (len / nC) * (k + 0.5) + (lr() - 0.5) * 2;
      if (dep < 3.6) continue;
      const [x, z] = at(u, mid);
      if (dep > 6 && lr() < 0.3) {
        P.pergola.push({ x, z, y: yd, sx: alongX ? 4.2 : 3.4, sz: alongX ? 3.4 : 4.2, h: 2.7 });
        P.lounger.push({ x, z, y: yd, rot: alongX ? 0 : Math.PI / 2, table: true });
      } else {
        P.umbrella.push({ x, z, y: yd, r: 1.3 + lr() * 0.4, c: uc });
        for (const sgn of [-1, 1]) {
          const [lx, lz] = at(u + sgn * 1.5, mid);
          P.lounger.push({ x: lx, z: lz, y: yd, rot: (alongX ? 0 : Math.PI / 2) + (outer > 0 ? Math.PI : 0) });
        }
      }
    }
    // festoon lights strung down the middle of the terrace
    if (len > 10 && lr() < 0.75) {
      const v = Math.min(dep - 0.6, mid + 1.1);
      const posts = Math.max(2, Math.floor(len / 8) + 1);
      for (let k = 0; k < posts; k++) {
        const u = 0.6 + ((len - 1.2) * k) / (posts - 1);
        const [x, z] = at(u, v);
        P.fin.push({ x, z, y0: yd, y1: yd + 3.3, sx: 0.07, sz: 0.07, dark: true });
        if (k === posts - 1) break;
        const span = (len - 1.2) / (posts - 1);
        const nb = Math.max(3, Math.round(span / 0.9));
        for (let b = 1; b < nb; b++) {
          const f = b / nb;
          const [bx, bz] = at(u + span * f, v);
          P.string.push({ x: bx, z: bz, y: yd + 3.2 - Math.sin(Math.PI * f) * 0.45 });
        }
      }
    }
  }

  _roofProps(tiers, d, rng, h) {
    const used = this._roofGardens(tiers, d, h);
    for (const t of tiers) if (t.capped) used.push({ x0: t.minX - 1, z0: t.minZ - 1, x1: t.maxX + 1, z1: t.maxZ + 1, y: t.maxY });
    const clear = (x0, z0, x1, z1, y) =>
      !used.some((r) => x1 > r.x0 - 0.3 && x0 < r.x1 + 0.3 && z1 > r.z0 - 0.3 && z0 < r.z1 + 0.3 && Math.abs(r.y - y) < 1);
    for (const t of tiers) {
      const w = t.maxX - t.minX, dd = t.maxZ - t.minZ;
      if (w < 8 || dd < 8) continue;
      const nAc = Math.floor(rng() * 4);
      for (let k = 0; k < nAc; k++) {
        const sx = 1.5 + rng() * 2.5, sz = 1.5 + rng() * 2.5, sy = 1.2 + rng() * 1.6;
        const x = t.minX + 2 + rng() * (w - 4 - sx), z = t.minZ + 2 + rng() * (dd - 4 - sz);
        const ok = clear(x, z, x + sx, z + sz, t.maxY);
        if (ok) {
          this._props.ac.push({ x0: x, z0: z, x1: x + sx, z1: z + sz, y0: t.maxY, y1: t.maxY + sy });
          this.addBox(new Box(x, t.maxY, z, x + sx, t.maxY + sy, z + sz, 'prop'));
        }
        // galvanised supply duct from the unit toward the nearest roof edge
        if (rng() < 0.7) {
          const dw = 0.5 + rng() * 0.25, dh = 0.42 + rng() * 0.2, dy = t.maxY + 0.18;
          const cxm = x + sx / 2, czm = z + sz / 2;
          if (rng() < 0.5) {
            const toMax = t.maxX - (x + sx) < x - t.minX;
            const a = toMax ? x + sx : t.minX + 0.6, b = toMax ? t.maxX - 0.6 : x;
            if (b - a > 1 && ok && clear(a, czm - dw / 2, b, czm + dw / 2, t.maxY)) this._props.duct.push({ x0: a, x1: b, z0: czm - dw / 2, z1: czm + dw / 2, y0: dy, y1: dy + dh });
          } else {
            const toMax = t.maxZ - (z + sz) < z - t.minZ;
            const a = toMax ? z + sz : t.minZ + 0.6, b = toMax ? t.maxZ - 0.6 : z;
            if (b - a > 1 && ok && clear(cxm - dw / 2, a, cxm + dw / 2, b, t.maxY)) this._props.duct.push({ z0: a, z1: b, x0: cxm - dw / 2, x1: cxm + dw / 2, y0: dy, y1: dy + dh });
          }
        }
      }
      // pipe runs along one roof edge
      if (rng() < 0.55 && w > 8 && dd > 8) {
        const n = 1 + Math.floor(rng() * 3);
        const alongX = rng() < 0.5, side = rng() < 0.5;
        for (let k = 0; k < n; k++) {
          const off = 0.75 + k * 0.28, r = 0.05 + rng() * 0.05;
          const c = alongX ? (side ? t.minZ + off : t.maxZ - off) : side ? t.minX + off : t.maxX - off;
          const okP = alongX ? clear(t.minX, c - 0.2, t.maxX, c + 0.2, t.maxY) : clear(c - 0.2, t.minZ, c + 0.2, t.maxZ, t.maxY);
          if (!okP) continue;
          if (alongX) this._props.pipe.push({ ax: 'x', a: t.minX + 0.6, b: t.maxX - 0.6, c, y: t.maxY + 0.25 + r, r });
          else this._props.pipe.push({ ax: 'z', a: t.minZ + 0.6, b: t.maxZ - 0.6, c, y: t.maxY + 0.25 + r, r });
        }
      }
      if (t.isCrown) continue;
      // vents and exhaust stacks
      const nV = 1 + Math.floor(rng() * 5);
      for (let k = 0; k < nV; k++) {
        const r = 0.1 + rng() * 0.22;
        const v = { x: t.minX + 1.5 + rng() * (w - 3), z: t.minZ + 1.5 + rng() * (dd - 3), y: t.maxY, r, h: 0.4 + rng() * (r > 0.24 ? 1.0 : 0.6) };
        if (clear(v.x - r, v.z - r, v.x + r, v.z + r, t.maxY)) this._props.vent.push(v);
      }
      // big roofs: rows of packaged rooftop units and a cooling tower, so they never read as empty
      const lr = mulberry32((Math.floor(t.minX * 9.1) * 2246822519) ^ (Math.floor(t.minZ * 3.3) * 3266489917) ^ Math.floor(t.maxY * 7));
      if (w * dd > 500 && lr() < 0.85) {
        const groups = Math.min(4, Math.floor((w * dd) / 450));
        for (let g = 0; g < groups; g++) {
          const n = 2 + Math.floor(lr() * 3), ux = 2.2 + lr() * 1.2, uz = 1.6 + lr() * 0.8, uy = 1.4 + lr() * 0.6, gp = 0.9;
          const alongX = lr() < 0.5;
          const gw = alongX ? n * ux + (n - 1) * gp : ux, gd = alongX ? uz : n * uz + (n - 1) * gp;
          if (gw > w - 6 || gd > dd - 6) continue;
          const x0 = t.minX + 3 + lr() * (w - 6 - gw), z0 = t.minZ + 3 + lr() * (dd - 6 - gd);
          if (!clear(x0 - 1, z0 - 1, x0 + gw + 1, z0 + gd + 1, t.maxY)) continue;
          used.push({ x0, z0, x1: x0 + gw, z1: z0 + gd, y: t.maxY });
          for (let k = 0; k < n; k++) {
            const ax = alongX ? x0 + k * (ux + gp) : x0, az = alongX ? z0 : z0 + k * (uz + gp);
            const bx = alongX ? ux : ux, bz = alongX ? uz : uz;
            this._props.ac.push({ x0: ax, z0: az, x1: ax + bx, z1: az + bz, y0: t.maxY + 0.25, y1: t.maxY + 0.25 + uy });
            this._props.cooler.push({ kind: 'curb', x0: ax - 0.15, z0: az - 0.15, x1: ax + bx + 0.15, z1: az + bz + 0.15, y0: t.maxY, y1: t.maxY + 0.25 });
            this.addBox(new Box(ax, t.maxY, az, ax + bx, t.maxY + 0.25 + uy, az + bz, 'prop'));
          }
        }
        if (w * dd > 900 && lr() < 0.6) {
          const r = 2.4 + lr() * 1.2, ch = 3.2 + lr() * 1.6;
          const x = t.minX + r + 3 + lr() * (w - 2 * r - 6), z = t.minZ + r + 3 + lr() * (dd - 2 * r - 6);
          if (clear(x - r - 0.5, z - r - 0.5, x + r + 0.5, z + r + 0.5, t.maxY)) {
            used.push({ x0: x - r, z0: z - r, x1: x + r, z1: z + r, y: t.maxY });
            this._props.cooler.push({ kind: 'tower', x, z, y: t.maxY, r, h: ch });
            this.addBox(new Box(x - r, t.maxY, z - r, x + r, t.maxY + ch, z + r, 'prop'));
            this.addPerch(x, t.maxY + ch + 0.1, z, 'tank');
          }
        }
      }
      // stair bulkhead with door
      if (w > 12 && dd > 12 && rng() < 0.7) {
        const bx = rng() < 0.5 ? t.minX + 2 : t.maxX - 6, bz = rng() < 0.5 ? t.minZ + 2 : t.maxZ - 5;
        const sd = rng();
        if (clear(bx, bz, bx + 4, bz + 3, t.maxY)) this._addRenderBox(bx, t.maxY, bz, bx + 4, t.maxY + 3.1, bz + 3, { color: '#8d8a84', style: [4, 3, 4, sd] }, true, 'prop');
      }
      // skylights
      if (rng() < 0.35 && w > 14 && dd > 14) {
        const n = 1 + Math.floor(rng() * 3);
        const sx = t.minX + 4 + rng() * (w - 12), sz = t.minZ + 4 + rng() * (dd - 10);
        for (let k = 0; k < n; k++) if (clear(sx + k * 3.2 - 1.3, sz - 1.8, sx + k * 3.2 + 1.3, sz + 1.8, t.maxY)) this._props.skylight.push({ x: sx + k * 3.2, z: sz, y: t.maxY, w: 2.4, d: 3.5 });
      }
      // solar arrays on low residential roofs
      if ((d === 0 || d === 4) && h < 60 && w > 14 && dd > 12 && rng() < 0.3) {
        const rows = Math.floor((dd - 6) / 2.6);
        const len = Math.min(10, w - 6);
        const sx = t.minX + 3 + rng() * (w - 6 - len);
        for (let r = 0; r < rows; r++) if (clear(sx, t.minZ + 2 + r * 2.6, sx + len, t.minZ + 4 + r * 2.6, t.maxY)) this._props.solar.push({ x: sx + len / 2, z: t.minZ + 3 + r * 2.6, y: t.maxY, len });
      }
      if ((d === 0 || d === 1 || d === 2 || (d === 4 && h < 90)) && rng() < 0.45 && t === tiers[tiers.length - 1]) {
        const r = 2.2 + rng() * 0.8;
        const x = t.minX + r + 1 + rng() * (w - 2 * r - 2), z = t.minZ + r + 1 + rng() * (dd - 2 * r - 2);
        const legH = 3 + rng() * 2, tankH = 4 + rng() * 1.5;
        if (clear(x - r, z - r, x + r, z + r, t.maxY)) {
          this._props.tank.push({ x, z, y: t.maxY, r, legH, tankH });
          this.addBox(new Box(x - r, t.maxY + legH, z - r, x + r, t.maxY + legH + tankH, z + r, 'prop'));
          this.addPerch(x, t.maxY + legH + tankH + 1.2, z, 'tank');
        }
      }
      if (rng() < 0.2 && t === tiers[tiers.length - 1]) {
        const x = t.minX + 2 + rng() * (w - 4), z = t.minZ + 2 + rng() * (dd - 4);
        const ah = 6 + rng() * 10;
        if (!t.capped) this._props.antenna.push({ x, z, y: t.maxY, h: ah, r: 0.15 });
      }
    }
  }

  _auroraTower(r) {
    // The tallest tower in New Harbor: tapering tiers + glowing crown + spire.
    const rng = this.rng;
    const cx = (r.x0 + r.x1) / 2, cz = (r.z0 + r.z1) / 2;
    const st = { color: '#5d6e7a', style: [4.2, 1.6, 1, 0.42] };
    const pod = { color: '#b9ab90', style: [4.5, 3, 0, 0.11] };
    const tiers = [];
    tiers.push(this._addRenderBox(r.x0, 0, r.z0, r.x1, 18, r.z1, pod));
    const heights = [150, 260, 350, 410];
    let s = 32, y = 18;
    for (const h of heights) {
      tiers.push(this._addRenderBox(cx - s, y, cz - s, cx + s, h, cz + s, st));
      y = h;
      s -= 6;
    }
    const top = tiers[tiers.length - 1];
    tiers.push(this._addRenderBox(cx - 9, y, cz - 9, cx + 9, y + 18, cz + 9, { color: '#3b4650', style: [3, 2, 1, 0.9] }));
    this._props.crown.push({ x0: top.minX, x1: top.maxX, z0: top.minZ, z1: top.maxZ, y: top.maxY, big: true });
    for (const t of tiers.slice(1)) {
      this._props.crown.push({ x0: t.minX, x1: t.maxX, z0: t.minZ, z1: t.maxZ, y: t.maxY - 0.5 });
      const k = 0.35;
      this.addPerch(t.minX + k, t.maxY, t.minZ + k);
      this.addPerch(t.maxX - k, t.maxY, t.minZ + k);
      this.addPerch(t.minX + k, t.maxY, t.maxZ - k);
      this.addPerch(t.maxX - k, t.maxY, t.maxZ - k);
    }
    this._props.antenna.push({ x: cx, z: cz, y: y + 18, h: 70, r: 1.4 });
    this.addPerch(cx, y + 18 + 70, cz, 'spire');
    this.addAnchor(cx, y + 18 + 50, cz);
    this.buildings.push({ district: 3, top, h: y + 18, cx, cz, footprint: tiers[0], landmark: 'aurora' });
    this.landmarks.push({ id: 'aurora', name: 'Aurora Tower', pos: new THREE.Vector3(cx, y + 60, cz), radius: 300 });
    this.auroraPos = new THREE.Vector3(cx, y + 18, cz);
    void rng;
  }

  _clockTower(r) {
    const cx = (r.x0 + r.x1) / 2, cz = (r.z0 + r.z1) / 2;
    const brick = { color: '#8f5a43', style: [3.4, 2.6, 3, 0.3] };
    this._addRenderBox(r.x0, 0, r.z0, r.x1, 22, r.z1, brick);
    const t = this._addRenderBox(cx - 11, 22, cz - 11, cx + 11, 88, cz + 11, { color: '#a87458', style: [4, 3, 3, 0.7] });
    const cap = this._addRenderBox(cx - 8, 88, cz - 8, cx + 8, 100, cz + 8, { color: '#6b4a3a', style: [4, 3, 4, 0.5] });
    for (const b of [t, cap]) {
      this.addPerch(b.minX + 0.35, b.maxY, b.minZ + 0.35);
      this.addPerch(b.maxX - 0.35, b.maxY, b.maxZ - 0.35);
      this.addPerch(b.minX + 0.35, b.maxY, b.maxZ - 0.35);
      this.addPerch(b.maxX - 0.35, b.maxY, b.minZ + 0.35);
    }
    this._props.antenna.push({ x: cx, z: cz, y: 100, h: 14, r: 0.5 });
    this.clockTower = { x: cx, z: cz, y: 74, half: 11 };
    this.buildings.push({ district: 0, top: cap, h: 100, cx, cz, footprint: t, landmark: 'clock' });
    this.landmarks.push({ id: 'clock', name: 'Northside Clocktower', pos: new THREE.Vector3(cx, 80, cz), radius: 220 });
  }

  _exchangeHall(r) {
    const cx = (r.x0 + r.x1) / 2, cz = (r.z0 + r.z1) / 2;
    const stone = { color: '#d8cfbd', style: [6, 4.2, 0, 0.2] };
    const b = this._addRenderBox(r.x0 + 6, 0, r.z0 + 10, r.x1 - 6, 30, r.z1 - 6, stone);
    this._addRenderBox(r.x0 + 4, 30, r.z0 + 8, r.x1 - 4, 34, r.z1 - 4, { color: '#cfc5b0', style: [4, 3, 4, 0.1] });
    // columns along the north facade
    for (let x = r.x0 + 9; x < r.x1 - 6; x += 6.5) this._addRenderBox(x, 0, r.z0 + 3, x + 2, 30, r.z0 + 5, { color: '#e2dacb', style: [4, 3, 4, 0.1] });
    this.buildings.push({ district: 5, top: b, h: 34, cx, cz, footprint: b, landmark: 'exchange' });
    this.landmarks.push({ id: 'exchange', name: 'Harbor Exchange Hall', pos: new THREE.Vector3(cx, 20, cz), radius: 160 });
  }

  _genStreetLamps() {
    // lamps along each road edge
    for (let k = 0; k <= GRID; k++) {
      const c = roadCenter(k);
      for (let s = -HALF + 20; s < HALF; s += PITCH / 2) {
        for (const side of [-1, 1]) {
          const off = c + side * (STREET / 2 + 0.8);
          // N-S road (x=c)
          if (!this._inParkInterior(off, s)) this.lamps.push({ x: off, z: s, dx: -side, dz: 0 });
          if (!this._inParkInterior(s, off)) this.lamps.push({ x: s, z: off, dx: 0, dz: -side });
        }
      }
    }
  }
  _inParkInterior(x, z) {
    const p = this.parkRect;
    return x > p.x0 + 2 && x < p.x1 - 2 && z > p.z0 + 2 && z < p.z1 - 2;
  }

  _genPark() {
    const rng = this.rng;
    const p = this.parkRect;
    const cx = (p.x0 + p.x1) / 2, cz = (p.z0 + p.z1) / 2;
    this.parkCenter = new THREE.Vector3(cx, 0, cz);
    // pond
    this.pond = { x: cx + 60, z: cz + 30, rx: 70, rz: 45 };
    // paths: loop + crosses (segments in park-local)
    const W = p.x1 - p.x0, D = p.z1 - p.z0;
    const pts = [];
    const loopN = 40;
    for (let i = 0; i <= loopN; i++) {
      const a = (i / loopN) * Math.PI * 2;
      pts.push([cx + Math.cos(a) * W * 0.38 + Math.sin(a * 3) * 12, cz + Math.sin(a) * D * 0.4 + Math.cos(a * 2) * 10]);
    }
    this.parkPaths = [pts, [[p.x0, cz - 40], [cx - 80, cz - 20], [cx, cz], [cx + 100, cz - 60], [p.x1, cz - 50]], [[cx - 30, p.z0], [cx - 10, cz - 90], [cx, cz], [cx - 40, cz + 120], [cx - 20, p.z1]]];
    this.fountain = new THREE.Vector3(cx, 0, cz);
    this.landmarks.push({ id: 'fountain', name: 'Greenway Fountain', pos: new THREE.Vector3(cx, 6, cz), radius: 120 });
    // trees
    this.trees = [];
    const distToPaths = (x, z) => {
      let best = 1e9;
      for (const path of this.parkPaths)
        for (let i = 0; i < path.length - 1; i++) {
          const [ax, az] = path[i], [bx, bz] = path[i + 1];
          const vx = bx - ax, vz = bz - az;
          const t = clamp(((x - ax) * vx + (z - az) * vz) / (vx * vx + vz * vz), 0, 1);
          const dx = ax + vx * t - x, dz = az + vz * t - z;
          best = Math.min(best, Math.hypot(dx, dz));
        }
      return best;
    };
    this.distToParkPath = distToPaths;
    for (let n = 0; n < 1400 && this.trees.length < 650; n++) {
      const x = p.x0 + 8 + rng() * (W - 16), z = p.z0 + 8 + rng() * (D - 16);
      const pd = ((x - this.pond.x) / (this.pond.rx + 8)) ** 2 + ((z - this.pond.z) / (this.pond.rz + 8)) ** 2;
      if (pd < 1) continue;
      if (distToPaths(x, z) < 5) continue;
      if (Math.hypot(x - cx, z - cz) < 22) continue;
      // cluster: noise-based density
      if (valueNoise(x * 0.02, z * 0.02) < 0.38) continue;
      const s = 0.8 + rng() * 0.6;
      this.trees.push({ x, z, s, park: true });
      if (rng() < 0.35) this.addAnchor(x, 11 * s + 2, z);
    }
  }

  _genAvenueTrees() {
    const rng = this.rng;
    for (const l of this.lamps) {
      if (rng() > 0.5) continue;
      const along = l.dx === 0 ? [1, 0] : [0, 1];
      const x = l.x + along[0] * 14, z = l.z + along[1] * 14;
      const [i, j] = blockIndexAt(x, z);
      const d = districtOf(i, j);
      if (d === 1 || d === 5) continue;
      this.trees.push({ x, z, s: 0.6 + rng() * 0.25, park: false });
    }
  }

  _genDocks() {
    const rng = this.rng;
    this.containers = [];
    this.cranes = [];
    const x0 = -ISLAND;
    for (let k = 0; k < 6; k++) {
      const z = -800 + k * 260;
      const len = 120 + rng() * 60, w = 34;
      this._addRenderBox(x0 - len, -3, z - w / 2, x0, 1.2, z + w / 2, { color: '#6e6a64', style: [4, 3, 4, 0.3] }, true, 'walk');
      // container stacks
      for (let c = 0; c < 10; c++) {
        const cx = x0 - 15 - rng() * (len - 30), cz = z - w / 2 + 4 + rng() * (w - 8);
        const stack = 1 + Math.floor(rng() * 3);
        for (let s = 0; s < stack; s++) this.containers.push({ x: cx, z: cz, y: 1.2 + s * 2.6, rot: rng() < 0.5 ? 0 : Math.PI / 2 });
        const along = this.containers[this.containers.length - 1].rot === 0;
        const hx = along ? 6.1 : 1.25, hz = along ? 1.25 : 6.1;
        this.addBox(new Box(cx - hx, 1.2, cz - hz, cx + hx, 1.2 + stack * 2.6, cz + hz, 'prop'));
      }
      if (k % 2 === 0) {
        const cx = x0 - len * 0.6;
        this.cranes.push({ x: cx, z });
        // crane legs as collision + anchors
        const H = 48;
        for (const [ox, oz] of [[-6, -12], [6, -12], [-6, 12], [6, 12]]) this.addBox(new Box(cx + ox - 1, 1.2, z + oz - 1, cx + ox + 1, H, z + oz + 1, 'bld'));
        this.addBox(new Box(cx - 40, H, z - 3, cx + 12, H + 5, z + 3, 'bld'));
        for (let a = -36; a <= 10; a += 12) this.addAnchor(cx + a, H, z);
        this.addPerch(cx - 40, H + 5, z, 'crane');
      }
    }
    // lighthouse on the north-west pier
    const lx = -ISLAND - 150, lz = -1050;
    this._addRenderBox(lx - 30, -3, lz - 30, lx + 30, 1.2, lz + 30, { color: '#7a756d', style: [4, 3, 4, 0.2] }, true, 'walk');
    this._addRenderBox(lx - 50, -3, lz - 8, lx + 150, 1.2, lz + 8, { color: '#7a756d', style: [4, 3, 4, 0.2] }, true, 'walk');
    this.lighthouse = new THREE.Vector3(lx, 0, lz);
    this.addBox(new Box(lx - 4, 1.2, lz - 4, lx + 4, 38, lz + 4, 'bld'));
    this.addPerch(lx, 44, lz, 'spire');
    this.addAnchor(lx, 40, lz);
    this.landmarks.push({ id: 'lighthouse', name: 'Old Harbor Lighthouse', pos: new THREE.Vector3(lx, 30, lz), radius: 200 });
  }

  _genBridge() {
    // Harbor Gate Bridge: from the east shore to the mainland.
    const z = roadCenter(8) + 0; // aligned to a road
    const deckY = 32;
    const xStart = ISLAND - 10, xEnd = 3000;
    this.bridge = { z, deckY, xStart, xEnd, towers: [1550, 2400], towerH: 170 };
    this.addBox(new Box(xStart, deckY - 2.5, z - 16, xEnd, deckY, z + 16, 'walk'));
    for (const tx of this.bridge.towers) {
      for (const side of [-1, 1]) this.addBox(new Box(tx - 5, -10, z + side * 19 - 4, tx + 5, this.bridge.towerH, z + side * 19 + 4, 'bld'));
      this.addBox(new Box(tx - 4, this.bridge.towerH - 14, z - 19, tx + 4, this.bridge.towerH - 6, z + 19, 'bld'));
      this.addBox(new Box(tx - 4, deckY + 30, z - 19, tx + 4, deckY + 36, z + 19, 'bld'));
      for (const side of [-1, 1]) {
        this.addPerch(tx, this.bridge.towerH, z + side * 19, 'spire');
      }
    }
    // cable anchors sampled along main cables
    this.bridge.cable = (x) => {
      const [t0, t1] = this.bridge.towers;
      const H = this.bridge.towerH - 4;
      if (x < t0) {
        const u = (x - xStart) / (t0 - xStart);
        return deckY + 2 + (H - deckY - 2) * u * u;
      }
      if (x > t1) {
        const u = (xEnd - x) / (xEnd - t1);
        return deckY + 2 + (H - deckY - 2) * u * u;
      }
      const m = (t0 + t1) / 2, hw = (t1 - t0) / 2;
      const u = (x - m) / hw;
      return deckY + 8 + (H - deckY - 8) * u * u;
    };
    for (let x = xStart + 30; x < xEnd; x += 18) {
      const y = this.bridge.cable(x);
      for (const side of [-1, 1]) this.addAnchor(x, y, z + side * 19);
    }
    this.landmarks.push({ id: 'bridge', name: 'Harbor Gate Bridge', pos: new THREE.Vector3(1550, 120, z), radius: 350 });
    // mainland east shore landing
    this.addBox(new Box(2950, -3, -1600, 4800, deckY - 2.5, 1600, 'walk'));
  }

  _genFerrisWheel() {
    const x = ISLAND + 26, z = roadCenter(14);
    this._addRenderBox(ISLAND - 6, -3, z - 40, ISLAND + 60, SIDEWALK_H, z + 40, { color: '#8a857c', style: [4, 3, 4, 0.2] }, true, 'walk');
    this.ferris = { x, z, r: 38, y: 44 };
    this.addBox(new Box(x - 3, 0, z - 10, x + 3, 44, z - 6, 'prop'));
    this.addBox(new Box(x - 3, 0, z + 6, x + 3, 44, z + 10, 'prop'));
    this.addAnchor(x, 82, z);
    this.addPerch(x, 83, z, 'spire');
    this.landmarks.push({ id: 'ferris', name: 'Riverside Wheel', pos: new THREE.Vector3(x, 44, z), radius: 200 });
  }

  _genMainland() {
    // Distant skylines across the water. Low detail, rendered with the same facade shader.
    const rng = this.rng;
    const shores = [
      { x0: 3000, x1: 4800, z0: -1600, z1: 1600 }, // east
      { x0: -4800, x1: -2400, z0: -1800, z1: 1600 }, // west
      { x0: -2600, x1: 2600, z0: -4800, z1: -2500 }, // north
    ];
    this.mainland = shores;
    for (const s of shores) {
      for (let x = s.x0; x < s.x1; x += 70)
        for (let z = s.z0; z < s.z1; z += 70) {
          if (rng() < 0.25) continue;
          const dEdge = Math.min(x - s.x0, s.x1 - x, z - s.z0, s.z1 - z);
          const h = 20 + rng() * 60 + (dEdge > 500 ? rng() * 140 : 0) + (rng() < 0.05 ? 150 : 0);
          const w = 25 + rng() * 30, d = 25 + rng() * 30;
          const kind = pick(rng, ['glass', 'limestone', 'concrete', 'brick', 'modern']);
          const st = this._style(kind, rng);
          const baseY = s === shores[0] ? this.bridge.deckY - 2.5 : 0;
          this._addRenderBox(x, baseY, z, x + w, baseY + h, z + d, st, s === shores[0], 'bld');
        }
    }
  }

  _chooseTowers() {
    // One comm tower per district: a mid-height building near the district center.
    const centers = {};
    for (const b of this.buildings) {
      const c = (centers[b.district] ||= { x: 0, z: 0, n: 0 });
      c.x += b.cx; c.z += b.cz; c.n++;
    }
    for (let d = 0; d < DISTRICTS.length; d++) {
      const c = centers[d];
      if (!c) continue;
      const mx = c.x / c.n, mz = c.z / c.n;
      let best = null, bestScore = 1e9;
      for (const b of this.buildings) {
        if (b.district !== d || b.landmark) continue;
        const w = b.top.maxX - b.top.minX, dd = b.top.maxZ - b.top.minZ;
        if (w < 14 || dd < 14) continue;
        const targetH = d === 0 || d === 1 ? 30 : d === 2 ? 70 : 110;
        const score = Math.hypot(b.cx - mx, b.cz - mz) + Math.abs(b.h - targetH) * 1.5;
        if (score < bestScore) { bestScore = score; best = b; }
      }
      if (best) this.towerSpots[d] = { pos: new THREE.Vector3(best.cx, best.h, best.cz), building: best };
    }
  }

  /**
   * Real geometric depth on facades, aligned with the window grid of the facade shader
   * (columns fitted per face, floors on world-space multiples of the floor height):
   * stone pilasters, glass-tower fins, ribbon floor ledges, brick belt courses and storefront cornices.
   */
  _buildFacadeRelief(list, unitBox) {
    const mas = [], fins = [];
    const col = new THREE.Color();
    for (const it of list) {
      const b = it.box;
      if (b.kind !== 'bld' || b.isCrown || !it.style) continue;
      const W = b.maxX - b.minX, D = b.maxZ - b.minZ, H = b.maxY - b.minY;
      if (Math.min(W, D) < 5 || H < 7) continue;
      const [floorH, colW, type, seed] = it.style;
      const onGround = b.minY < 0.6;
      const y0 = onGround ? 4.95 : b.minY + 0.2;
      const y1 = b.maxY - 0.7;
      if (y1 - y0 < 2) continue;
      col.set(it.color);
      const faces = [
        { w: D, n: [1, 0], at: (u) => [b.maxX, b.minZ + u] },
        { w: D, n: [-1, 0], at: (u) => [b.minX, b.minZ + u] },
        { w: W, n: [0, 1], at: (u) => [b.minX + u, b.maxZ] },
        { w: W, n: [0, -1], at: (u) => [b.minX + u, b.minZ] },
      ];
      for (const f of faces) {
        const nCol = Math.max(1, Math.floor(f.w / colW + 0.5));
        const cw = f.w / nCol;
        const along = f.n[0] !== 0 ? 'z' : 'x';
        // element: centre u along the face, width along, depth out of the wall, y range
        const el = (arr, u, wAlong, depth, ya, yb, c, sty) => {
          const [x, z] = f.at(u);
          const cx = x + f.n[0] * depth * 0.5, cz = z + f.n[1] * depth * 0.5;
          const sx = along === 'x' ? wAlong : depth, sz = along === 'z' ? wAlong : depth;
          arr.push({ x: cx, y: (ya + yb) / 2, z: cz, sx, sy: yb - ya, sz, c, sty });
        };
        const sty = [floorH, colW, 4, seed];
        if (type === 0 && cw > 1.9) {
          // pilasters between bays, wider piers at the corners
          const pw = Math.min(0.42, cw * 0.17);
          for (let k = 0; k <= nCol; k++) {
            const corner = k === 0 || k === nCol;
            const w = corner ? pw * 1.6 : pw;
            const u = k === 0 ? w / 2 : k === nCol ? f.w - w / 2 : k * cw;
            el(mas, u, w, corner ? 0.22 : 0.16, y0, y1, col.clone().multiplyScalar(1.04), sty);
          }
        } else if (type === 1) {
          // slim aluminium fins every other mullion
          for (let k = 2; k < nCol; k += 2) el(fins, k * cw, 0.09, 0.42, y0, y1 + 0.5, null, null);
        } else if (type === 2) {
          // projecting floor slabs / sun-shade ledges
          const k0 = Math.ceil((y0 + 0.1) / floorH), k1 = Math.floor((y1 - 0.2) / floorH);
          for (let k = k0; k <= k1; k++) el(mas, f.w / 2, f.w + 0.56, 0.28, k * floorH + 0.02, k * floorH + 0.2, col.clone().multiplyScalar(0.95), sty);
        } else if (type === 3) {
          // brick belt courses every few floors
          const k0 = Math.ceil((y0 + 0.1) / floorH), k1 = Math.floor((y1 - 0.2) / floorH);
          for (let k = k0; k <= k1; k++) if (k % 4 === 0) el(mas, f.w / 2, f.w + 0.2, 0.1, k * floorH + 0.02, k * floorH + 0.24, new THREE.Color(0.62, 0.59, 0.54), sty);
        }
        // storefront cornice over the shop signs
        if (onGround && type !== 5 && type !== 4 && f.w > 6) el(mas, f.w / 2, f.w + 0.6, 0.3, 4.62, 4.95, col.clone().multiplyScalar(type === 3 ? 0.55 : 0.85), sty);
      }
    }
    const m = new THREE.Matrix4();
    if (mas.length) {
      const geo = unitBox.clone();
      const styles = new Float32Array(mas.length * 4);
      const mesh = new THREE.InstancedMesh(geo, this.buildingMat, mas.length);
      mas.forEach((e, i) => {
        m.makeScale(e.sx, e.sy, e.sz).setPosition(e.x, e.y, e.z);
        mesh.setMatrixAt(i, m);
        mesh.setColorAt(i, e.c);
        styles.set(e.sty, i * 4);
      });
      geo.setAttribute('aStyle', new THREE.InstancedBufferAttribute(styles, 4));
      bakeBuildingAttributes(mesh);
      // thin relief only receives: its slivers of shadow alias into wavy lines on the wall
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      this.group.add(mesh);
    }
    if (fins.length) {
      if (!this._finMat) this._finMat = new THREE.MeshStandardMaterial({ color: 0x3a4149, roughness: 0.32, metalness: 0.85 });
      const mesh = new THREE.InstancedMesh(unitBox, this._finMat, fins.length);
      fins.forEach((e, i) => mesh.setMatrixAt(i, m.makeScale(e.sx, e.sy, e.sz).setPosition(e.x, e.y, e.z)));
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      this.group.add(mesh);
    }
  }

  // ------------------------------------------------------------- meshes
  _buildMeshes() {
    const unitBox = new THREE.BoxGeometry(1, 1, 1);
    const m = new THREE.Matrix4();
    const col = new THREE.Color();
    for (const [, list] of this._renderBoxes) {
      const geo = unitBox.clone();
      const styles = new Float32Array(list.length * 4);
      const mesh = new THREE.InstancedMesh(geo, this.buildingMat, list.length);
      list.forEach((it, idx) => {
        const b = it.box;
        m.makeScale(b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ);
        m.setPosition((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, (b.minZ + b.maxZ) / 2);
        mesh.setMatrixAt(idx, m);
        col.set(it.color);
        mesh.setColorAt(idx, col);
        styles.set(it.style, idx * 4);
      });
      geo.setAttribute('aStyle', new THREE.InstancedBufferAttribute(styles, 4));
      bakeBuildingAttributes(mesh);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      this.group.add(mesh);
      this._buildFacadeRelief(list, unitBox);
    }

    // ground & roads
    const roadMat = createRoadMaterial(PITCH, HALF, STREET / 2);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(ISLAND * 2, ISLAND * 2), roadMat);
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.group.add(ground);

    // sidewalks
    const swMat = createSidewalkMaterial(PITCH, HALF, STREET, BLOCK);
    const swList = this.sidewalks;
    const swMesh = new THREE.InstancedMesh(unitBox, swMat, swList.length);
    swList.forEach((b, idx) => {
      m.makeScale(b.maxX - b.minX, b.maxY - b.minY + 0.02, b.maxZ - b.minZ);
      m.setPosition((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, (b.minZ + b.maxZ) / 2);
      swMesh.setMatrixAt(idx, m);
    });
    swMesh.receiveShadow = true;
    this.group.add(swMesh);

    // seawall
    const wallMat = new THREE.MeshStandardMaterial({ color: 0x6d6a64, roughness: 0.95 });
    // The body sits well below the road so the two never fight for depth from altitude;
    // a coping ring outside the road edge closes the gap at the shoreline.
    const sw = new THREE.Mesh(new THREE.BoxGeometry(ISLAND * 2 + 4, 7.5, ISLAND * 2 + 4), wallMat);
    sw.position.y = -4.25;
    this.group.add(sw);
    const copeGeos = [];
    for (const [x, z, w, d] of [[0, ISLAND + 1, ISLAND * 2 + 4, 2], [0, -ISLAND - 1, ISLAND * 2 + 4, 2], [ISLAND + 1, 0, 2, ISLAND * 2], [-ISLAND - 1, 0, 2, ISLAND * 2]]) {
      const g = new THREE.BoxGeometry(w, 0.55, d);
      g.translate(x, -0.27, z);
      copeGeos.push(g);
    }
    const coping = new THREE.Mesh(mergeGeos(copeGeos), wallMat);
    coping.receiveShadow = true;
    this.group.add(coping);

    // mainland ground
    const landMat = new THREE.MeshStandardMaterial({ color: 0x55565a, roughness: 1 });
    for (const s of this.mainland) {
      const top = s === this.mainland[0] ? this.bridge.deckY - 2.5 : 0.5;
      const land = new THREE.Mesh(new THREE.BoxGeometry(s.x1 - s.x0 + 60, top + 6, s.z1 - s.z0 + 60), landMat);
      land.position.set((s.x0 + s.x1) / 2, (top - 6) / 2, (s.z0 + s.z1) / 2);
      land.receiveShadow = true;
      this.group.add(land);
    }

    this._buildPark(m);
    this._buildProps(m, col);
    buildCityDetails(this);
    buildRoofscape(this);
    this._buildLamps(m);
    this._buildTrees(m, col);
    this._buildDocks(m, col);
    this._buildBridge();
    this._buildFerris();
    this._buildLandmarkDetails();
  }

  _buildPark() {
    const p = this.parkRect;
    const W = p.x1 - p.x0, D = p.z1 - p.z0;
    const c = document.createElement('canvas');
    c.width = c.height = 1024;
    const g = c.getContext('2d');
    const sx = 1024 / W, sz = 1024 / D;
    g.fillStyle = '#4c6b34';
    g.fillRect(0, 0, 1024, 1024);
    for (let i = 0; i < 9000; i++) {
      const v = Math.random();
      g.fillStyle = v < 0.5 ? 'rgba(80,120,50,0.25)' : 'rgba(55,80,35,0.25)';
      const r = 2 + Math.random() * 10;
      g.beginPath();
      g.arc(Math.random() * 1024, Math.random() * 1024, r, 0, Math.PI * 2);
      g.fill();
    }
    g.strokeStyle = '#b5a68a';
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.lineWidth = 6 * sx;
    for (const path of this.parkPaths) {
      g.beginPath();
      path.forEach(([x, z], i) => (i ? g.lineTo((x - p.x0) * sx, (z - p.z0) * sz) : g.moveTo((x - p.x0) * sx, (z - p.z0) * sz)));
      g.stroke();
    }
    // fountain plaza
    g.fillStyle = '#c2b8a3';
    g.beginPath();
    g.arc((this.fountain.x - p.x0) * sx, (this.fountain.z - p.z0) * sz, 24 * sx, 0, Math.PI * 2);
    g.fill();
    // pond bank
    g.fillStyle = '#6d6650';
    g.beginPath();
    g.ellipse((this.pond.x - p.x0) * sx, (this.pond.z - p.z0) * sz, (this.pond.rx + 3) * sx, (this.pond.rz + 3) * sz, 0, 0, Math.PI * 2);
    g.fill();
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    this.parkTexture = c;
    const grass = new THREE.Mesh(new THREE.PlaneGeometry(W - 8, D - 8), new THREE.MeshStandardMaterial({ map: tex, roughness: 1 }));
    grass.rotation.x = -Math.PI / 2;
    grass.position.set((p.x0 + p.x1) / 2, SIDEWALK_H + 0.02, (p.z0 + p.z1) / 2);
    grass.receiveShadow = true;
    // compensate inset: texture covers full park, plane slightly smaller
    tex.repeat.set((W - 8) / W, (D - 8) / D);
    tex.offset.set(4 / W, 4 / D);
    this.group.add(grass);
    // pond water
    const pond = new THREE.Mesh(
      new THREE.CircleGeometry(1, 48),
      new THREE.MeshStandardMaterial({ color: 0x1d3a45, roughness: 0.05, metalness: 0.3 })
    );
    pond.rotation.x = -Math.PI / 2;
    pond.scale.set(this.pond.rx, this.pond.rz, 1);
    pond.position.set(this.pond.x, SIDEWALK_H + 0.06, this.pond.z);
    this.group.add(pond);
    this.pondMesh = pond;
    // fountain
    const stone = new THREE.MeshStandardMaterial({ color: 0xbdb3a0, roughness: 0.8 });
    const basin = new THREE.Mesh(new THREE.CylinderGeometry(12, 12.5, 1.2, 40), stone);
    basin.position.set(this.fountain.x, 0.6, this.fountain.z);
    basin.receiveShadow = basin.castShadow = true;
    this.group.add(basin);
    const water = new THREE.Mesh(new THREE.CylinderGeometry(11.3, 11.3, 0.2, 40), new THREE.MeshStandardMaterial({ color: 0x2b5566, roughness: 0.05, metalness: 0.3 }));
    water.position.set(this.fountain.x, 1.05, this.fountain.z);
    this.group.add(water);
    const pillar = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.8, 6, 16), stone);
    pillar.position.set(this.fountain.x, 3, this.fountain.z);
    pillar.castShadow = true;
    this.group.add(pillar);
    const statue = new THREE.Mesh(new THREE.TorusKnotGeometry(1.6, 0.45, 80, 10), new THREE.MeshStandardMaterial({ color: 0x5a7a6e, roughness: 0.4, metalness: 0.6 }));
    statue.position.set(this.fountain.x, 7.6, this.fountain.z);
    this.group.add(statue);
    this.addBox(new Box(this.fountain.x - 12, 0, this.fountain.z - 12, this.fountain.x + 12, 1.2, this.fountain.z + 12, 'walk'));
    this.addBox(new Box(this.fountain.x - 1.5, 0, this.fountain.z - 1.5, this.fountain.x + 1.5, 9, this.fountain.z + 1.5, 'prop'));
    this.addPerch(this.fountain.x, 9.6, this.fountain.z, 'spire');
  }

  _buildProps(m) {
    const P = this._props;
    const acMat = new THREE.MeshStandardMaterial({ color: 0x9a9c9e, roughness: 0.6, metalness: 0.3 });
    const box = new THREE.BoxGeometry(1, 1, 1);
    if (P.ac.length) {
      const mesh = new THREE.InstancedMesh(box, acMat, P.ac.length);
      P.ac.forEach((a, i) => {
        m.makeScale(a.x1 - a.x0, a.y1 - a.y0, a.z1 - a.z0);
        m.setPosition((a.x0 + a.x1) / 2, (a.y0 + a.y1) / 2, (a.z0 + a.z1) / 2);
        mesh.setMatrixAt(i, m);
      });
      mesh.castShadow = mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    if (P.tank.length) {
      const woodMat = new THREE.MeshStandardMaterial({ color: 0x6b5140, roughness: 0.9 });
      const roofMat = new THREE.MeshStandardMaterial({ color: 0x3d3a38, roughness: 0.7, metalness: 0.3 });
      const legMat = new THREE.MeshStandardMaterial({ color: 0x2c2a29, roughness: 0.7, metalness: 0.5 });
      const cyl = new THREE.CylinderGeometry(1, 1, 1, 14);
      const cone = new THREE.ConeGeometry(1.08, 1, 14);
      const leg = new THREE.CylinderGeometry(0.12, 0.12, 1, 5);
      const tanks = new THREE.InstancedMesh(cyl, woodMat, P.tank.length);
      const roofs = new THREE.InstancedMesh(cone, roofMat, P.tank.length);
      const legs = new THREE.InstancedMesh(leg, legMat, P.tank.length * 4);
      P.tank.forEach((t, i) => {
        m.makeScale(t.r, t.tankH, t.r);
        m.setPosition(t.x, t.y + t.legH + t.tankH / 2, t.z);
        tanks.setMatrixAt(i, m);
        m.makeScale(t.r, 1.4, t.r);
        m.setPosition(t.x, t.y + t.legH + t.tankH + 0.7, t.z);
        roofs.setMatrixAt(i, m);
        [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([dx, dz], k) => {
          m.makeScale(1, t.legH, 1);
          m.setPosition(t.x + dx * t.r * 0.6, t.y + t.legH / 2, t.z + dz * t.r * 0.6);
          legs.setMatrixAt(i * 4 + k, m);
        });
      });
      for (const me of [tanks, roofs, legs]) {
        me.castShadow = true;
        this.group.add(me);
      }
    }
    if (P.antenna.length) {
      const mat = new THREE.MeshStandardMaterial({ color: 0x8c9196, roughness: 0.4, metalness: 0.8 });
      const geo = new THREE.CylinderGeometry(0.35, 1, 1, 6);
      const mesh = new THREE.InstancedMesh(geo, mat, P.antenna.length);
      P.antenna.forEach((a, i) => {
        m.makeScale(a.r, a.h, a.r);
        m.setPosition(a.x, a.y + a.h / 2, a.z);
        mesh.setMatrixAt(i, m);
        P.warn.push(new THREE.Vector3(a.x, a.y + a.h + 0.4, a.z));
      });
      mesh.castShadow = true;
      this.group.add(mesh);
    }
    if (P.warn.length) {
      const mat = createNightGlowMaterial(0xff2a1a, 0.6, 6.0, true);
      const geo = new THREE.SphereGeometry(0.6, 8, 6);
      const mesh = new THREE.InstancedMesh(geo, mat, P.warn.length);
      P.warn.forEach((p, i) => {
        m.makeTranslation(p.x, p.y, p.z);
        mesh.setMatrixAt(i, m);
      });
      this.group.add(mesh);
    }
    for (const warm of [false, true]) {
      // glowing crown strips on tall towers: thin boxes around the top edge (cool LED or warm floodlit)
      const list = P.crown.filter((c) => !!c.warm === warm);
      if (!list.length) continue;
      const mat = warm ? createNightGlowMaterial(0xffc27a, 0.0, 2.6) : createNightGlowMaterial(0xbfe8ff, 0.0, 2.2);
      const geo = new THREE.BoxGeometry(1, 1, 1);
      const mesh = new THREE.InstancedMesh(geo, mat, list.length * 4);
      let k = 0;
      for (const c of list) {
        const t = c.big ? 1.2 : 0.5;
        const y = c.y - (c.big ? 2 : 1.2);
        const w = c.x1 - c.x0, d = c.z1 - c.z0;
        const parts = [
          [c.x0 + w / 2, y, c.z0 - 0.05, w, t, 0.1],
          [c.x0 + w / 2, y, c.z1 + 0.05, w, t, 0.1],
          [c.x0 - 0.05, y, c.z0 + d / 2, 0.1, t, d],
          [c.x1 + 0.05, y, c.z0 + d / 2, 0.1, t, d],
        ];
        for (const [x, yy, z, sx, sy, sz] of parts) {
          m.makeScale(sx, sy, sz);
          m.setPosition(x, yy, z);
          mesh.setMatrixAt(k++, m);
        }
      }
      this.group.add(mesh);
    }
  }

  _buildLamps(m) {
    const n = this.lamps.length;
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x2f3437, roughness: 0.5, metalness: 0.6 });
    const pole = new THREE.CylinderGeometry(0.09, 0.14, 7, 6);
    pole.translate(0, 3.5, 0);
    const arm = new THREE.BoxGeometry(0.12, 0.12, 2.2);
    arm.translate(0, 7, 1.0);
    const merged = mergeGeos([pole, arm]);
    const poles = new THREE.InstancedMesh(merged, poleMat, n);
    const headMat = createNightGlowMaterial(0xffd9a0, 0.1, 5.0);
    const head = new THREE.BoxGeometry(0.45, 0.18, 0.9);
    head.translate(0, 6.9, 1.9);
    const heads = new THREE.InstancedMesh(head, headMat, n);
    // light pools on the ground (additive decals)
    const poolMat = new THREE.MeshBasicMaterial({ map: glowTexture(), color: 0xffb867, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0 });
    this.lampPoolMat = poolMat;
    const poolGeo = new THREE.PlaneGeometry(14, 14);
    poolGeo.rotateX(-Math.PI / 2);
    poolGeo.translate(0, 0.05, 2.8);
    const pools = new THREE.InstancedMesh(poolGeo, poolMat, n);
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3(1, 1, 1);
    const v = new THREE.Vector3();
    this.lamps.forEach((l, i) => {
      const ang = Math.atan2(l.dx, l.dz);
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), ang);
      v.set(l.x, SIDEWALK_H, l.z);
      m.compose(v, q, s);
      poles.setMatrixAt(i, m);
      heads.setMatrixAt(i, m);
      v.y = 0;
      m.compose(v, q, s);
      pools.setMatrixAt(i, m);
    });
    poles.castShadow = true;
    pools.renderOrder = 1;
    this.group.add(poles, heads, pools);
  }

  _treeCrownGeometry(seed) {
    // clustered, noise-displaced blobs with soft spherical normals and baked occlusion
    const rng = mulberry32(seed);
    const parts = [];
    const blobs = [[0, 0, 0, 2.1]];
    for (let i = 0; i < 22; i++) {
      const a = rng() * Math.PI * 2, e = (rng() - 0.35) * 1.5, d = 1.6 + rng() * 1.1;
      blobs.push([Math.cos(a) * Math.cos(e) * d, Math.sin(e) * d * 0.8, Math.sin(a) * Math.cos(e) * d, 0.6 + rng() * 0.7]);
    }
    for (const [x, y, z, r] of blobs) {
      const g = new THREE.IcosahedronGeometry(r, 2);
      g.translate(x, y, z);
      parts.push(g);
    }
    const geo = mergeGeos(parts);
    const pos = geo.attributes.position;
    const nor = geo.attributes.normal;
    const colors = new Float32Array(pos.count * 3);
    const v = new THREE.Vector3(), n = new THREE.Vector3(), sph = new THREE.Vector3();
    const off = rng() * 100;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      n.fromBufferAttribute(nor, i);
      const d = valueNoise(v.x * 1.3 + off, v.z * 1.3 + v.y * 0.9) * 0.6 + valueNoise(v.x * 3.1 + v.y * 2.3, v.z * 3.1 + off) * 0.25 + valueNoise(v.x * 7.3 + off, v.z * 7.1 + v.y * 5.3) * 0.15;
      v.addScaledVector(n, (d - 0.5) * 1.25);
      pos.setXYZ(i, v.x, v.y, v.z);
      sph.copy(v).multiply(new THREE.Vector3(1, 1.3, 1)).normalize();
      n.lerp(sph, 0.75).normalize();
      nor.setXYZ(i, n.x, n.y, n.z);
      const len = v.length();
      const occ = clamp(0.45 + 0.55 * (len / 3.4) + v.y * 0.08, 0.3, 1.15);
      const tip = valueNoise(v.x * 2 + 5, v.z * 2 + v.y) > 0.62 ? 1.15 : 1;
      colors[i * 3] = occ * tip;
      colors[i * 3 + 1] = occ * tip;
      colors[i * 3 + 2] = occ * 0.95;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.scale(1, 0.9, 1);
    geo.computeBoundingSphere();
    return geo;
  }

  _buildTrees(m, col) {
    // roof-garden trees planted in terrace planters
    for (const t of this._props.roofTree) {
      this.trees.push({ x: t.x, z: t.z, s: t.s, y: t.y, roof: true });
      this.addBox(new Box(t.x - 0.25, t.y, t.z - 0.25, t.x + 0.25, t.y + 4.5 * t.s, t.z + 0.25, 'prop'));
    }
    const n = this.trees.length;
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x3d2e22, roughness: 0.95 });
    const trunk = new THREE.CylinderGeometry(0.16, 0.34, 5.2, 7);
    trunk.translate(0, 2.6, 0);
    const br1 = new THREE.CylinderGeometry(0.06, 0.12, 2.4, 5);
    br1.translate(0, 1.2, 0);
    br1.rotateZ(0.7);
    br1.translate(0, 3.6, 0);
    const br2 = new THREE.CylinderGeometry(0.05, 0.11, 2.2, 5);
    br2.translate(0, 1.1, 0);
    br2.rotateX(-0.75);
    br2.translate(0, 3.2, 0);
    const trunks = new THREE.InstancedMesh(mergeGeos([trunk, br1, br2]), trunkMat, n);
    const crownGeo = this._treeCrownGeometry(5);
    const crowns = new THREE.InstancedMesh(crownGeo, createFoliageMaterial(), n);
    const rng = mulberry32(77);
    const q = new THREE.Quaternion(), s = new THREE.Vector3(), v = new THREE.Vector3();
    const pits = [];
    this.trees.forEach((t, i) => {
      const y = t.y ?? (t.park ? SIDEWALK_H + 0.02 : SIDEWALK_H);
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rng() * 6.28);
      s.setScalar(t.s);
      v.set(t.x, y, t.z);
      m.compose(v, q, s);
      trunks.setMatrixAt(i, m);
      const ks = t.s * (0.9 + rng() * 0.25);
      s.set(ks * (0.9 + rng() * 0.2), ks * (0.85 + rng() * 0.3), ks * (0.9 + rng() * 0.2));
      v.set(t.x, y + 6.6 * t.s, t.z);
      m.compose(v, q, s);
      crowns.setMatrixAt(i, m);
      const hue = 0.2 + rng() * 0.1;
      col.setHSL(hue, 0.3 + rng() * 0.18, 0.15 + rng() * 0.07);
      if (rng() < 0.07) col.setHSL(0.06 + rng() * 0.05, 0.5, 0.26); // autumn accents
      crowns.setColorAt(i, col);
      if (t.park) this.addBox(new Box(t.x - 0.4, 0, t.z - 0.4, t.x + 0.4, 5 * t.s, t.z + 0.4, 'prop'));
      else if (!t.roof) pits.push(t);
    });
    trunks.castShadow = crowns.castShadow = true;
    trunks.receiveShadow = crowns.receiveShadow = true;
    this.group.add(trunks, crowns);
    if (pits.length) {
      const pitGeo = new THREE.BoxGeometry(1.6, 0.04, 1.6);
      const pitMat = new THREE.MeshStandardMaterial({ color: 0x2a2119, roughness: 1 });
      const pitMesh = new THREE.InstancedMesh(pitGeo, pitMat, pits.length);
      pits.forEach((t, i) => {
        m.makeTranslation(t.x, SIDEWALK_H + 0.005, t.z);
        pitMesh.setMatrixAt(i, m);
      });
      pitMesh.receiveShadow = true;
      this.group.add(pitMesh);
    }
  }

  _buildDocks(m, col) {
    const n = this.containers.length;
    const geo = new THREE.BoxGeometry(12.2, 2.6, 2.5);
    // container ribbing via vertex colors is overkill; just color variety
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.7, metalness: 0.3 });
    const mesh = new THREE.InstancedMesh(geo, mat, n);
    const q = new THREE.Quaternion(), s = new THREE.Vector3(1, 1, 1), v = new THREE.Vector3();
    const colors = ['#b33a2c', '#2b5d8c', '#2f7a4a', '#c77d23', '#6f6f6f', '#8a2d5b', '#d0b23a'];
    const rng = mulberry32(99);
    this.containers.forEach((c, i) => {
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), c.rot);
      v.set(c.x, c.y + 1.3, c.z);
      m.compose(v, q, s);
      mesh.setMatrixAt(i, m);
      col.set(pick(rng, colors));
      mesh.setColorAt(i, col);
    });
    mesh.castShadow = mesh.receiveShadow = true;
    this.group.add(mesh);
    // cranes
    const craneMat = new THREE.MeshStandardMaterial({ color: 0xd9822b, roughness: 0.6, metalness: 0.4 });
    for (const c of this.cranes) {
      const g = new THREE.Group();
      const H = 48;
      for (const [ox, oz] of [[-6, -12], [6, -12], [-6, 12], [6, 12]]) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(2, H - 1.2, 2), craneMat);
        leg.position.set(ox, 1.2 + (H - 1.2) / 2, oz);
        g.add(leg);
      }
      const beam = new THREE.Mesh(new THREE.BoxGeometry(52, 5, 6), craneMat);
      beam.position.set(-14, H + 2.5, 0);
      g.add(beam);
      for (const oz of [-12, 12]) {
        const cross = new THREE.Mesh(new THREE.BoxGeometry(14, 2, 2), craneMat);
        cross.position.set(0, H * 0.5, oz);
        g.add(cross);
      }
      const cab = new THREE.Mesh(new THREE.BoxGeometry(5, 4, 5), new THREE.MeshStandardMaterial({ color: 0x404850, roughness: 0.4 }));
      cab.position.set(-8, H - 2, 0);
      g.add(cab);
      g.position.set(c.x, 0, c.z);
      g.traverse((o) => (o.castShadow = true));
      this.group.add(g);
    }
    // lighthouse
    const L = this.lighthouse;
    const lh = new THREE.Group();
    const white = new THREE.MeshStandardMaterial({ color: 0xe8e4da, roughness: 0.7 });
    const red = new THREE.MeshStandardMaterial({ color: 0xa8332a, roughness: 0.7 });
    for (let k = 0; k < 6; k++) {
      const seg = new THREE.Mesh(new THREE.CylinderGeometry(3.6 - k * 0.25, 3.9 - k * 0.25, 6, 20), k % 2 ? red : white);
      seg.position.y = 1.2 + 3 + k * 6;
      lh.add(seg);
    }
    const lamp = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.2, 3, 16), createNightGlowMaterial(0xfff1c0, 1.0, 8.0));
    lamp.position.y = 39.5;
    lh.add(lamp);
    const cap = new THREE.Mesh(new THREE.ConeGeometry(3, 3, 16), red);
    cap.position.y = 42.5;
    lh.add(cap);
    // rotating beam
    const beamMat = new THREE.MeshBasicMaterial({ color: 0xfff2c8, transparent: true, opacity: 0.0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    const beamGeo = new THREE.ConeGeometry(14, 260, 24, 1, true);
    beamGeo.translate(0, -130, 0);
    beamGeo.rotateZ(Math.PI / 2);
    const lbeam = new THREE.Mesh(beamGeo, beamMat);
    lbeam.position.y = 39.5;
    lh.add(lbeam);
    this.lighthouseBeam = lbeam;
    lh.position.copy(L);
    lh.traverse((o) => (o.castShadow = true));
    this.group.add(lh);
  }

  _buildBridge() {
    const B = this.bridge;
    const g = new THREE.Group();
    const steel = new THREE.MeshStandardMaterial({ color: 0x9b3b2f, roughness: 0.55, metalness: 0.5 });
    const deckMat = new THREE.MeshStandardMaterial({ color: 0x3a3b3d, roughness: 0.9 });
    const len = B.xEnd - B.xStart;
    const deck = new THREE.Mesh(new THREE.BoxGeometry(len, 2.5, 32), deckMat);
    deck.position.set(B.xStart + len / 2, B.deckY - 1.25, B.z);
    deck.receiveShadow = deck.castShadow = true;
    g.add(deck);
    const truss = new THREE.Mesh(new THREE.BoxGeometry(len, 4, 1), steel);
    for (const s of [-1, 1]) {
      const t = truss.clone();
      t.position.set(B.xStart + len / 2, B.deckY + 1, B.z + s * 16);
      g.add(t);
    }
    // ramp down to the island (visual)
    const ramp = new THREE.Mesh(new THREE.BoxGeometry(160, 2, 30), deckMat);
    ramp.position.set(ISLAND - 70, B.deckY / 2 - 1, B.z);
    ramp.rotation.z = Math.atan2(B.deckY, 160);
    g.add(ramp);
    // piers
    for (let x = B.xStart + 100; x < B.xEnd; x += 220) {
      const p = new THREE.Mesh(new THREE.BoxGeometry(8, B.deckY + 10, 26), new THREE.MeshStandardMaterial({ color: 0x77736b, roughness: 0.9 }));
      p.position.set(x, B.deckY / 2 - 6, B.z);
      g.add(p);
    }
    // towers
    for (const tx of B.towers) {
      for (const side of [-1, 1]) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(10, B.towerH + 10, 8), steel);
        leg.position.set(tx, (B.towerH - 10) / 2, B.z + side * 19);
        g.add(leg);
      }
      for (const y of [B.deckY + 33, B.towerH - 10, (B.deckY + B.towerH) / 2 + 10]) {
        const cross = new THREE.Mesh(new THREE.BoxGeometry(8, 7, 38), steel);
        cross.position.set(tx, y, B.z);
        g.add(cross);
      }
    }
    // main cables + suspenders
    const cableMat = new THREE.MeshStandardMaterial({ color: 0x8e3a30, roughness: 0.5, metalness: 0.6 });
    const susp = [];
    for (const side of [-1, 1]) {
      const pts = [];
      for (let x = B.xStart; x <= B.xEnd; x += 10) pts.push(new THREE.Vector3(x, B.cable(x), B.z + side * 19));
      const curve = new THREE.CatmullRomCurve3(pts);
      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 200, 0.7, 6), cableMat);
      g.add(tube);
      for (let x = B.xStart + 10; x < B.xEnd; x += 10) {
        susp.push(x, B.deckY, B.z + side * 19, x, B.cable(x), B.z + side * 19);
      }
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.Float32BufferAttribute(susp, 3));
    g.add(new THREE.LineSegments(sg, new THREE.LineBasicMaterial({ color: 0x6b3029 })));
    // deck lights
    const lightsMat = createNightGlowMaterial(0xffe0a8, 0.2, 5);
    const lg = new THREE.SphereGeometry(0.5, 6, 4);
    const count = Math.floor(len / 30) * 2;
    const lights = new THREE.InstancedMesh(lg, lightsMat, count);
    const m = new THREE.Matrix4();
    let k = 0;
    for (let x = B.xStart; x < B.xEnd && k < count; x += 30)
      for (const s of [-1, 1]) {
        m.makeTranslation(x, B.deckY + 3.5, B.z + s * 16);
        lights.setMatrixAt(k++, m);
      }
    g.add(lights);
    // necklace lights along cables
    const neck = new THREE.InstancedMesh(lg, createNightGlowMaterial(0xfff4d8, 0.0, 6), Math.ceil(len / 25) * 2);
    k = 0;
    for (let x = B.xStart; x <= B.xEnd; x += 25)
      for (const s of [-1, 1]) {
        if (k >= neck.count) break;
        m.makeTranslation(x, B.cable(x) + 0.8, B.z + s * 19);
        neck.setMatrixAt(k++, m);
      }
    g.add(neck);
    g.traverse((o) => {
      if (o.isMesh) o.castShadow = true;
    });
    this.group.add(g);
  }

  _buildFerris() {
    const F = this.ferris;
    const g = new THREE.Group();
    const white = new THREE.MeshStandardMaterial({ color: 0xe6e8ea, roughness: 0.4, metalness: 0.6 });
    const wheel = new THREE.Group();
    const rim = new THREE.Mesh(new THREE.TorusGeometry(F.r, 0.5, 8, 80), white);
    wheel.add(rim);
    const rim2 = rim.clone();
    rim2.scale.setScalar(0.92);
    wheel.add(rim2);
    for (let i = 0; i < 24; i++) {
      const sp = new THREE.Mesh(new THREE.BoxGeometry(0.25, F.r * 2, 0.25), white);
      sp.rotation.z = (i / 24) * Math.PI;
      wheel.add(sp);
    }
    const cabColors = [0xd84a3a, 0x3a8ad8, 0xe8c23a, 0x3ac27a];
    this.ferrisCabs = [];
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const cab = new THREE.Mesh(new THREE.BoxGeometry(2.6, 2.6, 2.6), new THREE.MeshStandardMaterial({ color: cabColors[i % 4], roughness: 0.5 }));
      cab.position.set(Math.cos(a) * F.r, Math.sin(a) * F.r, 0);
      wheel.add(cab);
      this.ferrisCabs.push(cab);
    }
    // ring of lights
    const lights = new THREE.InstancedMesh(new THREE.SphereGeometry(0.35, 6, 4), createNightGlowMaterial(0xff7ad0, 0.3, 6), 96);
    const m = new THREE.Matrix4();
    for (let i = 0; i < 96; i++) {
      const a = (i / 96) * Math.PI * 2;
      m.makeTranslation(Math.cos(a) * F.r, Math.sin(a) * F.r, 0.6);
      lights.setMatrixAt(i, m);
    }
    wheel.add(lights);
    wheel.position.set(0, F.y, 0);
    g.add(wheel);
    this.ferrisWheel = wheel;
    for (const s of [-1, 1]) {
      for (const lean of [-1, 1]) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(1.2, 48, 1.2), white);
        leg.position.set(lean * 10, 22, s * 8);
        leg.rotation.z = lean * -0.22;
        g.add(leg);
      }
    }
    g.position.set(F.x, 0, F.z);
    g.rotation.y = Math.PI / 2;
    g.traverse((o) => (o.castShadow = true));
    this.group.add(g);
  }

  _buildLandmarkDetails() {
    // clock faces
    if (this.clockTower) {
      const c = document.createElement('canvas');
      c.width = c.height = 256;
      const g = c.getContext('2d');
      g.fillStyle = '#f3ead2';
      g.beginPath();
      g.arc(128, 128, 120, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = '#2a2420';
      g.lineWidth = 10;
      g.stroke();
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        g.fillStyle = '#2a2420';
        g.fillRect(128 + Math.cos(a) * 95 - 5, 128 + Math.sin(a) * 95 - 5, 10, 10);
      }
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      const mat = new THREE.MeshStandardMaterial({ map: tex, emissive: 0xfff0c8, emissiveMap: tex, emissiveIntensity: 0.4, transparent: true });
      const T = this.clockTower;
      this.clockHands = [];
      const dirs = [[0, 1], [0, -1], [1, 0], [-1, 0]];
      for (const [dx, dz] of dirs) {
        const face = new THREE.Mesh(new THREE.CircleGeometry(7, 32), mat);
        face.position.set(T.x + dx * (T.half + 0.06), T.y, T.z + dz * (T.half + 0.06));
        face.lookAt(T.x + dx * 100, T.y, T.z + dz * 100);
        this.group.add(face);
        const handMat = new THREE.MeshBasicMaterial({ color: 0x1a1612 });
        const hh = new THREE.Mesh(new THREE.BoxGeometry(0.6, 4, 0.1), handMat);
        hh.geometry.translate(0, 2, 0);
        const mh = new THREE.Mesh(new THREE.BoxGeometry(0.4, 6, 0.1), handMat);
        mh.geometry.translate(0, 3, 0);
        const holder = new THREE.Group();
        holder.position.copy(face.position);
        holder.quaternion.copy(face.quaternion);
        holder.translateZ(0.1);
        holder.add(hh, mh);
        this.group.add(holder);
        this.clockHands.push([hh, mh]);
      }
    }
  }

  update(dt, time, hours) {
    if (this.ferrisWheel) this.ferrisWheel.rotation.z = time * 0.05;
    if (this.ferrisCabs) for (const c of this.ferrisCabs) c.rotation.z = -time * 0.05;
    if (this.lighthouseBeam) {
      this.lighthouseBeam.rotation.y = time * 0.9;
    }
    if (this.clockHands) {
      for (const [hh, mh] of this.clockHands) {
        hh.rotation.z = -((hours % 12) / 12) * Math.PI * 2;
        mh.rotation.z = -((hours % 1) / 1) * Math.PI * 2;
      }
    }
  }

  setNight(n) {
    if (this.lampPoolMat) this.lampPoolMat.opacity = n * 0.55;
    if (this.lighthouseBeam) this.lighthouseBeam.material.opacity = n * 0.12;
  }

  // ------------------------------------------------------------ queries
  randomSidewalkPoint(rng, nearX, nearZ, radius) {
    // returns a point on a sidewalk edge (block perimeter)
    for (let tries = 0; tries < 20; tries++) {
      const x = nearX + (rng() * 2 - 1) * radius, z = nearZ + (rng() * 2 - 1) * radius;
      const [i, j] = blockIndexAt(x, z);
      if (isPark(i, j)) continue;
      const r = blockRect(i, j);
      const side = Math.floor(rng() * 4);
      const t = rng();
      const o = 2.2;
      let px, pz;
      if (side === 0) { px = r.x0 + o + t * (BLOCK - 2 * o); pz = r.z0 + o; }
      else if (side === 1) { px = r.x0 + o + t * (BLOCK - 2 * o); pz = r.z1 - o; }
      else if (side === 2) { px = r.x0 + o; pz = r.z0 + o + t * (BLOCK - 2 * o); }
      else { px = r.x1 - o; pz = r.z0 + o + t * (BLOCK - 2 * o); }
      return { x: px, z: pz, i, j, side };
    }
    return null;
  }
}

/** Frame of a box face: at(u, out) gives the world xz of a point u metres along the face, out metres outward. */
function faceFrame(b, face) {
  let ox, oz, tx, tz, nx, nz, width;
  if (face === 'pz') { ox = b.minX; oz = b.maxZ; tx = 1; tz = 0; nx = 0; nz = 1; width = b.maxX - b.minX; }
  else if (face === 'nz') { ox = b.maxX; oz = b.minZ; tx = -1; tz = 0; nx = 0; nz = -1; width = b.maxX - b.minX; }
  else if (face === 'px') { ox = b.maxX; oz = b.maxZ; tx = 0; tz = -1; nx = 1; nz = 0; width = b.maxZ - b.minZ; }
  else { ox = b.minX; oz = b.minZ; tx = 0; tz = 1; nx = -1; nz = 0; width = b.maxZ - b.minZ; }
  return { width, n: [nx, nz], rot: Math.atan2(nx, nz), at: (u, out) => [ox + tx * u + nx * out, oz + tz * u + nz * out] };
}

function rayBox(o, inv, b, maxDist) {
  let t1 = (b.minX - o.x) * inv[0], t2 = (b.maxX - o.x) * inv[0];
  let tmin = Math.min(t1, t2), tmax = Math.max(t1, t2);
  let nAxis = 0, nSign = t1 < t2 ? -1 : 1;
  t1 = (b.minY - o.y) * inv[1]; t2 = (b.maxY - o.y) * inv[1];
  let ymin = Math.min(t1, t2);
  if (ymin > tmin) { tmin = ymin; nAxis = 1; nSign = t1 < t2 ? -1 : 1; }
  tmax = Math.min(tmax, Math.max(t1, t2));
  t1 = (b.minZ - o.z) * inv[2]; t2 = (b.maxZ - o.z) * inv[2];
  let zmin = Math.min(t1, t2);
  if (zmin > tmin) { tmin = zmin; nAxis = 2; nSign = t1 < t2 ? -1 : 1; }
  tmax = Math.min(tmax, Math.max(t1, t2));
  if (tmax < Math.max(tmin, 0) || tmin > maxDist) return null;
  if (tmin < 0) return null; // origin inside
  const normal = new THREE.Vector3();
  normal.setComponent(nAxis, nSign);
  return { t: tmin, normal };
}

/**
 * The facade shader reads each box's size and colour from its own instanced attributes (the node
 * material would otherwise multiply the instance colour in after the facade has been shaded).
 */
function bakeBuildingAttributes(mesh) {
  const n = mesh.count;
  const e = mesh.instanceMatrix.array;
  const sc = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const o = i * 16;
    sc[i * 3] = Math.hypot(e[o], e[o + 1], e[o + 2]);
    sc[i * 3 + 1] = Math.hypot(e[o + 4], e[o + 5], e[o + 6]);
    sc[i * 3 + 2] = Math.hypot(e[o + 8], e[o + 9], e[o + 10]);
  }
  mesh.geometry.setAttribute('aScale', new THREE.InstancedBufferAttribute(sc, 3));
  mesh.geometry.setAttribute('aColor', new THREE.InstancedBufferAttribute(mesh.instanceColor.array.slice(0, n * 3), 3));
  mesh.instanceColor = null;
}

function mergeGeos(geos) {
  // tiny non-indexed merge for simple prop geometry
  const parts = geos.map((g) => (g.index ? g.toNonIndexed() : g));
  let total = 0;
  for (const g of parts) total += g.attributes.position.count;
  const pos = new Float32Array(total * 3), nor = new Float32Array(total * 3);
  const hasCol = parts.every((g) => g.attributes.color);
  const colA = hasCol ? new Float32Array(total * 3) : null;
  let o = 0;
  for (const g of parts) {
    pos.set(g.attributes.position.array, o * 3);
    nor.set(g.attributes.normal.array, o * 3);
    if (hasCol) colA.set(g.attributes.color.array, o * 3);
    o += g.attributes.position.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  if (hasCol) out.setAttribute('color', new THREE.BufferAttribute(colA, 3));
  return out;
}
export { mergeGeos, Box };

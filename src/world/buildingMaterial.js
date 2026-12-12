import {
  Fn, If, Loop, Break, vec2, vec3, float, int, abs, min, max, mix, clamp, step, smoothstep, fract, floor, sqrt, pow, sin, atan, length,
  normalize, dot, reflect, select, fwidth, dFdx, dFdy, attribute, positionWorld, positionGeometry, normalWorldGeometry, cameraPosition,
} from 'three/tsl';
import { worldUniforms } from './materials.js';
import { facadeUniforms, groundUniforms } from './facadeTextures.js';
import { shadedMaterial, hash21, noise2, fbm3, band, hue2rgb } from '../render/tsl.js';

/**
 * Facade material shared by every building box in the city (instanced, axis-aligned unit boxes).
 * Everything is derived from world / box-local position and per-instance attributes:
 *   aStyle = (floorHeight, columnWidth, type, seed), aScale = box size, aColor = base colour
 *   type: 0 punched stone, 1 glass curtain wall, 2 ribbon windows, 3 brick, 4 plain/trim, 5 industrial,
 *         10+L photographed facade layer L
 * Photographed facades: parallax occlusion on the scanned height field, glass from the scan's mask
 * and interior-mapped rooms behind every window (walls, floor, ceiling, furniture, lights, people).
 * Procedural facades: window recesses with parallax reveals, interior-mapped rooms, blinds and
 * curtains, brick / stone / panel / corrugated walls, weathering, storefronts with lit signs.
 * Roofs: scanned membranes, gravel ballast, drains, walkway pads, helipads.
 */

const U = worldUniforms;

// ------------------------------------------------------------------ interior mapping
/**
 * Ray-cast a virtual room behind a window. rd is the view ray in face space (x along the wall,
 * y up, z out of the wall, rd.z < 0); p2 is the entry point on the glass in metres within the room.
 */
const roomInterior = Fn(([p2, rd_in, size, depth, rid, seed, lit, lightCol, office, time, interiorAmb]) => {
  const d = vec3(rd_in).toVar();
  d.x.assign(select(abs(d.x).lessThan(1e-4), float(1e-4), d.x));
  d.y.assign(select(abs(d.y).lessThan(1e-4), float(1e-4), d.y));
  const p = vec3(p2, 0.0);
  const tx = select(d.x.greaterThan(0.0), size.x.sub(p.x).div(d.x), p.x.negate().div(d.x));
  const ty = select(d.y.greaterThan(0.0), size.y.sub(p.y).div(d.y), p.y.negate().div(d.y));
  const tz = depth.div(max(d.z.negate(), 1e-3));
  const t = min(tx, min(ty, tz)).toVar();
  const r1 = hash21(rid.add(seed.mul(17.0))), r2 = hash21(rid.mul(1.37).add(5.1)), r3 = hash21(rid.mul(2.11).add(9.7));
  const wallC = mix(mix(vec3(0.78, 0.75, 0.68), mix(vec3(0.5, 0.6, 0.68), vec3(0.8, 0.62, 0.5), r2), r1.mul(0.7)), vec3(0.82, 0.83, 0.82), office);
  const floorC = mix(mix(vec3(0.36, 0.25, 0.17), vec3(0.45, 0.44, 0.46), step(0.55, r3)), vec3(0.3, 0.32, 0.36), office);
  const c = vec3(0.0).toVar();
  const shade = float(1.0).toVar();
  const surf = int(0).toVar(); // 0 back wall, 1 floor, 2 ceiling, 3 side wall, 4 furniture, 5 person
  If(t.equal(tz), () => {
    surf.assign(0);
  }).ElseIf(t.equal(ty), () => {
    surf.assign(select(d.y.lessThan(0.0), int(1), int(2)));
  }).Else(() => {
    surf.assign(3);
  });
  const h = p.add(d.mul(t)).toVar();
  If(surf.equal(0), () => {
    const bp = h.xy.div(size);
    const art = band(bp.x, r2.mul(0.3).add(0.25), r2.mul(0.3).add(0.45), 0.01).mul(band(bp.y, 0.45, 0.7, 0.01)).mul(step(0.4, r3));
    const door = band(bp.x, 0.72, 0.9, 0.01).mul(step(bp.y, 0.72)).mul(step(r1, 0.5));
    // office back walls: a glass partition with a corridor beyond
    const part = office.mul(step(0.5, r2)).mul(band(bp.y, 0.05, 0.92, 0.01));
    c.assign(mix(mix(wallC, mix(vec3(0.15, 0.25, 0.45), vec3(0.65, 0.3, 0.18), r1), art.mul(0.85)), wallC.mul(0.55), door));
    c.assign(mix(c, vec3(0.55, 0.6, 0.62), part.mul(0.6)));
    shade.assign(0.85);
  }).ElseIf(surf.equal(1), () => {
    // floorboards / carpet tiles with a rug
    const fp = vec2(h.x, h.z.negate());
    const boards = step(0.04, fract(fp.x.div(0.18))).mul(0.12).add(0.88);
    const rug = band(fp.x, size.x.mul(0.2), size.x.mul(0.8), 0.02).mul(band(fp.y, depth.mul(0.25), depth.mul(0.7), 0.02)).mul(step(0.45, r2)).mul(office.oneMinus());
    c.assign(mix(floorC.mul(mix(boards, float(1.0), office)), mix(vec3(0.5, 0.18, 0.14), vec3(0.2, 0.28, 0.4), r3), rug.mul(0.8)));
    shade.assign(0.65);
  }).ElseIf(surf.equal(2), () => {
    // ceiling tiles in offices
    const cp = fract(vec2(h.x, h.z).div(0.6));
    const grid = band(cp.x, 0.03, 0.97, 0.01).mul(band(cp.y, 0.03, 0.97, 0.01));
    c.assign(vec3(0.86, 0.86, 0.84).mul(mix(float(1.0), grid.mul(0.12).add(0.88), office)));
    shade.assign(1.0);
  }).Else(() => {
    c.assign(wallC.mul(0.92));
    shade.assign(0.78);
  });
  // furniture block (desk / sofa / cabinet)
  const fmin = vec3(size.x.mul(r1.mul(0.35).add(0.1)), 0.0, depth.mul(r2.mul(0.3).add(0.55)).negate());
  const fmax = fmin.add(vec3(size.x.mul(r2.mul(0.25).add(0.28)), size.y.mul(r3.mul(0.22).add(0.22)), depth.mul(r1.mul(0.2).add(0.2))));
  const t0 = fmin.sub(p).div(d), t1 = fmax.sub(p).div(d);
  const tmn = min(t0, t1), tmx = max(t0, t1);
  const tn = max(max(tmn.x, tmn.y), tmn.z), tf = min(min(tmx.x, tmx.y), tmx.z);
  If(tn.lessThan(tf).and(tn.greaterThan(0.0)).and(tn.lessThan(t)), () => {
    t.assign(tn);
    h.assign(p.add(d.mul(tn)));
    c.assign(mix(vec3(0.13, 0.12, 0.12), mix(vec3(0.42, 0.33, 0.25), vec3(0.25, 0.32, 0.42), r3), r2));
    shade.assign(select(abs(h.y.sub(fmax.y)).lessThan(0.02), float(0.85), float(0.55)));
    surf.assign(4);
  });
  // occasional occupant: a silhouette standing in the room
  const r4 = hash21(rid.mul(3.7).add(1.9));
  If(r4.lessThan(0.22), () => {
    const zp = depth.mul(r4.mul(1.2).add(0.3)).negate();
    const tp = zp.div(d.z);
    If(tp.greaterThan(0.0).and(tp.lessThan(t)), () => {
      const hp = p.add(d.mul(tp));
      const cx = size.x.mul(hash21(rid.add(7.7)).mul(0.6).add(0.2)).add(sin(time.mul(0.3).add(r4.mul(40.0))).mul(0.25));
      const lx = hp.x.sub(cx);
      const tall = r4.mul(0.9).add(1.6);
      const head = length(vec2(lx, hp.y.sub(tall.sub(0.12)))).lessThan(0.12);
      const body = abs(lx).lessThan(mix(0.12, 0.22, smoothstep(tall.sub(0.25), tall.sub(0.5), hp.y))).and(hp.y.lessThan(tall.sub(0.22))).and(hp.y.greaterThan(0.0));
      If(head.or(body), () => {
        t.assign(tp);
        h.assign(hp);
        c.assign(mix(vec3(0.12, 0.1, 0.09), mix(vec3(0.35, 0.22, 0.18), vec3(0.2, 0.25, 0.35), r2), step(0.5, r1)));
        shade.assign(0.6);
        surf.assign(5);
      });
    });
  });
  const depthK = clamp(h.z.negate().div(depth), 0.0, 1.0);
  const col = c.mul(interiorAmb).mul(shade).mul(mix(1.1, 0.4, depthK)).toVar();
  // artificial light: ceiling panel + pool of light below it
  const lp = vec2(h.x.sub(size.x.mul(0.5)), h.z.add(depth.mul(0.5))).div(vec2(size.x.mul(0.3), depth.mul(0.22)));
  const lamp = select(surf.equal(2), smoothstep(1.0, 0.85, max(abs(lp.x), abs(lp.y))), float(0.0));
  const isLow = surf.equal(1).or(surf.equal(4)).or(surf.equal(5));
  const pool = select(isLow, clamp(length(vec2(h.x.sub(size.x.mul(0.5)), h.z.add(depth.mul(0.5)))).div(depth.mul(0.8)), 0.0, 1.0).oneMinus(), float(0.0));
  // people are back-lit: darker against the lit room
  const rim = select(surf.equal(5), float(0.35), float(1.0));
  col.addAssign(lightCol.mul(lit).mul(c).mul(shade.mul(0.3).add(pool.mul(0.4))).mul(rim));
  col.addAssign(lightCol.mul(lit).mul(lamp).mul(1.1));
  return col;
}).setLayout({
  name: 'roomInterior', type: 'vec3',
  inputs: [
    { name: 'p2', type: 'vec2' }, { name: 'rd', type: 'vec3' }, { name: 'size', type: 'vec2' }, { name: 'depth', type: 'float' },
    { name: 'rid', type: 'vec2' }, { name: 'seed', type: 'float' }, { name: 'lit', type: 'float' }, { name: 'lightCol', type: 'vec3' },
    { name: 'office', type: 'float' }, { name: 'time', type: 'float' }, { name: 'interiorAmb', type: 'float' },
  ],
});

// ------------------------------------------------------------------ material
export function createBuildingMaterial() {
  const F = facadeUniforms, G = groundUniforms;
  return shadedMaterial({ roughness: 0.85, metalness: 0.0 }, (S) => {
    const style = attribute('aStyle', 'vec4');
    const BS = attribute('aScale', 'vec3');
    const base = attribute('aColor', 'vec3');
    const L3 = positionGeometry; // unit-box local position
    const W = positionWorld;
    const N = normalWorldGeometry;
    const floorH = style.x, colW = style.y, seed = style.w;
    const type = float(style.z).toVar();
    const yIn = L3.y.add(0.5).mul(BS.y); // height above this box's base
    const yTop = BS.y.sub(yIn); // distance to this box's top
    const boxBase = W.y.sub(yIn);
    const onGround = boxBase.lessThan(0.6);
    const onGroundF = select(onGround, float(1.0), float(0.0));
    const bnoise = fbm3(W.xz.mul(0.05).add(W.y.mul(0.03)).add(seed.mul(13.0)));
    const albedo = vec3(base).toVar();
    const V = normalize(W.sub(cameraPosition));

    // facade frame (only meaningful on walls)
    const xFace = abs(N.x).greaterThan(0.5);
    const T = select(xFace, vec3(0.0, 0.0, N.x.negate()), vec3(N.z, 0.0, 0.0));
    const uLoc = select(xFace, L3.z.negate().mul(N.x), L3.x.mul(N.z));
    const wFace = select(xFace, BS.z, BS.x);
    const uf = uLoc.add(0.5).mul(wFace); // metres along the face from its left edge
    const edgeD = min(uf, wFace.sub(uf));
    const rd = vec3(dot(V, T), V.y, dot(V, N)); // face-space view ray
    const faceSeed = seed.add(select(xFace, float(0.37), float(0.0))).add(N.x.add(N.z).mul(0.11));

    const store = onGround.and(W.y.lessThan(4.7)).and(type.lessThan(4.5).or(type.greaterThan(9.5))).and(wFace.greaterThan(6.0));
    const isPhoto = type.greaterThan(9.5).and(store.not()).and(F.uFacReady.greaterThan(0.5));

    If(N.y.greaterThan(0.5), () => {
      // ---------------------------------------------------------------- roofs
      const rp = W.xz;
      const rtype = fract(seed.mul(5.31));
      const rc = select(rtype.lessThan(0.4), vec3(0.12, 0.12, 0.125), select(rtype.lessThan(0.65), vec3(0.22, 0.205, 0.185), select(rtype.lessThan(0.85), vec3(0.085, 0.085, 0.09), vec3(0.34, 0.345, 0.35)))).toVar();
      const rq = L3.xz.mul(BS.xz); // metres from the box centre
      const rs = select(fract(seed.mul(17.3)).lessThan(0.5), rq.yx, rq);
      // membrane sheets with lapped seams
      const sheetW = step(0.5, fract(seed.mul(7.7))).mul(1.5).add(1.5);
      const shx = rs.x.div(sheetW);
      const lap = band(fract(shx), 0.0, 0.97, fwidth(shx).add(0.005)).oneMinus();
      const sheetId = floor(shx);
      const gravel = noise2(rp.mul(6.0)).mul(0.5).add(noise2(rp.mul(23.0)).mul(0.5));
      const ballast = step(0.4, rtype).mul(step(rtype, 0.65));
      rc.mulAssign(mix(hash21(vec2(sheetId, seed)).mul(0.12).add(0.92), gravel.mul(0.45).add(0.7), ballast));
      const bump = vec2(0.0).toVar();
      If(G.uGndReady.greaterThan(0.5), () => {
        // scanned roof surfaces: gravel ballast, grey membrane or dark concrete
        const RL = select(ballast.greaterThan(0.5), float(3.0), select(rtype.greaterThan(0.85).or(rtype.lessThan(0.4)), float(4.0), float(5.0)));
        const ruv = rs.div(select(ballast.greaterThan(0.5), float(1.6), float(3.2))).add(seed.mul(9.0));
        const rA = G.uGndA.sample(ruv).depth(RL), rN = G.uGndN.sample(ruv).depth(RL);
        const tint = select(rtype.lessThan(0.4), vec3(0.55), select(rtype.greaterThan(0.85), vec3(0.85), vec3(0.75)));
        rc.assign(rA.rgb.mul(select(ballast.greaterThan(0.5), vec3(0.8), tint)).mul(hash21(vec2(sheetId, seed)).mul(0.12).add(0.9)));
        bump.assign(rN.rg.mul(2.0).sub(1.0).mul(select(ballast.greaterThan(0.5), float(1.2), float(0.6))));
      });
      rc.assign(mix(rc, rc.mul(1.12).add(0.008), lap.mul(ballast.oneMinus()).mul(smoothstep(0.02, 0.08, fwidth(shx)).oneMinus())));
      // ponding stains and dirt toward drains
      const pond = smoothstep(0.55, 0.75, fbm3(rp.mul(0.09).add(seed.mul(3.0))));
      rc.mulAssign(pond.mul(0.35).oneMinus());
      const stain = smoothstep(0.45, 0.8, fbm3(rp.mul(0.12).add(seed.mul(7.0))));
      rc.assign(mix(rc, rc.mul(vec3(0.7, 0.66, 0.6)), stain.mul(0.6)));
      // roof drains on a grid
      const dc = fract(rq.div(12.0).add(0.5)).sub(0.5).mul(12.0);
      const dr = length(dc);
      rc.assign(mix(rc, vec3(0.03), smoothstep(0.16, 0.2, dr).oneMinus()));
      rc.assign(mix(rc, rc.mul(0.55), smoothstep(0.2, 1.4, dr).oneMinus().mul(0.5)));
      // concrete walkway pads
      const padLine = step(abs(rs.y.sub(fract(seed.mul(5.1)).sub(0.5).mul(8.0))), 0.35);
      const pad = padLine.mul(band(fract(rs.x.div(0.75)), 0.06, 0.94, fwidth(rs.x.div(0.75)).add(0.01)));
      rc.assign(mix(rc, vec3(0.42, 0.41, 0.39).mul(gravel.mul(0.2).add(0.85)), pad.mul(step(0.3, fract(seed.mul(2.9))))));
      // helipad on tall towers
      If(W.y.greaterThan(150.0).and(min(BS.x, BS.z).greaterThan(20.0)).and(fract(seed.mul(3.3)).lessThan(0.5)), () => {
        const r = length(rq);
        const ring = band(r, 7.5, 8.1, 0.05);
        const aq = abs(rq);
        const Hm = band(aq.x, 1.4, 2.0, 0.04).mul(step(aq.y, 3.0)).add(band(aq.y, 0.0, 0.3, 0.04).mul(step(aq.x, 1.6)));
        rc.assign(mix(rc, vec3(0.42, 0.44, 0.45), step(r, 9.5).mul(0.6)));
        rc.assign(mix(rc, vec3(0.92, 0.9, 0.85), clamp(ring.add(Hm), 0.0, 1.0)));
        S.emis.addAssign(vec3(0.3, 1.0, 0.5).mul(step(0.6, fract(atan(rq.y, rq.x).mul(1.909)))).mul(band(r, 9.2, 9.6, 0.05)).mul(U.uNight).mul(2.0));
      });
      const edgeR = min(float(0.5).sub(abs(L3.x)).mul(BS.x), float(0.5).sub(abs(L3.z)).mul(BS.z));
      S.ao.assign(mix(0.5, 1.0, smoothstep(0.0, 1.8, edgeR)));
      If(BS.y.lessThan(2.5), () => {
        // parapet / cornice tops: stone coping
        rc.assign(base.mul(0.92));
        S.ao.assign(1.0);
      });
      albedo.assign(rc);
      S.rough.assign(mix(0.92, 0.45, pond.mul(ballast.oneMinus())));
      S.nrm.assign(normalize(vec3(bump.x, 1.0, bump.y)));
    }).ElseIf(N.y.lessThan(-0.5), () => {
      albedo.assign(base.mul(0.5));
    }).ElseIf(isPhoto, () => {
      photoFacade(S, { W, N, T, BS, base, rd, V, uf, wFace, floorH, type, seed, yIn, yTop, onGroundF, bnoise, albedo });
    }).Else(() => {
      proceduralFacade(S, {
        W, N, T, BS, base, rd, V, uf, wFace, edgeD, faceSeed, floorH, colW, type, seed, yIn, yTop, onGround, onGroundF, bnoise, store, albedo,
      });
    });
    return albedo;
  });
}

/** Photographed facade layer with parallax occlusion, scanned glass and interior-mapped rooms. */
function photoFacade(S, P) {
  const { W, N, T, BS, rd, V, uf, wFace, floorH, type, seed, yIn, yTop, onGroundF, bnoise, albedo } = P;
  const F = facadeUniforms;
  const L = floor(type.sub(10.0).add(0.5));
  const lm = F.uFacMeta.element(int(L));
  const rows = lm.x, cols = lm.y;
  const tileM = rows.mul(floorH); // square tile, rows floors high
  const bayW = tileM.div(cols);
  const nBay = max(1.0, floor(wFace.div(bayW).add(0.5))); // whole bays: piers land on the corners
  const uv0 = vec2(
    uf.div(wFace).mul(nBay).div(cols).add(lm.z).add(floor(seed.mul(13.0)).div(cols)),
    W.y.sub(4.7).div(tileM).add(lm.w).add(floor(fract(seed.mul(7.3)).mul(rows)).div(rows))
  );
  const uv = vec2(uv0).toVar();
  const duvx = dFdx(uv0), duvy = dFdy(uv0);
  const foot = max(length(duvx), length(duvy));
  // parallax occlusion on the scanned height field (windows sit ~0.3 m behind the piers)
  const near = smoothstep(0.0015, 0.006, foot).oneMinus();
  If(near.greaterThan(0.0), () => {
    const STEPS = 14;
    const depthUV = float(0.32).div(tileM);
    const dir = vec2(rd.x, rd.y).div(max(rd.z.negate(), 0.2)).mul(depthUV).div(STEPS);
    const cur = float(1.0).toVar();
    const pp = vec2(uv0).toVar();
    const hh = float(F.uFacN.sample(pp).depth(L).grad(duvx, duvy).b).toVar();
    const prevH = float(hh).toVar(), prevCur = float(1.0).toVar();
    Loop(STEPS, () => {
      If(hh.greaterThanEqual(cur), () => {
        Break();
      });
      prevH.assign(hh);
      prevCur.assign(cur);
      pp.addAssign(dir);
      cur.subAssign(1.0 / STEPS);
      hh.assign(F.uFacN.sample(pp).depth(L).grad(duvx, duvy).b);
    });
    // refine between the last two layers
    const a = hh.sub(cur), b = prevH.sub(prevCur);
    const tt = clamp(a.div(a.sub(b).add(1e-5)), 0.0, 1.0);
    uv.assign(mix(uv0, mix(pp, pp.sub(dir), tt), near));
  });
  const tA = F.uFacA.sample(uv).depth(L).grad(duvx, duvy);
  const tN = F.uFacN.sample(uv).depth(L).grad(duvx, duvy);
  const tR = F.uFacR.sample(uv).depth(L).grad(duvx, duvy);
  const c = vec3(tA.rgb).toVar();
  const glassM = tR.g;
  // break up tiling: large-scale tone shifts, rain streaks, soot near the street and the roofline
  const tone = bnoise.mul(0.26).add(0.86);
  const streakT = smoothstep(0.55, 0.95, noise2(vec2(uf.mul(0.9).add(seed.mul(31.0)), W.y.mul(0.04))));
  const soot = onGroundF.mul(smoothstep(4.7, 12.0, W.y).oneMinus()).mul(0.25).add(smoothstep(0.0, 3.0, yTop).oneMinus().mul(0.18));
  c.mulAssign(mix(float(1.0), tone.mul(streakT.mul(0.2).oneMinus()).mul(soot.oneMinus()), glassM.oneMinus()));
  c.mulAssign(fract(seed.mul(5.7)).mul(0.3).add(0.85).mul(0.5).add(0.5)); // per-building variation
  // hue from the building's palette colour: cream limestone, red brick, cool grey concrete...
  const bl = max(dot(P.base, vec3(0.3, 0.59, 0.11)), 0.02);
  const hueT = clamp(P.base.div(bl), 0.55, 1.6);
  c.assign(mix(c, c.mul(hueT), glassM.oneMinus().mul(0.42)));
  // tangent-space normal: T = along the face, up = +Y
  const txy = tN.rg.mul(2.0).sub(1.0).mul(1.4);
  const tz = sqrt(max(0.05, dot(txy, txy).oneMinus()));
  const nW = normalize(T.mul(txy.x).add(vec3(0.0, txy.y, 0.0)).add(N.mul(tz)));
  // glass: specular from the scan, darkened when facing other buildings
  const Rw = reflect(V, nW);
  const e0 = clamp(float(55.0).sub(W.y).div(70.0), 0.0, 0.7);
  S.specOcc.assign(mix(float(1.0), mix(0.2, 1.0, smoothstep(e0.sub(0.08), e0.add(0.2), Rw.y)), glassM));
  S.rough.assign(mix(clamp(tR.r, 0.35, 1.0), clamp(tR.r.mul(0.5), 0.04, 0.16), glassM));
  S.metal.assign(glassM.mul(0.45));
  const fres = pow(clamp(dot(V, nW).negate(), 0.0, 1.0).oneMinus(), 4.0);

  // window grid of the scan: bays between piers, floors between spandrels
  const bx = uv.x.sub(lm.z).mul(cols), by = uv.y.sub(lm.w).mul(rows);
  const cellW = floor(vec2(bx, by));
  // night: offices light up in runs of windows along a floor, switched per building
  const run = max(1.0, floor(cols.div(6.0)));
  const grp = vec2(floor(cellW.x.div(run)), cellW.y).add(seed.mul(17.0));
  const litFrac = mix(0.12, 0.42, fract(seed.mul(3.1))).mul(noise2(vec2(cellW.y.mul(0.15), seed.mul(9.0))).mul(0.4).add(0.6));
  const on = step(hash21(grp.add(3.7)), litFrac);
  const lampC = mix(vec3(1.0, 0.72, 0.42), vec3(0.85, 0.9, 1.0), step(0.7, hash21(grp.add(9.1)))).mul(hash21(grp.add(1.3)).mul(0.5).add(0.75));
  const em = tR.b;
  // layers 0-7 are commercial / office scans, 8+ older residential blocks
  const office = select(type.lessThan(18.0), float(1.0), float(0.6));
  // rooms behind the glass (interior mapping), fading to the photo's own glass far away
  const farK = smoothstep(0.008, 0.02, foot);
  If(glassM.greaterThan(0.02).and(farK.lessThan(1.0)), () => {
    const roomSize = vec2(bayW, floorH);
    const p2 = vec2(fract(bx).mul(bayW), fract(by).mul(floorH));
    const depthR = clamp(bayW.mul(1.6), 3.5, 8.0);
    const lit = on.mul(mix(0.25, 1.0, U.uNight));
    const room = roomInterior(p2, rd, roomSize, depthR, cellW.add(seed.mul(31.0)), seed, lit, lampC, office, U.uTime, U.uInterior);
    // the scan's glass colour is mostly reflection: keep it as a tint over the room
    const trans = fres.mul(0.75).oneMinus().mul(farK.oneMinus());
    S.emis.addAssign(room.mul(glassM).mul(trans).mul(0.85));
    c.assign(mix(c, c.mul(0.55), glassM.mul(trans)));
  });
  // far away the photographed glass and lit windows carry the look
  S.emis.addAssign(c.mul(glassM).mul(U.uInterior).mul(0.35).mul(hash21(cellW.add(seed.mul(17.0))).mul(0.8).add(0.6)).mul(fres.oneMinus()).mul(farK));
  S.emis.addAssign(lampC.mul(em).mul(on).mul(U.uNight).mul(0.75).mul(fres.mul(0.6).oneMinus()).mul(farK.mul(0.7).add(0.3)));
  // unlit offices still glow faintly (corridor lights, screens)
  S.emis.addAssign(vec3(0.5, 0.6, 0.8).mul(em).mul(on.oneMinus()).mul(U.uNight).mul(0.03));
  S.ao.assign(mix(0.5, 1.0, smoothstep(0.0, 5.0, yIn.add(onGroundF.oneMinus().mul(4.7)))));
  If(yTop.lessThan(1.4).and(BS.y.greaterThan(6.0)), () => {
    S.ao.mulAssign(mix(0.72, 1.0, smoothstep(0.7, 1.4, yTop)));
  });
  albedo.assign(c);
  S.nrm.assign(nW);
}

/** Procedural facades (stone, curtain wall, ribbon, brick, plain, industrial) and every storefront. */
function proceduralFacade(S, P) {
  const { W, N, T, BS, base, rd, V, uf, wFace, edgeD, faceSeed, floorH, colW, seed, yIn, yTop, onGround, onGroundF, bnoise, store, albedo } = P;
  const type = P.type;
  If(store.and(type.greaterThan(9.5)), () => {
    type.assign(0.0); // photographed buildings use the procedural shopfront
  });
  const tIs = (a, b) => type.greaterThan(a).and(type.lessThan(b));
  const isStone = type.lessThan(0.5), isCurtain = tIs(0.5, 1.5), isRibbon = tIs(1.5, 2.5), isBrick = tIs(2.5, 3.5), isPlain = tIs(3.5, 4.5), isInd = type.greaterThan(4.5);
  const F1 = (b) => select(b, float(1.0), float(0.0));
  // thin relief pieces (pilasters, slabs, belt courses) are trim, not walls with windows
  const trim = min(BS.x, BS.z).lessThan(0.75).or(BS.y.lessThan(0.6));

  // fit an integer number of window columns to the face
  const nCol = max(1.0, floor(wFace.div(colW).add(0.5)));
  const cw = wFace.div(nCol);
  // storefront bays
  const nb = max(1.0, floor(wFace.div(4.2)));
  const bw = wFace.div(nb);
  const bu = uf.div(bw);
  const storeCell = vec2(bu, W.y.sub(0.45).div(3.3));
  const sid = vec2(floor(bu), seed.mul(7.0).add(91.0));

  const cellSize = select(store, vec2(bw, 3.3), vec2(cw, floorH));
  const cell = select(store, storeCell, vec2(uf.div(cw), W.y.div(floorH)));
  const cid = floor(cell);
  const cf = select(store, vec2(fract(bu), storeCell.y), fract(cell));
  const aa = fwidth(cell).mul(0.75).add(1e-4);
  const far = smoothstep(0.22, 0.6, max(aa.x, aa.y));

  // window layout per facade type
  const wmin = vec2(0.2, 0.28).toVar(), wmax = vec2(0.8, 0.86).toVar();
  const recess = float(0.22).toVar(), cover = float(0.3).toVar(), office = float(0.0).toVar();
  If(isStone, () => {
    const wx = fract(seed.mul(9.1)).mul(0.05).add(0.2);
    wmin.assign(vec2(wx, 0.26));
    wmax.assign(vec2(wx.oneMinus(), 0.84));
    recess.assign(0.24);
    cover.assign(0.34);
  }).ElseIf(isCurtain, () => {
    wmin.assign(vec2(0.025, 0.14));
    wmax.assign(vec2(0.975, 0.985));
    recess.assign(0.03);
    cover.assign(0.82);
    office.assign(1.0);
  }).ElseIf(isRibbon, () => {
    wmin.assign(vec2(-0.2, 0.32));
    wmax.assign(vec2(1.2, 0.88));
    recess.assign(0.1);
    cover.assign(0.56);
    office.assign(1.0);
  }).ElseIf(isBrick, () => {
    wmin.assign(vec2(0.3, 0.3));
    wmax.assign(vec2(0.7, 0.8));
    recess.assign(0.2);
    cover.assign(0.2);
  }).ElseIf(isPlain, () => {
    wmin.assign(vec2(3.0));
    wmax.assign(vec2(3.0));
    recess.assign(0.0);
    cover.assign(0.0);
  }).Else(() => {
    wmin.assign(vec2(0.1, 0.5));
    wmax.assign(vec2(0.9, 0.9));
    recess.assign(0.12);
    cover.assign(0.24);
    office.assign(0.5);
  });
  If(store, () => {
    const pil = float(0.32).div(bw);
    wmin.assign(vec2(pil, 0.0));
    wmax.assign(vec2(pil.oneMinus(), 1.0));
    recess.assign(0.18);
  });
  const signBand = select(store, band(W.y, 3.85, 4.55, 0.02).mul(band(fract(bu), 0.04, 0.96, 0.01)), float(0.0));
  // ribbon windows stop short of the building corners
  const inPier = isRibbon.and(edgeD.lessThan(0.5)).and(store.not());

  // ---------------------------------------------------------------- wall surface
  const wall = vec3(base).toVar();
  If(store.and(P.type.greaterThan(9.5)), () => {
    wall.assign(mix(base, vec3(0.5, 0.48, 0.45), 0.45));
  });
  const wallRough = float(0.88).toVar();
  const wN = vec3(N).toVar();
  If(isBrick, () => {
    // running-bond brick
    const bp0 = vec2(uf, W.y).div(vec2(0.23, 0.077));
    const bp = vec2(bp0.x.add(floor(bp0.y).mod(2.0).mul(0.5)), bp0.y);
    const bid = floor(bp), bfr = fract(bp);
    const baa = fwidth(bp0).add(1e-4);
    const mortar = band(bfr.x, 0.06, 0.97, baa.x).mul(band(bfr.y, 0.12, 0.95, baa.y)).oneMinus();
    const bfar = smoothstep(0.3, 0.8, max(baa.x, baa.y));
    const bc = mix(base.mul(hash21(bid.add(seed)).mul(0.36).add(0.82)), vec3(0.72, 0.7, 0.66), mortar.mul(0.75));
    wall.assign(mix(bc, base.mul(1.02), bfar));
  }).ElseIf(isPlain.and(trim), () => {
    // relief trim (pilasters, slabs, belt courses): smooth dressed stone, horizontal joints only
    const yc = W.y.div(0.9);
    const jy = band(fract(yc), 0.025, 1.0, fwidth(yc).add(0.01)).oneMinus();
    wall.mulAssign(mix(jy.mul(0.1), float(0.0), smoothstep(0.08, 0.3, fwidth(yc))).oneMinus());
    wall.mulAssign(hash21(vec2(floor(yc), seed)).mul(0.05).add(0.975));
    wallRough.assign(0.8);
  }).ElseIf(isStone.or(isPlain), () => {
    // dressed stone / precast panels
    // ashlar courses: joints follow the window bays so narrow piers never zig-zag
    const yc = W.y.div(0.75);
    const jy = band(fract(yc), 0.03, 1.0, fwidth(yc).add(0.01)).oneMinus();
    const bayU = uf.div(cw);
    const jx = band(fract(bayU.add(0.5)), 0.006, 1.0, fwidth(bayU).add(0.004)).oneMinus();
    const jfar = smoothstep(0.05, 0.18, fwidth(yc));
    wall.mulAssign(mix(max(jx, jy).mul(0.12), float(0.0), jfar).oneMinus());
    wall.mulAssign(mix(hash21(vec2(floor(bayU.add(0.5)), floor(yc)).add(seed)).mul(0.1).add(0.95), float(1.0), jfar));
  }).ElseIf(isInd, () => {
    // corrugated cladding above a masonry base
    const rib = sin(uf.mul(6.2831 / 0.2));
    const rfar = smoothstep(0.05, 0.2, fwidth(uf.div(0.2)));
    wN.assign(normalize(N.add(T.mul(rib).mul(0.22).mul(rfar.oneMinus()))));
    wallRough.assign(0.6);
    If(W.y.lessThan(3.0).and(onGround), () => {
      wall.assign(base.mul(0.75));
    });
  }).ElseIf(isRibbon, () => {
    const yc = W.y.div(floorH);
    const seamY = band(fract(yc), 0.015, 0.985, fwidth(yc).add(0.003)).oneMinus();
    wall.mulAssign(seamY.mul(0.15).oneMinus());
  });
  // weathering: large-scale blotches, rain streaks below openings, street grime
  wall.mulAssign(bnoise.mul(0.28).add(0.86));
  const streak = select(trim, float(0.0), noise2(vec2(uf.mul(1.7).add(seed.mul(31.0)), W.y.mul(0.05))).mul(smoothstep(0.55, 0.0, abs(cf.x.sub(0.5)))).mul(far.mul(0.6).oneMinus()));
  wall.mulAssign(smoothstep(0.55, 0.95, streak).mul(0.22).oneMinus());
  wall.mulAssign(mix(float(1.0), mix(0.62, 1.0, smoothstep(0.0, 2.8, W.y)), onGroundF));
  // floor slab band & window sill / lintel (stone and brick)
  If(isStone.or(isBrick).and(store.not()), () => {
    const sill = band(cf.y, wmin.y.sub(0.05), wmin.y, aa.y).mul(band(cf.x, wmin.x.sub(0.04), wmax.x.add(0.04), aa.x));
    const lintel = band(cf.y, wmax.y, wmax.y.add(0.06), aa.y).mul(band(cf.x, wmin.x.sub(0.03), wmax.x.add(0.03), aa.x));
    const stone = mix(base, vec3(0.83, 0.8, 0.74), select(isBrick, float(0.8), float(0.35)));
    wall.assign(mix(wall, stone.mul(bnoise.mul(0.1).add(0.9)), clamp(sill.add(lintel), 0.0, 1.0).mul(far.oneMinus())));
    If(sill.greaterThan(0.5), () => {
      wN.assign(normalize(N.add(vec3(0.0, 0.6, 0.0))));
    });
  });
  // cornice / coping band at the top of each box
  If(yTop.lessThan(0.7).and(BS.y.greaterThan(6.0)), () => {
    wall.mulAssign(0.82);
    wN.assign(normalize(N.add(vec3(0.0, -0.3, 0.0))));
  });
  // quoins on stone and brick corners
  If(isStone.or(isBrick).and(edgeD.lessThan(0.9)).and(store.not()), () => {
    const qw = select(fract(W.y.div(0.9)).greaterThan(0.5), float(0.9), float(0.55));
    wall.assign(mix(wall, vec3(0.8, 0.77, 0.7).mul(bnoise.mul(0.1).add(0.9)), step(edgeD, qw).mul(far.oneMinus()).mul(0.85)));
  });

  // ---------------------------------------------------------------- windows
  const col = vec3(wall).toVar();
  S.rough.assign(wallRough);
  If(type.lessThan(4.5).and(inPier.not()), () => {
    const open0 = band(cf.x, wmin.x, wmax.x, aa.x).mul(band(cf.y, wmin.y, wmax.y, aa.y));
    // parallax: the glass sits 'recess' metres behind the wall plane
    const off = rd.xy.div(max(rd.z.negate(), 0.05)).mul(recess).div(cellSize);
    const pg = cell.add(off);
    const gid = floor(pg);
    const gf = fract(pg);
    const glass0 = clamp(band(gf.x, wmin.x, wmax.x, aa.x).mul(band(gf.y, wmin.y, wmax.y, aa.y))
      .mul(step(abs(gid.x.sub(cid.x)).add(abs(gid.y.sub(cid.y))), 0.5).add(F1(isRibbon))), 0.0, 1.0);
    const reveal = mix(open0.mul(glass0.oneMinus()), float(0.0), far);
    const open = mix(open0, cover, far);
    const glass = mix(glass0.mul(open), cover, far);

    // per-window / per-cluster lighting state
    const litFrac = U.uNight.mul(0.26).add(0.06);
    const rnd = hash21(gid.add(faceSeed.mul(37.17)));
    const litW = step(litFrac.oneMinus(), rnd);
    // far away: lights grouped by floor runs so distant towers read as speckled bands, not noise
    const clId = vec2(floor(gid.x.div(5.0)), gid.y);
    const clusterLit = litFrac.mul(hash21(clId.add(faceSeed.mul(3.1))).mul(1.6).add(0.2)).mul(0.8);
    const lit = mix(litW, clamp(clusterLit, 0.0, 1.0), far).mul(mix(0.3, 1.0, U.uNight)).toVar();
    const tintR = hash21(gid.mul(1.7).add(seed));
    const lightCol = select(office.greaterThan(0.5),
      mix(vec3(1.0, 0.9, 0.76), vec3(0.8, 0.9, 1.0), step(0.68, tintR)),
      mix(vec3(1.0, 0.66, 0.36), vec3(1.0, 0.82, 0.58), step(0.6, tintR))).toVar();
    If(tintR.greaterThan(0.93).and(office.lessThan(0.5)), () => {
      // a TV flickering in the room
      lightCol.assign(vec3(0.45, 0.6, 1.0).mul(sin(U.uTime.mul(11.0).add(rnd.mul(40.0))).mul(sin(U.uTime.mul(3.7).add(rnd.mul(9.0)))).mul(0.25).add(0.75)));
    });
    If(store, () => {
      lit.assign(step(0.15, rnd).mul(U.uNight.mul(0.25).add(0.55)));
      lightCol.assign(vec3(1.0, 0.9, 0.76));
    });

    // glass colour
    const tinted = F1(isCurtain);
    // curtain walls take their glass tint from the building colour; panels vary slightly
    const panelV = hash21(gid.add(seed.mul(9.0))).mul(0.16).add(0.92);
    const tint = select(isCurtain, base.mul(panelV), mix(mix(mix(vec3(0.16, 0.26, 0.3), vec3(0.24, 0.3, 0.28), fract(seed.mul(7.13))), vec3(0.32, 0.26, 0.18), step(0.78, fract(seed.mul(3.7)))), vec3(0.1, 0.16, 0.26), step(0.88, fract(seed.mul(5.9)))));
    const interior = vec3(0.0).toVar();
    If(far.lessThan(0.99).and(glass.greaterThan(0.01)), () => {
      const depth = select(store, float(6.0), clamp(cellSize.x.mul(1.5), 3.0, 7.5));
      const px = select(isRibbon, gf.x.mul(cellSize.x), gf.x.sub(wmin.x).div(wmax.x.sub(wmin.x)).mul(cellSize.x));
      const p2 = vec2(px, gf.y.mul(cellSize.y));
      interior.assign(roomInterior(p2, rd, cellSize, depth, gid.add(seed), seed, lit, lightCol, office, U.uTime, U.uInterior));
      // blinds / curtains
      const wy = gf.y.sub(wmin.y).div(wmax.y.sub(wmin.y));
      const wx = gf.x.sub(wmin.x).div(wmax.x.sub(wmin.x));
      const br = hash21(gid.mul(3.1).add(faceSeed));
      const blindF = select(br.lessThan(0.45), float(0.0), br.sub(0.45).mul(1.5));
      const blinds = step(blindF.oneMinus(), wy).mul(tinted.mul(0.5).oneMinus()).mul(F1(store.not()));
      const slat = step(0.5, fract(wy.mul(cellSize.y).mul(0.6).div(0.07))).mul(0.2).add(0.8);
      const blindC = mix(vec3(0.86, 0.84, 0.78), vec3(0.75, 0.78, 0.8), office).mul(slat);
      const blindLit = blindC.mul(lightCol.mul(lit).mul(wy.mul(0.09).add(0.05)).mul(br.mul(0.6).add(0.7)).add(U.uInterior.mul(0.9)));
      interior.assign(mix(interior, blindLit, blinds));
      If(office.lessThan(0.5).and(store.not()), () => {
        const cr = hash21(gid.mul(5.7).add(faceSeed));
        const cwid = cr.mul(0.18).add(0.12);
        const curt = band(wx, cwid, cwid.oneMinus(), 0.01).oneMinus().mul(step(0.4, cr));
        const curtC = mix(vec3(0.7, 0.62, 0.5), mix(vec3(0.55, 0.2, 0.18), vec3(0.3, 0.4, 0.5), cr), step(0.7, cr)).mul(sin(wx.mul(60.0)).mul(0.15).add(0.85));
        interior.assign(mix(interior, curtC.mul(lightCol.mul(lit).mul(0.3).add(U.uInterior.mul(0.8))), curt));
      });
    });
    const farInterior = vec3(0.5, 0.48, 0.45).mul(U.uInterior).mul(0.4).add(lightCol.mul(0.38).mul(lit));
    interior.assign(mix(interior, farInterior, far));
    interior.mulAssign(mix(1.0, 0.35, tinted));
    interior.mulAssign(select(store, mix(float(1.25), float(1.45), U.uNight), float(1.0)));
    // mullions
    const mull = float(0.0).toVar();
    If(isStone.or(isBrick), () => {
      const mx = band(gf.x, float(0.5).sub(float(0.06).div(cellSize.x)), float(0.5).add(float(0.06).div(cellSize.x)), aa.x);
      const my = band(gf.y, 0.62, float(0.62).add(float(0.08).div(cellSize.y)), aa.y);
      mull.assign(max(mx, my));
    }).ElseIf(isRibbon, () => {
      mull.assign(band(gf.x, float(0.06).div(cellSize.x), float(0.06).div(cellSize.x).oneMinus(), aa.x).oneMinus());
    }).ElseIf(isInd, () => {
      const pane = fract(vec2(gf.x.mul(cellSize.x).div(0.9), gf.y.mul(cellSize.y).div(0.6)));
      mull.assign(band(pane.x, 0.06, 0.94, fwidth(pane.x).add(0.01)).mul(band(pane.y, 0.08, 0.92, fwidth(pane.y).add(0.01))).oneMinus());
    });
    If(store, () => {
      const door = step(0.5, hash21(sid.add(2.0)));
      const m0 = clamp(band(gf.y, 0.68, 0.7, aa.y).add(band(gf.x, 0.04, 0.96, aa.x).oneMinus()), 0.0, 1.0);
      mull.assign(select(door.greaterThan(0.5), max(m0, band(gf.x, 0.49, 0.51, aa.x).mul(step(gf.y, 0.68))), m0));
    });
    If(isCurtain, () => {
      // curtain wall: thin mullions + spandrel band at each floor
      const spand = band(cf.y, wmin.y, 1.0, aa.y).oneMinus();
      col.assign(mix(tint.mul(0.45).add(0.04), vec3(0.2, 0.22, 0.24), spand.mul(far.oneMinus())));
    });
    mull.mulAssign(far.oneMinus());
    const frameC = select(isCurtain.or(isRibbon), vec3(0.18, 0.2, 0.22), mix(vec3(0.85, 0.84, 0.8), vec3(0.12, 0.12, 0.13), step(0.5, fract(seed.mul(11.3)))));
    // reveals (inner sides of the opening)
    const rn = select(gf.x.lessThan(wmin.x), T, select(gf.x.greaterThan(wmax.x), T.negate(), select(gf.y.greaterThan(wmax.y), vec3(0.0, -1.0, 0.0), vec3(0.0, 1.0, 0.0))));
    col.assign(mix(col, wall.mul(0.62), reveal));
    wN.assign(normalize(mix(wN, rn, reveal.mul(0.85))));
    // glass
    const gm = glass.mul(mull.oneMinus());
    col.assign(mix(col, mix(vec3(0.015), tint, tinted), gm));
    col.assign(mix(col, frameC, glass.mul(mull)));
    // street-canyon reflection occlusion: low floors mirror the buildings opposite, not the sky
    const Rw = reflect(V, normalize(wN));
    const e0 = clamp(float(55.0).sub(W.y).div(70.0), 0.0, 0.7);
    const skyVis = smoothstep(e0.sub(0.08), e0.add(0.2), Rw.y);
    S.specOcc.assign(mix(float(1.0), mix(select(store, float(0.55), float(0.18)), float(1.0), skyVis), gm));
    // curtain wall panels are slightly out of plane: breaks up reflections
    If(tinted.greaterThan(0.5), () => {
      const pr = hash21(gid.add(seed.mul(3.0))), pr2 = hash21(gid.add(seed.mul(5.0)).add(1.0));
      wN.assign(normalize(wN.add(T.mul(pr.sub(0.5)).add(vec3(0.0, pr2.sub(0.5), 0.0)).mul(0.05).mul(gm))));
    });
    S.emis.addAssign(interior.mul(gm));
    S.rough.assign(mix(mix(wallRough, hash21(gid.add(2.0)).mul(0.04).add(0.04), gm), float(0.45), glass.mul(mull)));
    S.metal.assign(mix(tinted.mul(0.65).mul(gm), float(0.6), glass.mul(mull).mul(F1(isCurtain.or(isRibbon)))));
  });

  // storefront sign band with lettering
  If(signBand.greaterThan(0.0), () => {
    const sh = hash21(sid.add(4.0));
    const sc = hue2rgb(sh);
    const dark = hash21(sid.add(7.0)).greaterThan(0.55);
    const lp = vec2(uf.sub(sid.x.mul(bw)).div(0.32), W.y.sub(3.9).div(0.6));
    const lx = fract(lp.x);
    const letter = step(0.15, lx).mul(step(lx, 0.85)).mul(band(lp.y, 0.18, 0.82, 0.02)).mul(step(0.3, hash21(vec2(floor(lp.x), sid.x.add(sh)))))
      .mul(band(lp.x, 1.5, bw.div(0.32).sub(1.5), 0.05));
    const boardC = select(dark, vec3(0.06), sc.mul(0.5).add(0.1));
    const textC = select(dark, sc, vec3(0.95));
    col.assign(mix(col, mix(boardC, textC, letter), signBand));
    S.emis.addAssign(mix(boardC.mul(0.3), textC.mul(select(dark, float(3.0), float(1.4))), letter).mul(signBand).mul(U.uNight.add(0.25)));
    S.rough.assign(mix(S.rough, 0.4, signBand));
  });

  // facade uplighting at night on some stone buildings
  If(isStone.and(fract(seed.mul(13.7)).greaterThan(0.6)).and(onGround), () => {
    const scallop = smoothstep(0.5, 0.0, abs(fract(uf.div(5.0)).sub(0.5))).mul(smoothstep(14.0, 0.0, W.y));
    S.emis.addAssign(wall.mul(vec3(1.0, 0.82, 0.6)).mul(scallop).mul(U.uNight).mul(0.55));
  });

  // ambient occlusion: contact with the ground / lower roof, and under cornices
  S.ao.assign(select(BS.y.lessThan(2.5).or(min(BS.x, BS.z).lessThan(1.0)), float(1.0), mix(0.6, 1.0, smoothstep(0.0, 4.5, yIn))));
  If(yTop.lessThan(1.4).and(BS.y.greaterThan(6.0)), () => {
    S.ao.mulAssign(mix(0.7, 1.0, smoothstep(0.7, 1.4, yTop)));
  });
  albedo.assign(col);
  S.nrm.assign(wN);
}

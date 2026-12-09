import * as THREE from 'three';
import { worldUniforms } from './materials.js';
import { facadeUniforms, FACADE_LAYERS, groundUniforms } from './facadeTextures.js';

/**
 * Facade material shared by every building box in the city (instanced, axis-aligned unit boxes).
 * Everything is derived procedurally from world/box-local position and a per-instance style:
 *   aStyle = (floorHeight, columnWidth, type, seed)
 *   type: 0 punched stone, 1 glass curtain wall, 2 ribbon windows, 3 brick, 4 plain/trim, 5 industrial
 * Features: window recesses with parallax reveals, interior-mapped rooms (walls, floor, ceiling,
 * furniture, ceiling lights), blinds and curtains, reflective tinted curtain walls with panel
 * distortion, brick / stone / panel / corrugated wall patterns, weathering streaks and grime,
 * storefronts with lit signs, roof membranes, analytic ambient occlusion and night lighting.
 */

const VERT_PARS = /* glsl */ `
attribute vec4 aStyle;
varying vec4 vStyle;
varying vec3 vWPos;
varying vec3 vWNorm;
varying vec3 vLocal;
varying vec3 vBScale;
`;

const VERT_MAIN = /* glsl */ `
{
  vec4 bwp = vec4(transformed, 1.0);
  vec3 bwn = objectNormal;
  vBScale = vec3(1.0);
  #ifdef USE_INSTANCING
    bwp = instanceMatrix * bwp;
    bwn = mat3(instanceMatrix) * bwn;
    vBScale = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
  #endif
  bwp = modelMatrix * bwp;
  vWPos = bwp.xyz;
  vWNorm = normalize(mat3(modelMatrix) * bwn);
  vLocal = position;
  vStyle = aStyle;
}
`;

const FRAG_PARS = /* glsl */ `
precision highp sampler2DArray;
uniform sampler2DArray uFacA;
uniform sampler2DArray uFacN;
uniform sampler2DArray uFacR;
uniform vec4 uFacMeta[${FACADE_LAYERS}];
uniform float uFacReady;
uniform sampler2DArray uGndA;
uniform sampler2DArray uGndN;
uniform float uGndReady;
vec2 gRoofBump = vec2(0.0);
uniform float uNight;
uniform float uTime;
uniform float uInterior;
varying vec4 vStyle;
varying vec3 vWPos;
varying vec3 vWNorm;
varying vec3 vLocal;
varying vec3 vBScale;

vec3 gNw;
float gRough = 0.9;
float gMetal = 0.0;
vec3 gEmis = vec3(0.0);
float gAO = 1.0;
float gSpecOcc = 1.0;

float bh21(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float bn2(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(bh21(i), bh21(i + vec2(1, 0)), f.x), mix(bh21(i + vec2(0, 1)), bh21(i + vec2(1, 1)), f.x), f.y); }
float bfbm(vec2 p) { return bn2(p) * 0.55 + bn2(p * 2.13 + 7.1) * 0.3 + bn2(p * 4.37 + 3.3) * 0.15; }
vec3 hue2rgb(float h) { return clamp(abs(fract(h + vec3(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0) - 1.0, 0.0, 1.0); }

// anti-aliased box mask on a 1D coordinate
float band(float x, float a, float b, float aa) { return smoothstep(a - aa, a + aa, x) * (1.0 - smoothstep(b - aa, b + aa, x)); }

// Interior mapping: rd is the view ray in face space (x right, y up, z out of the wall, rd.z < 0).
// p is the entry point on the glass plane in metres within the room [0..size].
vec3 roomInterior(vec2 p2, vec3 rd, vec2 size, float depth, vec2 rid, float seed, float lit, vec3 lightCol, float office) {
  vec3 p = vec3(p2, 0.0);
  vec3 d = rd;
  d.x = abs(d.x) < 1e-4 ? 1e-4 : d.x;
  d.y = abs(d.y) < 1e-4 ? 1e-4 : d.y;
  float tx = d.x > 0.0 ? (size.x - p.x) / d.x : -p.x / d.x;
  float ty = d.y > 0.0 ? (size.y - p.y) / d.y : -p.y / d.y;
  float tz = depth / max(-d.z, 1e-3);
  float t = min(tx, min(ty, tz));
  float r1 = bh21(rid + seed * 17.0), r2 = bh21(rid * 1.37 + 5.1), r3 = bh21(rid * 2.11 + 9.7);
  vec3 wallC = mix(vec3(0.78, 0.75, 0.68), mix(vec3(0.5, 0.6, 0.68), vec3(0.8, 0.62, 0.5), r2), r1 * 0.7);
  wallC = mix(wallC, vec3(0.82, 0.83, 0.82), office);
  vec3 floorC = mix(mix(vec3(0.36, 0.25, 0.17), vec3(0.45, 0.44, 0.46), step(0.55, r3)), vec3(0.3, 0.32, 0.36), office);
  vec3 ceilC = vec3(0.86, 0.86, 0.84);
  vec3 c;
  float shade;
  int surf;
  if (t == tz) { surf = 0; } else if (t == ty) { surf = d.y < 0.0 ? 1 : 2; } else { surf = 3; }
  vec3 h = p + d * t;
  if (surf == 0) {
    c = wallC;
    shade = 0.85;
    vec2 bp = h.xy / size;
    float art = band(bp.x, 0.25 + r2 * 0.3, 0.45 + r2 * 0.3, 0.01) * band(bp.y, 0.45, 0.7, 0.01) * step(0.4, r3);
    c = mix(c, mix(vec3(0.15, 0.25, 0.45), vec3(0.65, 0.3, 0.18), r1), art * 0.85);
    float door = band(bp.x, 0.72, 0.9, 0.01) * step(bp.y, 0.72) * step(r1, 0.5);
    c = mix(c, c * 0.55, door);
  } else if (surf == 1) {
    c = floorC;
    shade = 0.65;
  } else if (surf == 2) {
    c = ceilC;
    shade = 1.0;
  } else {
    c = wallC * 0.92;
    shade = 0.78;
  }
  // furniture block (desk / sofa / cabinet)
  vec3 fmin = vec3(size.x * (0.1 + 0.35 * r1), 0.0, -depth * (0.55 + 0.3 * r2));
  vec3 fmax = fmin + vec3(size.x * (0.28 + 0.25 * r2), size.y * (0.22 + 0.22 * r3), depth * (0.2 + 0.2 * r1));
  vec3 t0 = (fmin - p) / d, t1 = (fmax - p) / d;
  vec3 tmn = min(t0, t1), tmx = max(t0, t1);
  float tn = max(max(tmn.x, tmn.y), tmn.z), tf = min(min(tmx.x, tmx.y), tmx.z);
  if (tn < tf && tn > 0.0 && tn < t) {
    t = tn;
    h = p + d * tn;
    c = mix(vec3(0.13, 0.12, 0.12), mix(vec3(0.42, 0.33, 0.25), vec3(0.25, 0.32, 0.42), r3), r2);
    shade = abs(h.y - fmax.y) < 0.02 ? 0.85 : 0.55;
    surf = 4;
  }
  float depthK = clamp(-h.z / depth, 0.0, 1.0);
  vec3 col = c * uInterior * shade * mix(1.1, 0.4, depthK);
  // artificial light: ceiling panel + room glow
  float lamp = 0.0;
  if (surf == 2) {
    vec2 lp = vec2(h.x - size.x * 0.5, h.z + depth * 0.5) / vec2(size.x * 0.3, depth * 0.22);
    lamp = smoothstep(1.0, 0.85, max(abs(lp.x), abs(lp.y)));
  }
  float pool = (surf == 1 || surf == 4) ? 1.0 - clamp(length(vec2(h.x - size.x * 0.5, h.z + depth * 0.5)) / (depth * 0.8), 0.0, 1.0) : 0.0;
  col += lightCol * lit * c * (shade * 0.3 + pool * 0.4);
  col += lightCol * lit * lamp * 1.1;
  return col;
}

void bldShade(inout vec3 albedo) {
  vec3 N = normalize(vWNorm);
  gNw = N;
  float floorH = vStyle.x;
  float colW = vStyle.y;
  float type = vStyle.z;
  float seed = vStyle.w;
  vec3 base = albedo;
  float yIn = (vLocal.y + 0.5) * vBScale.y;      // height above this box's base
  float yTop = vBScale.y - yIn;                   // distance to this box's top
  float boxBase = vWPos.y - yIn;
  bool onGround = boxBase < 0.6;
  float bnoise = bfbm(vWPos.xz * 0.05 + vWPos.y * 0.03 + seed * 13.0);

  // ---------------------------------------------------------------- roofs
  if (N.y > 0.5) {
    vec2 rp = vWPos.xz;
    float rtype = fract(seed * 5.31);
    vec3 rc = rtype < 0.4 ? vec3(0.12, 0.12, 0.125) : rtype < 0.65 ? vec3(0.22, 0.205, 0.185) : rtype < 0.85 ? vec3(0.085, 0.085, 0.09) : vec3(0.34, 0.345, 0.35);
    vec2 rctr = vWPos.xz - vLocal.xz * vBScale.xz;
    vec2 rq = vWPos.xz - rctr;
    bool swapR = fract(seed * 17.3) < 0.5;
    vec2 rs = swapR ? rq.yx : rq;
    // membrane sheets with lapped seams
    float sheetW = 1.5 + 1.5 * step(0.5, fract(seed * 7.7));
    float sh = fract(rs.x / sheetW);
    float lap = 1.0 - band(sh, 0.0, 0.97, fwidth(rs.x / sheetW) + 0.005);
    float sheetId = floor(rs.x / sheetW);
    float gravel = bn2(rp * 6.0) * 0.5 + bn2(rp * 23.0) * 0.5;
    float ballast = step(0.4, rtype) * step(rtype, 0.65);
    rc *= mix(0.92 + 0.12 * bh21(vec2(sheetId, seed)), 0.7 + 0.45 * gravel, ballast);
    if (uGndReady > 0.5) {
      // scanned roof surfaces: gravel ballast, grey membrane or dark concrete
      float RL = ballast > 0.5 ? 3.0 : (rtype > 0.85 ? 4.0 : (rtype < 0.4 ? 4.0 : 5.0));
      vec2 ruv = rs / (ballast > 0.5 ? 1.6 : 3.2) + seed * 9.0;
      vec4 rA = texture(uGndA, vec3(ruv, RL)), rN = texture(uGndN, vec3(ruv, RL));
      vec3 tint = rtype < 0.4 ? vec3(0.55) : (rtype > 0.85 ? vec3(0.85) : vec3(0.75));
      rc = rA.rgb * (ballast > 0.5 ? vec3(0.8) : tint) * (0.9 + 0.12 * bh21(vec2(sheetId, seed)));
      gRoofBump = (rN.rg * 2.0 - 1.0) * (ballast > 0.5 ? 1.2 : 0.6);
    }
    rc = mix(rc, rc * 1.12 + 0.008, lap * (1.0 - ballast) * (1.0 - smoothstep(0.02, 0.08, fwidth(rs.x / sheetW))));
    // ponding stains and dirt toward drains
    float pond = smoothstep(0.55, 0.75, bfbm(rp * 0.09 + seed * 3.0));
    rc *= 1.0 - pond * 0.35;
    float stain = smoothstep(0.45, 0.8, bfbm(rp * 0.12 + seed * 7.0));
    rc = mix(rc, rc * vec3(0.7, 0.66, 0.6), stain * 0.6);
    // roof drains on a grid
    vec2 dc = (fract(rq / 12.0 + 0.5) - 0.5) * 12.0;
    float dr = length(dc);
    rc = mix(rc, vec3(0.03), 1.0 - smoothstep(0.16, 0.2, dr));
    rc = mix(rc, rc * 0.55, (1.0 - smoothstep(0.2, 1.4, dr)) * 0.5);
    // concrete walkway pads
    float padLine = step(abs(rs.y - (fract(seed * 5.1) - 0.5) * 8.0), 0.35);
    vec2 pf = fract(vec2(rs.x / 0.75, 0.5));
    float pad = padLine * band(pf.x, 0.06, 0.94, fwidth(rs.x / 0.75) + 0.01);
    rc = mix(rc, vec3(0.42, 0.41, 0.39) * (0.85 + 0.2 * gravel), pad * step(0.3, fract(seed * 2.9)));
    gRough = 0.92;
    // helipad on tall towers
    vec2 ctr = vWPos.xz - vLocal.xz * vBScale.xz;
    vec2 q = vWPos.xz - ctr;
    float minW = min(vBScale.x, vBScale.z);
    if (vWPos.y > 150.0 && minW > 20.0 && fract(seed * 3.3) < 0.5) {
      float r = length(q);
      float ring = band(r, 7.5, 8.1, 0.05);
      vec2 aq = abs(q);
      float H = (band(aq.x, 1.4, 2.0, 0.04) * step(aq.y, 3.0)) + band(aq.y, 0.0, 0.3, 0.04) * step(aq.x, 1.6);
      rc = mix(rc, vec3(0.42, 0.44, 0.45), step(r, 9.5) * 0.6);
      rc = mix(rc, vec3(0.92, 0.9, 0.85), clamp(ring + H, 0.0, 1.0));
      gEmis += vec3(0.3, 1.0, 0.5) * step(0.6, fract(atan(q.y, q.x) * 1.909)) * band(r, 9.2, 9.6, 0.05) * uNight * 2.0;
    }
    float edgeR = min((0.5 - abs(vLocal.x)) * vBScale.x, (0.5 - abs(vLocal.z)) * vBScale.z);
    gAO = mix(0.5, 1.0, smoothstep(0.0, 1.8, edgeR));
    if (vBScale.y < 2.5) { // parapet / cornice tops: stone coping
      rc = base * 0.92;
      gAO = 1.0;
    }
    albedo = rc;
    gRough = mix(0.92, 0.45, pond * (1.0 - ballast));
    gNw = normalize(vec3(gRoofBump.x, 1.0, gRoofBump.y));
    return;
  }
  if (N.y < -0.5) {
    albedo = base * 0.5;
    return;
  }

  // ---------------------------------------------------------------- facade frame
  bool xFace = abs(N.x) > 0.5;
  vec3 T = xFace ? vec3(0.0, 0.0, -N.x) : vec3(N.z, 0.0, 0.0);
  float uLoc = xFace ? -vLocal.z * N.x : vLocal.x * N.z;
  float wFace = xFace ? vBScale.z : vBScale.x;
  float uf = (uLoc + 0.5) * wFace;               // metres along the face from its left edge
  float edgeD = min(uf, wFace - uf);
  vec3 V = normalize(vWPos - cameraPosition);
  vec3 rd = vec3(dot(V, T), V.y, dot(V, N));       // face-space view ray
  float faceSeed = seed + (xFace ? 0.37 : 0.0) + (N.x + N.z) * 0.11;

  // fit an integer number of window columns to the face
  float nCol = max(1.0, floor(wFace / colW + 0.5));
  float cw = wFace / nCol;
  vec2 cellSize = vec2(cw, floorH);
  vec2 cell = vec2(uf / cw, vWPos.y / floorH);
  vec2 cid = floor(cell);
  vec2 cf = fract(cell);
  vec2 aa = fwidth(cell) * 0.75 + 1e-4;
  float far = smoothstep(0.22, 0.6, max(aa.x, aa.y));

  // window layout per facade type
  vec2 wmin = vec2(0.2, 0.28), wmax = vec2(0.8, 0.86);
  float recess = 0.22;
  float cover = 0.3;
  float office = 0.0;
  if (type < 0.5) { wmin = vec2(0.2 + 0.05 * fract(seed * 9.1), 0.26); wmax = vec2(1.0 - wmin.x, 0.84); recess = 0.24; cover = 0.34; }
  else if (type < 1.5) { wmin = vec2(0.025, 0.14); wmax = vec2(0.975, 0.985); recess = 0.03; cover = 0.82; office = 1.0; }
  else if (type < 2.5) { wmin = vec2(-0.2, 0.32); wmax = vec2(1.2, 0.88); recess = 0.1; cover = 0.56; office = 1.0; }
  else if (type < 3.5) { wmin = vec2(0.3, 0.3); wmax = vec2(0.7, 0.8); recess = 0.2; cover = 0.2; }
  else if (type < 4.5) { wmin = vec2(3.0); wmax = vec2(3.0); recess = 0.0; cover = 0.0; }
  else { wmin = vec2(0.1, 0.5); wmax = vec2(0.9, 0.9); recess = 0.12; cover = 0.24; office = 0.5; }
  // ribbon windows stop short of the building corners
  bool inPier = type > 1.5 && type < 2.5 && edgeD < 0.5;

  // ---------------------------------------------------------------- storefronts
  bool store = onGround && vWPos.y < 4.7 && (type < 4.5 || type > 9.5) && wFace > 6.0;
  float signBand = 0.0;
  vec2 sid = vec2(0.0);
  float nb = max(1.0, floor(wFace / 4.2));
  float bw = wFace / nb;
  float bu = uf / bw;
  vec2 storeCell = vec2(bu, (vWPos.y - 0.45) / 3.3);
  vec2 storeAA = fwidth(storeCell) * 0.75 + 1e-4;
  if (store) {
    sid = vec2(floor(bu), 91.0 + seed * 7.0);
    float bf = fract(bu);
    float pil = 0.32 / bw;
    cellSize = vec2(bw, 3.3);
    cell = storeCell;
    cid = sid;
    cf = vec2(bf, cell.y);
    wmin = vec2(pil, 0.0);
    wmax = vec2(1.0 - pil, 1.0);
    recess = 0.18;
    aa = storeAA;
    far = smoothstep(0.22, 0.6, max(aa.x, aa.y));
    signBand = band(vWPos.y, 3.85, 4.55, 0.02) * band(bf, 0.04, 0.96, 0.01);
    inPier = false;
    if (type > 9.5) type = 0.0; // photographed buildings use the procedural shopfront
  }

  // ---------------------------------------------------------------- photographed facades
  if (type > 9.5 && !store && uFacReady > 0.5) {
    float L = floor(type - 10.0 + 0.5);
    vec4 lm = uFacMeta[int(L)];
    float tileM = lm.x * floorH;                       // square tile, rows floors high
    float bayW = tileM / lm.y;
    float nBay = max(1.0, floor(wFace / bayW + 0.5));  // whole bays: piers land on the corners
    vec2 uv = vec2(uf / wFace * nBay / lm.y + lm.z + floor(seed * 13.0) / lm.y,
                   (vWPos.y - 4.7) / tileM + lm.w + floor(fract(seed * 7.3) * lm.x) / lm.x);
    vec2 duvx = dFdx(uv), duvy = dFdy(uv);
    float foot = max(length(duvx), length(duvy));
    // parallax occlusion on the scanned height field (windows sit ~0.3 m behind the piers)
    float near = 1.0 - smoothstep(0.0015, 0.006, foot);
    if (near > 0.0) {
      const int STEPS = 14;
      float depthUV = 0.32 / tileM;
      vec2 dir = vec2(rd.x, rd.y) / max(-rd.z, 0.2) * depthUV / float(STEPS);
      float layerH = 1.0 / float(STEPS);
      float cur = 1.0;
      vec2 p = uv;
      float h = texture(uFacN, vec3(p, L)).b;
      float prevH = h, prevCur = cur;
      for (int i = 0; i < STEPS; i++) {
        if (h >= cur) break;
        prevH = h; prevCur = cur;
        p += dir;
        cur -= layerH;
        h = textureGrad(uFacN, vec3(p, L), duvx, duvy).b;
      }
      // refine between the last two layers
      float a = (h - cur), b = (prevH - prevCur);
      float t = clamp(a / (a - b + 1e-5), 0.0, 1.0);
      vec2 hit = mix(p, p - dir, t);
      uv = mix(uv, hit, near);
    }
    vec4 tA = textureGrad(uFacA, vec3(uv, L), duvx, duvy);
    vec4 tN = textureGrad(uFacN, vec3(uv, L), duvx, duvy);
    vec4 tR = textureGrad(uFacR, vec3(uv, L), duvx, duvy);
    vec3 c = tA.rgb;
    float glassM = tR.g;
    // break up tiling: large-scale tone shifts, rain streaks, soot near the street and the roofline
    float tone = 0.86 + 0.26 * bnoise;
    float streakT = smoothstep(0.55, 0.95, bn2(vec2(uf * 0.9 + seed * 31.0, vWPos.y * 0.04)));
    float soot = (onGround ? 1.0 - smoothstep(4.7, 12.0, vWPos.y) : 0.0) * 0.25 + (1.0 - smoothstep(0.0, 3.0, yTop)) * 0.18;
    float wallK = 1.0 - glassM;
    c *= mix(1.0, tone * (1.0 - streakT * 0.2) * (1.0 - soot), wallK);
    c *= mix(1.0, 0.85 + 0.3 * fract(seed * 5.7), 0.5);      // per-building variation
    // tangent-space normal: T = along the face, up = +Y
    vec3 tn = vec3(tN.rg * 2.0 - 1.0, 0.0);
    tn.xy *= 1.4;
    tn.z = sqrt(max(0.05, 1.0 - dot(tn.xy, tn.xy)));
    vec3 nW = normalize(T * tn.x + vec3(0.0, 1.0, 0.0) * tn.y + N * tn.z);
    // glass: specular from the scan, darkened when facing other buildings
    vec3 Rw = reflect(V, nW);
    float e0 = clamp((55.0 - vWPos.y) / 70.0, 0.0, 0.7);
    gSpecOcc = mix(1.0, mix(0.2, 1.0, smoothstep(e0 - 0.08, e0 + 0.2, Rw.y)), glassM);
    gRough = mix(clamp(tR.r, 0.35, 1.0), clamp(tR.r * 0.5, 0.04, 0.16), glassM);
    gMetal = glassM * 0.45;
    // interiors faintly visible through the glass by day
    float fres = pow(1.0 - clamp(-dot(V, nW), 0.0, 1.0), 4.0);
    vec2 wc = floor(uv * vec2(lm.y, lm.x)) + seed * 17.0;
    float roomTone = 0.6 + 0.8 * bh21(wc);
    gEmis += c * glassM * uInterior * 0.35 * roomTone * (1.0 - fres);
    // night: photographed lit windows, switched per window so every building differs
    // offices light up in runs of windows along a floor, not as single random cells
    vec2 cellW = floor(uv * vec2(lm.y, lm.x));
    float run = max(1.0, floor(lm.y / 6.0));
    vec2 grp = vec2(floor(cellW.x / run), cellW.y) + seed * 17.0;
    float litFrac = mix(0.12, 0.42, fract(seed * 3.1)) * (0.6 + 0.4 * bn2(vec2(cellW.y * 0.15, seed * 9.0)));
    float on = step(bh21(grp + 3.7), litFrac);
    vec3 lampC = mix(vec3(1.0, 0.72, 0.42), vec3(0.85, 0.9, 1.0), step(0.7, bh21(grp + 9.1)));
    lampC *= 0.75 + 0.5 * bh21(grp + 1.3);
    float em = tR.b;
    gEmis += lampC * em * on * uNight * 0.75 * (1.0 - fres * 0.6);
    // unlit offices still glow faintly (corridor lights, screens)
    gEmis += vec3(0.5, 0.6, 0.8) * em * (1.0 - on) * uNight * 0.03;
    gAO = mix(0.5, 1.0, smoothstep(0.0, 5.0, yIn + 4.7 * (onGround ? 0.0 : 1.0)));
    if (yTop < 1.4 && vBScale.y > 6.0) gAO *= mix(0.72, 1.0, smoothstep(0.7, 1.4, yTop));
    albedo = c;
    gNw = nW;
    return;
  }

  // ---------------------------------------------------------------- wall surface
  vec3 wall = base;
  float wallRough = 0.88;
  vec3 wN = N;
  if (type > 2.5 && type < 3.5) {
    // running-bond brick
    vec2 bp = vec2(uf, vWPos.y) / vec2(0.23, 0.077);
    float row = floor(bp.y);
    bp.x += mod(row, 2.0) * 0.5;
    vec2 bid = floor(bp), bfr = fract(bp);
    vec2 baa = fwidth(bp) + 1e-4;
    float mortar = 1.0 - band(bfr.x, 0.06, 0.97, baa.x) * band(bfr.y, 0.12, 0.95, baa.y);
    float bfar = smoothstep(0.3, 0.8, max(baa.x, baa.y));
    vec3 bc = base * (0.82 + 0.36 * bh21(bid + seed));
    bc = mix(bc, vec3(0.72, 0.7, 0.66), mortar * 0.75);
    wall = mix(bc, base * 1.02, bfar);
  } else if (type < 0.5 || type > 3.5 && type < 4.5) {
    // dressed stone / precast panels
    float jy = 1.0 - band(fract(vWPos.y / 0.75), 0.03, 1.0, fwidth(vWPos.y / 0.75) + 0.01);
    float jx = 1.0 - band(fract(uf / 1.5 + floor(vWPos.y / 0.75) * 0.5), 0.015, 1.0, fwidth(uf / 1.5) + 0.01);
    float jfar = smoothstep(0.08, 0.3, fwidth(vWPos.y / 0.75));
    wall *= 1.0 - mix(max(jx, jy) * 0.14, 0.0, jfar);
    wall *= 0.93 + 0.14 * bh21(vec2(floor(uf / 1.5 + floor(vWPos.y / 0.75) * 0.5), floor(vWPos.y / 0.75)) + seed);
  } else if (type > 4.5) {
    // corrugated cladding above a masonry base
    float rib = sin(uf * 6.2831 / 0.2);
    float rfar = smoothstep(0.05, 0.2, fwidth(uf / 0.2));
    wN = normalize(N + T * rib * 0.22 * (1.0 - rfar));
    wallRough = 0.6;
    if (vWPos.y < 3.0 && onGround) wall = base * 0.75;
  } else if (type > 1.5) {
    float seamY = 1.0 - band(fract(vWPos.y / floorH), 0.015, 0.985, fwidth(vWPos.y / floorH) + 0.003);
    wall *= 1.0 - seamY * 0.15;
  }
  // weathering: large-scale blotches, rain streaks below openings, street grime
  wall *= 0.86 + 0.28 * bnoise;
  float streak = bn2(vec2(uf * 1.7 + seed * 31.0, vWPos.y * 0.05));
  streak *= smoothstep(0.55, 0.0, abs(cf.x - 0.5)) * (1.0 - far * 0.6);
  wall *= 1.0 - smoothstep(0.55, 0.95, streak) * 0.22;
  if (onGround) wall *= mix(0.62, 1.0, smoothstep(0.0, 2.8, vWPos.y));
  // floor slab band & window sill / lintel (stone and brick)
  if (type < 0.5 || (type > 2.5 && type < 3.5)) {
    float sill = band(cf.y, wmin.y - 0.05, wmin.y, aa.y) * band(cf.x, wmin.x - 0.04, wmax.x + 0.04, aa.x);
    float lintel = band(cf.y, wmax.y, wmax.y + 0.06, aa.y) * band(cf.x, wmin.x - 0.03, wmax.x + 0.03, aa.x);
    vec3 stone = mix(base, vec3(0.83, 0.8, 0.74), type > 2.5 ? 0.8 : 0.35);
    wall = mix(wall, stone * (0.9 + 0.1 * bnoise), clamp(sill + lintel, 0.0, 1.0) * (1.0 - far) * (store ? 0.0 : 1.0));
    if (sill > 0.5 && !store) wN = normalize(N + vec3(0.0, 0.6, 0.0));
  }
  // cornice / coping band at the top of each box
  if (yTop < 0.7 && vBScale.y > 6.0) {
    wall *= 0.82;
    wN = normalize(N + vec3(0.0, -0.3, 0.0));
  }
  // quoins on stone and brick corners
  if ((type < 0.5 || (type > 2.5 && type < 3.5)) && edgeD < 0.9 && !store) {
    float q = step(0.5, fract(vWPos.y / 0.9));
    float qw = q > 0.5 ? 0.9 : 0.55;
    wall = mix(wall, vec3(0.8, 0.77, 0.7) * (0.9 + 0.1 * bnoise), step(edgeD, qw) * (1.0 - far) * 0.85);
  }

  // ---------------------------------------------------------------- windows
  vec3 col = wall;
  float glassMask = 0.0;
  vec3 glassCol = vec3(0.0);
  if (type < 4.5 && !inPier) {
    vec2 waa = aa;
    float open = band(cf.x, wmin.x, wmax.x, waa.x) * band(cf.y, wmin.y, wmax.y, waa.y);
    // parallax: the glass sits 'recess' metres behind the wall plane
    vec2 off = rd.xy / max(-rd.z, 0.05) * recess / cellSize;
    vec2 pg = cell + off;
    vec2 gid = floor(pg);
    vec2 gf = fract(pg);
    float glass = band(gf.x, wmin.x, wmax.x, waa.x) * band(gf.y, wmin.y, wmax.y, waa.y);
    glass *= step(abs(gid.x - cid.x) + abs(gid.y - cid.y), 0.5) + (type > 1.5 && type < 2.5 ? 1.0 : 0.0);
    glass = clamp(glass, 0.0, 1.0);
    float reveal = open * (1.0 - glass);
    reveal = mix(reveal, 0.0, far);
    open = mix(open, cover, far);
    glass = mix(glass * open, cover, far);

    // per-window / per-cluster lighting state
    float litFrac = 0.06 + 0.26 * uNight;
    float rnd = bh21(gid + faceSeed * 37.17);
    float litW = step(1.0 - litFrac, rnd);
    // far away: lights grouped by floor runs so distant towers read as speckled bands, not noise
    vec2 clId = vec2(floor(gid.x / 5.0), gid.y);
    float clusterLit = litFrac * (0.2 + 1.6 * bh21(clId + faceSeed * 3.1)) * 0.8;
    float lit = mix(litW, clamp(clusterLit, 0.0, 1.0), far) * mix(0.3, 1.0, uNight);
    float tintR = bh21(gid * 1.7 + seed);
    vec3 lightCol = office > 0.5
      ? mix(vec3(1.0, 0.9, 0.76), vec3(0.8, 0.9, 1.0), step(0.68, tintR))
      : mix(vec3(1.0, 0.66, 0.36), vec3(1.0, 0.82, 0.58), step(0.6, tintR));
    if (tintR > 0.93 && office < 0.5) lightCol = vec3(0.45, 0.6, 1.0) * (0.75 + 0.25 * sin(uTime * 11.0 + rnd * 40.0) * sin(uTime * 3.7 + rnd * 9.0));
    if (store) { lit = step(0.15, rnd) * (0.55 + 0.25 * uNight); lightCol = vec3(1.0, 0.9, 0.76); }

    // glass colour
    float tinted = type > 0.5 && type < 1.5 ? 1.0 : 0.0;
    vec3 tint = mix(vec3(0.16, 0.26, 0.3), vec3(0.24, 0.3, 0.28), fract(seed * 7.13));
    tint = mix(tint, vec3(0.32, 0.26, 0.18), step(0.78, fract(seed * 3.7)));
    tint = mix(tint, vec3(0.1, 0.16, 0.26), step(0.88, fract(seed * 5.9)));
    vec3 interior = vec3(0.0);
    if (far < 0.99 && glass > 0.01) {
      vec2 rsz = cellSize;
      float depth = clamp(cellSize.x * 1.5, 3.0, 7.5);
      vec2 p2 = vec2((gf.x - wmin.x) / (wmax.x - wmin.x) * rsz.x, gf.y * rsz.y);
      if (type > 1.5 && type < 2.5) p2.x = gf.x * rsz.x;
      if (store) depth = 6.0;
      interior = roomInterior(p2, rd, rsz, depth, gid + seed, seed, lit, lightCol, office);
      // blinds / curtains
      float wy = (gf.y - wmin.y) / (wmax.y - wmin.y);
      float wx = (gf.x - wmin.x) / (wmax.x - wmin.x);
      float br = bh21(gid * 3.1 + faceSeed);
      float blindF = br < 0.45 ? 0.0 : (br - 0.45) * 1.5;
      float blinds = step(1.0 - blindF, wy) * (1.0 - tinted * 0.5);
      float slat = 0.8 + 0.2 * step(0.5, fract(wy * cellSize.y * 0.6 / 0.07));
      vec3 blindC = mix(vec3(0.86, 0.84, 0.78), vec3(0.75, 0.78, 0.8), office) * slat;
      vec3 blindLit = blindC * (uInterior * 0.9 + lit * lightCol * (0.05 + 0.09 * wy) * (0.7 + 0.6 * br));
      interior = mix(interior, blindLit, blinds * (store ? 0.0 : 1.0));
      if (office < 0.5 && !store) {
        float cr = bh21(gid * 5.7 + faceSeed);
        float cwid = 0.12 + 0.18 * cr;
        float curt = (1.0 - band(wx, cwid, 1.0 - cwid, 0.01)) * step(0.4, cr);
        vec3 curtC = mix(vec3(0.7, 0.62, 0.5), mix(vec3(0.55, 0.2, 0.18), vec3(0.3, 0.4, 0.5), cr), step(0.7, cr));
        curtC *= 0.85 + 0.15 * sin(wx * 60.0);
        interior = mix(interior, curtC * (uInterior * 0.8 + lit * lightCol * 0.3), curt);
      }
    }
    vec3 farInterior = vec3(0.5, 0.48, 0.45) * uInterior * 0.4 + lightCol * 0.38 * lit;
    interior = mix(interior, farInterior, far);
    interior *= mix(1.0, 0.35, tinted);
    if (store) interior *= 2.2 - 1.0 * uNight;
    // mullions
    float mull = 0.0;
    if (type < 0.5 || (type > 2.5 && type < 3.5)) {
      float mx = band(gf.x, 0.5 - 0.06 / cellSize.x, 0.5 + 0.06 / cellSize.x, waa.x);
      float my = band(gf.y, 0.62, 0.62 + 0.08 / cellSize.y, waa.y);
      mull = max(mx, my);
    } else if (type > 1.5 && type < 2.5) {
      mull = 1.0 - band(gf.x, 0.06 / cellSize.x, 1.0 - 0.06 / cellSize.x, waa.x);
    } else if (type > 4.5) {
      vec2 pane = fract(vec2(gf.x * cellSize.x / 0.9, gf.y * cellSize.y / 0.6));
      mull = 1.0 - band(pane.x, 0.06, 0.94, fwidth(pane.x) + 0.01) * band(pane.y, 0.08, 0.92, fwidth(pane.y) + 0.01);
    } else if (store) {
      float door = step(0.5, bh21(sid + 2.0));
      mull = band(gf.y, 0.68, 0.7, waa.y) + (1.0 - band(gf.x, 0.04, 0.96, waa.x));
      mull = clamp(mull, 0.0, 1.0);
      if (door > 0.5) mull = max(mull, band(gf.x, 0.49, 0.51, waa.x) * step(gf.y, 0.68));
    }
    if (type > 0.5 && type < 1.5) {
      // curtain wall: thin mullions + spandrel band at each floor
      float spand = 1.0 - band(cf.y, wmin.y, 1.0, aa.y);
      col = mix(col, tint * 0.45 + 0.04, 1.0);
      col = mix(col, vec3(0.2, 0.22, 0.24), spand * (1.0 - far));
    }
    mull *= (1.0 - far);
    vec3 frameC = type > 0.5 && type < 2.5 ? vec3(0.18, 0.2, 0.22) : mix(vec3(0.85, 0.84, 0.8), vec3(0.12, 0.12, 0.13), step(0.5, fract(seed * 11.3)));
    // reveals (inner sides of the opening)
    vec3 revealC = wall * 0.62;
    vec3 rn = N;
    if (reveal > 0.01) {
      vec2 og = gf;
      if (og.x < wmin.x) rn = T;
      else if (og.x > wmax.x) rn = -T;
      else if (og.y > wmax.y) rn = vec3(0.0, -1.0, 0.0);
      else rn = vec3(0.0, 1.0, 0.0);
    }
    col = mix(col, revealC, reveal);
    wN = normalize(mix(wN, rn, reveal * 0.85));
    // glass
    float gm = glass * (1.0 - mull);
    vec3 glassAlb = mix(vec3(0.015), tint, tinted);
    col = mix(col, glassAlb, gm);
    col = mix(col, frameC, glass * mull);
    glassMask = gm;
    {
      // street-canyon reflection occlusion: low floors mirror the buildings opposite, not the sky
      vec3 Rw = reflect(V, normalize(wN));
      float e0 = clamp((55.0 - vWPos.y) / 70.0, 0.0, 0.7);
      float skyVis = smoothstep(e0 - 0.08, e0 + 0.2, Rw.y);
      gSpecOcc = mix(1.0, mix(store ? 0.55 : 0.18, 1.0, skyVis), gm);
    }
    glassCol = interior;
    // curtain wall panels are slightly out of plane: breaks up reflections
    if (tinted > 0.5) {
      float pr = bh21(gid + seed * 3.0), pr2 = bh21(gid + seed * 5.0 + 1.0);
      wN = normalize(wN + (T * (pr - 0.5) + vec3(0.0, pr2 - 0.5, 0.0)) * 0.05 * gm);
    }
    gEmis += interior * gm;
    gRough = mix(wallRough, 0.04 + 0.04 * bh21(gid + 2.0), gm);
    gRough = mix(gRough, 0.45, glass * mull);
    gMetal = mix(0.0, 0.65 * tinted, gm);
    gMetal = mix(gMetal, 0.6, glass * mull * (type > 0.5 && type < 2.5 ? 1.0 : 0.0));
  } else {
    gRough = wallRough;
  }

  // storefront sign band with lettering
  if (signBand > 0.0) {
    float sh = bh21(sid + 4.0);
    vec3 sc = hue2rgb(sh);
    bool dark = bh21(sid + 7.0) > 0.55;
    vec2 lp = vec2((uf - sid.x * bw) / 0.32, (vWPos.y - 3.9) / 0.6);
    float lx = fract(lp.x), ly = lp.y;
    float letter = step(0.15, lx) * step(lx, 0.85) * band(ly, 0.18, 0.82, 0.02) * step(0.3, bh21(vec2(floor(lp.x), sid.x + sh)));
    letter *= band(lp.x, 1.5, bw / 0.32 - 1.5, 0.05);
    vec3 boardC = dark ? vec3(0.06) : sc * 0.5 + 0.1;
    vec3 textC = dark ? sc : vec3(0.95);
    col = mix(col, mix(boardC, textC, letter), signBand);
    gEmis += mix(boardC * 0.3, textC * (dark ? 3.0 : 1.4), letter) * signBand * (0.25 + 1.0 * uNight);
    gRough = mix(gRough, 0.4, signBand);
  }

  // facade uplighting at night on some stone buildings
  if (type < 0.5 && fract(seed * 13.7) > 0.6 && onGround) {
    float scallop = smoothstep(0.5, 0.0, abs(fract(uf / 5.0) - 0.5)) * smoothstep(14.0, 0.0, vWPos.y);
    gEmis += wall * vec3(1.0, 0.82, 0.6) * scallop * uNight * 0.55;
  }

  // ambient occlusion: contact with the ground / lower roof, and under cornices
  gAO = (vBScale.y < 2.5 || min(vBScale.x, vBScale.z) < 1.0) ? 1.0 : mix(0.6, 1.0, smoothstep(0.0, 4.5, yIn));
  if (yTop < 1.4 && vBScale.y > 6.0) gAO *= mix(0.7, 1.0, smoothstep(0.7, 1.4, yTop));
  albedo = col;
  gNw = wN;
}
`;

export function createBuildingMaterial() {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0.0, envMapIntensity: 1.0 });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = worldUniforms.uNight;
    shader.uniforms.uTime = worldUniforms.uTime;
    shader.uniforms.uInterior = worldUniforms.uInterior;
    Object.assign(shader.uniforms, facadeUniforms, groundUniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + VERT_PARS)
      .replace('#include <project_vertex>', '#include <project_vertex>\n' + VERT_MAIN);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + FRAG_PARS)
      .replace('#include <color_fragment>', '#include <color_fragment>\nbldShade(diffuseColor.rgb);')
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = normalize((viewMatrix * vec4(gNw, 0.0)).xyz);')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = gRough;')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = gMetal;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += gEmis;')
      .replace(
        '#include <aomap_fragment>',
        '#include <aomap_fragment>\nreflectedLight.indirectDiffuse *= gAO;\nreflectedLight.indirectSpecular *= mix(1.0, gAO, 0.6) * gSpecOcc;\nreflectedLight.directDiffuse *= mix(1.0, gAO, 0.35);'
      );
  };
  mat.customProgramCacheKey = () => 'building-v4';
  return mat;
}

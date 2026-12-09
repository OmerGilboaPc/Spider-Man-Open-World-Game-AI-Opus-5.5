import * as THREE from 'three';

// Shared uniforms driven by the environment (time of day) system.
export const worldUniforms = {
  uNight: { value: 0 },
  uTime: { value: 0 },
  uWind: { value: 1 },
};

/**
 * Facade material: windows, glass, storefronts and night lighting are computed
 * procedurally from world position, so thousands of buildings share one material.
 * Per-instance attribute aStyle = (floorHeight, columnWidth, type, seed).
 */
export function createBuildingMaterial() {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0.0, envMapIntensity: 1.0 });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = worldUniforms.uNight;
    shader.uniforms.uTime = worldUniforms.uTime;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec4 aStyle;
        varying vec4 vStyle;
        varying vec3 vWPos;
        varying vec3 vWNorm;`
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vec4 bwp = vec4(transformed, 1.0);
        vec3 bwn = normal;
        #ifdef USE_INSTANCING
          bwp = instanceMatrix * bwp;
          bwn = mat3(instanceMatrix) * bwn;
        #endif
        bwp = modelMatrix * bwp;
        vWPos = bwp.xyz;
        vWNorm = normalize(mat3(modelMatrix) * bwn);
        vStyle = aStyle;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uNight;
        uniform float uTime;
        varying vec4 vStyle;
        varying vec3 vWPos;
        varying vec3 vWNorm;
        float bh21(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
        float bwin = 0.0;
        float blit = 0.0;
        vec3 blitCol = vec3(0.0);
        float broof = 0.0;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          vec3 N = normalize(vWNorm);
          broof = step(0.5, N.y);
          float bottom = step(0.5, -N.y);
          float fu = abs(N.x) > 0.5 ? vWPos.z : vWPos.x;
          float fv = vWPos.y;
          float floorH = vStyle.x;
          float colW = vStyle.y;
          float type = vStyle.z;
          float seed = vStyle.w;
          vec2 cell = vec2(fu / colW, fv / floorH);
          vec2 id = floor(cell);
          vec2 f = fract(cell);
          vec2 wmin = vec2(0.22, 0.3);
          vec2 wmax = vec2(0.78, 0.86);
          float cover = 0.3;
          if (type < 0.5) { wmin = vec2(0.2, 0.28); wmax = vec2(0.8, 0.86); cover = 0.35; }
          else if (type < 1.5) { wmin = vec2(0.05, 0.08); wmax = vec2(0.95, 0.96); cover = 0.8; }
          else if (type < 2.5) { wmin = vec2(-0.1, 0.32); wmax = vec2(1.1, 0.86); cover = 0.55; }
          else if (type < 3.5) { wmin = vec2(0.3, 0.3); wmax = vec2(0.7, 0.8); cover = 0.2; }
          else if (type < 4.5) { wmin = vec2(2.0); wmax = vec2(2.0); cover = 0.0; }
          else { wmin = vec2(0.12, 0.55); wmax = vec2(0.88, 0.85); cover = 0.22; }
          vec2 aa = fwidth(cell) * 1.1 + 0.001;
          float wx = smoothstep(wmin.x - aa.x, wmin.x + aa.x, f.x) * (1.0 - smoothstep(wmax.x - aa.x, wmax.x + aa.x, f.x));
          float wy = smoothstep(wmin.y - aa.y, wmin.y + aa.y, f.y) * (1.0 - smoothstep(wmax.y - aa.y, wmax.y + aa.y, f.y));
          float win = wx * wy;
          float far = smoothstep(0.18, 0.5, max(aa.x, aa.y));
          win = mix(win, cover, far);
          // storefronts at street level
          float store = 0.0;
          if (fv < 4.4 && vWPos.y > 0.6 && type < 4.5) {
            float sf = fract(fu / 3.2);
            store = smoothstep(0.06, 0.1, sf) * (1.0 - smoothstep(0.9, 0.94, sf)) * smoothstep(0.7, 0.9, fv) * (1.0 - smoothstep(3.6, 3.8, fv));
            win = store;
            id = vec2(floor(fu / 3.2), -7.0);
          }
          win *= (1.0 - broof) * (1.0 - bottom);
          bwin = win;
          float rnd = bh21(id + seed * 37.17 + N.xz * 13.1);
          float litFrac = 0.06 + 0.32 * uNight;
          float lit = step(1.0 - litFrac, rnd);
          if (store > 0.01) lit = step(0.25, rnd) * smoothstep(0.1, 0.6, uNight + 0.15);
          float tint = bh21(id * 1.7 + seed);
          blitCol = mix(vec3(1.0, 0.72, 0.42), vec3(0.78, 0.88, 1.0), step(0.62, tint));
          blitCol = mix(blitCol, vec3(1.0, 0.9, 0.7), step(0.85, tint));
          blit = lit * (0.55 + 0.45 * bh21(id + 3.3));
          blit = mix(blit, litFrac * 0.75, far);
          // walls: per-floor variation and grime near street level
          float fl = bh21(vec2(id.y, seed));
          vec3 wall = diffuseColor.rgb * (0.88 + 0.16 * fl);
          wall *= mix(0.62, 1.0, smoothstep(0.0, 14.0, fv));
          if (type > 0.5 && type < 1.5) wall *= 0.85;
          vec3 glass = mix(vec3(0.05, 0.08, 0.11), vec3(0.12, 0.17, 0.2), fract(seed * 7.13));
          glass = mix(glass, vec3(0.16, 0.13, 0.1), step(0.82, fract(seed * 3.7)));
          vec3 col = mix(wall, glass, win);
          // roofs: tar/gravel with tile grid
          vec2 rt = fract(vWPos.xz / 4.0);
          float tile = smoothstep(0.0, 0.04, rt.x) * smoothstep(0.0, 0.04, rt.y);
          vec3 roofCol = vec3(0.22, 0.22, 0.23) * (0.85 + 0.15 * tile) * (0.9 + 0.2 * bh21(floor(vWPos.xz / 4.0)));
          col = mix(col, roofCol, broof);
          diffuseColor.rgb = col;
        }`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.1, bwin);`
      )
      .replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>
        metalnessFactor = mix(metalnessFactor, 0.6, bwin * (1.0 - blit * uNight));`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        totalEmissiveRadiance += blitCol * bwin * blit * (0.03 + uNight * 1.1);`
      );
  };
  mat.customProgramCacheKey = () => 'building-v1';
  return mat;
}

/** Simple standard material with an emissive glow that ramps up at night. */
export function createNightGlowMaterial(color, dayIntensity = 0.0, nightIntensity = 3.0, blink = false) {
  const mat = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: new THREE.Color(color), roughness: 0.5 });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = worldUniforms.uNight;
    shader.uniforms.uTime = worldUniforms.uTime;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNight;\nuniform float uTime;')
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        float glowK = mix(${dayIntensity.toFixed(3)}, ${nightIntensity.toFixed(3)}, uNight);
        ${blink ? 'glowK *= step(0.55, fract(uTime * 0.6));' : ''}
        totalEmissiveRadiance *= glowK;`
      );
  };
  mat.customProgramCacheKey = () => `glow-${dayIntensity}-${nightIntensity}-${blink}`;
  return mat;
}

/** Foliage material with wind sway in the vertex shader. */
export function createFoliageMaterial() {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, flatShading: true });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = worldUniforms.uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          vec3 ip = vec3(0.0);
          #ifdef USE_INSTANCING
            ip = instanceMatrix[3].xyz;
          #endif
          float sway = sin(uTime * 1.3 + ip.x * 0.11 + ip.z * 0.07) * 0.08 + sin(uTime * 2.7 + ip.z * 0.3) * 0.03;
          transformed.x += sway * max(0.0, position.y + 0.5);
          transformed.z += sway * 0.6 * max(0.0, position.y + 0.5);
        }`
      );
  };
  mat.customProgramCacheKey = () => 'foliage-v1';
  return mat;
}

/** Road surface: asphalt with lane markings and crosswalks, computed from world position. */
export function createRoadMaterial(pitch, half, streetHalf) {
  const mat = new THREE.MeshStandardMaterial({ color: 0x2b2c2f, roughness: 0.92, metalness: 0.0 });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = worldUniforms.uNight;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vRWPos;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvRWPos = (modelMatrix * vec4(transformed,1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vRWPos;
        uniform float uNight;
        float rh(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
        float rn(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
          return mix(mix(rh(i),rh(i+vec2(1,0)),f.x), mix(rh(i+vec2(0,1)),rh(i+vec2(1,1)),f.x), f.y); }
        float roadWet = 0.0;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          float P = ${pitch.toFixed(1)};
          float H = ${half.toFixed(1)};
          float SH = ${streetHalf.toFixed(1)};
          vec2 q = vRWPos.xz + H;
          vec2 m = mod(q + P * 0.5, P) - P * 0.5;
          vec2 am = abs(m);
          vec3 col = diffuseColor.rgb;
          float n = rn(vRWPos.xz * 0.15) * 0.6 + rn(vRWPos.xz * 1.3) * 0.4;
          col *= 0.8 + 0.35 * n;
          float rpatch = smoothstep(0.62, 0.66, rn(vRWPos.xz * 0.05 + 7.0));
          col = mix(col, col * 0.75, rpatch);
          vec3 white = vec3(0.85);
          vec3 yellow = vec3(0.85, 0.65, 0.15);
          float paint = 0.0; vec3 pc = white;
          bool inter = am.x < SH && am.y < SH;
          // N-S road (constant x)
          if (am.x < SH && !inter) {
            float c = step(0.12, am.x) * (1.0 - step(0.42, am.x));
            if (c > 0.0) { paint = c; pc = yellow; }
            float lane = (1.0 - step(0.15, abs(am.x - 6.0))) * step(0.5, fract(q.y / 6.0));
            paint = max(paint, lane);
            float cw = step(SH + 0.8, am.y) * (1.0 - step(SH + 4.5, am.y)) * step(0.5, fract(m.x / 1.3));
            paint = max(paint, cw);
            float stop = step(SH + 5.2, am.y) * (1.0 - step(SH + 5.6, am.y)) * step(0.0, m.x * sign(m.y));
            paint = max(paint, stop);
          }
          // E-W road (constant z)
          if (am.y < SH && !inter) {
            float c = step(0.12, am.y) * (1.0 - step(0.42, am.y));
            if (c > 0.0) { paint = c; pc = yellow; }
            float lane = (1.0 - step(0.15, abs(am.y - 6.0))) * step(0.5, fract(q.x / 6.0));
            paint = max(paint, lane);
            float cw = step(SH + 0.8, am.x) * (1.0 - step(SH + 4.5, am.x)) * step(0.5, fract(m.y / 1.3));
            paint = max(paint, cw);
          }
          paint *= 0.75 + 0.25 * rn(vRWPos.xz * 2.0);
          col = mix(col, pc, paint * 0.85);
          // tire wear darkening in lanes
          float lanePos = am.x < SH ? am.x : am.y;
          col *= 1.0 - 0.12 * (1.0 - smoothstep(0.0, 1.2, abs(lanePos - 3.0))) * (inter ? 0.0 : 1.0);
          diffuseColor.rgb = col;
          roadWet = uNight * 0.5 * smoothstep(0.4, 0.8, rn(vRWPos.xz * 0.08 + 3.0));
        }`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.25, roadWet);`
      );
  };
  mat.customProgramCacheKey = () => 'road-v1';
  return mat;
}

let _sidewalkTex = null;
export function sidewalkTexture() {
  if (_sidewalkTex) return _sidewalkTex;
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#8e8b85';
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 2500; i++) {
    const v = 120 + Math.random() * 40;
    g.fillStyle = `rgba(${v},${v - 3},${v - 8},0.25)`;
    g.fillRect(Math.random() * 256, Math.random() * 256, 2, 2);
  }
  g.strokeStyle = 'rgba(50,48,45,0.55)';
  g.lineWidth = 2;
  for (let i = 0; i <= 4; i++) {
    g.beginPath();
    g.moveTo(i * 64, 0);
    g.lineTo(i * 64, 256);
    g.stroke();
    g.beginPath();
    g.moveTo(0, i * 64);
    g.lineTo(256, i * 64);
    g.stroke();
  }
  _sidewalkTex = new THREE.CanvasTexture(c);
  _sidewalkTex.wrapS = _sidewalkTex.wrapT = THREE.RepeatWrapping;
  _sidewalkTex.colorSpace = THREE.SRGBColorSpace;
  _sidewalkTex.anisotropy = 8;
  return _sidewalkTex;
}

/** A soft radial texture used for light pools, glows and particles. */
let _glowTex = null;
export function glowTexture() {
  if (_glowTex) return _glowTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.25, 'rgba(255,255,255,0.55)');
  grd.addColorStop(0.6, 'rgba(255,255,255,0.12)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  _glowTex = new THREE.CanvasTexture(c);
  return _glowTex;
}

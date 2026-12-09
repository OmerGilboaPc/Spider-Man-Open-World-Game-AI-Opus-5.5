import * as THREE from 'three';
import { groundUniforms } from './facadeTextures.js';

// Shared uniforms driven by the environment (time of day) system.
export const worldUniforms = {
  uNight: { value: 0 },
  uTime: { value: 0 },
  uWind: { value: 1 },
  uInterior: { value: 0.3 }, // daylight level inside rooms seen through windows
  uSunDir: { value: new THREE.Vector3(0, 1, 0) }, // main light direction (sun or moon), world space
};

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
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82, vertexColors: true });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = worldUniforms.uTime;
    shader.uniforms.uSunDir = worldUniforms.uSunDir;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uSunDir;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        // light bleeding through the leaves when back-lit
        totalEmissiveRadiance += diffuseColor.rgb * vec3(0.55, 0.7, 0.25) * 0.12 * max(uSunDir.y, 0.0);`);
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
  mat.customProgramCacheKey = () => 'foliage-v2';
  return mat;
}

/** Road surface: asphalt with aggregate, cracks, repairs, markings, manholes, gutters and puddles. */
export function createRoadMaterial(pitch, half, streetHalf) {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.88, metalness: 0.0 });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = worldUniforms.uNight;
    Object.assign(shader.uniforms, groundUniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vRWPos;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvRWPos = (modelMatrix * vec4(transformed,1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vRWPos;
        uniform float uNight;
        float rh(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
        float rn(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
          return mix(mix(rh(i),rh(i+vec2(1,0)),f.x), mix(rh(i+vec2(0,1)),rh(i+vec2(1,1)),f.x), f.y); }
        float roadWet = 0.0;
        precision highp sampler2DArray;
        uniform sampler2DArray uGndA;
        uniform sampler2DArray uGndN;
        uniform float uGndReady;
        // two rotated, offset samples blended by noise hide the tile repeat
        vec4 gndTex(sampler2DArray t, vec2 uv, float L, float k) {
          vec2 uv2 = mat2(0.8, -0.6, 0.6, 0.8) * uv * 0.73 + vec2(0.37, 0.61);
          vec4 a = texture(t, vec3(uv, L)), b = texture(t, vec3(uv2, L));
          return mix(a, b, k);
        }
        // box-filtered line coverage over the pixel footprint fw: crisp up close, a faint average far away
        float aline(float d, float hw, float fw) {
          return (clamp(d + 0.5 * fw, -hw, hw) - clamp(d - 0.5 * fw, -hw, hw)) / fw;
        }
        float roadRough = 0.88;
        float roadMetal = 0.0;
        float roadAO = 1.0;
        vec2 roadBump = vec2(0.0);`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          float P = ${pitch.toFixed(1)};
          float H = ${half.toFixed(1)};
          float SH = ${streetHalf.toFixed(1)};
          vec2 wp = vRWPos.xz;
          vec2 q = wp + H;
          vec2 m = mod(q + P * 0.5, P) - P * 0.5;
          vec2 am = abs(m);
          float dist = length(wp - cameraPosition.xz);
          float near = 1.0 - smoothstep(30.0, 160.0, dist);
          bool inter = am.x < SH && am.y < SH;
          bool nsRoad = am.x < SH && !inter;
          float across = nsRoad ? am.x : am.y;      // distance from the road centre line
          float along = nsRoad ? q.y : q.x;
          // derivatives taken in uniform control flow, used by the markings below
          float fwA = max(fwidth(across), 1e-4);
          float fwL = max(fwidth(along), 1e-4);
          float fwS = max(fwidth(nsRoad ? m.x : m.y), 1e-4);
          // asphalt aggregate
          float n = rn(wp * 0.11) * 0.45 + rn(wp * 0.9) * 0.3 + rn(wp * 7.0) * 0.25 * near;
          vec3 col = vec3(0.085, 0.087, 0.092) * (0.72 + 0.6 * n);
          if (uGndReady > 0.5) {
            float kb = smoothstep(0.3, 0.7, rn(wp * 0.05 + 7.0));
            vec4 aA = gndTex(uGndA, wp / 4.5, 0.0, kb);
            vec4 aN = gndTex(uGndN, wp / 4.5, 0.0, kb);
            // older patched asphalt in places
            float old = smoothstep(0.58, 0.72, rn(wp * 0.025 + 2.0));
            vec4 bA = gndTex(uGndA, wp / 5.5, 1.0, kb), bN = gndTex(uGndN, wp / 5.5, 1.0, kb);
            col = mix(aA.rgb, bA.rgb, old) * (0.85 + 0.3 * rn(wp * 0.04));
            vec2 tn = mix(aN.rg, bN.rg, old) * 2.0 - 1.0;
            roadBump += tn * 0.9;
            roadRough = mix(aN.b, bN.b, old) * 0.3 + 0.62;
          }
          // repaired patches and trench cuts
          vec2 pc = floor(wp / vec2(7.0, 5.0));
          float pr = rh(pc + 3.1);
          vec2 pf = fract(wp / vec2(7.0, 5.0));
          float patchm = step(0.82, pr) * step(0.1, pf.x) * step(pf.x, 0.75 + 0.2 * rh(pc)) * step(0.15, pf.y) * step(pf.y, 0.85);
          col = mix(col, col * (pr > 0.91 ? 1.35 : 0.72), patchm);
          float trench = (1.0 - smoothstep(0.0, 0.35, abs(across - 2.2 - 6.0 * rh(vec2(floor(along / 60.0), 9.0))))) * step(0.7, rh(vec2(floor(along / 60.0), 2.0)));
          col = mix(col, vec3(0.06), trench * 0.7);
          // cracks
          float cr = abs(rn(wp * 0.35 + 11.0) - 0.5);
          float crack = (1.0 - smoothstep(0.0, 0.025, cr)) * smoothstep(0.55, 0.75, rn(wp * 0.06 + 3.0)) * near;
          col *= 1.0 - crack * 0.55;
          // oil / tyre wear along lane centres
          if (!inter) {
            float laneC = min(abs(across - 3.0), abs(across - 8.8));
            col *= 1.0 - 0.22 * (1.0 - smoothstep(0.0, 1.4, laneC)) * (0.5 + 0.5 * rn(vec2(along * 0.15, across)));
          }
          // lane markings
          vec3 white = vec3(0.78, 0.78, 0.74);
          vec3 yellow = vec3(0.82, 0.6, 0.12);
          float paint = 0.0, yel = 0.0;
          if (!inter) {
            float c2 = aline(abs(across - 0.22), 0.1, fwA);
            yel = c2;
            float lane = aline(abs(across - 6.0), 0.12, fwA) * mix(step(0.55, fract(along / 9.0)), 0.45, smoothstep(0.15, 0.5, fwL / 9.0));
            paint = max(paint, lane);
            float edge = aline(abs(across - (SH - 0.6)), 0.1, fwA);
            paint = max(paint, edge);
            // crosswalk zebra + stop line
            float dInt = nsRoad ? am.y : am.x;
            float cw = step(SH + 0.8, dInt) * (1.0 - step(SH + 4.3, dInt)) * mix(step(0.45, fract((nsRoad ? m.x : m.y) / 1.2)), 0.55, smoothstep(0.2, 0.6, fwS / 1.2)) * step(across, SH - 0.4);
            paint = max(paint, cw);
            float stopL = step(SH + 5.0, dInt) * (1.0 - step(SH + 5.45, dInt)) * step(0.3, across) * step(across, SH - 0.4) * step(0.0, (nsRoad ? m.x * sign(m.y) : -m.y * sign(m.x)));
            paint = max(paint, stopL);
            // turn arrows near the stop line
            float ap = dInt - (SH + 9.0);
            float arrow = step(abs(across - 3.0), 0.12) * step(0.0, ap) * step(ap, 2.2) + step(abs(across - 3.0), 0.12 + max(0.0, 0.5 - ap * 0.6)) * step(ap, 0.8) * step(-0.0, ap);
            paint = max(paint, clamp(arrow, 0.0, 1.0) * step(0.0, (nsRoad ? m.x * sign(m.y) : -m.y * sign(m.x))));
          } else {
            // intersection box: subtle darker centre and worn plates
            col *= 0.92 + 0.08 * rn(wp * 0.5);
          }
          float wear = smoothstep(0.25, 0.7, rn(wp * vec2(1.7, 0.6)) * 0.6 + rn(wp * 6.0) * 0.4);
          paint *= mix(0.35, 1.0, wear);
          col = mix(col, white, paint * 0.9);
          col = mix(col, yellow, yel * mix(0.35, 1.0, wear) * 0.9);
          // manholes in the lanes
          if (!inter) {
            vec2 mh = vec2(across - 4.2, mod(along + 13.0 * rh(vec2(floor((along + 20.0) / 40.0), 1.0)), 40.0) - 20.0);
            float r = length(mh);
            float lid = 1.0 - smoothstep(0.42, 0.46, r);
            float ring = (1.0 - smoothstep(0.0, 0.04, abs(r - 0.44)));
            float grid = step(0.5, fract((mh.x + mh.y) * 6.0)) * 0.3 + 0.7;
            col = mix(col, vec3(0.06, 0.055, 0.05) * grid, lid);
            col = mix(col, vec3(0.03), ring);
            roadMetal = lid * 0.6;
            roadRough = mix(roadRough, 0.5, lid);
            roadBump += normalize(mh + 1e-4) * ring * 0.5;
          }
          // gutter along the curb + curb ambient occlusion
          float toCurb = SH - across;
          if (!inter) {
            col = mix(col, col * 0.75, 1.0 - smoothstep(0.0, 0.5, toCurb));
            roadAO = mix(0.55, 1.0, smoothstep(0.0, 0.7, toCurb));
          }
          diffuseColor.rgb = col;
          // puddles: always a few, more at night
          float pud = smoothstep(0.62, 0.72, rn(wp * 0.07 + 3.0) * 0.7 + rn(wp * 0.4) * 0.3);
          pud = max(pud, (1.0 - smoothstep(0.0, 0.6, toCurb)) * 0.8 * step(0.0, toCurb) * (inter ? 0.0 : 1.0));
          roadWet = pud * (0.55 + 0.45 * uNight);
          diffuseColor.rgb *= 1.0 - roadWet * 0.35;
          roadRough = mix(roadRough, 0.06, roadWet);
          // micro bump from the aggregate (near only)
          float b0 = rn(wp * 3.0), bx = rn(wp * 3.0 + vec2(0.05, 0.0)), bz = rn(wp * 3.0 + vec2(0.0, 0.05));
          roadBump += vec2(b0 - bx, b0 - bz) * (uGndReady > 0.5 ? 0.6 : 3.0) * near * (1.0 - roadWet);
        }`
      )
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = normalize((viewMatrix * vec4(normalize(vec3(roadBump.x, 1.0, roadBump.y)), 0.0)).xyz);')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = roadRough;')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = roadMetal;')
      .replace('#include <aomap_fragment>', '#include <aomap_fragment>\nreflectedLight.indirectDiffuse *= roadAO;\nreflectedLight.directDiffuse *= mix(1.0, roadAO, 0.5);\nreflectedLight.indirectSpecular *= mix(0.3, 1.0, roadWet);');
  };
  mat.customProgramCacheKey = () => 'road-v4';
  return mat;
}

/** Sidewalk: concrete slabs, granite curbs, stains and wear, computed from world position. */
export function createSidewalkMaterial(pitch, half, street, block) {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85 });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = worldUniforms.uNight;
    Object.assign(shader.uniforms, groundUniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSWP;\nvarying vec3 vSWN;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvec4 swp = vec4(transformed,1.0);\n#ifdef USE_INSTANCING\nswp = instanceMatrix*swp;\n#endif\nvSWP = (modelMatrix*swp).xyz;\nvSWN = normal;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vSWP;
        varying vec3 vSWN;
        uniform float uNight;
        float sh(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
        float sn(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
          return mix(mix(sh(i),sh(i+vec2(1,0)),f.x), mix(sh(i+vec2(0,1)),sh(i+vec2(1,1)),f.x), f.y); }
        float swAO = 1.0;
        precision highp sampler2DArray;
        uniform sampler2DArray uGndA;
        uniform sampler2DArray uGndN;
        uniform float uGndReady;
        // two rotated, offset samples blended by noise hide the tile repeat
        vec4 gndTex(sampler2DArray t, vec2 uv, float L, float k) {
          vec2 uv2 = mat2(0.8, -0.6, 0.6, 0.8) * uv * 0.73 + vec2(0.37, 0.61);
          vec4 a = texture(t, vec3(uv, L)), b = texture(t, vec3(uv2, L));
          return mix(a, b, k);
        }
        vec2 swBump = vec2(0.0);
        float swRough = 0.85;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          vec2 bq = mod(vSWP.xz + ${half.toFixed(1)} - ${(street / 2).toFixed(1)}, ${pitch.toFixed(1)});
          vec2 ed = min(bq, ${block.toFixed(1)} - bq);
          float edge = min(ed.x, ed.y);
          bool inGrid = abs(vSWP.x) < ${half.toFixed(1)} && abs(vSWP.z) < ${half.toFixed(1)};
          if (!inGrid) edge = 3.0;
          vec3 col = vec3(0.47, 0.46, 0.44);
          vec2 sg = bq / 1.5;
          vec2 sid = floor(sg), sf = fract(sg);
          vec2 saa = fwidth(sg) + 1e-3;
          float joint = 1.0 - smoothstep(0.0, 0.03 + saa.x, min(min(sf.x, 1.0 - sf.x), min(sf.y, 1.0 - sf.y)));
          if (uGndReady > 0.5) {
            // each slab samples the scanned concrete at its own offset so slabs differ
            vec2 suv = vSWP.xz / 2.6 + vec2(sh(sid), sh(sid + 3.3)) * 3.0;
            float kb = smoothstep(0.3, 0.7, sn(vSWP.xz * 0.06));
            vec4 cA = gndTex(uGndA, suv, 2.0, kb), cN = gndTex(uGndN, suv, 2.0, kb);
            col = cA.rgb * vec3(0.92, 0.93, 0.95) * 0.85;
            swBump = cN.rg * 2.0 - 1.0;
            swRough = 0.7 + 0.3 * cN.b;
          }
          col *= 0.88 + 0.2 * sh(sid);
          col *= 0.86 + 0.28 * sn(vSWP.xz * 0.35);
          col *= 1.0 - joint * 0.35 * (1.0 - smoothstep(0.1, 0.4, saa.x));
          // stains and gum spots
          col *= 1.0 - smoothstep(0.6, 0.85, sn(vSWP.xz * 0.18 + 5.0)) * 0.25;
          col *= 1.0 - step(0.985, sh(floor(vSWP.xz * 6.0))) * 0.5;
          // granite curb
          float curb = 1.0 - smoothstep(0.32, 0.36, edge);
          vec3 granite = vec3(0.56, 0.56, 0.55) * (0.85 + 0.3 * sh(floor(vSWP.xz * 20.0)));
          col = mix(col, granite, curb);
          if (vSWN.y < 0.5) col = granite * 0.9;
          // darker toward the buildings
          swAO = mix(0.7, 1.0, smoothstep(5.2, 3.6, edge));
          diffuseColor.rgb = col;
        }`)
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nif (vSWN.y > 0.5) normal = normalize((viewMatrix * vec4(normalize(vec3(swBump.x, 1.0, swBump.y)), 0.0)).xyz);')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = swRough;')
      .replace('#include <aomap_fragment>', '#include <aomap_fragment>\nreflectedLight.indirectDiffuse *= swAO;\nreflectedLight.indirectSpecular *= 0.4;');
  };
  mat.customProgramCacheKey = () => 'sidewalk-v3';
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

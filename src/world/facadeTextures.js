import * as THREE from 'three/webgpu';
import { texture, uniform, uniformArray } from 'three/tsl';

// Photogrammetry facade materials (ambientCG, CC0), packed offline into three images per layer:
//   fN_a.jpg  colour (AO baked in)          -> sRGB array
//   fN_n.jpg  normal.x, normal.y, height     -> linear array
//   fN_r.jpg  roughness, glass mask, lit-window emission (512px) -> linear array
// meta.json gives, per layer, the window grid per tile (rows = floors, cols = bays) and the phase of
// the first pier / spandrel so windows can be aligned with building corners and floor lines.

export const FACADE_LAYERS = 12;
// 1x1 placeholders keep the samplers typed as texture arrays until the photos arrive
function placeholderArray(layers, srgb) {
  const t = new THREE.DataArrayTexture(new Uint8Array(4 * layers).fill(128), 1, 1, layers);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}
export const facadeUniforms = {
  uFacA: texture(placeholderArray(FACADE_LAYERS, true)),
  uFacN: texture(placeholderArray(FACADE_LAYERS, false)),
  uFacR: texture(placeholderArray(FACADE_LAYERS, false)),
  uFacMeta: uniformArray(Array.from({ length: FACADE_LAYERS }, () => new THREE.Vector4(6, 6, 0, 0)), 'vec4'),
  uFacReady: uniform(0),
};

// Photographed ground / roof materials: 0 asphalt, 1 patched asphalt, 2 weathered concrete (sidewalk),
// 3 roof gravel, 4 grey roof membrane, 5 dark concrete, 6 paving.  gN_a colour, gN_n (normal.xy, roughness)
export const GROUND_LAYERS = 7;
export const groundUniforms = {
  uGndA: texture(placeholderArray(GROUND_LAYERS, true)),
  uGndN: texture(placeholderArray(GROUND_LAYERS, false)),
  uGndReady: uniform(0),
};

async function loadPixels(url, size) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('facade texture ' + url + ' ' + res.status);
  const bmp = await createImageBitmap(await res.blob(), { imageOrientation: 'flipY' });
  const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(size, size) : Object.assign(document.createElement('canvas'), { width: size, height: size });
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bmp, 0, 0, size, size);
  bmp.close?.();
  return g.getImageData(0, 0, size, size).data;
}

function makeArray(data, size, srgb, aniso, layers = FACADE_LAYERS) {
  const t = new THREE.DataArrayTexture(data, size, size, layers);
  t.format = THREE.RGBAFormat;
  t.type = THREE.UnsignedByteType;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = aniso;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

/** Loads all facade layers; resolves when the GPU arrays are ready. `size` 1024 (High) or 512 (Low). */
export async function loadFacadeTextures(renderer, size = 1024) {
  const base = (import.meta.env?.BASE_URL || './') + 'tex/facades/';
  const meta = await (await fetch(base + 'meta.json')).json();
  const rs = Math.min(512, size);
  const A = new Uint8Array(size * size * 4 * FACADE_LAYERS);
  const N = new Uint8Array(size * size * 4 * FACADE_LAYERS);
  const R = new Uint8Array(rs * rs * 4 * FACADE_LAYERS);
  await Promise.all(
    meta.slice(0, FACADE_LAYERS).map(async (m, i) => {
      const [a, n, r] = await Promise.all([loadPixels(`${base}f${i}_a.jpg`, size), loadPixels(`${base}f${i}_n.jpg`, size), loadPixels(`${base}f${i}_r.jpg`, rs)]);
      A.set(a, i * size * size * 4);
      N.set(n, i * size * size * 4);
      R.set(r, i * rs * rs * 4);
      facadeUniforms.uFacMeta.array[i].set(m.rows, m.cols, m.pu, m.pv);
    })
  );
  const aniso = Math.min(8, renderer.getMaxAnisotropy());
  facadeUniforms.uFacA.value = makeArray(A, size, true, aniso);
  facadeUniforms.uFacN.value = makeArray(N, size, false, aniso);
  facadeUniforms.uFacR.value = makeArray(R, rs, false, aniso);
  facadeUniforms.uFacReady.value = 1;
  return meta;
}

/** Loads the ground / roof material array. */
export async function loadGroundTextures(renderer, size = 1024) {
  const base = (import.meta.env?.BASE_URL || './') + 'tex/ground/';
  const A = new Uint8Array(size * size * 4 * GROUND_LAYERS);
  const N = new Uint8Array(size * size * 4 * GROUND_LAYERS);
  await Promise.all(
    Array.from({ length: GROUND_LAYERS }, async (_, i) => {
      const [a, n] = await Promise.all([loadPixels(`${base}g${i}_a.jpg`, size), loadPixels(`${base}g${i}_n.jpg`, size)]);
      A.set(a, i * size * size * 4);
      N.set(n, i * size * size * 4);
    })
  );
  const aniso = Math.min(16, renderer.getMaxAnisotropy());
  groundUniforms.uGndA.value = makeArray(A, size, true, aniso, GROUND_LAYERS);
  groundUniforms.uGndN.value = makeArray(N, size, false, aniso, GROUND_LAYERS);
  groundUniforms.uGndReady.value = 1;
}

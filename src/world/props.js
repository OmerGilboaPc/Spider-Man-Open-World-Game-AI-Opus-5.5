import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

/**
 * Photogrammetry street furniture (Poly Haven, CC0), baked by the asset script into small
 * meshopt-compressed GLBs with 512px WebP textures. Each prop becomes one or more
 * (geometry, material) parts in metres with its base at y = 0, ready for instancing.
 */
export const PROP_NAMES = [
  'fire_hydrant', 'metal_trash_can', 'painted_wooden_bench', 'planter_box_01', 'trashbag',
  'utility_box_01', 'power_box_01', 'exterior_aircon_unit', 'concrete_road_barrier_02',
];

/** name -> [{ geometry, material }] for every prop that loaded. */
export const scannedProps = {};

export async function loadProps(renderer) {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const base = (import.meta.env?.BASE_URL || './') + 'models/';
  const aniso = Math.min(8, renderer.getMaxAnisotropy?.() || 1);
  await Promise.all(PROP_NAMES.map(async (name) => {
    try {
      const gltf = await loader.loadAsync(base + name + '.glb');
      const parts = [];
      gltf.scene.updateMatrixWorld(true);
      gltf.scene.traverse((o) => {
        if (!o.isMesh) return;
        const geometry = o.geometry.clone().applyMatrix4(o.matrixWorld);
        // dequantize (meshopt quantization) so instancing and normals behave like plain meshes
        for (const k of Object.keys(geometry.attributes)) {
          const a = geometry.attributes[k];
          if (a.isInterleavedBufferAttribute || a.normalized || !(a.array instanceof Float32Array)) {
            const f = new Float32Array(a.count * a.itemSize);
            for (let i = 0; i < a.count; i++) for (let c = 0; c < a.itemSize; c++) f[i * a.itemSize + c] = a.getComponent(i, c);
            geometry.setAttribute(k, new THREE.BufferAttribute(f, a.itemSize));
          }
        }
        geometry.computeBoundingSphere();
        const material = o.material;
        for (const t of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'alphaMap']) if (material[t]) material[t].anisotropy = aniso;
        parts.push({ geometry, material });
      });
      if (parts.length) scannedProps[name] = parts;
    } catch (e) {
      console.warn('prop unavailable: ' + name, e);
    }
  }));
  return scannedProps;
}

/**
 * Instances a scanned prop: one InstancedMesh per part and per 240 m cell of the city, so
 * frustum culling skips the furniture of streets out of view. fill(item, i) returns a Matrix4.
 * Returns null when the prop did not load.
 */
export function instanceProp(name, list, fill, { cast = true, cell = 240 } = {}) {
  const parts = scannedProps[name];
  if (!parts || !list.length) return null;
  const cells = new Map();
  const p = new THREE.Vector3();
  list.forEach((it, i) => {
    const m = fill(it, i).clone();
    p.setFromMatrixPosition(m);
    const key = Math.floor(p.x / cell) + ',' + Math.floor(p.z / cell);
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(m);
  });
  const group = new THREE.Group();
  for (const mats of cells.values()) {
    for (const part of parts) {
      const mesh = new THREE.InstancedMesh(part.geometry, part.material, mats.length);
      mats.forEach((m, i) => mesh.setMatrixAt(i, m));
      mesh.castShadow = cast && !part.material.transparent;
      mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      group.add(mesh);
    }
  }
  return group;
}

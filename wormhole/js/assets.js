// Loading. Textures are KTX2 (Basis) so they stay compressed in GPU memory; models are GLB.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

const base = new URL('../', import.meta.url).href;

export function createAssets(renderer, onProgress) {
  const ktx2 = new KTX2Loader().setTranscoderPath(base + 'vendor/three/addons/libs/basis/').detectSupport(renderer);
  const gltf = new GLTFLoader().setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder);
  const img = new THREE.TextureLoader();
  const raw = new THREE.FileLoader().setResponseType('arraybuffer'), files = [];
  // Progress in bytes. A file whose size is not known yet counts as an average one.
  const load = (loader, url) => {
    const f = { size: 6e5, got: 0 }, tell = () => onProgress?.(files.reduce((n, k) => n + k.got, 0), files.reduce((n, k) => n + k.size, 0)); files.push(f); tell();
    return loader.loadAsync(base + url, (e) => { if (e.lengthComputable) f.size = Math.max(e.total, e.loaded); f.got = Math.min(e.loaded, f.size * 0.98); tell(); }).finally(() => { f.got = f.size; tell(); });
  };
  const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  return {
    // url is relative to wormhole/, e.g. 'assets/sky/earth_day_2k.ktx2'
    texture(url, { srgb = false, repeat = false, mips = true } = {}) {
      const loader = /\.ktx2$/.test(url) ? ktx2 : img;
      return load(loader, url).then((t) => {
        t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
        t.anisotropy = aniso;
        if (!mips) { t.generateMipmaps = false; t.minFilter = THREE.LinearFilter; }
        t.needsUpdate = true; return t;
      });
    },
    glb: (url) => load(gltf, url),
    buffer: (url) => load(raw, url),
  };
}

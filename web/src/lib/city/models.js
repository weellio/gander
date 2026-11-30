// The 3D models the city uses in place of parts built in code. Each is made from a painted reference
// picture (scripts/art/gen_tower_art.py), turned into a mesh, then cut into named moving parts and shrunk
// in Blender (scripts/art/split_model.py). They are served from /art/. A missing model is not fatal:
// the part built in code stays.
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { ATLAS } from '../tower-atlas.js';

// yaw: how far to turn each model so its nose points along +X. length / height: its size in metres.
export const MODEL_FIT = {
  goose: { height: 0.98, yaw: 0 },
  // wheels: [how far along the body (fraction of its length, 0 = middle), diameter]. gauge: half the distance between rails.
  train: { length: 3.5, yaw: Math.PI / 2, vent: [0.33, 1.0], gauge: 0.36, wheels: [[0.3, 0.52], [0.16, 0.52], [0.02, 0.52], [-0.22, 0.42], [-0.38, 0.42]] },
  wheel: { height: 1, yaw: 0 },
  cart: { length: 2.1, yaw: Math.PI / 2 },
  robot: { height: 1.45, yaw: 0 },
  console: { height: 1.25, yaw: 0 },
  bench: { height: 1.0, yaw: 0 },
  lever: { height: 1.05, yaw: 0 },
  horn: { height: 1.35, yaw: 0 },
  lamp: { height: 2.5, yaw: 0 },
  engine: { length: 1.15, yaw: 0 },
};
let loading = null;
export function loadCityModels() {
  if (!loading) {
    const loader = new GLTFLoader(), v = ATLAS.v ? '?v=' + ATLAS.v : '';
    const one = (name) => new Promise((resolve) => loader.load('/art/tower_' + name + '.glb' + v, (g) => resolve(g.scene), undefined, () => resolve(null)));
    loading = Promise.all(Object.keys(MODEL_FIT).map(one)).then((list) => Object.fromEntries(Object.keys(MODEL_FIT).map((k, i) => [k, list[i]])));
  }
  return loading;
}

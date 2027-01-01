// Shared constants. 1 unit = 1 metre, +Y up, camera looks down -Z. Radiance is scene-linear; the
// pipeline applies exposure and tone mapping, so no module may tone-map or sRGB-encode.
export const SUN_LUX = 10;          // DirectionalLight intensity: lambert radiance = albedo * SUN_LUX / PI
export const SKY_RADIUS = 9000;     // celestial shells are camera-centred at about this radius
export const CAM = { near: 0.5, far: 16000, fov: 58 };

// Every wormhole has two mouths, each a sphere in its own place (see track.js for where they are).
// r(l) is the circumferential radius at proper distance l from the middle of the throat: rho for |l| <= a, flaring
// to flat space outside over a width set by W (the "lensing width").
export const WH = { rho: 42, a: 10, W: 0.09 * 42 };
// How a direction on one mouth corresponds to one on the other: mirrored through the xy plane, so flying in
// along -Z comes out flying along -Z, still upright.
export const Q = [1, 1, -1];
export const CLEAR_RADIUS = 380;    // no rock or gate surface inside this distance of a mouth

// sunColor tints the sunlight of a place, exposure is what its camera operator would set for it. shine, where given, replaces the
// sky module's own estimate of the light the planet throws back: in B the sunlit Earth fills half the sky under everything.
export const PLACES = {
  A: { id: 'A', name: 'Saturn', sunDir: [0.88, 0.35, 0.30], sunColor: [1, 0.69, 0.38], exposure: 1.25 },
  B: { id: 'B', name: 'Earth', sunDir: [-0.74, 0.46, 0.22], sunColor: [1, 0.985, 0.96], exposure: 1.1, shine: { dir: [-0.12, -0.93, -0.35], color: [0.50, 0.69, 1], intensity: 2.5 } },
  C: { id: 'C', name: "Jupiter's shadow", sunDir: [-0.1, 0, -1], sunColor: [1, 0.96, 0.90], exposure: 3.5 },      // the sun moves here, see sky_jupiter.js
};

export const TIERS = [
  { name: 'low', dpr: 1.25, msaa: 0, cubeIn: 512, cubeOut: 256, shadow: 1024, rocks: 0.45, debris: 0.35, tex: '1k', bloomLevels: 5 },
  { name: 'med', dpr: 1.75, msaa: 4, cubeIn: 1024, cubeOut: 512, shadow: 1536, rocks: 0.75, debris: 0.7, tex: '2k', bloomLevels: 6 },
  { name: 'high', dpr: 2, msaa: 4, cubeIn: 1536, cubeOut: 768, shadow: 2048, rocks: 1, debris: 1, tex: '4k', bloomLevels: 6 },
];

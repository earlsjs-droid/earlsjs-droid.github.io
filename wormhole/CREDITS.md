# Credits

Everything not listed here (code, shaders, the ship, the gates, the dock, the tunnel, rock placement, dust, lens dirt and starburst) was made for this project.

All pictures were resized, recoloured and recompressed to KTX2. None of the people or organisations named here endorses this project.

## Sky (`assets/sky`)

| Files | Source | Author | Licence | Changes |
| --- | --- | --- | --- | --- |
| `stars.bin`, `stars_faint.bin`, `milkyway.ktx2`, `milkyway_2k.ktx2` | [Deep Star Maps 2020](https://svs.gsfc.nasa.gov/4851) | NASA/Goddard Space Flight Center Scientific Visualization Studio (Ernie Wright); star data from Hipparcos-2, Tycho-2 and Gaia DR2 (ESA/Gaia/DPAC) | US Government, public domain | Stars taken out into a list of points, the rest smoothed |
| `saturn_1k.ktx2`, `saturn_2k.ktx2`, ring colour in `rings.bin` | [Solar System Scope textures](https://www.solarsystemscope.com/textures/) | Solar System Scope (INOVE) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Resized, recoloured |
| Ring density in `rings.bin` | [Cassini UVIS, Beta Centauri occultations 2008-188, 2008-202, 2008-203](https://pds-rings.seti.org/holdings/volumes/COUVIS_8xxx/COUVIS_8001/) | NASA, Cassini UVIS team, PDS Ring-Moon Systems Node | US Government, public domain | Averaged into one profile |
| `jupiter_night.ktx2` | [8k Jupiter](https://www.solarsystemscope.com/textures/download/8k_jupiter.jpg) | Solar System Scope (INOVE) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Cropped, resized, recoloured for the night side |
| `earth_2k.ktx2`, `earth_4k.ktx2` (ground) | [Blue Marble Next Generation, October 2004](https://assets.science.nasa.gov/content/dam/science/esd/eo/images/bmng/bmng-base/october/world.200410.3x21600x10800.jpg) | NASA Earth Observatory (Reto Stockli) | US Government, public domain | Cropped, resized, recoloured |
| `earth_2k.ktx2`, `earth_4k.ktx2` (clouds) | [Global Imagery Browse Services](https://gibs.earthdata.nasa.gov/), GOES-East ABI band 2 | NOAA, NASA | US Government, public domain | Clouds separated from the ground |
| `earthmask_1k.ktx2`, `earthmask_2k.ktx2` (sea) and the tint of shallow water | [Bathymetry](https://visibleearth.nasa.gov/images/73963/bathymetry) | NASA Earth Observatory, data from GEBCO | US Government, public domain | Turned into a mask |
| `earthmask_1k.ktx2`, `earthmask_2k.ktx2` (city lights) | [Black Marble 2016](https://assets.science.nasa.gov/content/dam/science/esd/eo/images/imagerecords/144000/144898/BlackMarble_2016_3km.jpg) | NASA Earth Observatory, Suomi NPP VIIRS | US Government, public domain | Turned into a mask |

## Rocks (`assets/rocks`)

Shapes, simplified, rescaled, with their relief baked anew:

| Source | Author | Licence |
| --- | --- | --- |
| [Bennu](https://assets.science.nasa.gov/content/dam/science/psd/solar/2023/09/b/Bennu_1_1.glb), [Itokawa](https://assets.science.nasa.gov/content/dam/science/psd/solar/2023/09/i/Itokawa_1_1.glb), [Eros](https://assets.science.nasa.gov/content/dam/science/psd/solar/2023/09/e/Eros_1_10.glb) | NASA | US Government, public domain |
| [moon_rock_02](https://polyhaven.com/a/moon_rock_02) | Rico Cilliers, Greg Zaal, Jenelle van Heerden (Poly Haven) | CC0 |
| [moon_rock_03](https://polyhaven.com/a/moon_rock_03), [moon_rock_04](https://polyhaven.com/a/moon_rock_04), [moon_rock_05](https://polyhaven.com/a/moon_rock_05), [moon_rock_06](https://polyhaven.com/a/moon_rock_06), [moon_rock_07](https://polyhaven.com/a/moon_rock_07) | Greg Zaal, Rico Cilliers, Jenelle van Heerden (Poly Haven) | CC0 |
| [namaqualand_boulder_03](https://polyhaven.com/a/namaqualand_boulder_03) | Jenelle van Heerden, Dario Barresi (Poly Haven) | CC0 |
| [namaqualand_boulder_04](https://polyhaven.com/a/namaqualand_boulder_04) | Jenelle van Heerden (Poly Haven) | CC0 |

Surfaces, blended into shared tiling detail:

| Source | Author | Licence |
| --- | --- | --- |
| [aerial_rocks_01](https://polyhaven.com/a/aerial_rocks_01), [aerial_rocks_04](https://polyhaven.com/a/aerial_rocks_04) | Rob Tuytel (Poly Haven) | CC0 |
| [rock_face](https://polyhaven.com/a/rock_face) | Greg Zaal, Dario Barresi (Poly Haven) | CC0 |
| [dark_rock](https://polyhaven.com/a/dark_rock) | Amal Kumar (Poly Haven) | CC0 |
| [moon_03](https://polyhaven.com/a/moon_03), [moon_dusted_04](https://polyhaven.com/a/moon_dusted_04), [moon_meteor_02](https://polyhaven.com/a/moon_meteor_02) | Greg Zaal, Rico Cilliers, Jenelle van Heerden (Poly Haven) | CC0 |

## The small moon and its tunnel (`assets/moon`)

Relief and colour for a shape made in code, with its light baked in:

| Source | Author | Licence |
| --- | --- | --- |
| [marble_cliff_02](https://polyhaven.com/a/marble_cliff_02), [marble_cliff_03](https://polyhaven.com/a/marble_cliff_03), [marble_cliff_06](https://polyhaven.com/a/marble_cliff_06), [rocky_terrain](https://polyhaven.com/a/rocky_terrain), [rusty_metal_05](https://polyhaven.com/a/rusty_metal_05) | Amal Kumar (Poly Haven) | CC0 |
| [rock_face_03](https://polyhaven.com/a/rock_face_03) | Dario Barresi, Rico Cilliers (Poly Haven) | CC0 |
| [aerial_rocks_01](https://polyhaven.com/a/aerial_rocks_01) | Rob Tuytel (Poly Haven) | CC0 |
| [rust_coarse_01](https://polyhaven.com/a/rust_coarse_01) | Dimitrios Savva, Rico Cilliers (Poly Haven) | CC0 |
| [namaqualand_boulder_04](https://polyhaven.com/a/namaqualand_boulder_04) | Jenelle van Heerden (Poly Haven) | CC0 |

## Gates and dock (`assets/gates`)

Rust, grime and worn paint, blended into sheets for metalwork made in code:

| Source | Author | Licence |
| --- | --- | --- |
| [rusty_metal_03](https://polyhaven.com/a/rusty_metal_03), [rusty_metal_04](https://polyhaven.com/a/rusty_metal_04), [rusty_metal_05](https://polyhaven.com/a/rusty_metal_05) | Amal Kumar (Poly Haven) | CC0 |
| [rust_coarse_01](https://polyhaven.com/a/rust_coarse_01) | Dimitrios Savva, Rico Cilliers (Poly Haven) | CC0 |
| [Rust004](https://ambientcg.com/view?id=Rust004), [PaintedMetal009](https://ambientcg.com/view?id=PaintedMetal009), [PaintedMetal013](https://ambientcg.com/view?id=PaintedMetal013) | Lennart Demes (ambientCG) | CC0 |

## Ship (`assets/ship`)

Surface wear, blended into textures for a model made in code:

| Source | Author | Licence |
| --- | --- | --- |
| [SurfaceImperfections003](https://ambientcg.com/view?id=SurfaceImperfections003), [SurfaceImperfections015](https://ambientcg.com/view?id=SurfaceImperfections015), [Scratches003](https://ambientcg.com/view?id=Scratches003), [Scratches005](https://ambientcg.com/view?id=Scratches005), [PaintedMetal004](https://ambientcg.com/view?id=PaintedMetal004), [Metal009](https://ambientcg.com/view?id=Metal009), [Metal046B](https://ambientcg.com/view?id=Metal046B), [Foil001](https://ambientcg.com/view?id=Foil001), [Foil002](https://ambientcg.com/view?id=Foil002), [Fabric030](https://ambientcg.com/view?id=Fabric030), [PaintedPlaster017](https://ambientcg.com/view?id=PaintedPlaster017) | Lennart Demes (ambientCG) | CC0 |
| Lettering painted with [Liberation Sans Bold](https://github.com/liberationfonts/liberation-fonts); the font itself is not included | Red Hat, Ascender | SIL Open Font License 1.1 |

## Code

| Part | Author | Licence |
| --- | --- | --- |
| [three.js](https://threejs.org) r188 (`vendor/three`) | three.js authors | MIT, see `vendor/three/LICENSE` |
| [Basis Universal transcoder](https://github.com/BinomialLLC/basis_universal) | Binomial LLC | Apache 2.0 |
| [meshoptimizer decoder](https://github.com/zeux/meshoptimizer) | Arseny Kapoulkine | MIT |
| [ktx-parse](https://github.com/donmccurdy/KTX-Parse), [zstddec](https://github.com/donmccurdy/zstddec) | Don McCurdy | MIT |
| AgX film curve in `js/pipeline.js` | Troy Sobotka, short fit by Benjamin Wrensch | MIT |
| Wormhole shape and light paths in `js/wormhole_math.js` | After Oliver James, Eugenie von Tunzelmann, Paul Franklin and Kip Thorne, [Visualizing Interstellar's Wormhole](https://arxiv.org/abs/1502.03809), 2015 | Written anew from the published equations |

## Lettering on screen

- Testimony 1, the typeface of the author of this game, used with its copyright notice kept in the file.
- Antonio Light by The Antonio Project Authors (https://github.com/googlefonts/antonioFont), SIL Open Font License 1.1; the licence is in `assets/font/tall_LICENSE.txt`.

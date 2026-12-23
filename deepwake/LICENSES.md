# DEEPWAKE: licences and credits

DEEPWAKE ships three kinds of material. Everything else (all geometry, textures, music and sound effects) is generated
in code at run time, so there are no image, model or audio files to attribute.

## 1. DEEPWAKE itself

All game code in `js/`, `css/` and `index.html`, the procedural art, the procedural audio, the circuit designs, the
`og.jpg` share image (a screenshot of the game) and `apple-touch-icon.png` are

Copyright (c) 2026 J.S. Earls. All rights reserved.

(The author has not attached an open-source licence to the game itself. To publish it under one, replace this section.)

## 2. three.js (MIT)

`vendor/three/three.module.min.js` is three.js **r170** (npm package `three@0.170.0`, `REVISION = "170"`), and
`vendor/three/addons/` holds the unmodified files from the same release's `examples/jsm/`
(postprocessing passes, shaders, `utils/BufferGeometryUtils.js`, `math/ImprovedNoise.js`, `math/SimplexNoise.js`).
All of it is the work of the three.js authors and is covered by the MIT licence in
[`vendor/three/LICENSE`](vendor/three/LICENSE):

> Copyright (c) 2010-2024 three.js authors. Permission is hereby granted, free of charge, to any person obtaining a
> copy of this software and associated documentation files, to deal in the Software without restriction ...

Project: https://threejs.org/ (source: https://github.com/mrdoob/three.js). Only a handful of the vendored addon files
are loaded by the game (`Pass`, `RenderPass`, `EffectComposer`, `MaskPass`, `ShaderPass`, `CopyShader`).

## 3. Fonts (SIL Open Font License 1.1)

The six `.woff2` files in `fonts/` are the Latin subsets distributed by Fontsource (`@fontsource/saira-condensed` 5.3.0
and `@fontsource/rajdhani` 5.3.0). The font files are used unmodified. The CSS family names `DW Display` and `DW UI` are
only local aliases in `css/style.css`.

| Files | Font | Copyright | Licence text |
| --- | --- | --- | --- |
| `fonts/saira-cond-600.woff2`, `saira-cond-800.woff2`, `saira-cond-900.woff2` | Saira Condensed (SemiBold, ExtraBold, Black) | Copyright 2016 The Saira Project Authors (omnibus.type@gmail.com), with Reserved Font Name "Saira" | [`fonts/OFL-Saira-Condensed.txt`](fonts/OFL-Saira-Condensed.txt) |
| `fonts/rajdhani-500.woff2`, `rajdhani-600.woff2`, `rajdhani-700.woff2` | Rajdhani (Medium, SemiBold, Bold) | Copyright (c) 2014 Indian Type Foundry (info@indiantypefoundry.com) | [`fonts/OFL-Rajdhani.txt`](fonts/OFL-Rajdhani.txt) |

Both fonts are licensed under the SIL Open Font License, Version 1.1 (https://openfontlicense.org). The full licence
text and copyright notices sit next to the font files, as the licence requires when the fonts are redistributed. The
fonts are not sold on their own.

## Privacy

The game makes no network requests other than loading its own files from the same origin, uses no analytics or
third-party services, and stores only your settings and best times in this browser's `localStorage` (key `deepwake.v1`).

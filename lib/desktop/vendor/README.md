# Vendored beat detector

`beat-detect.js` is a browser IIFE bundle of the `detect()` entry point from
[`@audio/beat@2.1.0`](https://github.com/audiojs/beat), built with esbuild.

- Upstream license: MIT, copyright Dmitry Iv (see `beat-detect.LICENSE`).
- The bundle contains the `@audio/beat-*` atom implementations used by
  `detect()`; no runtime npm dependency is required.
- This legacy bundle is no longer loaded or served. The desktop helper now
  uses the streaming clock in `beat-clock.js` and a stereo spectrum AudioWorklet.
- Rebuild from a temporary package install with:

  ```text
  npm install @audio/beat@2.1.0 esbuild
  echo "import { detect } from '@audio/beat'; globalThis.WhaleBeat = { detect }" > beat-entry.js
  ./node_modules/.bin/esbuild beat-entry.js --bundle --minify --format=iife --outfile=beat-detect.js
  ```

The wrapper `audio-beat.js` schedules the character's press against
`AudioContext.currentTime`. The AudioWorklet emits 64 bands per channel at
30 Hz. The clock keeps a short history of envelopes and onset times.

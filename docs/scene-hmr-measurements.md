# Native scene refresh measurements

**Decision, November 30, 2026.** Keep the mounted scene as the refresh boundary. Defer individual mesh, layer, and shape preservation. The measured implementation preserves the editor viewport and input focus. A one-cell edit still rebuilds every child in the edited scene, but these runs do not establish how much of the remaining latency an identity-preserving implementation could save.

## Experiment

The same Vite plugin and Chromium fixture loaded two compiled development runtimes. The baseline was the whole-root implementation at `f7ced7a70`. The comparison was the host-preserving stack at `25368067a`. The environment was Linux 7.3.5 on a six-vCPU arm64 host, Node 26.13.1, headless Chromium 147.0.7727.0 with software WebGL, Vite 8.4.0, Three 0.187.0, and Konva 10.11.0.

Both grids occupied a 256 × 256 viewport. Each Three cell owned a box geometry and a basic material. Each Konva cell was a cached rectangle in a single layer. Every edit changed the color of one cell and a revision marker in the scene-child module. The host file and keys stayed fixed.

The driver sampled the browser clock immediately before writing the file and stopped at the first native draw callback for the new revision. Timing includes the Playwright round trip, Vite file notification and transform, scene setup, and drawing through that callback. Display presentation and asynchronous GPU completion extend beyond this interval. Each run opened a fresh page per scene size, discarded one warm-up edit, and timed nine edits. Two runs per runtime used opposite orders, for 18 timed edits per renderer and scene size.

| Renderer | Cells | Whole root, median (range) | Retained host, median (range) |
| -------- | ----: | -------------------------: | ----------------------------: |
| Three    |    64 |              40 ms (30–75) |               30.5 ms (18–73) |
| Three    |   256 |             69 ms (46–101) |               48.5 ms (31–89) |
| Konva    |    64 |              28 ms (17–42) |                 29 ms (19–46) |
| Konva    |   256 |            44.5 ms (30–75) |               39.5 ms (32–59) |

Both runtimes rebuilt 64 or 256 meshes or rectangles per edit. In the 256-mesh scene this created and released 256 explicit geometries and 256 explicit materials per edit. In the 256-rectangle scene it rebuilt 256 caches per edit. Over an initial mount and ten edits, the baseline created and released eleven hosts. The retained-host runtime created and released one. Resource and node counters balanced after final disposal in every run. The counters cover explicit JSX resources and native refs or destroys. They do not measure GPU bytes.

## Ownership and remaining cost

The integration probes also exercised a Three viewport with OrbitControls and a borrowed camera, and a Konva editor with a Transformer and two layers. Holding the host preserves the camera controls or native Stage pan and zoom. Atom-backed model data survives both refresh strategies. An edited scene still invalidates external refs to its old meshes and shapes. The Transformer must attach to the replacement shape and the replacement needs a fresh cache. An interrupted manipulation can end during cleanup. [Three acceptance PR](https://github.com/jeremybanka/atom.io/pull/1800) · [Konva acceptance PR](https://github.com/jeremybanka/atom.io/pull/1801)

Preserving a node across setup would require deciding which scope owns it after replacement. Changes to its key, native constructor, or constructor arguments can require a new instance. A retained instance would need current handlers and refs, fresh cache contents when drawing inputs change, and cleanup rules that distinguish borrowed resources from those owned by the old scope. Failed setup and active pointer capture or transform handles add observable recovery cases.

Revisit a narrower boundary if profiling an actual editor identifies a repeatedly rebuilt, expensive layer. A candidate experiment would retain an independently mounted, unchanged layer and its cache while refreshing a sibling. It would need measurements of edit latency and cache invalidation plus tests for disposal, ref updates, and failed setup. These measurements support deferring that implementation.

## Reproduction

Build the SPA package and run its `bench:scene-hmr` script. By default it uses the package's `dist/development` directory. Pass the absolute path to another checkout's built SPA `dist/development` directory to measure that runtime with the same fixture. The other checkout needs its normal runtime dependencies available. The driver prints the browser version, raw millisecond samples, and final lifecycle counters. Use the same Chromium executable for both runs and reverse their order for the second pair. [Measurement driver](../packages/spa/scripts/measure-scene-hmr.ts) · [Grid fixture](../packages/spa/__tests__/hmr-measure/Grid.tsx)

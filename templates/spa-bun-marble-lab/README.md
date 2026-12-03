# Marble Lab

Build a marble run, orbit the Three.js preview, and scrub a deterministic replay. SPA and atom.io drive the editor, Bun serves the page and handles HMR, and Elysia saves tracks in SQLite. Requires Bun 1.4.5 or later and a browser with WebGL 2.

## Run

```sh
bun install
bun run dev

```

In the atom.io workspace, run the template from the root checkout.

```sh
pnpm exec turbo run build --filter=@atom.io/template-spa-bun-marble-lab...
pnpm --filter @atom.io/template-spa-bun-marble-lab dev

```

Open [Marble Lab](http://127.0.0.1:4322/) and add a piece. Select pieces in the viewport or course list to reorder or remove them. Undo and redo apply to the track and its name. Save a track to get a link that opens that snapshot on the same server. SQLite saves to marble-lab.sqlite in the working directory. Set MARBLE\_LAB\_DB to choose a database file, or set PORT to change the local port.

## Try Bun HMR

Add a piece, orbit the camera, and start playback. Change the straight piece color in railTintSelectors in [src/state.ts](./src/state.ts). This readonly selector family shares its module with the piece atom family and other state definitions. The palette and unselected straight rails take the new color while the draft, camera, playback and undo history stay live. Undo after the edit to remove the added piece.

[The Bun plugin](./src/bun-plugin.ts) opts in to experimental per-definition HMR. A useful second check is to change the camera default in cameraAtom after moving the view. The camera takes the new default while the edited track and its undo history stay live.

## Export and verify

**Download replay** exports a single HTML file with the current track, the renderer, and playback controls. The replay works offline. **Verify replay** computes the run checksum on the Elysia server. The build command generates a standalone copy of the starter replay using Bun's browser compile target. The headless verifier uses the same track model as the editor and API. It accepts an optional JSON file with a name and an ordered pieces array containing straight, left, right, or drop.

```sh
bun run build
bun run verify
bun run verify course.json

```

The optional native verifier uses Bun’s experimental AoT compiler. It was tested with a Bun 1.4.6 canary. [Bun AoT documentation](https://bun.com/docs/compiler/aot)

```sh
bun run verify:aot
./dist/verify-run

```

## License

MPL-2.0 or later. See [LICENSE](./LICENSE).

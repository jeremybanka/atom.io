# Switchback

Race low-poly bubble cars for three laps on a seeded rooftop circuit. Switchback is a multiplayer SPA and Three.js starter on Bun. It uses atom.io realtime to stream server-owned state and Elysia to join rooms. Requires Bun 1.5.0 or later and a browser with WebGL 2.

## Play

```sh
bun install
bun run dev

```

From the atom.io checkout:

```sh
pnpm exec turbo run build --filter=@atom.io/template-spa-bun-switchback...
pnpm --filter @atom.io/template-spa-bun-switchback dev

```

Open [Switchback](http://127.0.0.1:4322/). The race fills the window, and its standings, buttons, and gauges are drawn inside the Three.js scene. Create a room and copy its invite link before starting. Up to four players can join, and bots fill open grid slots. Each room grows its own track from a seed, and **New room** grows another. The host starts the race. Karts accelerate on their own, and a light steering assist follows most of each bend, so it is still up to you to hold a line. Rails guard some stretches, and the open edges drop to the street below. A balloon brings a fallen kart back to the road after four seconds. Karts bump each other, and boost panels on the straights kick them forward. The camera pulls back and widens as you speed up, and speed lines stream past the screen edges. Drag left or right anywhere on the track to steer. Drag farther to enter a drift, or start the drag on **Drift** for a lower threshold. Ease back toward the center of the gesture to steer through the slide. Release when the gauge reads **Release** to boost. On a keyboard, steer with the arrow keys, hold Space to drift, press Enter to start, Tab to choose a button, and F for fullscreen. A disconnected driver hands over to a bot while the browser reconnects.

## How the server runs a race

Each room has its own atom.io store. Bun owns the simulation at 30 ticks per second. It computes kart physics, collisions, falls, bots, laps, and results. The client sends bounded steering and drift samples with increasing sequence numbers. The server publishes a single authoritative race atom about 15 times per second through rigid realtime. Each browser predicts its own kart and interpolates opponents. The simulation stays in memory during the race, and SQLite records the finished standings. Set SWITCHBACK\_DB to choose the database file, SWITCHBACK\_LAPS to shorten races, PORT to change the port, or HOST to bind beyond loopback.

## Try Bun HMR

Start a race with two browsers. Edit the first kart color or the chase-camera default in [src/state.ts](./src/state.ts). The running race should keep its tick and lap count while the style changes in the client. A visual edit can be tested without restarting the authoritative simulation.

To share a development server, point an ngrok or Cloudflare tunnel at it. For another tunnel, add its hostname to allowedHosts in [bunfig.toml](./bunfig.toml).

## Compile the game

```sh
bun run build
bun run start

```

The build produces one executable with the server, the browser page, and the race simulation, compiled ahead of time. Race results still go to a SQLite file in the working directory.

## Lint, format, and check types

```sh
bun run lint
bun run lint:types
bun run fmt

```

Bun provides all three tools. ESLint runs only the atom.io rules from @atom.io/eslint-plugin, because exact-catch-types needs more type information than bun lint gives to plugins. bun lint runs everything else, including type-aware rules such as no-floating-promises.

## Headless race

The verifier runs the same simulation with four bots and outputs the finish order and tick counts. It can also be compiled ahead of time into a small trimmed executable. [Bun AoT documentation](https://bun.com/docs/compiler/aot)

```sh
bun run verify
bun run verify:aot
./dist/verify-run

```

## License

MPL-2.0 or later. See [LICENSE](./LICENSE).

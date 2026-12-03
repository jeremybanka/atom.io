import { mkdir } from "node:fs/promises"

import { buildReplay } from "../src/offline.ts"
import { STARTER } from "../src/track.ts"

await mkdir(`dist`, { recursive: true })
await Bun.write(`dist/replay.html`, await buildReplay(STARTER))
console.log(`Wrote dist/replay.html`)

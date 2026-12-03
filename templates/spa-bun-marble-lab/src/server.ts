import page from "../index.html"
import { createApi } from "./api.ts"

const api = createApi(process.env[`MARBLE_LAB_DB`] ?? `marble-lab.sqlite`)
const server = Bun.serve({
	hostname: `127.0.0.1`,
	port: process.env[`PORT`] ?? 4322,
	development: process.env[`NODE_ENV`] !== `production`,
	routes: { "/": page },
	fetch: api.fetch,
})

console.log(`Marble Lab is running at ${server.url}`)
process.send?.(server.url.href)

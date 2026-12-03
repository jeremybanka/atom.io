import { Database } from "bun:sqlite"

import { Elysia, t } from "elysia"

import { buildReplay } from "./offline.ts"
import { MAX_PIECES, PIECE_KINDS, summarizeRun } from "./track.ts"

const track = t.Object({
	name: t.String({ minLength: 1, maxLength: 80, pattern: `\\S` }),
	pieces: t.Array(t.UnionEnum([...PIECE_KINDS]), { maxItems: MAX_PIECES }),
})

export function createApi(path: string) {
	const db = new Database(path, { create: true })
	db.exec(`CREATE TABLE IF NOT EXISTS tracks (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		pieces TEXT NOT NULL
	)`)
	const insert = db.query(
		`INSERT INTO tracks (id, name, pieces) VALUES (?, ?, ?)`,
	)
	const select = db.query<
		{ id: string; name: string; pieces: string },
		[string]
	>(`SELECT id, name, pieces FROM tracks WHERE id = ?`)

	return new Elysia({ prefix: `/api` })
		.post(
			`/tracks`,
			({ body, status }) => {
				const id = crypto.randomUUID()
				insert.run(id, body.name, JSON.stringify(body.pieces))
				return status(201, { id })
			},
			{ body: track },
		)
		.get(
			`/tracks/:id`,
			({ params, status }) => {
				const row = select.get(params.id)
				return row
					? {
							id: row.id,
							name: row.name,
							pieces: JSON.parse(row.pieces) as (typeof PIECE_KINDS)[number][],
						}
					: status(404, { message: `Track not found` })
			},
			{ params: t.Object({ id: t.String({ format: `uuid` }) }) },
		)
		.post(`/replay`, ({ body }) => summarizeRun(body), { body: track })
		.post(
			`/export`,
			async ({ body }) =>
				new Response(await buildReplay(body), {
					headers: {
						"content-type": `text/html; charset=utf-8`,
						"content-disposition": `attachment; filename="marble-replay.html"`,
					},
				}),
			{ body: track },
		)
}

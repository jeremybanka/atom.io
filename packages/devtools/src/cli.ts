import { writeSync } from "node:fs"

import { type } from "arktype"
import {
	cli,
	formatWarnings,
	help,
	helpOption,
	optional,
	options,
	parseBooleanOption,
	required,
} from "comline"

import { resolveConnection } from "./discovery.ts"
import {
	listRelayStores,
	readRemoteStore,
	recordRemoteStore,
} from "./remote-read.ts"
import { relayAddress } from "./remote-target.ts"
import { serveRemoteViewer } from "./remote-viewer.ts"
import {
	reportRecording,
	reportSnapshot,
	reportState,
	reportStores,
	reportTrace,
} from "./store-report.ts"

const helpOptions = helpOption(`Show command help.`)
const { help: helpConfig } = helpOptions.optionConfigs
const count = (argument: string) =>
	/^\d+$/.test(argument) ? Number(argument) : NaN
const target = {
	description: `Target URL. Defaults to ATOM_IO_DEVTOOLS_TARGET, then to this project's running dev server.`,
	example: `--target http://127.0.0.1:4319`,
	flag: `t`,
	required: false,
	parse: String,
} as const
const store = {
	description: `Browser store to use, by an id that the stores command lists.`,
	example: `--store 3fa9c1`,
	flag: `s`,
	required: false,
	parse: String,
} as const
const json = {
	description: `Print JSON instead of text.`,
	example: `--json`,
	required: false,
	parse: parseBooleanOption,
} as const
const filter = {
	description: `Keep records whose key contains this text.`,
	example: `--filter todo`,
	required: false,
	parse: String,
} as const
const limit = (description: string) =>
	({
		description,
		example: `--limit 500`,
		required: false,
		parse: count,
	}) as const
const connection = { "help?": `boolean`, "target?": `string` } as const
const reading = {
	...connection,
	"store?": `string`,
	"json?": `boolean`,
} as const
const parse = cli({
	cliName: `atom.io`,
	cliDescription: `Inspect a running atom.io store. Reach a Node process with --target and ATOM_IO_DEVTOOLS_TOKEN, or a browser page through its dev server's bridge.`,
	routes: optional({
		gui: null,
		snapshot: null,
		get: required({ $key: null }),
		trace: required({ $key: null }),
		record: null,
		stores: null,
	}),
	routeOptions: {
		"": helpOptions,
		gui: options(
			`Open the browser viewer for a store.`,
			type({
				...connection,
				"store?": `string`,
				"port?": `0 <= number.integer <= 65535`,
			}),
			{
				help: helpConfig,
				target,
				store,
				port: {
					description: `Loopback port. Use 0 or omit it to pick an available port.`,
					example: `--port 8123`,
					required: false,
					parse: count,
				},
			},
		),
		snapshot: options(
			`List states with value previews, families, transactions, and timelines.`,
			type({
				...reading,
				"filter?": `string`,
				"limit?": `number.integer >= 0`,
			}),
			{
				help: helpConfig,
				target,
				store,
				json,
				filter,
				limit: limit(`Most states to list. Defaults to 100.`),
			},
		),
		"get/$key": options(
			`Print one state's cached value and what reads, writes, and tracks it.`,
			type({ ...reading, "max-chars?": `number.integer >= 0` }),
			{
				help: helpConfig,
				target,
				store,
				json,
				"max-chars": {
					description: `Most characters of the value to print as text. Defaults to 8000.`,
					example: `--max-chars 40000`,
					required: false,
					parse: count,
				},
			},
		),
		"trace/$key": options(
			`Print the dependency tree from one state up to its root atoms.`,
			type({ ...reading, "limit?": `number.integer >= 0` }),
			{
				help: helpConfig,
				target,
				store,
				json,
				limit: limit(`Most tree lines to print. Defaults to 100.`),
			},
		),
		record: options(
			`Watch the store for a while, then print what changed and which transactions ran.`,
			type({
				...reading,
				"for?": `number > 0`,
				"filter?": `string`,
				"limit?": `number.integer >= 0`,
			}),
			{
				help: helpConfig,
				target,
				store,
				json,
				for: {
					description: `Seconds to watch. Defaults to 10. Interrupt to stop early.`,
					example: `--for 5`,
					required: false,
					parse: Number,
				},
				filter,
				limit: limit(
					`Most transactions, and most states, to print. Defaults to 100.`,
				),
			},
		),
		stores: options(
			`List the browser stores connected to a dev server's bridge.`,
			type({ ...connection, "json?": `boolean` }),
			{ help: helpConfig, target, json },
		),
	},
})

/** Run one command. Rejects with a message meant for the person or agent who ran it. */
export async function run(args: readonly string[]): Promise<void> {
	const { inputs, warnings } = parse([``, ``, ...args])
	if (warnings.length) throw new Error(formatWarnings(warnings))
	const print = (text: string) => process.stdout.write(text + `\n`)
	if (inputs.opts.help || inputs.case === ``) {
		print(help(parse.definition))
		return
	}
	const { address: base, token } = resolveConnection(
		inputs.opts.target,
		process.env,
		process.cwd(),
	)
	if (inputs.case === `stores`) {
		print(reportStores(await listRelayStores(base, token), inputs.opts))
		return
	}
	const address = inputs.opts.store
		? relayAddress(base, `/stores/` + encodeURIComponent(inputs.opts.store))
		: base
	switch (inputs.case) {
		case `gui`: {
			const viewer = await serveRemoteViewer(
				address,
				token,
				inputs.opts.port ?? 0,
			)
			print(viewer.url.href)
			break
		}
		case `record`: {
			const seconds = inputs.opts.for ?? 10
			const recording = await recordRemoteStore(
				address,
				token,
				seconds * 1000,
				(stop) => {
					process.once(`SIGINT`, stop)
					process.once(`SIGTERM`, stop)
					writeSync(process.stderr.fd, `recording for ${seconds}s\n`)
				},
			)
			print(reportRecording(recording, inputs.opts))
			break
		}
		case `snapshot`:
			print(reportSnapshot(await readRemoteStore(address, token), inputs.opts))
			break
		case `get/$key`:
			print(
				reportState(await readRemoteStore(address, token), inputs.params.key, {
					json: inputs.opts.json,
					maxChars: inputs.opts[`max-chars`],
				}),
			)
			break
		case `trace/$key`:
			print(
				reportTrace(
					await readRemoteStore(address, token),
					inputs.params.key,
					inputs.opts,
				),
			)
	}
}

/** Run one command as a process would: print a failure to stderr and exit with 1. */
export async function main(args: readonly string[]): Promise<void> {
	try {
		await run(args)
	} catch (error) {
		writeSync(
			process.stderr.fd,
			(error instanceof Error ? error.message : String(error)) + `\n`,
		)
		process.exit(1)
	}
}

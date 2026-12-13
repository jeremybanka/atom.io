#!/usr/bin/env node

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

import { readRemoteStore, recordRemoteStore } from "./remote-read.ts"
import { serveRemoteViewer } from "./remote-viewer.ts"
import {
	reportRecording,
	reportSnapshot,
	reportState,
	reportTrace,
} from "./store-report.ts"

const helpOptions = helpOption(`Show command help.`)
const { help: helpConfig } = helpOptions.optionConfigs
const count = (argument: string) =>
	/^\d+$/.test(argument) ? Number(argument) : NaN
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
const parse = cli({
	cliName: `atom-io-devtools`,
	cliDescription: `Open a viewer for an Atom.io Devtools server, or read its store from the terminal. Set ATOM_IO_DEVTOOLS_TOKEN to the target's token.`,
	routes: optional({
		$target: null,
		snapshot: required({ $target: null }),
		get: required({ $target: required({ $key: null }) }),
		trace: required({ $target: required({ $key: null }) }),
		record: required({ $target: null }),
	}),
	routeOptions: {
		"": helpOptions,
		$target: options(
			`Open the viewer for an HTTP(S) or WebSocket target URL.`,
			type({
				"help?": `boolean`,
				"port?": `0 <= number.integer <= 65535`,
			}),
			{
				help: helpConfig,
				port: {
					description: `Loopback port. Use 0 or omit it to pick an available port.`,
					example: `--port 8123`,
					required: false,
					parse: count,
				},
			},
		),
		"snapshot/$target": options(
			`List states with value previews, families, transactions, and timelines.`,
			type({
				"help?": `boolean`,
				"json?": `boolean`,
				"filter?": `string`,
				"limit?": `number.integer >= 0`,
			}),
			{
				help: helpConfig,
				json,
				filter,
				limit: limit(`Most states to list. Defaults to 100.`),
			},
		),
		"get/$target/$key": options(
			`Print one state's cached value and what reads, writes, and tracks it.`,
			type({
				"help?": `boolean`,
				"json?": `boolean`,
				"max-chars?": `number.integer >= 0`,
			}),
			{
				help: helpConfig,
				json,
				"max-chars": {
					description: `Most characters of the value to print as text. Defaults to 8000.`,
					example: `--max-chars 40000`,
					required: false,
					parse: count,
				},
			},
		),
		"trace/$target/$key": options(
			`Print the dependency tree from one state up to its root atoms.`,
			type({
				"help?": `boolean`,
				"json?": `boolean`,
				"limit?": `number.integer >= 0`,
			}),
			{
				help: helpConfig,
				json,
				limit: limit(`Most tree lines to print. Defaults to 100.`),
			},
		),
		"record/$target": options(
			`Watch the store for a while, then print what changed and which transactions ran.`,
			type({
				"help?": `boolean`,
				"json?": `boolean`,
				"for?": `number > 0`,
				"filter?": `string`,
				"limit?": `number.integer >= 0`,
			}),
			{
				help: helpConfig,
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
	},
})

async function main(): Promise<void> {
	const { inputs, warnings } = parse(process.argv)
	if (warnings.length) throw new Error(formatWarnings(warnings))
	if (inputs.opts.help) {
		process.stdout.write(help(parse.definition) + `\n`)
		return
	}
	if (inputs.case === `` || !inputs.params.target) {
		throw new Error(
			`Provide a Devtools target URL. Run atom-io-devtools --help for usage.`,
		)
	}
	const { target } = inputs.params
	const token = process.env[`ATOM_IO_DEVTOOLS_TOKEN`]
	if (inputs.case === `$target`) {
		const { port = 0 } = inputs.opts
		const viewer = await serveRemoteViewer(target, token, port)
		process.stdout.write(viewer.url.href + `\n`)
		return
	}
	if (inputs.case === `record/$target`) {
		const seconds = inputs.opts.for ?? 10
		const recording = await recordRemoteStore(
			target,
			token,
			seconds * 1000,
			(stop) => {
				process.once(`SIGINT`, stop)
				process.once(`SIGTERM`, stop)
				writeSync(process.stderr.fd, `recording for ${seconds}s\n`)
			},
		)
		process.stdout.write(reportRecording(recording, inputs.opts) + `\n`)
		return
	}
	const store = await readRemoteStore(target, token)
	let report: string
	switch (inputs.case) {
		case `snapshot/$target`:
			report = reportSnapshot(store, inputs.opts)
			break
		case `get/$target/$key`:
			report = reportState(store, inputs.params.key, {
				json: inputs.opts.json,
				maxChars: inputs.opts[`max-chars`],
			})
			break
		case `trace/$target/$key`:
			report = reportTrace(store, inputs.params.key, inputs.opts)
	}
	process.stdout.write(report + `\n`)
}

try {
	await main()
} catch (error) {
	writeSync(
		process.stderr.fd,
		(error instanceof Error ? error.message : String(error)) + `\n`,
	)
	process.exit(1)
}

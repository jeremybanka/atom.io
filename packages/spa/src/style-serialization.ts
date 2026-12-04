import type { CSSToken } from "@csstools/css-tokenizer"
import {
	isTokenWhiteSpaceOrComment,
	tokenize,
	TokenType,
} from "@csstools/css-tokenizer"

import { styleDeclarationName, type StyleValue } from "./style-declarations.ts"

const closing = new Map([
	[TokenType.Function, TokenType.CloseParen],
	[TokenType.OpenParen, TokenType.CloseParen],
	[TokenType.OpenSquare, TokenType.CloseSquare],
	[TokenType.OpenCurly, TokenType.CloseCurly],
])
const closingTokens = new Set(closing.values())

function inspectCss(css: string) {
	const errors: number[] = []
	const tokens = tokenize(
		{ css },
		{
			onParseError(error) {
				errors.push(error.sourceStart)
			},
		},
	)
	const open: { end: TokenType; start: number }[] = []
	const top: CSSToken[] = []
	for (const token of tokens) {
		const [type, , start] = token
		if (!open.length && !isTokenWhiteSpaceOrComment(token)) top.push(token)
		const end = closing.get(type)
		if (end) open.push({ end, start })
		else if (closingTokens.has(type)) {
			if (open.at(-1)?.end === type) open.pop()
			else errors.push(start)
		}
	}
	if (open.length) errors.push(open[0].start)
	return { top, errors }
}

function validValue(value: string): boolean {
	const { top, errors } = inspectCss(value)
	return (
		errors.length === 0 &&
		top.every(
			(token) =>
				token[0] !== TokenType.Semicolon &&
				!(token[0] === TokenType.Delim && token[4].value === `!`),
		)
	)
}

function baseDeclarations(
	css: string,
	bindings: ReadonlyMap<string, string | null>,
): string[] {
	const result: string[] = []
	const { top, errors } = inspectCss(css)
	errors.sort((left, right) => left - right)
	let tokens: CSSToken[] = []
	let start = 0
	let error = 0
	for (const token of top) {
		const [type, , stop, last] = token
		if (type !== TokenType.Semicolon && type !== TokenType.EOF) {
			tokens.push(token)
			continue
		}
		const end = type === TokenType.EOF ? css.length : stop
		const [property, colon] = tokens
		while (errors[error] < start) error++
		if (
			end <= (errors[error] ?? Infinity) &&
			property?.[0] === TokenType.Ident &&
			colon?.[0] === TokenType.Colon
		) {
			const name = property[4].value
			const bound = bindings.get(
				name.startsWith(`--`) ? name : name.toLowerCase(),
			)
			if (bound !== null) {
				const [bang, priority] = tokens.slice(-2)
				// A normal binding wins over an important base declaration, as in CSSOM.
				const replacesImportant =
					bound !== undefined &&
					bang[0] === TokenType.Delim &&
					bang[4].value === `!` &&
					priority[0] === TokenType.Ident &&
					priority[4].value.toLowerCase() === `important`
				result.push(css.slice(start, replacesImportant ? bang[2] : end).trim())
			}
		}
		start = last + 1
		tokens = []
	}
	return result
}

export function serializeBoundStyle(
	style: string | undefined,
	values: ReadonlyMap<string, StyleValue>,
): string | undefined {
	const bindings = new Map<string, string | null>()
	for (const [property, value] of values) {
		const name = styleDeclarationName(property)
		if (name === undefined) continue
		if (value == null || value === ``) bindings.set(name, null)
		else {
			const css = String(value)
			if (validValue(css)) bindings.set(name, css)
		}
	}
	if (!bindings.size) return style
	const declarations =
		style === undefined ? [] : baseDeclarations(style, bindings)
	for (const [name, value] of bindings)
		if (value !== null) declarations.push(`${name}: ${value}`)
	if (declarations.length) return declarations.join(`; `)
	return style === undefined ? undefined : ``
}

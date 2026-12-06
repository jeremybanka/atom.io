import {
	isTokenWhiteSpaceOrComment,
	tokenize,
	TokenType,
} from "@csstools/css-tokenizer"

import { styleName } from "./inline-style.ts"

const closing = new Map([
	[TokenType.Function, TokenType.CloseParen],
	[TokenType.OpenParen, TokenType.CloseParen],
	[TokenType.OpenSquare, TokenType.CloseSquare],
	[TokenType.OpenCurly, TokenType.CloseCurly],
])
const closingTokens = new Set(closing.values())

/**
 * A value is one declaration's worth of CSS: it tokenizes without errors, its blocks balance, and
 * it has no top-level `;` or `!`. CSSStyleDeclaration.setProperty rejects the same values.
 */
function validValue(css: string): boolean {
	let valid = true
	const open: TokenType[] = []
	const tokens = tokenize(
		{ css },
		{
			onParseError() {
				valid = false
			},
		},
	)
	for (const token of tokens) {
		const type = token[0]
		if (
			!open.length &&
			!isTokenWhiteSpaceOrComment(token) &&
			(type === TokenType.Semicolon ||
				(type === TokenType.Delim && token[4].value === `!`))
		)
			return false
		const end = closing.get(type)
		if (end) open.push(end)
		else if (closingTokens.has(type) && open.pop() !== type) return false
	}
	return valid && !open.length
}

/** Serialize a style object for the style attribute, dropping declarations a browser would reject. */
export function serializeStyle(style: unknown): string | undefined {
	if (style == null) return undefined
	if (typeof style !== `object` || Array.isArray(style))
		throw new TypeError(`spa: style object required`)
	const declarations: string[] = []
	for (const [name, value] of Object.entries(style)) {
		if (value == null || value === ``) continue
		const css = String(value)
		if (styleName(name) && validValue(css)) declarations.push(`${name}: ${css}`)
		else if (import.meta.env.DEV)
			// eslint-disable-next-line no-console -- Surface a development diagnostic for the dropped declaration.
			console.warn(
				styleName(name)
					? `spa: dropped invalid value for style property "${name}"`
					: `spa: invalid style property "${name}"; use dashed names`,
			)
	}
	return declarations.length ? declarations.join(`; `) : undefined
}

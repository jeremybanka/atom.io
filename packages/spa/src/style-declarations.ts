export type StyleValue = string | number | null | undefined

/** Accept CSSOM property names without characters that can delimit declarations. */
export function styleDeclarationName(name: string): string | undefined {
	if (!/^(?:--[-_a-z0-9\u0080-\uFFFF]+|-?[a-z][a-z0-9-]*)$/i.test(name))
		return undefined
	return name.startsWith(`--`) ? name : name.toLowerCase()
}

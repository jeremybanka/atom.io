import AtomIOPlugin from "@atom.io/eslint-plugin"
import * as parser from "@typescript-eslint/parser"
import type { Linter } from "eslint"

// bun lint runs the general rules. ESLint runs only the atom.io rules,
// because exact-catch-types needs more type information than bun lint provides.
const configs: Linter.Config[] = [
	{ ignores: ["dist/**", "node_modules/**"] },
	{
		files: ["**/*.{ts,tsx}"],
		languageOptions: { parser, parserOptions: { projectService: true } },
		plugins: { "atom.io": AtomIOPlugin },
		rules: {
			"atom.io/exact-catch-types": "error",
			"atom.io/explicit-state-types": ["error", { permitAnnotation: true }],
			"atom.io/explicit-transaction-types": "error",
			"atom.io/naming-convention": "error",
		},
	},
]

export default configs

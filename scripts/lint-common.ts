export const LINT_IGNORES: string[] = [
	`**/.astro/**`,
	`**/.cloudflare/**`,
	`**/build/**`,
	`**/coverage/**`,
	`**/coverage-public/**`,
	`**/dist/**`,
	`**/gen/**`,
	`**/node_modules/**`,
	`**/storybook-static/**`,
	// Switchback is linted and formatted by Bun. Its empty .oxlintrc.json stops
	// bun lint from reading the root config, and is not published.
	`templates/spa-bun-switchback/**`,
]

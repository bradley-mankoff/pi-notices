import cloudflare from "@cloudflare/oxlint-config";
import { defineConfig } from "oxlint";

export default defineConfig({
	extends: [cloudflare],
	env: cloudflare.env,
	ignorePatterns: [
		...cloudflare.ignorePatterns,
		// Vendored anti-slop rules, agent tooling, issue data and the code index are not this project's code.
		"tools/oxlint/anti-slop/**",
		".agents/**",
		".beads/**",
		".gitnexus/**",
	],
	jsPlugins: [{ name: "anti-slop", specifier: "./tools/oxlint/anti-slop/index.ts" }],
	rules: {
		"anti-slop/no-module-mocking": "error",
		// No schema library in this schema-free project, so typeof checks live only inside small type predicates.
		"anti-slop/no-runtime-typeof": ["error", { allowInTypeGuards: true }],
		"anti-slop/no-shape-in-symbol-names": "error",
		"anti-slop/no-unknown-parameters": "error",
		"anti-slop/require-readable-spacing": "error",
		"anti-slop/require-safety-comment-for-type-assertion": "error",
	},
	overrides: [
		{
			files: ["**/*.ts"],
			rules: {
				// node:test tracks the promise of each top-level test() call itself, so the call needs no void.
				"typescript/no-floating-promises": [
					"error",
					{ allowForKnownSafeCalls: [{ from: "package", name: ["test"], package: "node:test" }] },
				],
			},
		},
	],
});

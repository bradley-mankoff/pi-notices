# Vendored anti-slop rules

This folder holds six Oxlint rules copied from anti-slop, a rule set by Dillon Mulroy. Nothing here is an npm package: the files are ours to read and change.

## Provenance

- Upstream: https://github.com/dmmulroy/anti-slop
- Commit: `63dbb09` (2026-11-20), "docs: recommend cloudflare/oxlint-config over anti-slop"
- License: MIT, in `LICENSE` in this folder (copied from the upstream root `LICENSE`, Copyright (c) 2026 Dillon Mulroy)
- Copied files, byte for byte from the upstream commit, with their upstream paths kept so the relative imports still resolve:
  - `rules/no-module-mocking.ts`, `rules/no-runtime-typeof.ts`, `rules/no-shape-in-symbol-names.ts`, `rules/no-unknown-parameters.ts`, `rules/require-readable-spacing.ts`, `rules/require-safety-comment-for-type-assertion.ts` (from `src/rules/`)
  - `shared/scope.ts` and `shared/function-parameters.ts` (from `src/shared/`), which the rules above import
  - `vendor/eslint-stylistic/padding-line-between-statements.ts`, `padding-line-ast.ts` and `padding-line-options.d.ts`, which `rules/require-readable-spacing.ts` imports, with `vendor/eslint-stylistic/LICENSE` and `UPSTREAM.md` kept beside them as upstream asks
- Written here, not upstream: `index.ts`, which registers only the six rules above under the plugin name `anti-slop`.

## Why only six

`@cloudflare/oxlint-config` (0.2.0) already ships the other twelve generic anti-slop rules under the `quality/` plugin name. Vendoring them again would report every finding twice. The five Effect rules are not vendored, because this project does not use Effect. The rule test files (`*.test.ts`) are not vendored either: they run under upstream's `tsx` test harness, which this project does not install.

## Updating

Check out a newer upstream commit, copy the same files again from the same paths, and diff them against this folder before you replace anything. Keep `index.ts` listing only the rules this project wants. Record the new commit in this file.

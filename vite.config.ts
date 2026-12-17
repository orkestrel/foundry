import type { PluginOption, UserConfig } from 'vite'
import { mergeConfig } from 'vite'
import { createProgressPlugin } from '@orkestrel/test/server'
import { defineConfig } from 'vitest/config'
import manifest from './package.json' with { type: 'json' }
import tsconfig from './tsconfig.json' with { type: 'json' }
import {
	enforceBuildLog,
	environmentBoundary,
	outputBoundary,
	resolveExternal,
} from './configs/helpers.js'
import { fileURLToPath, URL } from 'node:url'

export function resolveWorkspacePath(relativePath: string): string {
	return fileURLToPath(new URL(relativePath, import.meta.url))
}

const peerDependencies = 'peerDependencies' in manifest ? manifest.peerDependencies : undefined
if (
	peerDependencies !== undefined &&
	(typeof peerDependencies !== 'object' ||
		peerDependencies === null ||
		Array.isArray(peerDependencies))
) {
	throw new Error('package peerDependencies must be an object')
}
export const peers: readonly string[] =
	peerDependencies === undefined ? [] : Object.keys(peerDependencies)

const resolve = {
	alias: Object.fromEntries(
		Object.entries(tsconfig.compilerOptions.paths).map(([key, values]) => {
			const [path] = values
			if (path === undefined) throw new Error('tsconfig path alias ' + key + ' has no target')
			return [key, resolveWorkspacePath(path)]
		}),
	),
}

// Merges a caller's override onto the configuration a factory declares, so a
// package's own configuration reaches the factory through its parameter instead of
// wrapping the call from outside.
//
// Vitest calls every registered project factory with its own invocation record —
// `command`, `mode`, `isSsrBuild`, `isPreview` — so a factory that also takes an
// override receives that record in the same position. A `UserConfig` declares `mode`
// but not `command`, and the invocation record always carries both, so a value
// carrying the pair is that record rather than an override. The merge returns the
// base in the record's `mode` and carries none of the record's other fields. Vitest
// runs a project that declares no `mode` in its own run mode, `test`, rather than in
// the `--mode` value it was invoked with, so a distribution proof run with
// `--mode release` would read `test` and skip where it must fail. A record whose
// `mode` is not a string throws. The `tests/config.test.ts` file drives every
// registered factory through it.
//
// `mergeConfig` concatenates arrays, so an override carrying `plugins` would otherwise
// add a second copy of a plugin the base already declares. Only named top-level
// objects replace a base plugin of the same name, in the base's position, and one
// override entry is taken at most once. An entry no base position took appends in its
// written order; the caller's own entries never merge with each other. Nested arrays,
// promises, falsy entries, and anonymous objects pass through unchanged. An override
// cannot remove a base plugin. Every key other than `plugins` merges as `mergeConfig`
// merges it, so an override's arrays elsewhere concatenate with the base's rather than
// replacing them.
export function mergeOverride(base: UserConfig, override?: UserConfig): UserConfig {
	if (
		override !== undefined &&
		'command' in override &&
		'mode' in override &&
		typeof override.mode !== 'string'
	) {
		throw new Error('The project invocation carries no string mode')
	}
	const effective: UserConfig | undefined =
		override !== undefined && 'command' in override && typeof override.mode === 'string'
			? { mode: override.mode }
			: override
	const merged: UserConfig = effective === undefined ? { ...base } : mergeConfig(base, effective)
	const name = merged.test?.name
	const label = typeof name === 'string' ? name : name?.label
	const browser = merged.test?.browser
	const named: UserConfig =
		label !== undefined && browser?.instances !== undefined
			? {
					...merged,
					test: {
						...merged.test,
						browser: {
							...browser,
							instances: browser.instances.map((instance) => ({
								...instance,
								name: instance.name ?? `${label} (${instance.browser})`,
							})),
						},
					},
				}
			: merged
	if (named.plugins === undefined || effective === undefined) return named
	const candidates = [...(effective.plugins ?? [])]
	const bases = [...(base.plugins ?? [])]
	// A base plugin takes the first candidate of its own name that no earlier base plugin took, and
	// candidates of other names never compete for it, so its pick is the candidate whose rank among
	// its name equals the number of earlier base plugins sharing that name.
	const chosen = bases.map((plugin, position) =>
		isNamedPlugin(plugin)
			? candidates
					.flatMap((candidate, index) =>
						isNamedPlugin(candidate) && candidate.name === plugin.name ? [index] : [],
					)
					.at(
						bases
							.slice(0, position)
							.filter((earlier) => isNamedPlugin(earlier) && earlier.name === plugin.name).length,
					)
			: undefined,
	)
	return {
		...named,
		plugins: [
			...bases.map((plugin, position) => {
				const index = chosen[position]
				return index === undefined ? plugin : (candidates[index] ?? plugin)
			}),
			...candidates.filter((_, index) => !chosen.includes(index)),
		],
	}
}

function isNamedPlugin(plugin: PluginOption): plugin is { name: string } {
	return (
		typeof plugin === 'object' &&
		plugin !== null &&
		!Array.isArray(plugin) &&
		!('then' in plugin && typeof plugin.then === 'function') &&
		'name' in plugin &&
		typeof plugin.name === 'string'
	)
}

function resolveSourceExternal(id: string): boolean {
	return (
		id === '@src/core' ||
		resolveExternal(id, {
			peers,
			refused: [],
			siblings: [resolveWorkspacePath('src/core/index.ts')],
		})
	)
}

export function srcCore(override?: UserConfig): UserConfig {
	const project: UserConfig = {
		resolve,
		publicDir: false,
		build: {
			emptyOutDir: true,
			sourcemap: true,
			minify: false,
			rolldownOptions: { onLog: enforceBuildLog },
		},
		test: {
			name: { label: 'src:core', color: 'magenta' },
			include: ['tests/src/core/**/*.test.ts'],
			setupFiles: ['./tests/setup.ts'],
			environment: 'node',
			browser: { enabled: false },
		},
	}
	return mergeOverride(project, override)
}

function resolveServerFilename(format: string): string {
	return format === 'es' ? 'index.js' : 'index.cjs'
}

export function srcServer(override?: UserConfig): UserConfig {
	const project: UserConfig = {
		resolve,
		publicDir: false,
		plugins: [outputBoundary('dist/src/server'), environmentBoundary('src/server')],
		build: {
			emptyOutDir: true,
			sourcemap: true,
			minify: false,
			lib: {
				entry: resolveWorkspacePath('src/server/index.ts'),
				formats: ['es', 'cjs'],
				fileName: resolveServerFilename,
			},
			outDir: 'dist/src/server',
			target: 'node22',
			rolldownOptions: {
				onLog: enforceBuildLog,
				platform: 'node',
				external: resolveSourceExternal,
				output: [
					{
						format: 'es',
						entryFileNames: 'index.js',
						paths: { '@src/core': '../core/index.js' },
					},
					{
						format: 'cjs',
						entryFileNames: 'index.cjs',
						paths: { '@src/core': '../core/index.cjs' },
					},
				],
			},
		},
		test: {
			name: { label: 'src:server', color: 'red' },
			include: ['tests/src/server/**/*.test.ts'],
			exclude: ['tests/src/core/**/*.test.ts'],
			setupFiles: ['./tests/setup.ts', './tests/setupServer.ts'],
			environment: 'node',
			browser: { enabled: false },
		},
	}
	return mergeOverride(project, override)
}

function resolveBinFilename(_format: string, entry: string): string {
	return `${entry}.js`
}

function resolveBinExternal(id: string): boolean {
	return id.startsWith('@src/') || resolveExternal(id, { peers, refused: [], siblings: [] })
}

export function srcBin(override?: UserConfig): UserConfig {
	const project: UserConfig = {
		resolve,
		publicDir: false,
		plugins: [outputBoundary('dist/bin')],
		build: {
			emptyOutDir: true,
			sourcemap: true,
			minify: false,
			lib: {
				entry: {
					main: resolveWorkspacePath('src/bin/main.ts'),
				},
				formats: ['es'],
				fileName: resolveBinFilename,
			},
			outDir: 'dist/bin',
			target: 'node22',
			rolldownOptions: {
				onLog: enforceBuildLog,
				external: resolveBinExternal,
			},
		},
		test: {
			name: { label: 'src:bin', color: 'yellow' },
			include: ['tests/src/bin/**/*.test.ts'],
			setupFiles: ['./tests/setup.ts', './tests/setupServer.ts'],
			environment: 'node',
			browser: { enabled: false },
			// A bin test drives the real executable over a real temporary repository, so it
			// spends seconds in process startup and filesystem work rather than milliseconds.
			// Vitest's five-second default clears one alone and times out under a full suite.
			testTimeout: 15_000,
		},
	}
	return mergeOverride(project, override)
}

export function policy(override?: UserConfig): UserConfig {
	const project: UserConfig = {
		resolve,
		test: {
			name: { label: 'policy', color: 'white' },
			include: ['tests/policy.test.ts'],
			setupFiles: ['./tests/setup.ts'],
			environment: 'node',
			browser: { enabled: false },
		},
	}
	return mergeOverride(project, override)
}

export function config(override?: UserConfig): UserConfig {
	const project: UserConfig = {
		resolve,
		test: {
			name: { label: 'config', color: 'yellow' },
			include: ['tests/config.test.ts'],
			setupFiles: ['./tests/setup.ts'],
			environment: 'node',
			browser: { enabled: false },
			// A config test validates every target wrapper, spawns the real linter twice under
			// 15-second child caps, and rolls one face up through the compiler and the extractor it
			// spawns, so this budget clears the capped pair with room for a contended host.
			testTimeout: 60_000,
		},
	}
	return mergeOverride(project, override)
}

export function setup(override?: UserConfig): UserConfig {
	const project: UserConfig = {
		resolve,
		test: {
			name: { label: 'setup', color: 'white' },
			include: ['tests/setup*.test.ts'],
			exclude: ['tests/setupBrowser.test.ts', 'tests/setupStyles.test.ts'],
			setupFiles: ['./tests/setup.ts'],
			pool: 'threads',
			isolate: false,
			environment: 'node',
			browser: { enabled: false },
		},
	}
	return mergeOverride(project, override)
}

export function guides(override?: UserConfig): UserConfig {
	const project: UserConfig = {
		resolve,
		test: {
			name: { label: 'guides', color: 'green' },
			include: ['tests/guides.test.ts'],
			exclude: ['tests/src/**/*.test.ts', 'tests/app/**/*.test.ts', 'tests/setup.test.ts'],
			setupFiles: ['./tests/setup.ts'],
			environment: 'node',
			browser: { enabled: false },
		},
	}
	return mergeOverride(project, override)
}

// The laws this package states about its own real tree.
// Standalone Node proof; reads the tree without a build, install, or service.
export function tree(override?: UserConfig): UserConfig {
	const project: UserConfig = {
		resolve,
		test: {
			name: { label: 'tree', color: 'magenta' },
			include: ['tests/tree.test.ts'],
			setupFiles: ['./tests/setup.ts', './tests/setupServer.ts'],
			pool: 'threads',
			isolate: false,
			environment: 'node',
			browser: { enabled: false },
		},
	}
	return mergeOverride(project, override)
}

export function distribution(override?: UserConfig): UserConfig {
	const project: UserConfig = {
		resolve,
		test: {
			name: { label: 'distribution', color: 'cyan' },
			include: ['tests/distribution.test.ts'],
			setupFiles: ['./tests/setup.ts'],
			environment: 'node',
			testTimeout: 120_000,
			hookTimeout: 120_000,
			fileParallelism: false,
			sequence: { groupOrder: 1 },
		},
	}
	return mergeOverride(project, override)
}

export function integration(override?: UserConfig): UserConfig {
	const project: UserConfig = {
		resolve,
		test: {
			name: { label: 'integration', color: 'blue' },
			include: ['tests/integration.test.ts'],
			setupFiles: ['./tests/setup.ts'],
			environment: 'node',
		},
	}
	return mergeOverride(project, override)
}

// A workbench, not a proof. No gate selects this project. Run in test mode by the
// `test:probe` script, it collects `tmp/probes/**/*.test.ts`. Run in benchmark mode by the
// `test:bench` script, it collects `*.bench.ts` files under `tmp/probes` and `tests`, other
// than a browser-hosted face's benches. Each benchmark is a regular test that uses its
// context's `bench` fixture and awaits `bench(name, options, fn).run()` or `bench.compare(...)`.
export function probe(override?: UserConfig): UserConfig {
	const project: UserConfig = {
		resolve,
		test: {
			name: { label: 'probe', color: 'black' },
			include: ['tmp/probes/**/*.test.ts'],
			setupFiles: ['./tests/setup.ts'],
			environment: 'node',
			browser: { enabled: false },
			fileParallelism: false,
			sequence: { groupOrder: 1 },
			pool: 'threads',
			benchmark: { include: ['tmp/probes/**/*.bench.ts', 'tests/**/*.bench.ts'] },
		},
	}
	return mergeOverride(project, override)
}

export default defineConfig({
	plugins: [createProgressPlugin()],
	resolve,
	test: {
		// Keep off: Vitest fsModuleCache misses --no-save installs; saves under 7% (2026-12-05).
		fsModuleCache: false,
		projects: [
			srcCore,
			srcServer,
			srcBin,
			policy,
			config,
			setup,
			guides,
			tree,
			distribution,
			integration,
			probe,
		],
	},
})

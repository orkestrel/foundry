import type { FoundryPolicy, FoundryRecord } from '@src/core'
import { computeRecordDigest, FOUNDRY_HYGIENE_CONFIG, FOUNDRY_HYGIENE_VERSION } from '@src/core'

/** Builds one content-addressed `FoundryRecord` test fixture. */
export async function buildFoundryRecordFixture(
	completion: string,
	overrides?: {
		readonly licence?: string
		readonly evidence?: string
		readonly attribution?: string
		readonly origin?: 'human' | 'symbolic' | 'model'
		readonly prompt?: string
		readonly group?: string
		readonly parent?: string
	},
): Promise<FoundryRecord> {
	const licence = overrides?.licence ?? 'MIT'
	const evidence = overrides?.evidence ?? 'Repository root LICENSE'
	const input = {
		...(overrides?.parent === undefined ? {} : { parent: overrides.parent }),
		transform: {
			operation: 'clean' as const,
			generator: 'foundry-cleaner',
			version: '1.2.0',
			date: '2026-12-16',
		},
		origin: overrides?.origin ?? ('human' as const),
		source: {
			name: 'sample-corpus',
			locator: 'local://sample',
			digest: 'a'.repeat(64),
			date: '2026-12-16',
			licence: {
				identifier: licence,
				evidence,
				...(overrides?.attribution === undefined ? {} : { attribution: overrides.attribution }),
			},
		},
		format: 'prose' as const,
		...(overrides?.prompt === undefined ? {} : { prompt: overrides.prompt }),
		completion,
		...(overrides?.group === undefined ? {} : { group: overrides.group }),
	}
	const id = await computeRecordDigest(input)
	return Object.freeze({ id, ...input })
}

/** Builds a valid sovereign `FoundryPolicy` fixture enforcing zero hygiene defects. */
export function buildFoundryPolicyFixture(): FoundryPolicy {
	return {
		name: 'sovereign-v1',
		version: 1,
		track: 'language',
		scope: 'sovereign',
		bars: [
			{
				scorer: 'hygiene',
				version: FOUNDRY_HYGIENE_VERSION,
				config: FOUNDRY_HYGIENE_CONFIG,
				metric: 'hygiene.total',
				ceiling: 0,
			},
		],
		grades: [
			{
				tier: 'verified',
				origins: ['human', 'symbolic'],
				bars: [],
				share: [0.3, 1],
			},
			{
				tier: 'synthetic',
				origins: ['model'],
				bars: [],
				share: [0, 0.5],
			},
		],
	}
}

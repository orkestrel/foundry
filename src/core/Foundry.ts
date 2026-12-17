import type { Digest } from '@orkestrel/infer'
import type {
	FoundryAdmission,
	FoundryChunk,
	FoundryChunkOptions,
	FoundryInterface,
	FoundryObservation,
	FoundryOptions,
	FoundryPolicy,
	FoundryRecord,
	FoundryScorerInterface,
	FoundryTombstone,
} from './types.js'
import {
	arrayOf,
	defaultOption,
	isString,
	optionFaultToError,
	requiredOption,
	resolveOptions,
} from '@orkestrel/contract'
import { FOUNDRY_DIGEST_PATTERN } from './constants.js'
import { FoundryError } from './errors.js'
import {
	assertFoundryInterpretBars,
	buildChunk,
	collectLineage,
	computeAdmission,
	computeCanonicalDigest,
	freezeFoundryObservation,
	freezeFoundryRecord,
} from './helpers.js'
import { HygieneScorer } from './HygieneScorer.js'
import {
	isFoundryDateString,
	isFoundryObservation,
	isFoundryPolicy,
	isFoundryRecord,
	isFoundryScorer,
	isFoundryTombstone,
} from './validators.js'

/**
 * Implements content-addressed corpus ingestion, scorer attachment, append-only tombstone
 * revocation, admission evaluation, and deterministic chunk assembly.
 */
export class Foundry implements FoundryInterface {
	readonly policy: FoundryPolicy
	readonly #date: string
	readonly #scorers: readonly FoundryScorerInterface[]
	readonly #records = new Map<Digest, FoundryRecord>()
	readonly #observations = new Map<Digest, readonly FoundryObservation[]>()
	readonly #tombstones = new Map<Digest, readonly FoundryTombstone[]>()
	readonly #tokenCounts = new Map<Digest, number>()
	#policyDigest: Digest | undefined = undefined

	/** Creates a stateful `Foundry` curation controller validating policy bars and options. */
	constructor(options: FoundryOptions) {
		const resolved = resolveOptions(
			options,
			{
				policy: requiredOption(isFoundryPolicy),
				date: requiredOption(isFoundryDateString),
				scorers: defaultOption(arrayOf(isFoundryScorer), []),
			},
			{
				door: 'Foundry',
				refuse: (fault) =>
					new FoundryError(
						`Foundry: ${fault.key || 'options'} — ${optionFaultToError(fault).message}`,
						{
							code: 'ARGUMENT',
							context: { key: fault.key, reason: fault.reason },
						},
					),
			},
		)
		assertFoundryInterpretBars(resolved.policy)
		this.policy = this.#freezePolicy(resolved.policy)
		this.#date = resolved.date
		this.#scorers = Object.freeze(
			resolved.scorers.length > 0 ? [...resolved.scorers] : [new HygieneScorer()],
		)
	}

	/** Retrieves an immutable record by digest, if stored. */
	record(id: Digest): FoundryRecord | undefined {
		return this.#records.get(id)
	}

	/** Returns all stored records in deterministic digest order. */
	records(): readonly FoundryRecord[] {
		return Object.freeze(
			[...this.#records.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
		)
	}

	/** Verifies content digest and acyclic lineage references, then stores a deep-frozen record. */
	async add(record: FoundryRecord): Promise<boolean> {
		if (!isFoundryRecord(record)) {
			throw new FoundryError('Invalid FoundryRecord supplied to Foundry.add().', {
				code: 'ARGUMENT',
			})
		}
		const { id, ...input } = record
		if (record.parent === id) {
			throw new FoundryError(`Self-parent lineage cycle refused for record ${id}.`, {
				code: 'LINEAGE',
				context: { id, parent: record.parent },
			})
		}
		const computed = await computeCanonicalDigest(input)
		if (computed !== id) {
			throw new FoundryError(`FoundryRecord digest mismatch: expected ${computed}, got ${id}.`, {
				code: 'DIGEST',
				context: { expected: computed, actual: id },
			})
		}
		if (record.parent !== undefined) {
			if (!this.#records.has(record.parent)) {
				throw new FoundryError(`Missing parent record ${record.parent} for ${id}.`, {
					code: 'LINEAGE',
					context: { id, parent: record.parent },
				})
			}
			collectLineage(record.parent, (lookupId) =>
				lookupId === id ? undefined : this.#records.get(lookupId),
			)
		}
		if (this.#records.has(id)) {
			return false
		}
		const frozen = freezeFoundryRecord(record)
		this.#records.set(id, frozen)
		const approxTokens = Math.max(
			1,
			Math.ceil(((frozen.prompt?.length ?? 0) + frozen.completion.length) / 4),
		)
		this.#tokenCounts.set(id, approxTokens)
		return true
	}

	/** Attaches a precomputed scorer observation to its target record if stored. */
	observe(observation: FoundryObservation): boolean {
		if (!isFoundryObservation(observation)) {
			throw new FoundryError('Invalid FoundryObservation supplied to observe().', {
				code: 'ARGUMENT',
			})
		}
		if (!this.#records.has(observation.record)) {
			return false
		}
		const stored = freezeFoundryObservation(observation)
		const prior = this.#observations.get(observation.record) ?? []
		this.#observations.set(observation.record, Object.freeze([...prior, stored]))
		const tokenMetric = observation.metrics['tokens.total']
		if (typeof tokenMetric === 'number' && Number.isSafeInteger(tokenMetric) && tokenMetric > 0) {
			this.#tokenCounts.set(observation.record, tokenMetric)
		}
		return true
	}

	/** Records an immutable tombstone revocation against `tombstone.record`. */
	revoke(tombstone: FoundryTombstone): boolean {
		if (!isFoundryTombstone(tombstone)) {
			throw new FoundryError('Invalid FoundryTombstone supplied to revoke().', {
				code: 'ARGUMENT',
			})
		}
		const stored = Object.freeze({ ...tombstone })
		const prior = this.#tombstones.get(tombstone.record) ?? []
		this.#tombstones.set(tombstone.record, Object.freeze([...prior, stored]))
		return true
	}

	/** Runs registered scorers against stored record `id` and records the resulting observations. */
	async score(id: Digest): Promise<readonly FoundryObservation[]> {
		const target = this.#records.get(id)
		if (target === undefined) {
			throw new FoundryError(`Unknown record digest ${id}.`, {
				code: 'ARGUMENT',
				context: { id },
			})
		}
		const emitted: FoundryObservation[] = []
		for (const scorer of this.#scorers) {
			const res = await scorer.score(target)
			const obs = freezeFoundryObservation({
				record: id,
				scorer: scorer.name,
				version: scorer.version,
				config: scorer.config,
				date: this.#date,
				metrics: res.metrics,
				findings: res.findings,
			})
			const recorded = this.observe(obs)
			if (!recorded) {
				throw new FoundryError(`Record ${id} was removed before observation could be stored.`, {
					code: 'ARGUMENT',
					context: { id, scorer: scorer.name },
				})
			}
			emitted.push(obs)
		}
		return Object.freeze(emitted)
	}

	/** Evaluates and returns deterministic admission for stored record `id`. */
	async admit(id: Digest): Promise<FoundryAdmission> {
		if (!isString(id) || !FOUNDRY_DIGEST_PATTERN.test(id)) {
			throw new FoundryError('Record digest must be a lowercase 64-hex SHA-256 string.', {
				code: 'ARGUMENT',
				context: { id },
			})
		}
		const target = this.#records.get(id)
		if (target === undefined) {
			throw new FoundryError(`Unknown record digest ${id}.`, {
				code: 'ARGUMENT',
				context: { id },
			})
		}
		if (this.#policyDigest === undefined) {
			this.#policyDigest = await computeCanonicalDigest(this.policy)
		}
		const chain = collectLineage(id, (lookupId) => this.#records.get(lookupId))
		const tombstones = chain.flatMap((ancestor) => this.#tombstones.get(ancestor.id) ?? [])
		const observations = chain.flatMap((ancestor) => this.#observations.get(ancestor.id) ?? [])
		return computeAdmission(
			target,
			this.policy,
			{ ancestors: chain, observations, tombstones },
			this.#policyDigest,
		)
	}

	/** Evaluates admission across stored records and assembles one deterministic training chunk. */
	async assemble(options: FoundryChunkOptions): Promise<FoundryChunk> {
		const candidates = []
		for (const rec of this.#records.values()) {
			const decision = await this.admit(rec.id)
			if (decision.tier === undefined) continue
			candidates.push({
				record: rec.id,
				tier: decision.tier,
				tokens: this.#tokenCounts.get(rec.id) ?? 1,
				...(rec.group !== undefined ? { group: rec.group } : {}),
			})
		}
		return buildChunk(candidates, this.policy, options)
	}

	/** Clears all stored records, observations, tombstones, and cached token tallies. */
	clear(): void {
		this.#records.clear()
		this.#observations.clear()
		this.#tombstones.clear()
		this.#tokenCounts.clear()
		this.#policyDigest = undefined
	}

	#freezePolicyBar(bar: FoundryPolicy['bars'][number]): FoundryPolicy['bars'][number] {
		return Object.freeze({
			scorer: bar.scorer,
			version: bar.version,
			config: bar.config,
			metric: bar.metric,
			...(bar.floor === undefined ? {} : { floor: bar.floor }),
			...(bar.ceiling === undefined ? {} : { ceiling: bar.ceiling }),
		})
	}

	#freezePolicy(policy: FoundryPolicy): FoundryPolicy {
		const grades = Object.freeze(
			policy.grades.map((grade) =>
				Object.freeze({
					tier: grade.tier,
					origins: Object.freeze([...grade.origins]),
					bars: Object.freeze(grade.bars.map((bar) => this.#freezePolicyBar(bar))),
					share: Object.freeze([grade.share[0], grade.share[1]] as const),
				}),
			),
		)
		return Object.freeze({
			name: policy.name,
			version: policy.version,
			track: policy.track,
			scope: policy.scope,
			bars: Object.freeze(policy.bars.map((bar) => this.#freezePolicyBar(bar))),
			grades,
		})
	}
}

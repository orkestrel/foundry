import { describe, expect, it } from 'vitest'
import { FOUNDRY_HYGIENE_CONFIG, FOUNDRY_HYGIENE_VERSION, Foundry, HygieneScorer } from '@src/core'
import {
	buildFoundryObservationFixture,
	buildFoundryPolicyFixture,
	buildFoundryRecordFixture,
	buildFoundryScorerStub,
	buildFoundryTombstoneFixture,
} from '../../setup.js'

describe('Foundry', () => {
	it('rejects invalid constructor options, invalid dates, and interpret policy bars', () => {
		const policy = buildFoundryPolicyFixture()
		expect(() => new Foundry({ policy, date: '2026-02-31' })).toThrow(/Foundry: date/i)
		expect(
			() =>
				new Foundry({
					policy: {
						...policy,
						bars: [
							{
								scorer: 'interpret',
								version: '1.0.0',
								config: 'a'.repeat(64),
								metric: 'interpret.coverage',
								floor: 0.5,
							},
						],
					},
					date: '2026-12-16',
				}),
		).toThrow('InterpretScorer may not gate Foundry admission policy bars.')
	})

	it('stores records, verifies digests, rejects missing parents, and skips duplicates', async () => {
		const foundry = new Foundry({
			policy: buildFoundryPolicyFixture(),
			date: '2026-12-16',
			scorers: [new HygieneScorer()],
		})
		const rec = await buildFoundryRecordFixture('Primary sovereign record.')
		expect(await foundry.add(rec)).toBe(true)
		expect(await foundry.add(rec)).toBe(false)
		expect(foundry.record(rec.id)).toStrictEqual(rec)
		expect(foundry.records()).toHaveLength(1)

		await expect(foundry.add({ ...rec, id: 'f'.repeat(64) })).rejects.toThrow(
			/FoundryRecord digest mismatch/i,
		)

		const orphan = await buildFoundryRecordFixture('Orphan child.', { parent: 'e'.repeat(64) })
		await expect(foundry.add(orphan)).rejects.toThrow(/Missing parent record/i)

		const child = await buildFoundryRecordFixture('Valid child.', { parent: rec.id })
		expect(await foundry.add(child)).toBe(true)

		const second = await buildFoundryRecordFixture('Independent peer record.')
		await foundry.add(second)
		const orderedIds = foundry.records().map((entry) => entry.id)
		expect(orderedIds).toStrictEqual([...orderedIds].sort((a, b) => a.localeCompare(b)))
	})

	it('scores, admits, revokes, assembles chunks, and resets state including cached policy digest on clear', async () => {
		const foundry = new Foundry({
			policy: buildFoundryPolicyFixture(),
			date: '2026-12-16',
		})
		const rec = await buildFoundryRecordFixture('Quarterly bond schedule.', { group: 'bonds' })
		const modelRec = await buildFoundryRecordFixture('Model paraphrase.', {
			origin: 'model',
			parent: rec.id,
		})
		await foundry.add(rec)
		await foundry.add(modelRec)

		const scored = await foundry.score(rec.id)
		expect(scored).toHaveLength(1)
		expect(foundry.observe(buildFoundryObservationFixture(modelRec.id))).toBe(true)
		expect(foundry.observe(buildFoundryObservationFixture('9'.repeat(64)))).toBe(false)

		const verifiedDecision = await foundry.admit(rec.id)
		const modelDecision = await foundry.admit(modelRec.id)
		expect(verifiedDecision.tier).toBe('verified')
		expect(modelDecision.tier).toBe('synthetic')

		const chunk = await foundry.assemble({ budget: 100, seed: 3 })
		expect(chunk.records).toContain(rec.id)

		foundry.revoke(buildFoundryTombstoneFixture(rec.id))
		const revokedChild = await foundry.admit(modelRec.id)
		expect(revokedChild.tier).toBeUndefined()
		expect(revokedChild.reasons.some((reason) => reason.cause === 'tombstone')).toBe(true)

		foundry.clear()
		expect(foundry.records()).toHaveLength(0)
		expect(foundry.record(rec.id)).toBeUndefined()
		await expect(foundry.admit(rec.id)).rejects.toThrow(/Unknown record digest/i)

		const readded = await buildFoundryRecordFixture('Fresh post-clear record.')
		await foundry.add(readded)
		await foundry.score(readded.id)
		expect((await foundry.admit(readded.id)).tier).toBe('verified')
	})

	it('throws when observe returns false during score after state is cleared concurrently', async () => {
		const holder: { foundry?: Foundry } = {}
		const clearingScorer = buildFoundryScorerStub(
			'hygiene',
			FOUNDRY_HYGIENE_VERSION,
			FOUNDRY_HYGIENE_CONFIG,
			() => {
				holder.foundry?.clear()
				return { metrics: { 'hygiene.total': 0 }, findings: [] }
			},
		)
		const foundry = new Foundry({
			policy: buildFoundryPolicyFixture(),
			date: '2026-12-16',
			scorers: [clearingScorer],
		})
		holder.foundry = foundry
		const rec = await buildFoundryRecordFixture('Concurrent clear probe.')
		await foundry.add(rec)

		await expect(foundry.score(rec.id)).rejects.toThrow(
			/was removed before observation could be stored/i,
		)
	})

	it('clones and freezes caller-supplied observation and tombstone inputs without mutating them in place', async () => {
		const foundry = new Foundry({
			policy: buildFoundryPolicyFixture(),
			date: '2026-12-16',
		})
		const rec = await buildFoundryRecordFixture('Caller immutability check record.')
		await foundry.add(rec)

		const callerObs = { ...buildFoundryObservationFixture(rec.id) }
		const callerTombstone = { ...buildFoundryTombstoneFixture(rec.id) }
		expect(Object.isFrozen(callerObs)).toBe(false)
		expect(Object.isFrozen(callerTombstone)).toBe(false)

		expect(foundry.observe(callerObs)).toBe(true)
		expect(foundry.revoke(callerTombstone)).toBe(true)
		expect(Object.isFrozen(callerObs)).toBe(false)
		expect(Object.isFrozen(callerTombstone)).toBe(false)

		const rec2 = await buildFoundryRecordFixture('Caller mutation isolation record.')
		await foundry.add(rec2)
		const callerMetrics: Record<string, number> = { 'hygiene.total': 0 }
		const callerSpan: [number, number] = [0, 1]
		const callerFindings = [{ code: 'spacing', span: callerSpan }]
		const mutableObs = {
			...buildFoundryObservationFixture(rec2.id),
			metrics: callerMetrics,
			findings: callerFindings,
		}
		expect(foundry.observe(mutableObs)).toBe(true)
		expect(Object.isFrozen(mutableObs)).toBe(false)
		expect(Object.isFrozen(callerMetrics)).toBe(false)
		expect(Object.isFrozen(callerFindings)).toBe(false)
		expect(Object.isFrozen(callerSpan)).toBe(false)

		callerMetrics['hygiene.total'] = 999
		callerSpan[0] = 5
		const admitted = await foundry.admit(rec2.id)
		expect(admitted.tier).toBe('verified')

		// Deep-freezes Foundry.policy without mutating caller policy, and freezes Foundry.score() outputs
		const callerPolicy = buildFoundryPolicyFixture()
		const isolatedFoundry = new Foundry({
			policy: callerPolicy,
			date: '2026-12-16',
		})
		expect(Object.isFrozen(callerPolicy)).toBe(false)
		expect(Object.isFrozen(isolatedFoundry.policy)).toBe(true)
		expect(Object.isFrozen(isolatedFoundry.policy.grades)).toBe(true)
		expect(Object.isFrozen(isolatedFoundry.policy.grades[0])).toBe(true)
		expect(Object.isFrozen(isolatedFoundry.policy.grades[0]?.bars)).toBe(true)
		expect(Object.isFrozen(isolatedFoundry.policy.grades[0]?.share)).toBe(true)
		await isolatedFoundry.add(rec2)
		const scored = await isolatedFoundry.score(rec2.id)
		expect(scored).toHaveLength(1)
		expect(Object.isFrozen(scored[0]?.metrics)).toBe(true)
		expect(Object.isFrozen(scored[0]?.findings)).toBe(true)

		// Resists synchronous caller mutation during Foundry.add() digest await
		const validFixture = await buildFoundryRecordFixture('Immutable digest input text.')
		const mutableRecord = {
			...validFixture,
			source: { ...validFixture.source, licence: { ...validFixture.source.licence } },
		}
		const addPromise = isolatedFoundry.add(mutableRecord)
		mutableRecord.completion = 'Tampered post-call completion.'
		expect(await addPromise).toBe(true)
		expect(isolatedFoundry.record(validFixture.id)?.completion).toBe('Immutable digest input text.')
	})
})

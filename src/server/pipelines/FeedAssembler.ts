import type { ProseEditClass } from '@src/core'
import type {
	FeedAssemblerInterface,
	FeedAssemblerOptions,
	FeedAssemblyInput,
	FeedAssemblyPolicy,
	FeedAssemblyResult,
} from '../types.js'
import { mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { PROSE_FEED_MANIFEST_SCHEMA, PROSE_SERVER_DEFAULT_FILENAMES } from '../constants.js'
import {
	assertUnsealedPath,
	bumpCounter,
	computeFileDigestSync,
	matchesPlainText,
	matchesSlotExclusion,
	readJsonlRecords,
	readProseEditClass,
	readTextField,
	resolveSourceBucket,
	selectFeedRow,
	writeAtomicText,
} from '../helpers.js'

/** Assembles balanced, quota-checked feed datasets strictly from a declarative `FeedAssemblyPolicy`. */
export class FeedAssembler implements FeedAssemblerInterface {
	readonly policy: FeedAssemblyPolicy

	/** Creates a `FeedAssembler` driven strictly by `policy`. */
	constructor(options: FeedAssemblerOptions) {
		this.policy = options.policy
	}

	/** Executes declarative pool assembly and writes dataset and manifest atomically. */
	async execute(input: FeedAssemblyInput): Promise<FeedAssemblyResult> {
		assertUnsealedPath(input.prose)
		assertUnsealedPath(input.base)
		assertUnsealedPath(input.output)
		mkdirSync(input.output, { recursive: true })

		const errors: string[] = []
		const baseRows = readJsonlRecords(input.base)
		const proseRows = readJsonlRecords(input.prose)
		const rows: Array<Readonly<Record<string, unknown>>> = []
		const pools: Record<string, number> = {}
		const sources: Record<string, Record<string, number>> = {}
		const submix: Record<string, Record<string, number>> = {}

		for (const base of baseRows) {
			const pool = readTextField(base, 'pool')
			rows.push({ ...base, eosWeight: 1 })
			bumpCounter(pools, pool)
		}
		const abstain = baseRows.filter((base) => base['isAbstainGold'] === true).length

		const usedIds = new Set<string>()
		const usedParents = new Set<string>()

		for (const slot of this.policy.slots) {
			const slotSources: Record<string, number> = {}
			const slotOutlets: Record<string, number> = {}
			const slotSubmix: Record<string, number> = {}
			const allowedEdits = new Set<ProseEditClass>(slot.edits)
			const allowTrim = this.policy.fallback === true && allowedEdits.has('trim')
			const trimMax =
				slot.trim !== undefined ? Math.floor(slot.quota * slot.trim.share) : slot.quota
			const counters = { trim: 0, headed: 0, split: 0, count: 0 }

			const candidates = proseRows
				.filter((row) => {
					const rid = readTextField(row, 'row_id')
					if (usedIds.has(rid)) return false
					const parent = readTextField(row, 'parent_sha256')
					if (parent.length > 0 && usedParents.has(parent)) return false
					if (!slot.bands.includes(readTextField(row, 'band'))) return false
					if (matchesSlotExclusion(row, slot)) return false
					const edit = readProseEditClass(row)
					if (!allowedEdits.has(edit)) return false
					if (edit === 'trim' && !allowTrim) return false
					if (slot.plain && !matchesPlainText(readTextField(row, 'text'))) return false
					return true
				})
				.sort((left, right) => {
					if (slot.native !== true) return 0
					const ln = left['native'] === true ? 0 : 1
					const rn = right['native'] === true ? 0 : 1
					return ln - rn
				})

			for (const candidate of candidates) {
				if (counters.count >= slot.quota) break
				const edit = readProseEditClass(candidate)
				if (edit === 'trim' && counters.trim >= trimMax) continue
				const isNative = candidate['native'] === true
				const isHeaded = isNative || edit === 'heading'
				if (slot.headed !== undefined && isHeaded && counters.headed >= slot.headed.ceiling) {
					continue
				}
				const mod = readTextField(candidate, 'modification')
				const isParaSplit = mod.startsWith('heading-insert+para-split')
				if (slot.split !== undefined && isParaSplit && counters.split >= slot.split.ceiling) {
					continue
				}

				const bucket = resolveSourceBucket(
					readTextField(candidate, 'source_key'),
					slot.sources?.buckets,
				)
				const sourceCeiling = slot.sources?.ceilings?.[bucket]
				if (sourceCeiling !== undefined && (slotSources[bucket] ?? 0) >= sourceCeiling) continue

				const outlet =
					readTextField(candidate, 'publisher') || readTextField(candidate, 'author') || 'other'
				if (slot.outlet !== undefined && (slotOutlets[outlet] ?? 0) >= slot.outlet.ceiling) {
					continue
				}

				const pick = selectFeedRow({
					slot,
					slotSubmix,
					isHeaded,
					isNative,
					text: readTextField(candidate, 'text'),
					context: readTextField(candidate, 'context'),
					basePrompt: readTextField(candidate, 'prompt'),
				})
				if (pick === undefined) continue

				const rid = readTextField(candidate, 'row_id')
				const parent = readTextField(candidate, 'parent_sha256')
				usedIds.add(rid)
				if (parent.length > 0) usedParents.add(parent)
				counters.count += 1
				if (edit === 'trim') counters.trim += 1
				if (isHeaded) counters.headed += 1
				if (isParaSplit) counters.split += 1
				bumpCounter(slotSources, bucket)
				bumpCounter(slotOutlets, outlet)
				bumpCounter(slotSubmix, pick.chosen)
				rows.push({
					id: `${slot.prefix}-${String(counters.count).padStart(4, '0')}`,
					pool: slot.pool,
					familyId: slot.family,
					weightLevel: slot.level,
					eosWeight: slot.eos,
					isFramed: slot.framed,
					isAbstainGold: false,
					subMode: pick.chosen,
					source_key: readTextField(candidate, 'source_key'),
					source_bucket: bucket,
					publisher: outlet,
					record_id: readTextField(candidate, 'record_id'),
					content_sha256: readTextField(candidate, 'content_sha256'),
					parent_sha256: parent,
					edit,
					modification: mod,
					prompt: slot.framed ? pick.prompt : '',
					completion: pick.completion,
				})
			}

			pools[slot.pool] = counters.count
			sources[slot.pool] = slotSources
			submix[slot.pool] = slotSubmix
			if (counters.count !== slot.quota) {
				errors.push(`slot_shortfall:${slot.pool}:${String(counters.count)}<${String(slot.quota)}`)
			}
			if (slot.submix !== undefined && slot.relax !== true) {
				if (
					(slotSubmix['direct'] ?? 0) !== slot.submix.direct ||
					(slotSubmix['grounded'] ?? 0) !== slot.submix.grounded ||
					(slotSubmix['continuation'] ?? 0) !== slot.submix.continuation
				) {
					errors.push(`submix_mismatch:${slot.pool}:${JSON.stringify(slotSubmix)}`)
				}
			}
		}

		const framed = rows.filter((row) => row['isFramed'] === true).length
		const raw = rows.filter((row) => row['isFramed'] === false).length
		if (rows.length !== this.policy.total) {
			errors.push(`total_mismatch:${String(rows.length)}!=${String(this.policy.total)}`)
		}
		if (framed !== this.policy.framed || raw !== this.policy.raw) {
			errors.push(`frame_mismatch:${String(framed)}/${String(raw)}`)
		}
		if (abstain !== this.policy.abstain) {
			errors.push(`abstain_mismatch:${String(abstain)}`)
		}

		const datasetPath = join(input.output, input.filename ?? PROSE_SERVER_DEFAULT_FILENAMES.feed)
		const manifestPath = join(
			input.output,
			input.manifest ?? PROSE_SERVER_DEFAULT_FILENAMES.feedManifest,
		)
		writeAtomicText(
			datasetPath,
			`${rows.map((entry) => JSON.stringify(entry)).join('\n')}${rows.length > 0 ? '\n' : ''}`,
		)

		const manifest = {
			schema: PROSE_FEED_MANIFEST_SCHEMA,
			clean: errors.length === 0,
			errors,
			total: rows.length,
			framed,
			raw,
			abstain,
			pools,
			sources,
			submix,
			dataset: {
				path: datasetPath,
				bytes: statSync(datasetPath).size,
				sha256: computeFileDigestSync(datasetPath),
				rows: rows.length,
			},
		}
		writeAtomicText(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
		return {
			clean: errors.length === 0,
			errors,
			total: rows.length,
			framed,
			raw,
			abstain,
			pools,
			sources,
			submix,
			dataset: datasetPath,
			manifest: manifestPath,
		}
	}
}

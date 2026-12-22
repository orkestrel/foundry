import type { LakeRawInput } from '@src/server'
import {
	isNonEmptyString,
	isRecord,
	isSafeInteger,
	isString,
	pickDefined,
} from '@orkestrel/contract'
import {
	isFoundryDateString,
	isFoundryDigestString,
	isFoundryOrigin,
	isFoundryVerifierClass,
	isLakeSourceFormat,
	isLakeStructure,
	parseFoundryValue,
} from '@src/core'
import { parseLakeLicenceProof } from '@src/server'

/** Parses one decoded NDJSON value into a validated frozen `LakeRawInput` record, or returns `undefined`. */
export function parseLakeRawInputRecord(value: unknown): LakeRawInput | undefined {
	if (!isRecord(value)) return undefined
	const key = value['key']
	const sourceRaw = value['source']
	const licenceRaw = value['licence']
	const payload = value['payload']
	if (
		!isNonEmptyString(key) ||
		!isRecord(sourceRaw) ||
		!isNonEmptyString(sourceRaw['name']) ||
		!isNonEmptyString(sourceRaw['locator']) ||
		!isRecord(licenceRaw) ||
		!isNonEmptyString(licenceRaw['identifier']) ||
		!isNonEmptyString(licenceRaw['evidence']) ||
		(!isString(payload) && !(payload instanceof Uint8Array))
	) {
		return undefined
	}

	const formatRaw = value['format']
	if (formatRaw !== undefined && !isLakeSourceFormat(formatRaw)) return undefined
	const encodingRaw = value['encoding']
	if (encodingRaw !== undefined && encodingRaw !== 'utf8' && encodingRaw !== 'windows-1252') {
		return undefined
	}
	const structureRaw = value['structure']
	if (structureRaw !== undefined && !isLakeStructure(structureRaw)) return undefined
	const originRaw = value['origin']
	if (originRaw !== undefined && !isFoundryOrigin(originRaw)) return undefined
	const verifierRaw = value['verifier']
	if (verifierRaw !== undefined && !isFoundryVerifierClass(verifierRaw)) return undefined
	const canonicalRaw = value['canonical']
	if (canonicalRaw !== undefined && typeof canonicalRaw !== 'boolean') return undefined
	const verifiedRaw = licenceRaw['verified']
	if (verifiedRaw !== undefined && typeof verifiedRaw !== 'boolean') return undefined

	const domainRaw = value['domain']
	if (domainRaw !== undefined && (!isString(domainRaw) || domainRaw.trim().length === 0)) {
		return undefined
	}
	const languageRaw = value['language']
	if (languageRaw !== undefined && (!isString(languageRaw) || languageRaw.trim().length === 0)) {
		return undefined
	}
	const publisherRaw = sourceRaw['publisher']
	if (publisherRaw !== undefined && !isString(publisherRaw)) return undefined
	const dateRaw = sourceRaw['date']
	if (dateRaw !== undefined && (!isString(dateRaw) || !isFoundryDateString(dateRaw))) {
		return undefined
	}
	const attributionRaw = licenceRaw['attribution']
	if (attributionRaw !== undefined && !isString(attributionRaw)) return undefined
	const compilationRaw = licenceRaw['compilation']
	if (compilationRaw !== undefined && !isString(compilationRaw)) return undefined
	const subdomainRaw = value['subdomain']
	if (subdomainRaw !== undefined && !isString(subdomainRaw)) return undefined
	const generatorRaw = value['generator']
	if (generatorRaw !== undefined && !isString(generatorRaw)) return undefined

	const proofRaw = licenceRaw['proof']
	const proof = proofRaw === undefined ? undefined : parseLakeLicenceProof(proofRaw)
	if (proofRaw !== undefined && proof === undefined) return undefined

	const parentRaw = value['parent']
	if (parentRaw !== undefined && !isFoundryDigestString(parentRaw)) return undefined
	const chunkRaw = value['chunk']
	const chunkIndex = isRecord(chunkRaw) ? chunkRaw['index'] : undefined
	const chunkCount = isRecord(chunkRaw) ? chunkRaw['count'] : undefined
	if (
		chunkRaw !== undefined &&
		(!isRecord(chunkRaw) ||
			!isSafeInteger(chunkIndex) ||
			!isSafeInteger(chunkCount) ||
			chunkIndex < 0 ||
			chunkCount < 1 ||
			chunkIndex >= chunkCount)
	) {
		return undefined
	}
	const chunk =
		isSafeInteger(chunkIndex) && isSafeInteger(chunkCount)
			? Object.freeze({ index: chunkIndex, count: chunkCount })
			: undefined

	const source = Object.freeze({
		name: sourceRaw['name'],
		locator: sourceRaw['locator'],
		...pickDefined({
			publisher: publisherRaw,
			date: dateRaw,
		}),
	})
	const licence = Object.freeze({
		identifier: licenceRaw['identifier'],
		evidence: licenceRaw['evidence'],
		...pickDefined({
			proof,
			attribution: attributionRaw,
			compilation: compilationRaw,
			verified: verifiedRaw,
		}),
	})

	return Object.freeze({
		key,
		source,
		payload,
		licence,
		...(formatRaw === undefined ? {} : { format: formatRaw }),
		...(encodingRaw === undefined ? {} : { encoding: encodingRaw }),
		...(structureRaw === undefined ? {} : { structure: structureRaw }),
		...(originRaw === undefined ? {} : { origin: originRaw }),
		...(verifierRaw === undefined ? {} : { verifier: verifierRaw }),
		...(canonicalRaw === undefined ? {} : { canonical: canonicalRaw }),
		...(parentRaw === undefined ? {} : { parent: parentRaw }),
		...(chunk === undefined ? {} : { chunk }),
		...pickDefined({
			domain: domainRaw === undefined ? undefined : domainRaw.trim(),
			subdomain: subdomainRaw,
			language: languageRaw === undefined ? undefined : languageRaw.trim(),
			generator: generatorRaw,
		}),
	})
}

/** Parses one complete NDJSON line into a validated `LakeRawInput` record, or returns `undefined`. */
export function parseLakeRawInputLine(line: string): LakeRawInput | undefined {
	if (!isString(line)) return undefined
	const decoded = parseFoundryValue(line, isRecord)
	if (decoded === undefined) return undefined
	return parseLakeRawInputRecord(decoded)
}

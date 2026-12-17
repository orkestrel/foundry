import type { LakeLicenceProof } from '@src/core'
import type { LakeRawInput } from '@src/server'
import { isNonEmptyString, isRecord, isString, parseJSON, pickDefined } from '@orkestrel/contract'
import { FoundryError, isFoundryDateString, isLakeSourceFormat, isLakeStructure } from '@src/core'
import { isLakeLicenceProof } from '@src/server'

/** Parses one licence proof string into a strict `LakeLicenceProof` or throws `FoundryError`. */
export function parseLicenceProofField(
	value: unknown,
	sourceLabel: string,
	lineNumber: number,
): LakeLicenceProof | undefined {
	if (value === undefined) return undefined
	if (isLakeLicenceProof(value)) return value
	throw new FoundryError(
		`Invalid licence.proof "${String(value)}" at ${sourceLabel}:${String(lineNumber)}.`,
		{ code: 'ARGUMENT' },
	)
}

/** Parses one decoded NDJSON object into a validated frozen `LakeRawInput` record. */
export function parseLakeRawInputRecord(
	value: unknown,
	sourceLabel: string,
	lineNumber: number,
): LakeRawInput {
	if (!isRecord(value)) {
		throw new FoundryError(`Expected JSON object at ${sourceLabel}:${String(lineNumber)}.`, {
			code: 'ARGUMENT',
		})
	}
	const key = value.key
	const sourceRaw = value.source
	const licenceRaw = value.licence
	const payload = value.payload
	if (
		!isNonEmptyString(key) ||
		!isRecord(sourceRaw) ||
		!isNonEmptyString(sourceRaw.name) ||
		!isNonEmptyString(sourceRaw.locator) ||
		!isRecord(licenceRaw) ||
		!isNonEmptyString(licenceRaw.identifier) ||
		!isNonEmptyString(licenceRaw.evidence) ||
		(!isString(payload) && !(payload instanceof Uint8Array))
	) {
		throw new FoundryError(
			`Malformed LakeRawInput fields at ${sourceLabel}:${String(lineNumber)}.`,
			{ code: 'ARGUMENT', context: { source: sourceLabel, line: lineNumber } },
		)
	}

	const formatRaw = value.format
	if (formatRaw !== undefined && !isLakeSourceFormat(formatRaw)) {
		throw new FoundryError(
			`Unsupported format "${String(formatRaw)}" at ${sourceLabel}:${String(lineNumber)}.`,
			{ code: 'ARGUMENT' },
		)
	}
	const encodingRaw = value.encoding
	if (encodingRaw !== undefined && encodingRaw !== 'utf8' && encodingRaw !== 'windows-1252') {
		throw new FoundryError(
			`Unsupported encoding "${String(encodingRaw)}" at ${sourceLabel}:${String(lineNumber)}.`,
			{ code: 'ARGUMENT' },
		)
	}
	const structureRaw = value.structure
	if (structureRaw !== undefined && !isLakeStructure(structureRaw)) {
		throw new FoundryError(
			`Unsupported structure "${String(structureRaw)}" at ${sourceLabel}:${String(lineNumber)}.`,
			{ code: 'ARGUMENT' },
		)
	}
	const originRaw = value.origin
	if (originRaw !== undefined && originRaw !== 'human' && originRaw !== 'symbolic') {
		throw new FoundryError(
			`Unsupported origin "${String(originRaw)}" at ${sourceLabel}:${String(lineNumber)}.`,
			{ code: 'ARGUMENT' },
		)
	}
	const canonicalRaw = value.canonical
	if (canonicalRaw !== undefined && typeof canonicalRaw !== 'boolean') {
		throw new FoundryError(`Invalid canonical flag at ${sourceLabel}:${String(lineNumber)}.`, {
			code: 'ARGUMENT',
		})
	}
	const verifiedRaw = licenceRaw.verified
	if (verifiedRaw !== undefined && typeof verifiedRaw !== 'boolean') {
		throw new FoundryError(
			`Invalid licence.verified flag at ${sourceLabel}:${String(lineNumber)}.`,
			{ code: 'ARGUMENT' },
		)
	}

	const domainRaw = value.domain
	if (domainRaw !== undefined && (!isString(domainRaw) || domainRaw.trim().length === 0)) {
		throw new FoundryError(`Invalid empty domain at ${sourceLabel}:${String(lineNumber)}.`, {
			code: 'ARGUMENT',
		})
	}
	const languageRaw = value.language
	if (languageRaw !== undefined && (!isString(languageRaw) || languageRaw.trim().length === 0)) {
		throw new FoundryError(`Invalid empty language at ${sourceLabel}:${String(lineNumber)}.`, {
			code: 'ARGUMENT',
		})
	}

	const publisherRaw = sourceRaw.publisher
	if (publisherRaw !== undefined && !isString(publisherRaw)) {
		throw new FoundryError(`Invalid source.publisher at ${sourceLabel}:${String(lineNumber)}.`, {
			code: 'ARGUMENT',
		})
	}
	const dateRaw = sourceRaw.date
	if (dateRaw !== undefined && (!isString(dateRaw) || !isFoundryDateString(dateRaw))) {
		throw new FoundryError(`Invalid source.date at ${sourceLabel}:${String(lineNumber)}.`, {
			code: 'ARGUMENT',
		})
	}
	const attributionRaw = licenceRaw.attribution
	if (attributionRaw !== undefined && !isString(attributionRaw)) {
		throw new FoundryError(`Invalid licence.attribution at ${sourceLabel}:${String(lineNumber)}.`, {
			code: 'ARGUMENT',
		})
	}
	const compilationRaw = licenceRaw.compilation
	if (compilationRaw !== undefined && !isString(compilationRaw)) {
		throw new FoundryError(`Invalid licence.compilation at ${sourceLabel}:${String(lineNumber)}.`, {
			code: 'ARGUMENT',
		})
	}
	const subdomainRaw = value.subdomain
	if (subdomainRaw !== undefined && !isString(subdomainRaw)) {
		throw new FoundryError(`Invalid subdomain at ${sourceLabel}:${String(lineNumber)}.`, {
			code: 'ARGUMENT',
		})
	}
	const generatorRaw = value.generator
	if (generatorRaw !== undefined && !isString(generatorRaw)) {
		throw new FoundryError(`Invalid generator at ${sourceLabel}:${String(lineNumber)}.`, {
			code: 'ARGUMENT',
		})
	}

	const source = Object.freeze({
		name: sourceRaw.name,
		locator: sourceRaw.locator,
		...pickDefined({
			publisher: publisherRaw,
			date: dateRaw,
		}),
	})
	const proof = parseLicenceProofField(licenceRaw.proof, sourceLabel, lineNumber)
	const licence = Object.freeze({
		identifier: licenceRaw.identifier,
		evidence: licenceRaw.evidence,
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
		...(canonicalRaw === undefined ? {} : { canonical: canonicalRaw }),
		...pickDefined({
			domain: domainRaw === undefined ? undefined : domainRaw.trim(),
			subdomain: subdomainRaw,
			language: languageRaw === undefined ? undefined : languageRaw.trim(),
			generator: generatorRaw,
		}),
	})
}

/** Parses one complete NDJSON line into a validated `LakeRawInput` record. */
export function parseLakeRawInputLine(
	line: string,
	sourceLabel: string,
	lineNumber: number,
): LakeRawInput {
	const decoded = parseJSON(line)
	if (decoded === undefined) {
		throw new FoundryError(`Invalid JSON line at ${sourceLabel}:${String(lineNumber)}.`, {
			code: 'ARGUMENT',
		})
	}
	return parseLakeRawInputRecord(decoded, sourceLabel, lineNumber)
}

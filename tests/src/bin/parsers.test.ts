import { describe, expect, it } from 'vitest'
import {
	parseLakeRawInputLine,
	parseLakeRawInputRecord,
	parseLicenceProofField,
} from '../../../src/bin/parsers.js'

const VALID_BASE = Object.freeze({
	key: 'doc-1',
	source: { name: 'corpus-a', locator: 'https://example.org/a' },
	payload: 'Clean sovereign prose.',
	licence: {
		identifier: 'CC0-1.0',
		evidence: 'Public domain dedication',
		proof: 'repository_file',
		verified: true,
	},
})

describe('CLI parsers', () => {
	it('parses valid licence proofs and rejects unknown proof values', () => {
		expect(parseLicenceProofField(undefined, 'a.jsonl', 1)).toBeUndefined()
		expect(parseLicenceProofField('statute', 'a.jsonl', 1)).toBe('statute')
		expect(parseLicenceProofField('article_xml', 'a.jsonl', 1)).toBe('article_xml')
		expect(() => parseLicenceProofField('guesswork', 'a.jsonl', 3)).toThrow(
			/Invalid licence\.proof/u,
		)
	})

	it('trims domain and language while refusing empty or malformed records', () => {
		const parsed = parseLakeRawInputRecord(
			{ ...VALID_BASE, domain: '  finance ', language: ' en ' },
			'in.jsonl',
			1,
		)
		expect(parsed.domain).toBe('finance')
		expect(parsed.language).toBe('en')

		expect(() => parseLakeRawInputRecord({ ...VALID_BASE, domain: '   ' }, 'in.jsonl', 2)).toThrow(
			/Invalid empty domain/u,
		)
		expect(() => parseLakeRawInputRecord({ ...VALID_BASE, language: '' }, 'in.jsonl', 3)).toThrow(
			/Invalid empty language/u,
		)
		expect(() => parseLakeRawInputLine('{bad', 'bad.jsonl', 1)).toThrow(/Expected JSON object/u)
		expect(() => parseLakeRawInputLine('{"key":"x"}', 'bad.jsonl', 2)).toThrow(
			/Malformed LakeRawInput fields/u,
		)
	})
})

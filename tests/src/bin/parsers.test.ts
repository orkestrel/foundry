import { describe, expect, it } from 'vitest'
import { requireLakeRawInputLine, requireLakeRawInputRecord } from '../../../src/bin/helpers.js'
import { parseLakeRawInputLine, parseLakeRawInputRecord } from '../../../src/bin/parsers.js'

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
	it('returns validated records cleanly and returns undefined without throwing on bad inputs', () => {
		const validParent = 'a'.repeat(64)
		const parsed = parseLakeRawInputRecord({
			...VALID_BASE,
			domain: '  finance ',
			language: ' en ',
			parent: validParent,
			chunk: { index: 0, count: 2 },
		})
		expect(parsed?.domain).toBe('finance')
		expect(parsed?.language).toBe('en')
		expect(parsed?.parent).toBe(validParent)
		expect(parsed?.chunk).toStrictEqual({ index: 0, count: 2 })

		const lineParsed = parseLakeRawInputLine(JSON.stringify(VALID_BASE))
		expect(lineParsed?.key).toBe('doc-1')

		expect(parseLakeRawInputRecord({ ...VALID_BASE, domain: '   ' })).toBeUndefined()
		expect(parseLakeRawInputRecord({ ...VALID_BASE, language: '' })).toBeUndefined()
		expect(parseLakeRawInputRecord({ ...VALID_BASE, parent: 'bad' })).toBeUndefined()
		expect(
			parseLakeRawInputRecord({ ...VALID_BASE, chunk: { index: 2, count: 2 } }),
		).toBeUndefined()
		expect(
			parseLakeRawInputRecord({ ...VALID_BASE, source: { ...VALID_BASE.source, date: '2023' } }),
		).toBeUndefined()
		expect(parseLakeRawInputLine('{bad')).toBeUndefined()
		expect(parseLakeRawInputLine('null')).toBeUndefined()
		expect(parseLakeRawInputLine('{"key":"x"}')).toBeUndefined()
		const validJsonLine = JSON.stringify(VALID_BASE)
		expect(parseLakeRawInputLine(`{"key":"stale",${validJsonLine.slice(1)}`)).toBeUndefined()
	})

	it('throws contextual errors via require helpers when domain, language, or syntax fails', () => {
		const validParent = 'b'.repeat(64)
		const parsed = requireLakeRawInputRecord(
			{
				...VALID_BASE,
				domain: '  finance ',
				language: ' en ',
				parent: validParent,
				chunk: { index: 1, count: 2 },
			},
			'in.jsonl',
			1,
		)
		expect(parsed.domain).toBe('finance')
		expect(parsed.language).toBe('en')
		expect(parsed.parent).toBe(validParent)
		expect(parsed.chunk).toStrictEqual({ index: 1, count: 2 })

		expect(() =>
			requireLakeRawInputRecord({ ...VALID_BASE, parent: 'bad' }, 'in.jsonl', 2),
		).toThrow(/Invalid parent digest/u)
		expect(() =>
			requireLakeRawInputRecord({ ...VALID_BASE, chunk: { index: 2, count: 2 } }, 'in.jsonl', 2),
		).toThrow(/Invalid chunk descriptor/u)

		expect(() =>
			requireLakeRawInputRecord({ ...VALID_BASE, domain: '   ' }, 'in.jsonl', 2),
		).toThrow(/Invalid empty domain/u)
		expect(() => requireLakeRawInputRecord({ ...VALID_BASE, language: '' }, 'in.jsonl', 3)).toThrow(
			/Invalid empty language/u,
		)
		expect(() => requireLakeRawInputLine('{bad', 'bad.jsonl', 1)).toThrow(/Invalid JSON line/u)
		expect(() => requireLakeRawInputLine('null', 'bad.jsonl', 1)).toThrow(/Invalid JSON line/u)
		expect(() => requireLakeRawInputLine('{"key":"x"}', 'bad.jsonl', 2)).toThrow(
			/Malformed LakeRawInput fields/u,
		)
		expect(() =>
			requireLakeRawInputRecord(
				{ ...VALID_BASE, source: { ...VALID_BASE.source, date: '2023' } },
				'in.jsonl',
				4,
			),
		).toThrow(/Invalid source\.date/u)
		expect(() =>
			requireLakeRawInputRecord(
				{ ...VALID_BASE, source: { ...VALID_BASE.source, publisher: 123 } },
				'in.jsonl',
				5,
			),
		).toThrow(/Invalid source\.publisher/u)
		expect(() =>
			requireLakeRawInputRecord({ ...VALID_BASE, subdomain: 99 }, 'in.jsonl', 6),
		).toThrow(/Invalid subdomain/u)
		expect(() =>
			requireLakeRawInputRecord({ ...VALID_BASE, generator: false }, 'in.jsonl', 7),
		).toThrow(/Invalid generator/u)
		expect(() =>
			requireLakeRawInputRecord(
				{ ...VALID_BASE, licence: { ...VALID_BASE.licence, attribution: 7 } },
				'in.jsonl',
				8,
			),
		).toThrow(/Invalid licence\.attribution/u)
		expect(() =>
			requireLakeRawInputRecord(
				{ ...VALID_BASE, licence: { ...VALID_BASE.licence, proof: 'guesswork' } },
				'in.jsonl',
				9,
			),
		).toThrow(/Invalid licence\.proof/u)
	})

	it('refuses duplicate JSON keys cleanly across parseLakeRawInputLine and requireLakeRawInputLine', () => {
		const dupLine =
			'{"key":"doc-1","key":"doc-2","source":{"name":"corpus-a","locator":"https://example.org/a"},"payload":"Clean sovereign prose.","licence":{"identifier":"CC0-1.0","evidence":"Public domain dedication","proof":"repository_file","verified":true}}'
		expect(parseLakeRawInputLine(dupLine)).toBeUndefined()
		expect(() => requireLakeRawInputLine(dupLine, 'in.jsonl', 1)).toThrow(/Invalid JSON line/u)
	})
})

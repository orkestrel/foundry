import { describe, expect, it } from 'vitest'
import {
	parseFoundryOriginValue,
	parseFoundryRevocationValue,
	parseFoundryTierValue,
	parseFoundryZoneValue,
	parseGdriveEntryList,
	parseHygieneStatusValue,
	parseLakeBucketValue,
	parseLakeDensityValue,
	parseLakeLicenceProof,
	parseLakeModalityValue,
	parseLakeSourceFormatValue,
	parseLakeStructureValue,
	parsePAXHeaderRecords,
	parseShardCompressionValue,
	parseShardRowObject,
	parseTarHeaderBlock,
	parseTarOctalField,
	parseTokenModeValue,
} from '@src/server'
import { buildLakeShardRowFixture, buildTarFrame } from '../../setupServer.js'

describe('strict server parsers', () => {
	it('parses every valid stored domain enum cleanly', () => {
		expect(parseFoundryZoneValue('sovereign')).toBe('sovereign')
		expect(parseFoundryTierValue('audited')).toBe('audited')
		expect(parseFoundryRevocationValue('takedown')).toBe('takedown')
		expect(parseFoundryOriginValue('symbolic')).toBe('symbolic')
		expect(parseLakeLicenceProof('statute')).toBe('statute')
		expect(parseLakeModalityValue('tabular')).toBe('tabular')
		expect(parseLakeStructureValue('table')).toBe('table')
		expect(parseLakeSourceFormatValue('parquet')).toBe('parquet')
		expect(parseLakeDensityValue('dense-table')).toBe('dense-table')
		expect(parseLakeBucketValue('xl')).toBe('xl')
		expect(parseShardCompressionValue('zstd')).toBe('zstd')
		expect(parseHygieneStatusValue('clean')).toBe('clean')
		expect(parseTokenModeValue('exact')).toBe('exact')
	})

	it('refuses unknown zone, proof, tier, modality, and compression values without defaulting', () => {
		expect(() => parseFoundryZoneValue('evil_zone')).toThrow(/Invalid zone literal/i)
		expect(() => parseLakeLicenceProof('guess')).toThrow(/Invalid licence proof literal/i)
		expect(() => parseFoundryTierValue('silver')).toThrow(/Invalid quality tier literal/i)
		expect(() => parseFoundryRevocationValue('other')).toThrow(/Invalid revocation literal/i)
		expect(() => parseFoundryOriginValue('alien')).toThrow(/Invalid origin literal/i)
		expect(() => parseLakeModalityValue('audio')).toThrow(/Invalid modality literal/i)
		expect(() => parseLakeStructureValue('graph')).toThrow(/Invalid structure literal/i)
		expect(() => parseLakeSourceFormatValue('docx')).toThrow(/Invalid source format literal/i)
		expect(() => parseLakeDensityValue('dense')).toThrow(/Invalid density class literal/i)
		expect(() => parseLakeBucketValue('xxl')).toThrow(/Invalid token bucket literal/i)
		expect(() => parseShardCompressionValue('gzip')).toThrow(/Invalid shard compression/i)
		expect(() => parseHygieneStatusValue('warn')).toThrow(/Invalid hygiene status/i)
		expect(() => parseTokenModeValue('approx')).toThrow(/Invalid token mode/i)
	})

	it('validates shard row fields strictly and rejects corrupt or partial rows', () => {
		const validRow = buildLakeShardRowFixture('1'.repeat(64), 'Valid sovereign line.')
		const parsed = parseShardRowObject(validRow, 'shards/sovereign-00000.jsonl.zst')
		expect(parsed.record).toBe('1'.repeat(64))

		expect(() => parseShardRowObject({ ...validRow, record: 'not-a-digest' }, 'bad.jsonl')).toThrow(
			/Invalid LakeShardRow payload/i,
		)
		expect(() => parseShardRowObject({ ...validRow, tokens: 0 }, 'bad.jsonl')).toThrow(
			/Invalid LakeShardRow payload/i,
		)
	})

	it('parses gdrive file lists cleanly while rejecting malformed JSON outputs', () => {
		const list = parseGdriveEntryList(
			JSON.stringify([
				{ id: 'dir-1', name: 'shards', mimeType: 'application/vnd.google-apps.folder' },
				{ id: 'f-1', name: 'manifest.json', size: 512 },
				{ id: 'f-2', name: 'shard-00000.jsonl.zst', size: '2938248' },
			]),
		)
		expect(list).toStrictEqual([
			{ id: 'f-1', name: 'manifest.json', bytes: 512 },
			{ id: 'f-2', name: 'shard-00000.jsonl.zst', bytes: 2938248 },
		])
		expect(parseGdriveEntryList('null')).toStrictEqual([])
		expect(() => parseGdriveEntryList('')).toThrow(/empty listing/i)
		expect(() => parseGdriveEntryList('{bad')).toThrow(/JSON/i)
		expect(() => parseGdriveEntryList('{"unexpected":true}')).toThrow(/malformed listing/i)
	})

	it('validates tar header checksums, octal sizes, and PAX byte-counted extended headers', () => {
		const validHdr = buildTarFrame('docs/a.txt', Buffer.from('abc', 'utf8'), '0', false)
		const parsedHdr = parseTarHeaderBlock(validHdr)
		expect(parsedHdr.name).toBe('docs/a.txt')
		expect(parsedHdr.size).toBe(3)
		expect(parseTarOctalField(validHdr, 124, 12)).toBe(3)

		const badHdr = buildTarFrame('docs/a.txt', Buffer.from('abc', 'utf8'), '0', true)
		expect(() => parseTarHeaderBlock(badHdr)).toThrow(/checksum verification failed/i)

		const paxEntry = '21 path=sub/file.txt\n'
		const pax = parsePAXHeaderRecords(Buffer.from(paxEntry, 'utf8'))
		expect(pax.get('path')).toBe('sub/file.txt')

		expect(() =>
			parseGdriveEntryList(JSON.stringify([{ id: 'f-missing-size', name: 'manifest.json' }])),
		).toThrow(/missing required byte size/i)
	})
})

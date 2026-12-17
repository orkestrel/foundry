import { describe, expect, it } from 'vitest'
import {
	parseFoundryOriginValue,
	parseFoundryRevocationValue,
	parseFoundryTierValue,
	parseFoundryZoneValue,
	parseGDriveEntryList,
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
	parseSpoolLocation,
	parseTarHeaderBlock,
	parseTarOctalField,
	parseTarStringField,
	parseTokenModeValue,
	readPAXHeaderRecords,
	readTarHeaderBlock,
	requireCatalogField,
	requireGDriveEntries,
	requireShardRow,
	requireSpoolLocation,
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

	it('returns undefined without throwing on unknown domain enums and out-of-bounds slices', () => {
		expect(parseFoundryZoneValue('evil_zone')).toBeUndefined()
		expect(parseLakeLicenceProof('guess')).toBeUndefined()
		expect(parseFoundryTierValue('silver')).toBeUndefined()
		expect(parseFoundryRevocationValue('other')).toBeUndefined()
		expect(parseFoundryOriginValue('alien')).toBeUndefined()
		expect(parseLakeModalityValue('audio')).toBeUndefined()
		expect(parseLakeStructureValue('graph')).toBeUndefined()
		expect(parseLakeSourceFormatValue('docx')).toBeUndefined()
		expect(parseLakeDensityValue('dense')).toBeUndefined()
		expect(parseLakeBucketValue('xxl')).toBeUndefined()
		expect(parseShardCompressionValue('gzip')).toBeUndefined()
		expect(parseHygieneStatusValue('warn')).toBeUndefined()
		expect(parseTokenModeValue('approx')).toBeUndefined()
		expect(parseTarStringField(Buffer.alloc(8), -1, 4)).toBeUndefined()
		expect(parseTarStringField(Buffer.alloc(8), 4, 8)).toBeUndefined()
		expect(parseTarOctalField(Buffer.alloc(8), -1, 4)).toBeUndefined()
		expect(parseTarOctalField(Buffer.from('zz\0'), 0, 3)).toBeUndefined()
		expect(parsePAXHeaderRecords(Buffer.from('999 path=x\n', 'utf8'))).toBeUndefined()

		expect(() =>
			requireCatalogField(parseFoundryZoneValue('evil_zone'), 'zone', 'evil_zone'),
		).toThrow(/Invalid zone literal/i)
	})

	it('validates shard rows and spool locations cleanly while failing on require helpers', () => {
		const validRow = buildLakeShardRowFixture('1'.repeat(64), 'Valid sovereign line.')
		const parsed = parseShardRowObject(validRow)
		expect(parsed?.record).toBe('1'.repeat(64))
		expect(requireShardRow(validRow, 'shards/sovereign-00000.jsonl.zst').record).toBe(
			'1'.repeat(64),
		)

		expect(parseShardRowObject({ ...validRow, record: 'not-a-digest' })).toBeUndefined()
		expect(parseShardRowObject({ ...validRow, tokens: 0 })).toBeUndefined()
		expect(parseShardRowObject({ ...validRow, raw_text: 'leaked@example.com' })).toBeUndefined()
		expect(
			parseShardRowObject({
				...validRow,
				chunk: { index: 0, count: 1, extra: 'leaked' },
			}),
		).toBeUndefined()
		expect(
			parseShardRowObject(JSON.parse(`${JSON.stringify(validRow).slice(0, -1)},"__proto__":1}`)),
		).toBeUndefined()
		expect(() => requireShardRow({ ...validRow, record: 'not-a-digest' }, 'bad.jsonl')).toThrow(
			/Invalid LakeShardRow payload/i,
		)

		const validLoc = {
			record: '2'.repeat(64),
			shard: 'sovereign-00000',
			line: 1,
			offset: 0,
			length: 42,
		}
		expect(parseSpoolLocation(validLoc)?.line).toBe(1)
		expect(parseSpoolLocation({ ...validLoc, line: 0 })).toBeUndefined()
		expect(() => requireSpoolLocation({ ...validLoc, line: 0 }, 'loc.ndjson')).toThrow(
			/location spool/i,
		)
	})

	it('parses gdrive file lists cleanly while returning undefined or throwing via requireGDriveEntries', () => {
		const stdout = JSON.stringify([
			{ id: 'dir-1', name: 'shards', mimeType: 'application/vnd.google-apps.folder' },
			{ id: 'f-1', name: 'manifest.json', size: 512 },
			{ id: 'f-2', name: 'shard-00000.jsonl.zst', size: '2938248' },
		])
		const list = parseGDriveEntryList(stdout)
		expect(list).toStrictEqual([
			{ id: 'f-1', name: 'manifest.json', bytes: 512 },
			{ id: 'f-2', name: 'shard-00000.jsonl.zst', bytes: 2938248 },
		])
		expect(requireGDriveEntries('null')).toStrictEqual([])
		expect(parseGDriveEntryList('')).toBeUndefined()
		expect(parseGDriveEntryList('{bad')).toBeUndefined()
		expect(parseGDriveEntryList('{"unexpected":true}')).toBeUndefined()
		expect(() => requireGDriveEntries('')).toThrow(/empty listing/i)
		expect(() => requireGDriveEntries('{bad')).toThrow(/JSON/i)
		expect(() => requireGDriveEntries('{"unexpected":true}')).toThrow(/malformed listing/i)
		expect(() =>
			requireGDriveEntries(JSON.stringify([{ id: 'f-missing-size', name: 'manifest.json' }])),
		).toThrow(/missing required id, name, or byte size/i)
		expect(
			parseGDriveEntryList(JSON.stringify([{ id: '-flag-id', name: 'manifest.json', size: 12 }])),
		).toBeUndefined()
		expect(
			parseGDriveEntryList(JSON.stringify([{ id: ' id-ws', name: 'manifest.json', size: 12 }])),
		).toBeUndefined()
		expect(
			parseGDriveEntryList(JSON.stringify([{ id: '../up', name: 'manifest.json', size: 12 }])),
		).toBeUndefined()
		expect(
			parseGDriveEntryList(JSON.stringify([{ id: 'f-1', name: '../evil.json', size: 12 }])),
		).toBeUndefined()
		expect(
			parseGDriveEntryList(JSON.stringify([{ id: 'f-1', name: '-flag.json', size: 12 }])),
		).toBeUndefined()
		expect(
			parseGDriveEntryList(
				JSON.stringify([
					{ id: 'f-1', name: 'manifest.json', size: 12 },
					{ id: 'f-2', name: 'manifest.json', size: 14 },
				]),
			),
		).toBeUndefined()
		expect(
			parseGDriveEntryList('{"files":[{"id":"f-1","name":"manifest.json","size":12}],"files":[]}'),
		).toBeUndefined()
		expect(
			parseGDriveEntryList(
				JSON.stringify([
					{ id: 'sh-1', name: 'manifest.json', mimeType: 'application/vnd.google-apps.shortcut' },
				]),
			),
		).toBeUndefined()
		expect(
			parseGDriveEntryList(
				JSON.stringify([{ id: 'sh-1', name: 'manifest.json', type: 'shortcut' }]),
			),
		).toBeUndefined()
		expect(
			parseGDriveEntryList(
				JSON.stringify([{ id: 'f-1', name: `bad${String.fromCharCode(7)}.json`, size: 12 }]),
			),
		).toBeUndefined()
		expect(
			parseGDriveEntryList(JSON.stringify([{ id: 'f-1', name: 'bad:name.json', size: 12 }])),
		).toBeUndefined()
		for (const c1Char of [String.fromCharCode(0x85), String.fromCharCode(0x9b)]) {
			expect(
				parseGDriveEntryList(JSON.stringify([{ id: `f${c1Char}1`, name: 'ok.json', size: 12 }])),
			).toBeUndefined()
			expect(
				parseGDriveEntryList(JSON.stringify([{ id: 'f-1', name: `bad${c1Char}.json`, size: 12 }])),
			).toBeUndefined()
		}
	})

	it('validates tar header checksums, strings, octal sizes, and PAX extended headers', () => {
		const validHdr = buildTarFrame('docs/a.txt', Buffer.from('abc', 'utf8'), '0', false)
		const parsedHdr = parseTarHeaderBlock(validHdr)
		expect(parsedHdr?.name).toBe('docs/a.txt')
		expect(parsedHdr?.size).toBe(3)
		expect(parseTarStringField(validHdr, 0, 100)).toBe('docs/a.txt')
		expect(parseTarOctalField(validHdr, 124, 12)).toBe(3)
		expect(readTarHeaderBlock(validHdr).name).toBe('docs/a.txt')

		const badHdr = buildTarFrame('docs/a.txt', Buffer.from('abc', 'utf8'), '0', true)
		expect(parseTarHeaderBlock(badHdr)).toBeUndefined()
		expect(() => readTarHeaderBlock(badHdr)).toThrow(/Tar header checksum/i)

		const paxEntry = '21 path=sub/file.txt\n'
		const pax = parsePAXHeaderRecords(Buffer.from(paxEntry, 'utf8'))
		expect(pax?.get('path')).toBe('sub/file.txt')
		expect(readPAXHeaderRecords(Buffer.from(paxEntry, 'utf8')).get('path')).toBe('sub/file.txt')
		expect(() => readPAXHeaderRecords(Buffer.from('999 path=sub/file.txt\n', 'utf8'))).toThrow(
			/Malformed PAX header/i,
		)
	})
})

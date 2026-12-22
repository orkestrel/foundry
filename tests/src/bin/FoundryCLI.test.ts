import { createScratch } from '@orkestrel/test/server'
import { parseJSON } from '@orkestrel/contract'
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createCatalogStore, createSealGuard } from '@src/server'
import {
	FOUNDRY_EXIT_CLEAN,
	FOUNDRY_EXIT_REFUSAL,
	FOUNDRY_EXIT_USAGE,
} from '../../../src/bin/constants.js'
import { FoundryCLI } from '../../../src/bin/FoundryCLI.js'
import {
	createStubDriveClient,
	executeRawSQLite,
	resignReleaseFixtures,
	writeSyntheticZip,
} from '../../setupServer.js'

describe('FoundryCLI', () => {
	it('refuses invalid constructor options through resolveOptions', () => {
		const invalid = parseJSON('{"output":42}')
		expect(() => Reflect.construct(FoundryCLI, [invalid])).toThrow(/Invalid option/u)
	})

	it('writes usage text and returns clean exit code zero for help flags', async () => {
		const out: string[] = []
		const diag: string[] = []
		const cli = new FoundryCLI({
			output: (line) => out.push(line),
			diagnostic: (line) => diag.push(line),
		})

		expect(await cli.execute(['--help'])).toBe(FOUNDRY_EXIT_CLEAN)
		expect(diag).toStrictEqual([])
		expect(out[0]).toBe('Usage: foundry <verb> [options]')

		const jsonOut: string[] = []
		const jsonCli = new FoundryCLI({
			output: (line) => jsonOut.push(line),
			diagnostic: (line) => diag.push(line),
		})
		expect(await jsonCli.execute(['seal', '-h', '--json'])).toBe(FOUNDRY_EXIT_CLEAN)
		expect(parseJSON(jsonOut[0] ?? '')).toMatchObject({ verb: 'seal' })
	})

	it('returns usage exit code two when verbs, flags, or operands violate contract', async () => {
		const out: string[] = []
		const diag: string[] = []
		const cli = new FoundryCLI({
			output: (line) => out.push(line),
			diagnostic: (line) => diag.push(line),
		})

		expect(await cli.execute([])).toBe(FOUNDRY_EXIT_USAGE)
		expect(await cli.execute(['unknown'])).toBe(FOUNDRY_EXIT_USAGE)
		expect(await cli.execute(['verify', '--bogus'])).toBe(FOUNDRY_EXIT_USAGE)
		expect(await cli.execute(['seal', '--dry'])).toBe(FOUNDRY_EXIT_USAGE)
		expect(await cli.execute(['export', '--root', 'r', '--release', 'v1'])).toBe(FOUNDRY_EXIT_USAGE)
		expect(
			await cli.execute([
				'publish',
				'--root',
				'r',
				'--release',
				'v1',
				'--database',
				'seal.sqlite',
				'--project',
				'bad!proj',
			]),
		).toBe(FOUNDRY_EXIT_USAGE)
		expect(out).toStrictEqual([])
		expect(diag).toHaveLength(6)
		expect(
			await cli.execute([
				'publish',
				'--root',
				'r',
				'--release',
				'v1',
				'--database',
				'missing-seal.sqlite',
				'--project',
				'orkestrel-data-lake',
			]),
		).toBe(FOUNDRY_EXIT_REFUSAL)
	})

	it('executes seal, ingest, audit, reclean, export, publish, and verify end to end', async () => {
		const scratch = createScratch({ prefix: 'foundry-cli-e2e-' })
		try {
			const out: string[] = []
			const diag: string[] = []
			const drive = createStubDriveClient()
			const cli = new FoundryCLI({
				cwd: scratch.path,
				drive,
				output: (line) => out.push(line),
				diagnostic: (line) => diag.push(line),
			})

			const sealedFile = join(scratch.path, 'sealed.jsonl')
			writeFileSync(
				sealedFile,
				`${JSON.stringify({ text: 'secret benchmark alpha bravo charlie delta echo foxtrot golf hotel india' })}\n`,
				'utf8',
			)

			const sealCode = await cli.execute([
				'seal',
				'--database',
				'seal/seal-exclusions.sqlite',
				'--key',
				'seal/seal.key',
				'--sealed',
				'sealed.jsonl',
				'--tickers',
				'NVDA,AAPL',
				'--json',
			])
			expect(sealCode).toBe(FOUNDRY_EXIT_CLEAN)
			expect(parseJSON(out.at(-1) ?? '')).toMatchObject({ verb: 'seal', files: 1, entities: 2 })

			const rowOne = {
				key: 'cli-doc-1',
				source: { name: 'cli-corpus', locator: 'local://doc-1', date: '2026-12-16' },
				format: 'markdown',
				domain: 'finance',
				language: 'en',
				origin: 'human',
				payload:
					'Operating margin improved by 145 basis points in Q4 across core enterprise accounts.',
				licence: {
					identifier: 'CC0-1.0',
					evidence: 'Public domain dedication',
					proof: 'repository_file',
					verified: true,
				},
			}
			const rowTwo = {
				key: 'cli-doc-2',
				source: { name: 'cli-corpus', locator: 'local://doc-2', date: '2026-12-16' },
				format: 'markdown',
				domain: 'finance',
				language: 'en',
				origin: 'human',
				payload:
					'Long-term debt remained zero while cash flow reached 310 million dollars in 2026.',
				licence: {
					identifier: 'MIT',
					evidence: 'Repository root LICENSE',
					attribution: 'Orkestrel',
					proof: 'repository_file',
					verified: true,
				},
			}

			const inputDir = join(scratch.path, 'inputs')
			mkdirSync(inputDir, { recursive: true })
			writeFileSync(join(inputDir, 'a.ndjson'), `${JSON.stringify(rowOne)}\n`, 'utf8')
			writeSyntheticZip(join(inputDir, 'b.zip'), [
				['nested/b.jsonl', `${JSON.stringify(rowTwo)}\n`],
			])

			const ingestCode = await cli.execute([
				'ingest',
				'--root',
				'lake',
				'--release',
				'v1',
				'--inputs',
				'inputs/a.ndjson',
				'--inputs',
				'inputs/b.zip',
				'--database',
				'seal/seal-exclusions.sqlite',
				'--key',
				'seal/seal.key',
				'--json',
			])
			expect(ingestCode).toBe(FOUNDRY_EXIT_CLEAN)
			expect(parseJSON(out.at(-1) ?? '')).toMatchObject({
				verb: 'ingest',
				release: 'v1',
				counts: { sovereign: 2 },
			})

			const noCompressIngestCode = await cli.execute([
				'ingest',
				'--root',
				'lake-plain',
				'--release',
				'v1',
				'--inputs',
				'inputs/b.zip',
				'--database',
				'seal/seal-exclusions.sqlite',
				'--key',
				'seal/seal.key',
				'--no-compress',
				'--json',
			])
			expect(noCompressIngestCode).toBe(FOUNDRY_EXIT_CLEAN)
			expect(
				existsSync(
					join(
						scratch.path,
						'lake-plain',
						'sovereign-lake',
						'v1',
						'shards',
						'sovereign-v1-00000.jsonl',
					),
				),
			).toBe(true)

			const auditCode = await cli.execute([
				'audit',
				'--root',
				'lake',
				'--release',
				'v1',
				'--database',
				'seal/seal-exclusions.sqlite',
				'--key',
				'seal/seal.key',
				'--json',
			])
			expect(auditCode).toBe(FOUNDRY_EXIT_CLEAN)
			expect(parseJSON(out.at(-1) ?? '')).toMatchObject({
				verb: 'audit',
				release: 'v1',
				zone: 'sovereign',
				rows: 2,
				verified: { manifest: true, seal: true },
			})

			const recleanCode = await cli.execute([
				'reclean',
				'--root',
				'lake',
				'--source',
				'v1',
				'--release',
				'v2',
				'--database',
				'seal/seal-exclusions.sqlite',
				'--key',
				'seal/seal.key',
				'--workers',
				'2',
				'--json',
			])
			expect(recleanCode).toBe(FOUNDRY_EXIT_CLEAN)
			expect(parseJSON(out.at(-1) ?? '')).toMatchObject({ verb: 'reclean', release: 'v2' })
			expect(
				await cli.execute([
					'ingest',
					'--root',
					'lake-plain',
					'--release',
					'v1-w2',
					'--inputs',
					'inputs/a.ndjson',
					'--database',
					'seal/seal-exclusions.sqlite',
					'--key',
					'seal/seal.key',
					'--workers',
					'2',
					'--json',
				]),
			).toBe(FOUNDRY_EXIT_CLEAN)

			const exportCode = await cli.execute([
				'export',
				'--root',
				'lake',
				'--release',
				'v2',
				'--out',
				'feeds/kiln-v2.jsonl',
				'--database',
				'seal/seal-exclusions.sqlite',
				'--key',
				'seal/seal.key',
				'--budget',
				'10000',
				'--seed',
				'99',
				'--json',
			])
			expect(exportCode).toBe(FOUNDRY_EXIT_CLEAN)
			expect(existsSync(join(scratch.path, 'feeds', 'kiln-v2.jsonl'))).toBe(true)
			expect(parseJSON(out.at(-1) ?? '')).toMatchObject({
				verb: 'export',
				release: 'v2',
				rows: 2,
			})

			const dryPublishCode = await cli.execute([
				'publish',
				'--root',
				'lake',
				'--release',
				'v2',
				'--database',
				'seal/seal-exclusions.sqlite',
				'--key',
				'seal/seal.key',
				'--workers',
				'2',
				'--dry',
				'--json',
			])
			expect(dryPublishCode).toBe(FOUNDRY_EXIT_CLEAN)
			expect(drive.uploads).toHaveLength(0)

			const publishCode = await cli.execute([
				'publish',
				'--root',
				'lake',
				'--release',
				'v2',
				'--database',
				'seal/seal-exclusions.sqlite',
				'--key',
				'seal/seal.key',
				'--json',
			])
			expect(publishCode).toBe(FOUNDRY_EXIT_CLEAN)
			expect(drive.uploads.at(-1)?.name).toBe('manifest.json')
			expect(parseJSON(out.at(-1) ?? '')).toMatchObject({
				verb: 'publish',
				release: 'v2',
				dry: false,
				matched: true,
			})

			const verifyCode = await cli.execute(['verify', '--root', 'lake', '--json'])
			expect(verifyCode).toBe(FOUNDRY_EXIT_CLEAN)
			expect(parseJSON(out.at(-1) ?? '')).toMatchObject({ verb: 'verify', passed: true })
			expect(diag).toStrictEqual([])

			expect(
				await cli.execute([
					'reclean',
					'--root',
					'lake',
					'--source',
					'v1',
					'--release',
					'v2-bad',
					'--database',
					'seal/seal-exclusions.sqlite',
					'--workers',
					'0',
				]),
			).toBe(FOUNDRY_EXIT_USAGE)

			const duplicatePublishCode = await cli.execute([
				'publish',
				'--root',
				'lake',
				'--release',
				'v2',
				'--database',
				'seal/seal-exclusions.sqlite',
				'--key',
				'seal/seal.key',
				'--resume',
			])
			expect(duplicatePublishCode).toBe(FOUNDRY_EXIT_REFUSAL)

			const badTimeoutCode = await cli.execute([
				'publish',
				'--root',
				'lake',
				'--release',
				'v2',
				'--database',
				'seal/seal-exclusions.sqlite',
				'--timeout',
				'0',
			])
			expect(badTimeoutCode).toBe(FOUNDRY_EXIT_USAGE)

			const badWorkersCode = await cli.execute([
				'publish',
				'--root',
				'lake',
				'--release',
				'v2',
				'--database',
				'seal/seal-exclusions.sqlite',
				'--workers',
				'0',
			])
			expect(badWorkersCode).toBe(FOUNDRY_EXIT_USAGE)

			const missingPublishCode = await cli.execute([
				'publish',
				'--root',
				'lake',
				'--release',
				'v999',
				'--database',
				'seal/seal-exclusions.sqlite',
				'--key',
				'seal/seal.key',
			])
			expect(missingPublishCode).toBe(FOUNDRY_EXIT_REFUSAL)
			expect(diag.length).toBeGreaterThanOrEqual(1)

			executeRawSQLite(
				join(scratch.path, 'seal', 'seal-exclusions.sqlite'),
				'DELETE FROM sealed_record_hmacs',
			)
			const tamperedAuditCode = await cli.execute([
				'audit',
				'--root',
				'lake',
				'--release',
				'v2',
				'--database',
				'seal/seal-exclusions.sqlite',
				'--key',
				'seal/seal.key',
			])
			expect(tamperedAuditCode).toBe(FOUNDRY_EXIT_REFUSAL)
			const reopenGuard = createSealGuard({
				database: join(scratch.path, 'seal', 'seal-exclusions.sqlite'),
				key: join(scratch.path, 'seal', 'seal.key'),
			})
			expect(() => reopenGuard.snapshot()).toThrow(/mismatch|vault/i)
			reopenGuard.close()
		} finally {
			scratch.destroy()
		}
	})

	it('rejects invalid UTF-8 bytes in direct .ndjson streams and isolates default ledgers to configured cwd', async () => {
		const scratch = createScratch({ prefix: 'foundry-cli-r4-' })
		const hostCwdScratch = createScratch({ prefix: 'foundry-cli-hostcwd-' })
		const prevCwd = process.cwd()
		try {
			const out: string[] = []
			const diag: string[] = []
			const drive = createStubDriveClient()
			const cli = new FoundryCLI({
				cwd: scratch.path,
				drive,
				output: (line) => out.push(line),
				diagnostic: (line) => diag.push(line),
			})

			const sealedFile = join(scratch.path, 'sealed.txt')
			writeFileSync(
				sealedFile,
				'Sealed benchmark passage spanning at least eight words total cleanly.',
				'utf8',
			)
			expect(
				await cli.execute([
					'seal',
					'--database',
					'seal/seal.sqlite',
					'--key',
					'seal/seal.key',
					'--sealed',
					'sealed.txt',
				]),
			).toBe(FOUNDRY_EXIT_CLEAN)

			const badUtf8Ndjson = join(scratch.path, 'corrupt.ndjson')
			writeFileSync(badUtf8Ndjson, Buffer.from([0x7b, 0x22, 0xff, 0xfe, 0x7d, 0x0a]))
			const badUtf8Exit = await cli.execute([
				'ingest',
				'--root',
				'lake',
				'--release',
				'v-bad-utf8',
				'--database',
				'seal/seal.sqlite',
				'--key',
				'seal/seal.key',
				'--inputs',
				'corrupt.ndjson',
			])
			expect(badUtf8Exit).toBe(FOUNDRY_EXIT_REFUSAL)

			mkdirSync(join(hostCwdScratch.path, 'tmp', 'foundry'), { recursive: true })
			writeFileSync(
				join(hostCwdScratch.path, 'tmp', 'foundry', 'looks.json'),
				'{malformed host ledger',
				'utf8',
			)
			const validNdjson = join(scratch.path, 'valid.ndjson')
			writeFileSync(
				validNdjson,
				`${JSON.stringify({
					key: 'iso-cwd-1',
					source: { name: 'iso-src', locator: 'local://iso-1', date: '2026-12-16' },
					format: 'text',
					origin: 'human',
					licence: {
						identifier: 'CC0-1.0',
						evidence: 'Public domain notice',
						proof: 'repository_file',
						verified: true,
					},
					payload: 'Independent technical paragraph verified under isolated cwd ledgers.',
				})}\n`,
				'utf8',
			)
			process.chdir(hostCwdScratch.path)
			const isolatedExit = await cli.execute([
				'ingest',
				'--root',
				'lake',
				'--release',
				'v-iso',
				'--database',
				'seal/seal.sqlite',
				'--key',
				'seal/seal.key',
				'--inputs',
				'valid.ndjson',
				'--json',
			])
			expect(isolatedExit).toBe(FOUNDRY_EXIT_CLEAN)

			// Audit must refuse tampered attribution.csv or SHA256SUMS even without --database
			const attrFile = join(scratch.path, 'lake', 'sovereign-lake', 'v-iso', 'attribution.csv')
			const origAttr = readFileSync(attrFile, 'utf8')
			writeFileSync(attrFile, `${origAttr}#tamper\n`, 'utf8')
			expect(await cli.execute(['audit', '--root', 'lake', '--release', 'v-iso'])).toBe(
				FOUNDRY_EXIT_REFUSAL,
			)
			writeFileSync(attrFile, origAttr, 'utf8')
			expect(await cli.execute(['audit', '--root', 'lake', '--release', 'v-iso'])).toBe(
				FOUNDRY_EXIT_CLEAN,
			)

			// Stage 3 R15 regression: CLI audit refuses tombstones on sovereign zone
			const isoCatalogPath = join(
				scratch.path,
				'lake',
				'sovereign-lake',
				'v-iso',
				'catalog',
				'sovereign-lake.sqlite',
			)
			const isoRelDir = join(scratch.path, 'lake', 'sovereign-lake', 'v-iso')
			executeRawSQLite(
				isoCatalogPath,
				`INSERT INTO tombstones (record, revocation, evidence, date)
				 SELECT id, 'defect', 'revoked in test', '2026-12-17' FROM records LIMIT 1;`,
			)
			resignReleaseFixtures(isoRelDir)
			expect(await cli.execute(['audit', '--root', 'lake', '--release', 'v-iso'])).toBe(
				FOUNDRY_EXIT_REFUSAL,
			)

			// Stage 3 R17 regressions: audit refuses symlinked adapter & stress zone catalog directories
			const symlinkType: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir'
			const symAdpRoot = join(scratch.path, 'lake-sym-adp')
			const symStrRoot = join(scratch.path, 'lake-sym-str')
			const symTargetDir = join(scratch.path, 'sym-cat-target')
			mkdirSync(symTargetDir, { recursive: true })
			mkdirSync(symAdpRoot, { recursive: true })
			mkdirSync(symStrRoot, { recursive: true })
			symlinkSync(symTargetDir, join(symAdpRoot, 'adapter-lake'), symlinkType)
			symlinkSync(symTargetDir, join(symStrRoot, 'stress-lake'), symlinkType)
			expect(
				await cli.execute([
					'audit',
					'--root',
					symAdpRoot,
					'--release',
					'v-adp',
					'--zone',
					'adapter',
				]),
			).toBe(FOUNDRY_EXIT_REFUSAL)
			expect(diag.at(-1) ?? '').toMatch(/Refused symlinked path/i)
			expect(
				await cli.execute([
					'audit',
					'--root',
					symStrRoot,
					'--release',
					'v-str',
					'--zone',
					'stress',
				]),
			).toBe(FOUNDRY_EXIT_REFUSAL)
			expect(diag.at(-1) ?? '').toMatch(/Refused symlinked path/i)

			// Stage 3 R21 regressions: control chars in CLI path flags & whitespace cwd reject without path normalization bypass
			expect(() => new FoundryCLI({ cwd: '   ' })).toThrow(/Invalid option/i)
			const badSealPath = join(scratch.path, 'bypass-seal.sqlite')
			expect(
				await cli.execute([
					'seal',
					'--database',
					`bad\x00/../bypass-seal.sqlite`,
					'--sealed',
					'sealed.txt',
				]),
			).toBe(FOUNDRY_EXIT_USAGE)
			expect(existsSync(badSealPath)).toBe(false)
			expect(await cli.execute(['verify', '--root', 'bad\u0085/../ok'])).toBe(FOUNDRY_EXIT_USAGE)
		} finally {
			process.chdir(prevCwd)
			scratch.destroy()
			hostCwdScratch.destroy()
		}
	})

	it('audits JSONL feeds via --feed, --limit, --profile, --strip, and --out', async () => {
		const scratch = createScratch({ prefix: 'foundry-cli-feed-' })
		try {
			const sealedFile = join(scratch.path, 'sealed.txt')
			writeFileSync(
				sealedFile,
				'Alpha proprietary benchmark question spanning eight normalized tokens.',
				'utf8',
			)
			const validNdjson = join(scratch.path, 'valid.ndjson')
			writeFileSync(
				validNdjson,
				`${JSON.stringify({
					key: 'feed-cli-1',
					source: { name: 'cli-src', locator: 'local://cli-1', date: '2026-12-17' },
					format: 'text',
					origin: 'human',
					licence: {
						identifier: 'CC0-1.0',
						evidence: 'Public domain dedication',
						proof: 'repository_file',
						verified: true,
					},
					payload: 'Audited operating margin reached twenty percent in fiscal 2025.',
				})}\n`,
				'utf8',
			)

			const out: string[] = []
			const diag: string[] = []
			const cli = new FoundryCLI({
				cwd: scratch.path,
				output: (line) => out.push(line),
				diagnostic: (line) => diag.push(line),
			})

			expect(
				await cli.execute([
					'seal',
					'--database',
					'seal/seal.sqlite',
					'--key',
					'seal/seal.key',
					'--sealed',
					'sealed.txt',
				]),
			).toBe(FOUNDRY_EXIT_CLEAN)
			expect(
				await cli.execute([
					'ingest',
					'--root',
					'lake',
					'--release',
					'v-feed',
					'--database',
					'seal/seal.sqlite',
					'--key',
					'seal/seal.key',
					'--inputs',
					'valid.ndjson',
					'--no-compress',
				]),
			).toBe(FOUNDRY_EXIT_CLEAN)

			expect(await cli.execute(['audit', '--feed', 'valid.ndjson'])).toBe(FOUNDRY_EXIT_USAGE)
			expect(
				await cli.execute([
					'audit',
					'--feed',
					'valid.ndjson',
					'--root',
					'lake',
					'--database',
					'seal/seal.sqlite',
				]),
			).toBe(FOUNDRY_EXIT_USAGE)
			expect(await cli.execute(['audit', '--root', 'lake', '--release', 'v-feed', '--strip'])).toBe(
				FOUNDRY_EXIT_USAGE,
			)

			const exportedFeed = join(scratch.path, 'exported-cli-feed.jsonl')
			expect(
				await cli.execute([
					'export',
					'--root',
					'lake',
					'--release',
					'v-feed',
					'--out',
					exportedFeed,
					'--database',
					'seal/seal.sqlite',
					'--key',
					'seal/seal.key',
					'--budget',
					'10000',
				]),
			).toBe(FOUNDRY_EXIT_CLEAN)

			const feedAuditOut: string[] = []
			const feedAuditCli = new FoundryCLI({
				cwd: scratch.path,
				output: (line) => feedAuditOut.push(line),
				diagnostic: (line) => diag.push(line),
			})
			expect(
				await feedAuditCli.execute([
					'audit',
					'--feed',
					exportedFeed,
					'--database',
					'seal/seal.sqlite',
					'--key',
					'seal/seal.key',
					'--json',
				]),
			).toBe(FOUNDRY_EXIT_CLEAN)
			expect(parseJSON(feedAuditOut.join('\n'))).toMatchObject({
				verb: 'audit',
				passed: true,
				partial: false,
				unchanged: true,
			})

			expect(
				await feedAuditCli.execute([
					'audit',
					'--feed',
					exportedFeed,
					'--database',
					'seal/seal.sqlite',
					'--key',
					'seal/seal.key',
					'--limit',
					'1',
					'--json',
				]),
			).toBe(FOUNDRY_EXIT_REFUSAL)

			const reportFile = join(scratch.path, 'feed-audit-report.json')
			const badFeedFile = join(scratch.path, 'bad-cli-feed.jsonl')
			writeFileSync(
				badFeedFile,
				`${JSON.stringify({ prompt: 'Unsealed test', completion: 'Missing seal & provenance' })}\n`,
				'utf8',
			)
			expect(
				await feedAuditCli.execute([
					'audit',
					'--feed',
					badFeedFile,
					'--database',
					'seal/seal.sqlite',
					'--key',
					'seal/seal.key',
					'--out',
					reportFile,
					'--profile',
					'tabular',
					'--strip',
					'--json',
				]),
			).toBe(FOUNDRY_EXIT_REFUSAL)
			expect(existsSync(reportFile)).toBe(true)
			expect(parseJSON(readFileSync(reportFile, 'utf8'))).toMatchObject({
				passed: false,
				profile: 'tabular',
				stripped: true,
			})

			expect(
				await feedAuditCli.execute([
					'audit',
					'--feed',
					exportedFeed,
					'--database',
					'seal/seal.sqlite',
					'--key',
					'seal/seal.key',
					'--out',
					join(scratch.path, 'holdout', 'forbidden-audit.json'),
				]),
			).toBe(FOUNDRY_EXIT_REFUSAL)
		} finally {
			scratch.destroy()
		}
	})

	it('carries stored readings through reclean, and computes them again under --no-reuse', async () => {
		const scratch = createScratch({ prefix: 'foundry-cli-reuse-' })
		try {
			writeFileSync(
				join(scratch.path, 'sealed.txt'),
				'Alpha proprietary benchmark question spanning eight normalized tokens.',
				'utf8',
			)
			writeFileSync(
				join(scratch.path, 'valid.ndjson'),
				`${JSON.stringify({
					key: 'reuse-cli-1',
					source: { name: 'cli-src', locator: 'local://cli-reuse-1', date: '2026-12-17' },
					format: 'text',
					origin: 'human',
					licence: {
						identifier: 'CC0-1.0',
						evidence: 'Public domain dedication',
						proof: 'repository_file',
						verified: true,
					},
					payload: 'Audited operating margin reached twenty percent in fiscal 2025.',
				})}\n`,
				'utf8',
			)
			const out: string[] = []
			const diag: string[] = []
			const cli = new FoundryCLI({
				cwd: scratch.path,
				output: (line) => out.push(line),
				diagnostic: (line) => diag.push(line),
			})
			const sealed = ['--database', 'seal/seal.sqlite', '--key', 'seal/seal.key']
			expect(await cli.execute(['seal', ...sealed, '--sealed', 'sealed.txt'])).toBe(
				FOUNDRY_EXIT_CLEAN,
			)
			expect(
				await cli.execute([
					'ingest',
					'--root',
					'lake',
					'--release',
					'v1',
					...sealed,
					'--inputs',
					'valid.ndjson',
					'--no-compress',
				]),
			).toBe(FOUNDRY_EXIT_CLEAN)

			// A stored value no evaluator computes shows which side decided each target value.
			const stored = join(scratch.path, 'lake', 'sovereign-lake', 'v1')
			executeRawSQLite(
				join(stored, 'catalog', 'sovereign-lake.sqlite'),
				'UPDATE records SET decl_count = decl_count + 1000',
			)
			resignReleaseFixtures(stored)

			const reclean = ['reclean', '--root', 'lake', '--source', 'v1', ...sealed, '--no-compress']
			expect(await cli.execute([...reclean, '--release', 'v2'])).toBe(FOUNDRY_EXIT_CLEAN)
			expect(await cli.execute([...reclean, '--release', 'v3', '--no-reuse'])).toBe(
				FOUNDRY_EXIT_CLEAN,
			)
			expect(await cli.execute([...reclean, '--release', 'v4', '--reuse'])).toBe(FOUNDRY_EXIT_CLEAN)

			const catalogs = ['v2', 'v3', 'v4'].map((release) =>
				createCatalogStore({
					zone: 'sovereign',
					path: join(
						scratch.path,
						'lake',
						'sovereign-lake',
						release,
						'catalog',
						'sovereign-lake.sqlite',
					),
					readonly: true,
				}),
			)
			try {
				for (const catalog of catalogs) catalog.open()
				const [carried, computed, granted] = catalogs.map((catalog) =>
					catalog.query({}).map((document) => document.metrics.declarations),
				)
				expect(computed).toHaveLength(1)
				expect(carried).toStrictEqual(computed?.map((count) => count + 1000))
				expect(granted).toStrictEqual(carried)
			} finally {
				for (const catalog of catalogs) catalog.close()
			}
		} finally {
			scratch.destroy()
		}
	}, 120_000)
})

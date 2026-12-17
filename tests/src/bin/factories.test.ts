import { createScratch } from '@orkestrel/test/server'
import { describe, expect, it } from 'vitest'
import {
	createFoundryCLI,
	createFoundryInputStream,
	createFoundryVerifier,
	createLocalDriveClient,
} from '../../../src/bin/factories.js'
import { FoundryCLI } from '../../../src/bin/FoundryCLI.js'
import { FoundryInputStream } from '../../../src/bin/FoundryInputStream.js'
import { FoundryVerifier } from '../../../src/bin/FoundryVerifier.js'
import { LocalDriveClient } from '../../../src/bin/LocalDriveClient.js'

describe('bin factories', () => {
	it('creates FoundryCLI, FoundryVerifier, FoundryInputStream, and local Drive client instances', async () => {
		const cli = createFoundryCLI({ cwd: process.cwd() })
		const verifier = createFoundryVerifier({ verbose: false })
		const inputStream = createFoundryInputStream('sample.jsonl', { chunk: 128 })
		expect(cli).toBeInstanceOf(FoundryCLI)
		expect(verifier).toBeInstanceOf(FoundryVerifier)
		expect(inputStream).toBeInstanceOf(FoundryInputStream)

		const scratch = createScratch({ prefix: 'foundry-bin-fac-' })
		try {
			const drive = createLocalDriveClient(scratch.path)
			expect(drive).toBeInstanceOf(LocalDriveClient)
			const folder = await drive.mkdir('foundry/v1')
			expect(await drive.list(folder)).toStrictEqual([])
		} finally {
			scratch.destroy()
		}
	})
})

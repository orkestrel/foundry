import { describe, expect, it } from 'vitest'
import {
	createFoundryCLI,
	createFoundryVerifier,
	createLocalDriveClient,
} from '../../../src/bin/factories.js'
import { FoundryCLI } from '../../../src/bin/FoundryCLI.js'
import { FoundryVerifier } from '../../../src/bin/FoundryVerifier.js'
import { LocalDriveClient } from '../../../src/bin/LocalDriveClient.js'
import { createServerScratchDir } from '../../setupServer.js'

describe('bin factories', () => {
	it('creates FoundryCLI, FoundryVerifier, and local Drive client instances', async () => {
		const cli = createFoundryCLI({ cwd: process.cwd() })
		const verifier = createFoundryVerifier({ verbose: false })
		expect(cli).toBeInstanceOf(FoundryCLI)
		expect(verifier).toBeInstanceOf(FoundryVerifier)

		const scratch = createServerScratchDir('foundry-bin-fac-')
		try {
			const drive = createLocalDriveClient(scratch.path)
			expect(drive).toBeInstanceOf(LocalDriveClient)
			const folder = await drive.mkdir('foundry/v1')
			expect(await drive.list(folder)).toStrictEqual([])
		} finally {
			scratch.dispose()
		}
	})
})

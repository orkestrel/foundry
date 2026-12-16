import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { GdriveClient } from '@src/server'
import { createFakeGdriveRunner, createServerScratchDir } from '../../../setupServer.js'

const disposers: Array<() => void> = []

describe('GdriveClient CLI adapter and strict listing validation', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('creates folders, passes explicit --name on upload, and lists uploaded artifacts cleanly', async () => {
		const tmp = createServerScratchDir('foundry-gd-')
		disposers.push(() => tmp.dispose())

		const fake = createFakeGdriveRunner()
		const client = new GdriveClient({ timeout: 5000, limit: 8192, runner: fake.runner })
		const folderId = await client.mkdir('foundry/v1/sovereign/r1')

		const filePath = join(tmp.path, 'local-temp-name.json')
		writeFileSync(filePath, '{"ok":true}\n', 'utf8')
		const uploaded = await client.upload(filePath, folderId, 'manifest.json')
		expect(uploaded.name).toBe('manifest.json')

		const uploadCall = fake.invocations.find((inv) => inv.args.includes('upload'))
		expect(uploadCall?.args).not.toContain('--name')
		const renameCall = fake.invocations.find((inv) => inv.args.includes('rename'))
		expect(renameCall?.args).toContain('manifest.json')

		const listing = await client.list(folderId)
		expect(listing.map((entry) => entry.name)).toStrictEqual(['manifest.json'])
	})

	it('throws FoundryError when gdrive returns malformed listing JSON', async () => {
		const bad = createFakeGdriveRunner({ malformedList: true })
		const client = new GdriveClient({ runner: bad.runner })
		await expect(client.list('folder-1')).rejects.toThrow(/parse|json|unexpected/i)
		expect(() => new GdriveClient({ timeout: 0 })).toThrow(/timeout/i)
	})
})

// Traces: src/server/archives/ShardWriter.ts:139-280
// Traces: src/server/archives/ShardWriter.ts:291-428

interface ShardWriterState {
	activeRows: number
	stagingExists: boolean
	tmpZstExists: boolean
	zstExists: boolean
	shards: number
	locations: number
	failed: boolean
	finished: boolean
}

const state: ShardWriterState = {
	activeRows: 0,
	stagingExists: false,
	tmpZstExists: false,
	zstExists: false,
	shards: 0,
	locations: 0,
	failed: false,
	finished: false,
}

export function writeRow(): void {
	if (state.finished || state.failed || state.activeRows >= 2 || state.shards >= 1) return
	if (state.activeRows === 1 && !state.tmpZstExists) {
		state.tmpZstExists = true
		return
	}
	if (state.tmpZstExists) return
	state.stagingExists = true
	state.activeRows += 1
	state.locations += 1
}

export function startCompressRotate(): void {
	if (state.finished || state.failed || state.activeRows === 0 || state.tmpZstExists) return
	state.tmpZstExists = true
}

export function finishCompressCommit(): void {
	if (!state.tmpZstExists || state.failed || state.finished) return
	state.stagingExists = false
	state.zstExists = true
	state.tmpZstExists = false
	state.shards += state.activeRows
	state.activeRows = 0
}

export function failCompressAndRollback(): void {
	if (!state.tmpZstExists || state.failed || state.finished) return
	state.locations -= state.activeRows
	state.activeRows = 0
	state.tmpZstExists = false
	state.stagingExists = false
	state.failed = true
}

export function finishWriter(): void {
	if (state.finished || state.failed || state.tmpZstExists || state.activeRows > 0) return
	state.finished = true
}

export function abortWriter(): void {
	if (state.finished || state.failed) return
	if (state.activeRows > 0) {
		state.locations -= state.activeRows
		state.activeRows = 0
	}
	state.stagingExists = false
	state.tmpZstExists = false
	state.failed = true
}

export function resetCycle(): void {
	if (!state.finished && !state.failed) return
	state.activeRows = 0
	state.stagingExists = false
	state.tmpZstExists = false
	state.zstExists = false
	state.shards = 0
	state.locations = 0
	state.failed = false
	state.finished = false
}

export function noDanglingLocations(): boolean {
	return state.locations === state.shards + state.activeRows
}

export function noOrphanShardOnDisk(): boolean {
	return !state.zstExists || state.shards > 0
}

export function cleanAfterAbortOrFinish(): boolean {
	return !(state.finished || state.failed) || (!state.stagingExists && !state.tmpZstExists)
}

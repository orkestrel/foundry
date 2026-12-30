// Traces: src/server/pipelines/LakeWorkerPool.ts:154-322
// Traces: src/server/pipelines/LakeWorkerPool.ts:346-384

type WorkerSlot = 'starting' | 'idle' | 'busy' | 'dead'

interface LakeWorkerPoolState {
	w0: WorkerSlot
	w1: WorkerSlot
	active0: boolean
	active1: boolean
	readyWaiters: number
	queued: number
	closed: boolean
	fatal: boolean
}

const state: LakeWorkerPoolState = {
	w0: 'starting',
	w1: 'starting',
	active0: false,
	active1: false,
	readyWaiters: 2,
	queued: 0,
	closed: false,
	fatal: false,
}

export function workerReady(slot: 0 | 1): void {
	if (state.closed) return
	if (slot === 0 && state.w0 === 'starting') {
		state.w0 = 'idle'
		state.readyWaiters = Math.max(0, state.readyWaiters - 1)
		if (state.queued > 0) {
			state.queued -= 1
			state.w0 = 'busy'
			state.active0 = true
		}
		return
	}
	if (slot === 1 && state.w1 === 'starting') {
		state.w1 = 'idle'
		state.readyWaiters = Math.max(0, state.readyWaiters - 1)
		if (state.queued > 0) {
			state.queued -= 1
			state.w1 = 'busy'
			state.active1 = true
		}
	}
}

export function submitBatch(): void {
	if (state.closed || state.fatal || state.readyWaiters > 0 || state.queued >= 2) return
	if (state.w0 === 'idle') {
		state.w0 = 'busy'
		state.active0 = true
		return
	}
	if (state.w1 === 'idle') {
		state.w1 = 'busy'
		state.active1 = true
		return
	}
	state.queued += 1
}

export function completeBatch(slot: 0 | 1): void {
	if (state.closed) return
	if (slot === 0 && state.w0 === 'busy' && state.active0) {
		state.active0 = false
		if (state.queued > 0) {
			state.queued -= 1
			state.active0 = true
			return
		}
		state.w0 = 'idle'
		return
	}
	if (slot === 1 && state.w1 === 'busy' && state.active1) {
		state.active1 = false
		if (state.queued > 0) {
			state.queued -= 1
			state.active1 = true
			return
		}
		state.w1 = 'idle'
	}
}

export function workerExitUnexpected(slot: 0 | 1): void {
	if (slot === 0 && state.w0 !== 'dead') {
		if (state.w0 === 'starting') {
			state.readyWaiters = Math.max(0, state.readyWaiters - 1)
		}
		state.w0 = 'dead'
		state.active0 = false
		state.queued = 0
		if (state.w1 === 'dead') {
			state.fatal = true
		}
		return
	}
	if (slot === 1 && state.w1 !== 'dead') {
		if (state.w1 === 'starting') {
			state.readyWaiters = Math.max(0, state.readyWaiters - 1)
		}
		state.w1 = 'dead'
		state.active1 = false
		state.queued = 0
		if (state.w0 === 'dead') {
			state.fatal = true
		}
	}
}

export function closePool(): void {
	if (state.closed) return
	state.closed = true
	state.readyWaiters = 0
	state.queued = 0
	state.active0 = false
	state.active1 = false
	state.w0 = 'dead'
	state.w1 = 'dead'
	state.fatal = true
}

export function resetCycle(): void {
	if (!state.closed && !state.fatal) return
	state.w0 = 'starting'
	state.w1 = 'starting'
	state.active0 = false
	state.active1 = false
	state.readyWaiters = 2
	state.queued = 0
	state.closed = false
	state.fatal = false
}

export function noDeadWorkerIdleOrActive(): boolean {
	return (state.w0 !== 'dead' || !state.active0) && (state.w1 !== 'dead' || !state.active1)
}

export function closedPoolHasNoPending(): boolean {
	return (
		!state.closed ||
		(state.queued === 0 && !state.active0 && !state.active1 && state.readyWaiters === 0)
	)
}

export function noLiveWorkersRejectsAll(): boolean {
	return (
		state.w0 !== 'dead' ||
		state.w1 !== 'dead' ||
		(state.queued === 0 && !state.active0 && !state.active1 && state.fatal)
	)
}

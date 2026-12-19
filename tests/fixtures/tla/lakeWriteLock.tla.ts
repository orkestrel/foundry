// Traces: src/server/helpers.ts:4043-4324

type LockHolder = 'none' | 'dead' | 'p0' | 'p1'
type ProcPhase = 'idle' | 'sawStaleRec' | 'hasReclaim' | 'ownsLock'

interface LakeWriteLockState {
	lockOwner: LockHolder
	reclaimOwner: LockHolder
	staleIsolated: boolean
	p0: ProcPhase
	p1: ProcPhase
}

const state: LakeWriteLockState = {
	lockOwner: 'dead',
	reclaimOwner: 'dead',
	staleIsolated: false,
	p0: 'idle',
	p1: 'idle',
}

export function precheckStaleReclaim(proc: 0 | 1): void {
	if (state.reclaimOwner !== 'dead') return
	if (proc === 0 && state.p0 === 'idle') {
		state.p0 = 'sawStaleRec'
		return
	}
	if (proc === 1 && state.p1 === 'idle') {
		state.p1 = 'sawStaleRec'
	}
}

export function atomicIsolateAndAcquireReclaim(proc: 0 | 1): void {
	if (state.staleIsolated) return
	if (proc === 0 && state.p0 === 'sawStaleRec') {
		if (state.reclaimOwner === 'dead') {
			state.staleIsolated = true
			state.reclaimOwner = 'p0'
			state.p0 = 'hasReclaim'
			state.staleIsolated = false
			return
		}
		if (state.reclaimOwner === 'none') {
			state.reclaimOwner = 'p0'
			state.p0 = 'hasReclaim'
			return
		}
		state.p0 = 'idle'
		return
	}
	if (proc === 1 && state.p1 === 'sawStaleRec') {
		if (state.reclaimOwner === 'dead') {
			state.staleIsolated = true
			state.reclaimOwner = 'p1'
			state.p1 = 'hasReclaim'
			state.staleIsolated = false
			return
		}
		if (state.reclaimOwner === 'none') {
			state.reclaimOwner = 'p1'
			state.p1 = 'hasReclaim'
			return
		}
		state.p1 = 'idle'
	}
}

export function acquireFreshReclaim(proc: 0 | 1): void {
	if (state.lockOwner !== 'dead' || state.reclaimOwner !== 'none') return
	if (proc === 0 && state.p0 === 'idle') {
		state.reclaimOwner = 'p0'
		state.p0 = 'hasReclaim'
		return
	}
	if (proc === 1 && state.p1 === 'idle') {
		state.reclaimOwner = 'p1'
		state.p1 = 'hasReclaim'
	}
}

export function reclaimAndAcquireLock(proc: 0 | 1): void {
	if (proc === 0 && state.p0 === 'hasReclaim' && state.reclaimOwner === 'p0') {
		if (state.lockOwner === 'dead' || state.lockOwner === 'none') {
			state.lockOwner = 'p0'
			state.p0 = 'ownsLock'
		} else {
			state.p0 = 'idle'
		}
		state.reclaimOwner = 'none'
		return
	}
	if (proc === 1 && state.p1 === 'hasReclaim' && state.reclaimOwner === 'p1') {
		if (state.lockOwner === 'dead' || state.lockOwner === 'none') {
			state.lockOwner = 'p1'
			state.p1 = 'ownsLock'
		} else {
			state.p1 = 'idle'
		}
		state.reclaimOwner = 'none'
	}
}

export function directAcquireLock(proc: 0 | 1): void {
	if (state.lockOwner !== 'none') return
	if (proc === 0 && state.p0 === 'idle') {
		state.lockOwner = 'p0'
		state.p0 = 'ownsLock'
		return
	}
	if (proc === 1 && state.p1 === 'idle') {
		state.lockOwner = 'p1'
		state.p1 = 'ownsLock'
	}
}

export function releaseLock(proc: 0 | 1): void {
	if (proc === 0 && state.p0 === 'ownsLock' && state.lockOwner === 'p0') {
		state.lockOwner = 'none'
		state.p0 = 'idle'
		return
	}
	if (proc === 1 && state.p1 === 'ownsLock' && state.lockOwner === 'p1') {
		state.lockOwner = 'none'
		state.p1 = 'idle'
	}
}

export function resetDeadState(): void {
	if (
		state.lockOwner !== 'none' ||
		state.reclaimOwner !== 'none' ||
		state.staleIsolated ||
		state.p0 !== 'idle' ||
		state.p1 !== 'idle'
	) {
		return
	}
	state.lockOwner = 'dead'
	state.reclaimOwner = 'dead'
}

export function lockMutualExclusion(): boolean {
	return !(state.p0 === 'ownsLock' && state.p1 === 'ownsLock')
}

export function reclaimMutualExclusion(): boolean {
	return !(state.p0 === 'hasReclaim' && state.p1 === 'hasReclaim')
}

export function noLiveOwnerOverwritten(): boolean {
	return (
		(state.p0 !== 'ownsLock' || state.lockOwner === 'p0') &&
		(state.p1 !== 'ownsLock' || state.lockOwner === 'p1') &&
		(state.p0 !== 'hasReclaim' || state.reclaimOwner === 'p0') &&
		(state.p1 !== 'hasReclaim' || state.reclaimOwner === 'p1')
	)
}

// Traces: src/server/helpers.ts:5189-5312
// Traces: src/server/helpers.ts:5315-5567
// Traces: src/server/pipelines/LakePipeline.ts:313-316
// Traces: src/server/pipelines/LakePipeline.ts:769-805

type SwapPhase =
	| 'staged'
	| 'journaled'
	| 'adapterDone'
	| 'stressDone'
	| 'committed'
	| 'crashed'
	| 'recovered'
	| 'aborted'
type ZoneState = 'old' | 'new'
type SovereignState = 'absent' | 'new'

interface LakeZoneSwapState {
	phase: SwapPhase
	journalExists: boolean
	adapter: ZoneState
	stress: ZoneState
	sovereign: SovereignState
	sealDrifted: boolean
}

const state: LakeZoneSwapState = {
	phase: 'staged',
	journalExists: false,
	adapter: 'old',
	stress: 'old',
	sovereign: 'absent',
	sealDrifted: false,
}

export function driftSealBeforeCommit(): void {
	if (state.phase !== 'staged' || state.sealDrifted) return
	state.sealDrifted = true
}

export function recheckAndWriteJournal(): void {
	if (state.phase !== 'staged') return
	if (state.sealDrifted) {
		state.phase = 'aborted'
		return
	}
	state.journalExists = true
	state.phase = 'journaled'
}

export function promoteAdapterZone(): void {
	if (state.phase !== 'journaled') return
	state.adapter = 'new'
	state.phase = 'adapterDone'
}

export function promoteStressZone(): void {
	if (state.phase !== 'adapterDone') return
	state.stress = 'new'
	state.phase = 'stressDone'
}

export function promoteSovereignAndCommit(): void {
	if (state.phase !== 'stressDone') return
	state.sovereign = 'new'
	state.journalExists = false
	state.phase = 'committed'
}

export function crashMidSwap(): void {
	if (
		state.phase !== 'journaled' &&
		state.phase !== 'adapterDone' &&
		state.phase !== 'stressDone'
	) {
		return
	}
	state.phase = 'crashed'
}

export function recoverJournal(): void {
	if (state.phase !== 'crashed' || !state.journalExists) return
	state.adapter = 'old'
	state.stress = 'old'
	state.sovereign = 'absent'
	state.journalExists = false
	state.phase = 'recovered'
}

export function resetCycle(): void {
	if (state.phase !== 'committed' && state.phase !== 'recovered' && state.phase !== 'aborted') {
		return
	}
	state.phase = 'staged'
	state.journalExists = false
	state.adapter = 'old'
	state.stress = 'old'
	state.sovereign = 'absent'
	state.sealDrifted = false
}

export function noSplitBrainAfterRecovery(): boolean {
	return (
		state.phase !== 'recovered' ||
		(state.adapter === 'old' && state.stress === 'old' && state.sovereign === 'absent')
	)
}

export function sealDriftNeverMutatesLive(): boolean {
	return (
		!state.sealDrifted ||
		(state.adapter === 'old' && state.stress === 'old' && state.sovereign === 'absent')
	)
}

export function journalGuardsPartialSwap(): boolean {
	return (
		!(state.phase === 'adapterDone' || state.phase === 'stressDone' || state.phase === 'crashed') ||
		state.journalExists
	)
}

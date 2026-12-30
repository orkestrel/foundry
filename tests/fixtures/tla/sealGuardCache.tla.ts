// Traces: src/server/seals/SealGuard.ts:217-299
// Traces: src/server/seals/SealGuard.ts:678-682
// Traces: src/server/seals/SealGuard.ts:742-744
// Traces: src/server/seals/SealGuard.ts:945-971
// Traces: src/server/seals/SealGuard.ts:1191-1195

type GuardPhase = 'closed' | 'loading' | 'ready' | 'rebuilding' | 'served'
type GuardAction = 'init' | 'build' | 'other'

interface SealGuardState {
	phase: GuardPhase
	dbOpen: boolean
	keyLoaded: boolean
	cacheValid: boolean
	vaultStale: boolean
	throttle: boolean
	withinRecheck: boolean
	servedStale: boolean
	zeroDigest: boolean
	lastAction: GuardAction
}

const state: SealGuardState = {
	phase: 'closed',
	dbOpen: false,
	keyLoaded: false,
	cacheValid: false,
	vaultStale: false,
	throttle: false,
	withinRecheck: false,
	servedStale: false,
	zeroDigest: true,
	lastAction: 'init',
}

export function beginLoad(): void {
	if (state.phase !== 'closed') return
	state.dbOpen = true
	state.keyLoaded = true
	state.vaultStale = false
	state.zeroDigest = false
	state.lastAction = 'other'
	state.phase = 'loading'
}

export function finishLoad(): void {
	if (state.phase !== 'loading') return
	state.cacheValid = true
	state.phase = 'ready'
}

export function failLoad(): void {
	if (state.phase !== 'loading') return
	state.dbOpen = false
	state.keyLoaded = false
	state.cacheValid = false
	state.zeroDigest = true
	state.lastAction = 'other'
	state.phase = 'closed'
}

export function mutateVaultExternally(): void {
	if (state.phase !== 'ready' || state.vaultStale) return
	state.vaultStale = true
}

export function toggleRecheckWindow(): void {
	if (state.phase !== 'ready') return
	state.withinRecheck = !state.withinRecheck
}

export function readUnthrottled(): void {
	if (state.phase !== 'ready') return
	state.throttle = false
	state.lastAction = 'other'
	if (state.vaultStale) {
		state.dbOpen = false
		state.keyLoaded = false
		state.cacheValid = false
		state.withinRecheck = false
		state.servedStale = false
		state.zeroDigest = true
		state.phase = 'closed'
		return
	}
	state.servedStale = state.vaultStale
	state.phase = 'served'
}

export function readThrottled(): void {
	if (state.phase !== 'ready') return
	state.throttle = true
	state.lastAction = 'other'
	if (state.vaultStale && !state.withinRecheck) {
		state.dbOpen = false
		state.keyLoaded = false
		state.cacheValid = false
		state.withinRecheck = false
		state.servedStale = false
		state.zeroDigest = true
		state.phase = 'closed'
		return
	}
	state.servedStale = state.vaultStale
	state.phase = 'served'
}

export function finishServe(): void {
	if (state.phase !== 'served') return
	state.servedStale = false
	state.phase = 'ready'
}

export function startBuild(): void {
	if (state.phase !== 'closed' && state.phase !== 'ready') return
	state.lastAction = 'other'
	state.phase = 'rebuilding'
}

export function finishBuild(): void {
	if (state.phase !== 'rebuilding') return
	state.dbOpen = false
	state.keyLoaded = false
	state.cacheValid = false
	state.vaultStale = false
	state.withinRecheck = false
	state.servedStale = false
	state.zeroDigest = true
	state.lastAction = 'build'
	state.phase = 'closed'
}

export function closeGuard(): void {
	if (state.phase !== 'ready') return
	state.dbOpen = false
	state.keyLoaded = false
	state.cacheValid = false
	state.withinRecheck = false
	state.servedStale = false
	state.zeroDigest = true
	state.lastAction = 'other'
	state.phase = 'closed'
}

export function closedClearsSensitiveState(): boolean {
	return (
		state.phase !== 'closed' ||
		(!state.dbOpen && !state.keyLoaded && !state.cacheValid && state.zeroDigest)
	)
}

export function rebuildAlwaysClosesCache(): boolean {
	return (
		state.lastAction !== 'build' ||
		(state.phase === 'closed' && !state.dbOpen && !state.keyLoaded && !state.cacheValid)
	)
}

export function unthrottledReadNeverServesStale(): boolean {
	return !(state.phase === 'served' && !state.throttle) || !state.servedStale
}

// Traces: src/server/publishers/DrivePublisher.ts:711-974

type DriveStep =
	| 'config'
	| 'listed'
	| 'resumeChecked'
	| 'uploaded'
	| 'verified'
	| 'rechecked'
	| 'committed'
	| 'refused'

interface DrivePublishState {
	step: DriveStep
	resume: boolean
	remotePartial: boolean
	remoteArtifacts: boolean
	remoteManifest: boolean
	remoteMismatch: boolean
	sealDrifted: boolean
	workspaceDirty: boolean
}

const state: DrivePublishState = {
	step: 'config',
	resume: false,
	remotePartial: false,
	remoteArtifacts: false,
	remoteManifest: false,
	remoteMismatch: false,
	sealDrifted: false,
	workspaceDirty: false,
}

export function enableResume(): void {
	if (state.step !== 'config' || state.resume) return
	state.resume = true
}

export function listRemote(kind: 'empty' | 'partialClean' | 'partialBad' | 'hasManifest'): void {
	if (state.step !== 'config') return
	state.remotePartial = kind === 'partialClean' || kind === 'partialBad'
	state.remoteArtifacts = false
	state.remoteManifest = kind === 'hasManifest'
	state.remoteMismatch = kind === 'partialBad'
	state.step = 'listed'
}

export function injectSealDrift(): void {
	if (state.step !== 'listed' && state.step !== 'verified') return
	if (state.sealDrifted) return
	state.sealDrifted = true
}

export function injectWorkspaceDirty(): void {
	if (state.step !== 'listed' && state.step !== 'verified') return
	if (state.workspaceDirty) return
	state.workspaceDirty = true
}

export function checkRemoteGate(): void {
	if (state.step !== 'listed') return
	if ((state.remotePartial || state.remoteManifest) && (!state.resume || state.remoteManifest)) {
		state.step = 'refused'
		return
	}
	if (state.remotePartial && state.remoteMismatch) {
		state.step = 'refused'
		return
	}
	state.step = 'resumeChecked'
}

export function uploadArtifacts(): void {
	if (state.step !== 'resumeChecked') return
	state.remoteArtifacts = true
	state.remotePartial = false
	state.step = 'uploaded'
}

export function verifyRemoteArtifacts(): void {
	if (state.step !== 'uploaded') return
	if (!state.remoteArtifacts || state.remoteMismatch) {
		state.step = 'refused'
		return
	}
	state.step = 'verified'
}

export function recheckLocalGuards(): void {
	if (state.step !== 'verified') return
	if (state.sealDrifted || state.workspaceDirty) {
		state.step = 'refused'
		return
	}
	state.step = 'rechecked'
}

export function uploadManifestLast(): void {
	if (state.step !== 'rechecked') return
	state.remoteManifest = true
	state.step = 'committed'
}

export function resetCycle(): void {
	if (state.step !== 'committed' && state.step !== 'refused') return
	state.step = 'config'
	state.resume = false
	state.remotePartial = false
	state.remoteArtifacts = false
	state.remoteManifest = false
	state.remoteMismatch = false
	state.sealDrifted = false
	state.workspaceDirty = false
}

export function manifestUploadedStrictlyLast(): boolean {
	return (
		state.step !== 'committed' ||
		(state.remoteArtifacts && state.remoteManifest && !state.remoteMismatch)
	)
}

export function existingManifestAlwaysRefused(): boolean {
	return (
		!(
			state.step === 'resumeChecked' ||
			state.step === 'uploaded' ||
			state.step === 'verified' ||
			state.step === 'rechecked'
		) || !state.remoteManifest
	)
}

export function resumeRefusesDigestMismatch(): boolean {
	return (
		!(
			state.step === 'resumeChecked' ||
			state.step === 'uploaded' ||
			state.step === 'verified' ||
			state.step === 'rechecked' ||
			state.step === 'committed'
		) || !(state.resume && state.remoteMismatch)
	)
}

export function sealOrWorkspaceDriftBlocksManifest(): boolean {
	return state.step !== 'committed' || (!state.sealDrifted && !state.workspaceDirty)
}

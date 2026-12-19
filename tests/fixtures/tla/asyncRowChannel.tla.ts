// Traces: src/server/pipelines/AsyncRowChannel.ts:53-131

interface AsyncRowChannelState {
	queue: number
	consumerWaiters: number
	drainWaiters: number
	done: boolean
	errorSet: boolean
	yielded: number
	enqueued: number
}

const state: AsyncRowChannelState = {
	queue: 0,
	consumerWaiters: 0,
	drainWaiters: 0,
	done: false,
	errorSet: false,
	yielded: 0,
	enqueued: 0,
}

export function pushItem(): void {
	if (state.done || state.errorSet || state.enqueued >= 2) return
	if (state.consumerWaiters > 0) {
		state.consumerWaiters -= 1
		state.yielded += 1
		state.enqueued += 1
		return
	}
	state.queue += 1
	state.enqueued += 1
	if (state.queue >= 2) {
		state.drainWaiters += 1
	}
}

export function consumerPull(): void {
	if (state.queue > 0) {
		state.queue -= 1
		state.yielded += 1
		if (state.queue < 2) {
			state.drainWaiters = 0
		}
		return
	}
	if (!state.done && !state.errorSet && state.consumerWaiters < 2) {
		state.consumerWaiters += 1
	}
}

export function closeChannel(): void {
	if (state.done) return
	state.done = true
	state.consumerWaiters = 0
	state.drainWaiters = 0
}

export function failChannel(): void {
	if (state.errorSet) return
	state.errorSet = true
	state.done = true
	state.consumerWaiters = 0
	state.drainWaiters = 0
}

export function consumerBreak(): void {
	if (state.done || state.consumerWaiters !== 0) return
	state.done = true
	state.drainWaiters = 0
}

export function resetCycle(): void {
	if (!state.done || state.queue !== 0 || state.consumerWaiters !== 0 || state.drainWaiters !== 0) {
		return
	}
	state.queue = 0
	state.consumerWaiters = 0
	state.drainWaiters = 0
	state.done = false
	state.errorSet = false
	state.yielded = 0
	state.enqueued = 0
}

export function noLostWakeupOnTerminal(): boolean {
	return (
		!(state.done || state.errorSet) || (state.consumerWaiters === 0 && state.drainWaiters === 0)
	)
}

export function boundedBackpressure(): boolean {
	return state.queue >= 2 || state.drainWaiters === 0
}

export function terminalErrorSticky(): boolean {
	return !state.errorSet || state.done
}

export function queueBound(): boolean {
	return state.queue >= 0 && state.queue <= 2 && state.yielded <= state.enqueued
}

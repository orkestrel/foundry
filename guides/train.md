# Train

> A host-agnostic TypeScript trainer that fits and calibrates frozen-feature decision heads over
> the features of an `@orkestrel/infer` backbone, offline and in batch, and writes the GGUF head
> files its judge loads.

`@orkestrel/train` fits the linear heads that `@orkestrel/infer` answers typed questions with. You
pass a backbone, a feature depth, the `JudgeQuestion` the head answers, and labelled rows. The
`Trainer` class embeds each row through the backbone, cross-validates over stratified folds, fits a
weighted linear head, calibrates it on a held fold, and returns the head file with the readings of
its fit: each label's cross-validated AUC (the area under the receiver operating characteristic
curve) and an operating table of caught against mistaken rows. The package publishes `src/core`
through `@orkestrel/train`, the Node face `src/server` through `@orkestrel/train/server`, and the
browser face `src/browser` through `@orkestrel/train/browser`. It imports `@orkestrel/infer`,
`@orkestrel/agent`, `@orkestrel/contract`, `@orkestrel/csv`, `@orkestrel/ndjson`,
`@orkestrel/template`, and `@orkestrel/worker`. Source:
[`src/core`](../src/core), [`src/server`](../src/server), and [`src/browser`](../src/browser).

## The training law

The package follows the law the `@orkestrel/agent` guide sets for every judge (see
[the judgments section of the `@orkestrel/agent` guide](https://github.com/orkestrel/agent/blob/main/guides/agent.md#judgments-on-the-conversation)):

> Treat a judge as frozen at inference: change thresholds and criteria in code, record corrections
> as judgments, and train another model only offline, as a batch on rows collected for that
> purpose, refitting temperature on rows the training run didn't use.

The package keeps each clause of that law:

- **Frozen at inference.** A trainer never changes a head a judge has loaded. It writes another
  head file, whose digest differs, so the judge's `model` identity changes with the file.
- **Thresholds in code.** A trainer picks no cutoff. It reports an operating table, and you keep
  the cutoff you choose from it in code beside the question.
- **Corrections as judgments.** The `collectJudgmentRows` function reads the judgments a
  conversation recorded, a reviewer's corrections among them, as training rows, so the corrections
  reach a head only through another training run.
- **Offline, as a batch.** The `execute` method takes every row in one call and returns one head. A
  trainer keeps no state between calls and reads no answer a judge gives.
- **Rows collected for that purpose.** The head file records the SHA-256 digest of its rows, in
  their order, as its `orkestrel.dataset` key, so a head names the batch it was fitted on.
- **Temperature on unused rows.** The head the file carries never read the held fold, and the
  temperature and the per-label biases are fitted on that fold's rows alone.

## Train a head and ask with it

Fit a binary head for one category of rows, load the head file through `@orkestrel/infer`, and ask
its judge with it. The following fence runs from `src/core` alone, on one thread, where
`BASE_BYTES` stands for a base file's bytes. The base can be any decoder `@orkestrel/infer` loads:
a Llama-family base such as SmolLM2, or a Qwen3.5 base, whose depth can end on a Gated DeltaNet
block or on an attention block. The package's tests run it on the two-block Llama base they build,
so the head reads depth 2; on a full base, pass the depth the question reads best at, such as depth
18 on SmolLM2-135M, as the section on costs reads it:

```ts
import type { JudgeQuestion } from '@orkestrel/agent'
import {
	createBackbone,
	createHead,
	createInferJudge,
	createSerialExecutor,
	MemorySource,
} from '@orkestrel/infer'
import { Trainer } from '@orkestrel/train'

const refund: JudgeQuestion = {
	form: 'noul',
	instructions: 'Does the customer ask for money back?',
	criteria: { true: 'A refund is asked for.', false: 'No refund is asked for.' },
}
const texts = {
	refund: ['refund me', 'money back', 'return it', 'pay me back', 'my refund', 'refund now'],
	chatter: ['hello', 'nice day', 'thanks', 'how are you', 'good night'],
	fact: ['it is blue', 'it is big', 'ships today', 'costs ten', 'size m'],
}
const rows = Object.entries(texts).flatMap(([label, states]) =>
	states.map((text) => ({ state: `user: ${text}`, label })),
)

const backbone = await createBackbone(new MemorySource(BASE_BYTES), {
	executor: createSerialExecutor(),
	strict: true,
})
try {
	const trainer = new Trainer({ backbone, depth: 2, question: refund, target: 'refund', folds: 3 })
	const result = await trainer.execute(rows)
	result.record.labels // ['true', 'false']
	result.labels.map((reading) => reading.rows) // [6, 10]

	const head = await createHead(new MemorySource(result.bytes), { backbone })
	const judge = createInferJudge({ backbone, heads: [head] })
	const state = 'user: refund me'
	const answer = await judge.ask({ state, questions: { refund } }, AbortSignal.timeout(10_000))
	answer.answers.refund?.form // 'noul'
	answer.model === `infer:${backbone.digest}+${head.digest}` // true
} finally {
	await backbone.destroy()
}
```

The `target` option makes the noul's `true` read the rows labelled `refund`, and every other row
reads `false`, so rows of many categories fit a binary head for one of them. The judge binds the
head to the question by the question's signature, and its answer carries the head's calibrated
probability of `true`. The backbone owns its executor, so `backbone.destroy()` releases it.

### Pick a cutoff from the operating table

Each label's reading in `result.labels` carries its row count, its cross-validated AUC, and its
operating table. A point of the table holds a cutoff on the label's calibrated probability, the
label's rows that reach it as `caught`, and the other rows that reach it as `mistaken`. The points
run from the highest cutoff down, one per distinct probability of a row of the label, so the last
point catches every row of the label. The trainer picks no cutoff: choose the point whose counts
your costs favor, and keep its cutoff in code beside the question. The following fence continues
inside the preceding `try` block, and picks the lowest cutoff that flags no other row:

```ts
const [refunds] = result.labels
refunds?.table.at(-1)?.caught === refunds?.rows // true
const cutoff = refunds?.table.findLast((point) => point.mistaken === 0)?.cutoff
```

The `cutoff` constant reads `undefined` when even the highest point flags another row. The
record's `metrics` member carries the mean AUC over the labels, the accuracy, the chosen penalty,
the row count, the held count, the folds, and the repeats.

### Fit a head for every label

Without a `target`, each row carries one of the question's candidate keys, and a question of more
than two keys fits one softmax output per label. The following fence continues inside the same
`try` block with a choice over the `refund`, `chatter`, and `fact` categories of the rows. Neither
fence passes the `penalties` option, so each trainer chooses its L2 strength from the
`TRAINER_PENALTIES` grid and reports the reading of each strength in `selection`:

```ts
const topic: JudgeQuestion = {
	form: 'choice',
	instructions: 'What does the customer write about?',
	criteria: { refund: 'Money back.', chatter: 'Small talk.', fact: 'A fact about the order.' },
}
const sorter = new Trainer({ backbone, depth: 2, question: topic, folds: 3 })
const sorted = await sorter.execute(rows)
sorted.record.labels // ['refund', 'chatter', 'fact']
sorted.selection.map((reading) => reading.penalty) // [0.0001, 0.001, 0.01, 0.1, 1]
```

### Read the refusals

A trainer refuses what it can't fit with a `InferError` from `@orkestrel/infer`, and refuses the
rows before it embeds any. The constructor throws with the `ARGUMENT` code, as the
`resolveTrainerSettings` function states, for each of these options:

- fewer folds than `TRAINER_FOLD_FLOOR`, which is 3, because the held fold leaves the other folds
  for the cross-validation that chooses the L2 strength, and that cross-validation needs two;
- a question the `isJudgeQuestion` guard of `@orkestrel/agent` refuses, or one that offers an
  empty candidate key;
- a depth that is not an integer from 1 to the backbone's layers;
- a `target` beside a question that is not a noul;
- repeats that are not a positive integer, a seed that is not a safe integer, and penalties that
  are empty or hold a value that is not finite and non-negative;
- a `threads` option that is not a function.

The `execute` method rejects with the `ARGUMENT` code, before the first forward, for each of these
inputs:

- an empty list, and a row that fails the `isTrainerRow` guard;
- a row whose head label the question doesn't offer, and a question label no row reads;
- a label with fewer rows than folds, so some fold could not hold one;
- a label missing from a fold, which a label whose rows span several categories can be even with
  as many rows as folds, because the folds stratify over the rows' own categories;
- a state that encodes to no token, or to more than `backbone.limit` tokens. A state holding more
  UTF-8 bytes than `backbone.limit` tokens can cover, `@orkestrel/infer`'s `matchesTokenBound`, is refused
  before it is encoded, so an oversized row costs no encoding time.

A signal passed to `execute` cancels the run with the `ABORT` code. The trainer checks it before it
reads the rows, before the fits start, and before each optimizer step of a head fit, where it also
yields the thread; a threaded fit checks it between the slices it waits in. The backbone checks it
before each forward. The following fence continues inside the same `try` block and asks for more
folds than the `true` label has rows:

```ts
import { isInferError } from '@orkestrel/infer'

const many = new Trainer({ backbone, depth: 2, question: refund, target: 'refund', folds: 7 })
const refusal = await many.execute(rows).catch((error: unknown) => error)
isInferError(refusal) && refusal.context // { label: 'true', rows: 6, folds: 7 }
```

## Rows and the faces

A training row is a JSON object of a string `state`, a string `label`, and an optional non-empty
string `group`, and the `isTrainerRow` guard checks one. When rows carry a `group`, `assignFolds`
and `Trainer` keep every row sharing that `group` in one fold, `checkFolds` refuses any cross-fold
group leak, and `computeDatasetDigest` encodes `[state, label, group]` while leaving ungrouped rows
bit-identical as `[state, label]`. The state is the text the judge reads for the same state, such as
`user: Refund my order`. Without a `target`, the label is one of the question's candidate keys;
with one, it names any category. Each face reads rows from where its host keeps them:

- **`src/core`** takes rows in memory through `execute`, NDJSON text in chunks through the
  `readTrainerRows` function (which reassembles a line split across chunks, skips blank lines, and
  reads a last line that has no line feed), and CSV text through the `readTrainerCSV` function over
  `@orkestrel/csv`, admitting `(state, label[, group])` columns or custom `TrainerCSVColumns`
  mappings.
- **`src/server`** reads an NDJSON file through the `readRowFile` function. Its `writeHeadFile`
  function writes a head file under its digest name through a temporary file renamed over that
  name, so a reader never sees a partial head, and writing one head twice leaves one file.
- **`src/browser`** reads a `Blob`, such as a `File` from an input, or a `ReadableStream`, such as
  a fetch body, through the `readRowStream` function, and hands the head back as a `File` named by
  its digest through the `buildHeadFile` function.

The forwards run on the executor the backbone loaded onto, not on these faces, so a Node trainer
loads its backbone over the
`createNodeThreadHost` factory of `@orkestrel/infer/server`, and a cross-origin isolated page over
the `createWebThreadHost` factory of `@orkestrel/infer/browser`.

A record that fails the `isTrainerRow` guard refuses with the `FORMAT` code, naming its place among
the records and its faults, and a line that is not a JSON object refuses with the `NDJSONError`
class of `@orkestrel/ndjson`. The following fence reads a row split across two chunks, and refuses
a record that carries another member:

```ts
import { isInferError } from '@orkestrel/infer'
import { readTrainerCSV, readTrainerRows } from '@orkestrel/train'

const rows = await readTrainerRows(['{"state":"user: refund me","lab', 'el":"refund"}\n'])
rows // [{ state: 'user: refund me', label: 'refund' }]

const csvRows = readTrainerCSV('state,label,group\n"user: refund me",refund,conv-1\n')
csvRows // [{ state: 'user: refund me', label: 'refund', group: 'conv-1' }]

const line = '{"state":"user: hello","label":"chatter","id":7}\n'
const refused = await readTrainerRows([line]).catch((error: unknown) => error)
isInferError(refused) && refused.code // 'FORMAT'
```

### Read rows from recorded judgments

The `collectJudgmentRows` function turns the judgments an `@orkestrel/agent` conversation recorded
for one question into training rows, so a head trains on what a judge answered and on the
corrections recorded beside those answers. It takes the records and a `JudgmentRowOptions` value,
and returns a `JudgmentRowResult` value:

- **Which records.** It keeps each record whose question equals the `question` option as a JSON
  value, through the `matchesJSON` function of `@orkestrel/agent`, the comparison agent's
  `resolve` method reuses a record by. A question whose keys a store returned in another order
  matches, and a question that differs in one criterion doesn't.
- **The label.** The `inferAnswerLabel` function reads the one candidate that holds the answer's
  greatest probability, as the `measureAnswer` function of `@orkestrel/agent` names its winner: a
  choice's option, a score's level index as text, and a noul's `true` or `false`. These are the
  question's candidate keys, so the rows train without a `target`.
- **What no row carries.** A record with no answer counts in `refusals`, and a record whose
  greatest probability more than one candidate shares, such as a noul of exactly 0.5, counts in
  `ties`. Neither becomes a row: a tied choice's first candidate depends on the key order its store
  returned. To leave out answers near a tie, keep the records whose `measureAnswer` confidence
  reaches the margin you choose, through the `filter` option.
- **Corrections.** `@orkestrel/agent` keys a conversation's judgments by question id, last write
  wins, so a reviewer who adds a record under the judge's key replaces the judge's answer, and the
  record names the reviewer's `model`. The `filter` option keeps the records it returns `true` for,
  such as `(judgment) => judgment.model === 'reviewer'`; without it, every matching record is a row.
- **Refusals.** A kept answer that doesn't fit the question, such as an answer of another form,
  which a record stored before agent checked those ties can hold, throws a `InferError` with the
  `ARGUMENT` code naming the record's index and key.

Read the records from a conversation's `judgments.judgments()` list, from a snapshot's `judgments`
member, or from the snapshots a conversation store holds. The following fence continues inside the
`try` block of the section on training a head. It records a reviewer's judgment on each of that
section's states, keeps the reviewer's records, and trains a head on them:

```ts
import { createConversation } from '@orkestrel/agent'
import { collectJudgmentRows } from '@orkestrel/train'

const snapshots = Object.entries(texts).flatMap(([label, states]) =>
	states.map((text) => {
		const conversation = createConversation()
		const message = conversation.add({ role: 'user', content: text })
		conversation.judgments.add({
			id: 'refund',
			question: refund,
			answer: { form: 'noul', noul: label === 'refund' ? 0.9 : 0.2 },
			model: 'reviewer',
			sources: [message.id],
			state: `user: ${text}`,
		})
		return conversation.snapshot()
	}),
)
const judgments = snapshots.flatMap((snapshot) => snapshot.judgments ?? [])
const reviewed = collectJudgmentRows(judgments, {
	question: refund,
	filter: (judgment) => judgment.model === 'reviewer',
})
reviewed.rows[0] // { state: 'user: refund me', label: 'true' }
reviewed.refusals // 0

const retrainer = new Trainer({ backbone, depth: 2, question: refund, folds: 3 })
const retrained = await retrainer.execute(reviewed.rows)
retrained.labels.map((reading) => reading.rows) // [6, 10]
const reviewedHead = await createHead(new MemorySource(retrained.bytes), { backbone })
const reviewer = createInferJudge({ backbone, heads: [reviewedHead] })
const checked = await reviewer.ask({ state, questions: { refund } }, AbortSignal.timeout(10_000))
checked.answers.refund?.form // 'noul'
```

A server that keeps conversations in a `DatabaseConversationStore` reads each snapshot through the
store's `get` method and passes its `judgments` member, as the fence passes each snapshot's.

### Trace heads, count flips, and enforce row provenance

The `traceHead` function attributes a mean-pooled head's logits back to individual tokens by
reading every causal prefix in a single `O(L)` forward through `BackboneInterface.prefixes` when
available (falling back to per-prefix `BackboneInterface.embed` on custom backbones that omit
`prefixes`), reconstructing each token's normalized vector in double precision, and projecting onto
standardized `HeadWeights` so each label's bias plus the sum of token shares matches its logit and
calibrated probabilities match `Head.predict`. The `refitTracedHead` function scores development
rows, traces misclassifications, refits through `Trainer` over augmented folds, and reports flips.
The `calibrateAdapter` function sweeps zero-copy `adapter.scaled(scale)` views across candidate
scales over held folds checked with `checkFolds`, maximizing objective score with zero negative
flips when a zero-flip scale exists. With its `wager` option set, each candidate scale evaluates
the held fold in seeded batches of `wager.batch` rows and advances an anytime betting e-process
(`advanceFlipWager`) against the null that its negative flip rate is at most `wager.rate`
(`FLIP_WAGER_RATE`, `0.01875`); a scale whose wager reaches `1 / wager.alpha` (`FLIP_WAGER_ALPHA`,
`0.05`) stops at that row, carries `wager.rejected: true`, and never counts as safe, while a scale
that never rejects reads every held row and keeps the same flips, predictions, and selection as a
sweep without `wager`. Ville's inequality bounds the chance of a false rejection by `alpha` at any
stopping time. The `countFlips` function partitions baseline and candidate
predictions against expected labels into `kept`, `negative`, `positive`, `wrong`, and `changed`
counts with exact row indexes and a 95% one-sided upper bound (`Math.min(1, 3 / total)` at zero
negative flips, and the Wilson 95% one-sided upper bound otherwise), while `countChanges` and
`countFormatChanges` track label-free decision shifts across `'BF16'`, `'Q8_0'`, and `'Q4_K_M'`.
The `diffWeights` function streams two GGUF weight files to quantify Frobenius, relative, and
max-abs deltas while checking raw-byte identity on untouched tensors, and `combineAdapters` merges
weighted `AdapterInterface` instances into one immutable `Adapter`.
The `checkRowProvenance` function requires non-empty `source`, `licence`, `generator`, `date`, and
`digest` fields, normalizes each field with NFKC, strips format and combining characters, folds
Cyrillic and Greek visual confusables, normalizes Unicode dashes, and refuses token-bounded
hosted-model markers (`anthropic`, `openai`, `google`, `xai`, `claude`, `gpt-`, `gemini`, `grok`,
and `chatgpt`) with `InferError` `ARGUMENT`; `collectConversationRows` enforces that check first,
validates each `ConversationSnapshot`, projects turn messages through `@orkestrel/infer`'s
`buildChatMessages` (preserving multimodal image attachments), renders every turn prefix through
`@orkestrel/template`, and groups emitted prompt-completion rows by `snapshot.id`.

The following fence advances a wager by one flipped row, which rejects at the default rate, and
runs a wagered calibration:

```ts
import {
	advanceFlipWager,
	calibrateAdapter,
	checkAdapterScaleEvaluation,
	FLIP_WAGER_ALPHA,
	FLIP_WAGER_BATCH,
	FLIP_WAGER_RATE,
	FLIP_WAGER_START,
	isFlipWager,
	isFlipWagerOptions,
	resolveFlipWagerOptions,
} from '@orkestrel/train'

const wagered = advanceFlipWager(FLIP_WAGER_START, true)
wagered.rejected // true
isFlipWager(wagered) // true
isFlipWagerOptions({ rate: FLIP_WAGER_RATE, alpha: FLIP_WAGER_ALPHA, batch: FLIP_WAGER_BATCH }) // true
resolveFlipWagerOptions({ batch: 4 }).batch // 4
checkAdapterScaleEvaluation({ predictions: ['met'], score: 1 }, 1, 0.5).predictions // ['met']
const early = await calibrateAdapter({
	adapter,
	rows,
	folds: 3,
	wager: { batch: 4 },
	evaluate: (_scaled, held) => ({ predictions: held.map((row) => row.label) }),
})
early.candidates.every((candidate) => candidate.wager !== undefined) // true
```

The following fence refits a traced head, calibrates an adapter, and compares formats and weights:

```ts
import {
	calibrateAdapter,
	combineAdapters,
	countFormatChanges,
	diffWeights,
	isPrecisionFormat,
	refitTracedHead,
} from '@orkestrel/train'

const refit = await refitTracedHead({
	backbone,
	question: refund,
	record: result.record,
	weights: result.weights,
	train: rows,
	development: rows,
	folds: 3,
})
const calibrated = await calibrateAdapter({
	adapter,
	rows,
	folds: 3,
	evaluate: (_scaled, held) => ({ predictions: held.map((row) => row.label) }),
})
isPrecisionFormat('Q8_0')
const formatShifts = countFormatChanges({
	base: { BF16: ['met', 'unmet'], Q8_0: ['met', 'unmet'], Q4_K_M: ['met', 'met'] },
})
const weightDiff = await diffWeights({ before: ggufSource, after: mergedSource })
const combined = await combineAdapters([
	{ adapter: firstAdapter, weight: 0.5 },
	{ adapter: secondAdapter, weight: 0.5 },
])
```

### Save and resume checkpoints

Self-describing GGUF v3 checkpoints capture `mode` (`'adapter'` or `'section'`), `base` and `dataset`
digests, counters (`step`, `epoch`, `cursor`), explicit `seed` and unsigned 32-bit `rng` state,
canonicalized `config`, optional `fold` (omitted from GGUF metadata when `undefined`), and `F32`
tensor triples `param.<k>`, `adam.m.<k>`, and `adam.v.<k>` per trainable target so interrupted runs
resume bit-for-bit across Node and Chromium hosts:

```ts
import { MemorySource } from '@orkestrel/infer'
import {
	buildCheckpointGGUF,
	checkCheckpointId,
	isCheckpoint,
	isCheckpointId,
	isCheckpointMode,
	isCheckpointTarget,
	readCheckpointGGUF,
	stepCheckpointAdam,
	stepRandom,
} from '@orkestrel/train'
import {
	buildCheckpointFile,
	createIndexedDBCheckpointStore,
	readCheckpointStream,
	readStreamBytes,
} from '@orkestrel/train/browser'
import { createFileCheckpointStore } from '@orkestrel/train/server'

const [draw, nextRng] = stepRandom(42)
const nextTarget = stepCheckpointAdam(target, Float32Array.of(draw, -draw), 1, 0.01)
const checkpoint = {
	mode: 'adapter' as const,
	base: '0'.repeat(64),
	dataset: '1'.repeat(64),
	step: 1,
	epoch: 0,
	cursor: 1,
	seed: 42,
	rng: nextRng,
	config: { rate: 0.01 },
	targets: [nextTarget],
}
isCheckpointMode(checkpoint.mode) && isCheckpointTarget(nextTarget) && isCheckpoint(checkpoint)
isCheckpointId('step-1') && checkCheckpointId('step-1')
const bytes = buildCheckpointGGUF(checkpoint)
const decoded = await readCheckpointGGUF(new MemorySource(bytes), { base: checkpoint.base })

const fileStore = createFileCheckpointStore({ directory: 'checkpoints' })
await fileStore.save({ id: 'step-1', bytes })
await fileStore.has('step-1')
await fileStore.list()
const loaded = await fileStore.load('step-1')
await fileStore.remove('step-1')
await fileStore.clear()

const idbStore = createIndexedDBCheckpointStore({ name: 'checkpoints' })
const file = await buildCheckpointFile(bytes, 'step-1')
const rawBytes = await readStreamBytes(file.stream())
await readCheckpointStream(new Blob([rawBytes]), { base: checkpoint.base })
await idbStore.save({ id: 'step-1', bytes: rawBytes })
await idbStore.load('step-1')
await idbStore.has('step-1')
await idbStore.list()
await idbStore.remove('step-1')
await idbStore.clear()
```

### Convert PEFT adapters and stream merged weights

Bidirectional PEFT safetensors and GGUF v3 LoRA conversion preserves rectangular single-precision
weights bit-for-bit across `llama` and `qwen35` (applying rotary interleaving and deinterleaving on
`llama` `attn_q`/`attn_k`, applying the invertible value-head permutation when
`architecture.delta.values !== architecture.delta.keys`, refusing omitted `architecture` on those
layout-sensitive targets with `ARGUMENT`, and admitting the `base_model.model.model.layers.` alias
on `qwen35` import), while refusing `use_rslora: true`, `use_dora: true`, `bias !== 'none'`, and
`peft_type !== 'LORA'`. PEFT conversion and `mergeSafetensors` refuse the `granitemoe` family and
any 3D expert pair or section entry with `UNSUPPORTED`; GGUF carries those. Streaming `mergeSafetensors` and `mergeGGUF` read only the base header
upfront, stream untargeted tensors unchanged in bounded slices, and widen and merge targeted tensors
strip-by-strip so Node and browser hosts merge quantized models well under a 4 GiB memory ceiling.

`buildAdapterGGUF` stores `'F32'` tensors by default, which keep every weight exactly and load in
`llama-server --lora`. Pass `'F16'` or `'BF16'` to halve the tensor bytes with rounded weights;
`@orkestrel/infer`'s `readAdapter` and `createAdapter` are the readers those formats are verified
with. A finite weight that the chosen format rounds to an infinity is refused with `ARGUMENT`. The
following example converts an adapter and merges it:

```ts
import { open } from 'node:fs/promises'
import { MemorySource } from '@orkestrel/infer'
import {
	addLoRAStrip,
	buildAdapterGGUF,
	buildAdapterPEFT,
	buildSafetensors,
	checkAdapterArchitecture,
	checkPEFTConfig,
	checkPEFTFamily,
	deinterleaveRotary,
	encodeGGUFValues,
	encodeQ4KValues,
	encodeQ80Values,
	encodeSafetensorsValues,
	ggufToPEFT,
	isByteSink,
	isMergeGGUFFormat,
	isPEFTBundle,
	isPEFTConfig,
	mergeGGUF,
	mergeSafetensors,
	peftToGGUF,
	permuteDeltaPair,
	permuteHeadBlocks,
	permuteRotaryPair,
	readAdapterPEFT,
	readSafetensorsHeader,
	writeByteSink,
} from '@orkestrel/train'
import {
	buildByteStream,
	buildMergedSafetensorsFile,
	streamMergedGGUF,
	streamMergedSafetensors,
} from '@orkestrel/train/browser'
import {
	buildFileByteSink,
	writeMergedFile,
	writeMergedGGUFFile,
	writeMergedSafetensorsFile,
} from '@orkestrel/train/server'

const ggufBytes = buildAdapterGGUF(adapter)
const compactBytes = buildAdapterGGUF(adapter, 'BF16')
checkAdapterArchitecture(adapter.family, ['attn_q'], architecture)
checkPEFTFamily(adapter.family, adapter.pairs)
const peftBundle = buildAdapterPEFT(adapter, { architecture })
isPEFTConfig(peftBundle.config) && isPEFTBundle(peftBundle)
checkPEFTConfig(peftBundle.config)
const fromGGUF = await ggufToPEFT(ggufBytes, { architecture })
const parsed = await readAdapterPEFT(fromGGUF, { architecture })
const roundTripped = await peftToGGUF(fromGGUF, { architecture })

const encoded = encodeSafetensorsValues(Float32Array.of(1, 2), 'BF16')
const q80Block = encodeQ80Values(new Float32Array(32).fill(1))
const q4kBlock = encodeQ4KValues(new Float32Array(256).fill(1))
const mergedBlock = encodeGGUFValues(new Float32Array(32).fill(1), 'Q8_0')
const stBytes = buildSafetensors([{ name: 'w', format: 'BF16', shape: [1, 2], bytes: encoded }])
const stHeader = await readSafetensorsHeader(new MemorySource(stBytes))
const permuted = permuteHeadBlocks(Float32Array.of(0, 1, 2, 3), 1, 4, 2, 1, true)
const deinterleaved = deinterleaveRotary(Uint8Array.of(0, 2, 1, 3), 1, 1)
const rotaryPair = permuteRotaryPair(parsed.pairs[0], architecture, false)
const mappedPair = permuteDeltaPair(rotaryPair, architecture, false)
const stripped = addLoRAStrip(Float32Array.of(1, 2), mappedPair, 0, 1, 1)

isMergeGGUFFormat('F32')
const sink = buildFileByteSink(await open('merged.bin', 'wx'))
isByteSink(sink)
await sink.write(Uint8Array.of(1))
await sink.close()
await sink.abort?.()
await writeByteSink(mergeGGUF({ source: ggufSource, adapter, format: 'F32' }), sink)
await writeMergedFile('merged.gguf', mergeGGUF({ source: ggufSource, adapter }))
await writeMergedGGUFFile('merged.gguf', { source: ggufSource, adapter, format: 'F32' })
await writeMergedSafetensorsFile('model.safetensors', {
	source: safetensorsSource,
	adapter,
	architecture,
})

const ggufStream = buildByteStream(mergeGGUF({ source: ggufSource, adapter }))
const streamedGGUF = streamMergedGGUF({ source: ggufSource, adapter, format: 'BF16' })
const streamedSafetensors = streamMergedSafetensors({
	source: safetensorsSource,
	adapter,
	architecture,
})
const mergedFile = await buildMergedSafetensorsFile({
	source: safetensorsSource,
	adapter,
	architecture,
})
```

### Fine-tune adapters and sections, trace blocks, and enqueue jobs

`Finetuner` (and `createFinetuner`) drives an `@orkestrel/infer` `BackwardInterface` across both
`mode: 'adapter'` (LoRA) and `mode: 'section'` (static surgical unfreezing and LISA rotating blocks
with `norms: true` anchor gains). Before step 1, `admitFinetuneRows` enforces `checkRowProvenance`
(refusing hosted-model markers with `ARGUMENT`), renders any `messages` row through `ChatTemplate`
or `@orkestrel/template` (`renderFinetunePrompt`), and masks prompt tokens out of the supervised
cross-entropy loss. Deterministic `stepRandom(rng)` batch ordering, cosine or constant schedules with
linear warmup (`computeFinetunerRate`), group-preserving folds (`assignFolds` / `checkFolds`), GGUF
v3 checkpointing every `checkpoint.every` steps, and bit-exact `resume` (`BINDING` on mismatched
`base` or `dataset`) work identically on Node (`ThreadBackward` + `FileCheckpointStore`) and offline
browsers (`KernelBackward` + `IndexedDBCheckpointStore`).

When a listener subscribes to `metric`, `Finetuner` emits boundary timings in milliseconds from
`TRAIN_METRICS`: `'accumulate'` once per batch example, then `'update'` for the optimizer step or
`'rotation'` when that step is a section rotation step (`section.interval` divides the step), then
`'step'` for the whole step. `'rotation'` times the full optimizer step including LISA block
rotation. `Finetuner` emits `'accumulate'`, `'update'` or `'rotation'`, and `'step'` before the
step's `step` event and before the internal step counter advances. When a step saves a checkpoint,
`Finetuner` emits `'checkpoint'` after the `step` event, and emits `'export'` once, timing the
export and artifact build, right before its `done` event.

`buildSectionGGUF` and `readSectionGGUF` serialize and reload full-rank section patches
(`general.type = "patch"`, `orkestrel.patch.version = 1`, `F32`/`BF16`/`Q8_0`) ready for
`Backbone.section`, while `mergeGGUF` and `mergeSafetensors` merge either `adapter`, `section`, or
both in bounded memory (with `permuteSectionEntry` handling `llama` rotary and `qwen35` 4B
value-head layouts). `traceSections` ranks decoder blocks and targets by their uncancelled
empirical-Fisher trace (`fisher`, the mean over examples of each example's squared gradient) over
frozen base weights to guide static surgical selection; it also reports the mean-gradient `norm`,
where opposite-polarity examples cancel, and `coherence = min(1, norm² / fisher)`, which reads near
`0` for a block whose examples pull in opposite directions. `createTrainQueue` composes
`@orkestrel/worker`'s `createWorker` over pooled `{ backbone, backward }` resources at the outer
job-queue boundary with `pause`/`resume`, per-job `AbortSignal` pool release, and an idempotent
`destroy()` barrier:

```ts
import { MemorySource } from '@orkestrel/infer'
import {
	admitFinetuneRows,
	buildSectionGGUF,
	computeFinetuneDatasetDigest,
	computeFinetunerRate,
	computeSectionExtents,
	createFinetuner,
	createTrainQueue,
	Finetuner,
	isFinetuneRow,
	isFinetunerSchedule,
	mergeGGUF,
	mergeSafetensors,
	permuteSectionEntry,
	readSectionGGUF,
	renderFinetunePrompt,
	resolveFinetunerSettings,
	traceSections,
} from '@orkestrel/train'

isFinetunerSchedule('cosine') && isFinetuneRow(finetuneRows[0])
computeFinetunerRate(1, 10, 0.001, 2, 'cosine')
renderFinetunePrompt(messages, 0, chatTemplate, undefined)
const spans = admitFinetuneRows(finetuneRows, backbone.tokenizer, 512, chatTemplate)
const datasetDigest = await computeFinetuneDatasetDigest(finetuneRows)
const trace = await traceSections({
	backward,
	architecture: backbone.architecture,
	examples: spans,
})

const finetunerOptions = {
	mode: 'section' as const,
	backward,
	tokenizer: backbone.tokenizer,
	architecture: backbone.architecture,
	base: backbone.digest,
	rows: finetuneRows,
	section: { blocks: 1, interval: 5, targets: ['ffn_down'], norms: true },
	optimizer: { rate: 0.01, warmup: 2, schedule: 'cosine' as const },
	loop: { epochs: 2, batch: 2, seed: 7 },
}
resolveFinetunerSettings(finetunerOptions)
const direct = new Finetuner(finetunerOptions)
const finetuner = createFinetuner(finetunerOptions)
finetuner.emitter.on('step', () => undefined)
const finetuned = await finetuner.execute()
await direct.execute()

const sectionBytes = buildSectionGGUF(finetuned.section, 'BF16')
const reloadedSection = await readSectionGGUF(new MemorySource(sectionBytes), {
	architecture: backbone.architecture,
	base: backbone.digest,
})
permuteSectionEntry(reloadedSection.entries[0], backbone.architecture, false)
computeSectionExtents(reloadedSection.entries[0])
mergeGGUF({ source: ggufSource, section: reloadedSection, format: 'Q8_0' })
mergeSafetensors({
	source: safetensorsSource,
	section: reloadedSection,
	architecture: backbone.architecture,
})

const queue = createTrainQueue({
	concurrency: 1,
	pool: { create: async () => ({ backbone, backward }) },
})
await queue.enqueue({
	job: 'sections',
	options: { architecture: backbone.architecture, examples: spans },
})
await queue.destroy()
```

### Clean rows, scan overlap, bootstrap deltas, and execute checked correction

The `admitProvenanceRows` function pairs fine-tuning rows with inline or sidecar NDJSON provenance
and checks every record through `checkRowProvenance`. The `extractNormalizedWords` and
`computeMinHashSignature` functions feed `deduplicateFinetuneRows`, which removes exact canonical
duplicates and seeded MinHash/LSH near-duplicates while keeping groups atomic by default. The
`scanSealedOverlap` function indexes contiguous normalized word windows (default `OVERLAP_WINDOW`,
`13`) over sealed texts and returns structured match witnesses without throwing on overlap. The
`computePairedBootstrap` function computes cluster-aware paired mean deltas, percentile confidence
intervals, two-sided cluster sign-flip probabilities, and a seeded label-shuffle null control. The
`executeCheckedCorrection` function drives multi-round checked self-correction, sampling and
checking candidates through caller callbacks, refitting from the pinned base digest every round,
enforcing `countFlips` plus `advanceFlipWager` (`alpha = 0.05` default) on the keep-set, and gating
round acceptance on unseen score.

The following fence exercises each guard and helper across one end-to-end cleaning, overlap,
paired bootstrap, and checked self-correction pass:

```ts
import type { MinHashIndexInterface, OverlapIndexInterface } from '@orkestrel/train'
import {
	admitProvenanceRows,
	BOOTSTRAP_CONFIDENCE,
	BOOTSTRAP_PERMUTATIONS,
	BOOTSTRAP_RESAMPLES,
	BOOTSTRAP_SEED,
	computeMinHashSignature,
	computePairedBootstrap,
	CORRECTION_SEED,
	createMinHashIndex,
	createOverlapIndex,
	deduplicateFinetuneRows,
	executeCheckedCorrection,
	extractNormalizedWords,
	isBootstrapOptions,
	isCorrectionCandidate,
	isCorrectionPrompt,
	isMinHashOptions,
	isProvenanceEntry,
	isRowProvenance,
	MINHASH_BANDS,
	MINHASH_PERMUTATIONS,
	MINHASH_SEED,
	MINHASH_SHINGLE,
	MINHASH_THRESHOLD,
	MinHashIndex,
	OVERLAP_WINDOW,
	OverlapIndex,
	scanSealedOverlap,
} from '@orkestrel/train'

const localProvenance = {
	source: 'finqa-local',
	licence: 'CC-BY-4.0',
	generator: 'orkestrel-reason-local',
	date: '2026-12-03',
	digest: 'a'.repeat(64),
}
isRowProvenance(localProvenance) // true
isProvenanceEntry({ index: 0, provenance: localProvenance }) // true
isMinHashOptions({
	shingle: MINHASH_SHINGLE,
	permutations: MINHASH_PERMUTATIONS,
	seed: MINHASH_SEED,
}) // true
isBootstrapOptions({
	resamples: BOOTSTRAP_RESAMPLES,
	confidence: BOOTSTRAP_CONFIDENCE,
	permutations: BOOTSTRAP_PERMUTATIONS,
	seed: BOOTSTRAP_SEED,
}) // true
isCorrectionPrompt({ prompt: 'user: Add 2 and 3.\nassistant: ', group: 'case-1' }) // true
isCorrectionCandidate({ index: 0, completion: '5' }) // true

extractNormalizedWords('Margin grew 12.5%!') // ['margin', 'grew', '12', '5']
const signature = computeMinHashSignature('Margin grew 12.5% in FY2024.')
signature.length // 64

const admitted = admitProvenanceRows(
	[
		{ prompt: 'user: Compute margin.\nassistant: ', completion: '12.5%', group: 'filing-1' },
		{ prompt: 'USER: COMPUTE MARGIN!\nASSISTANT: ', completion: '12.5%', group: 'filing-1' },
	],
	`${JSON.stringify({ index: 0, provenance: localProvenance })}\n${JSON.stringify({ index: 1, provenance: localProvenance })}\n`,
)
admitted.paired // 2
const deduplicated = deduplicateFinetuneRows(admitted.rows, {
	bands: MINHASH_BANDS,
	threshold: MINHASH_THRESHOLD,
})
deduplicated.exact // 1
deduplicated.rows.length // 1

const overlap = scanSealedOverlap(
	['fourteen distinct clean words appear inside this training example row with zero overlap here'],
	[
		'fourteen separate sealed words live inside a held confirmation document set for evaluation here',
	],
	OVERLAP_WINDOW,
)
overlap.clean // true

const bootstrap = computePairedBootstrap([0, 0, 1, 0], [1, 1, 1, 1], {
	groups: ['g1', 'g2', 'g3', 'g4'],
	resamples: 200,
	permutations: 200,
	seed: 0,
})
bootstrap.delta // 0.75

const pinnedBase = 'f'.repeat(64)
const corrected = await executeCheckedCorrection({
	base: pinnedBase,
	initial: 'base',
	anchors: deduplicated.rows,
	prompts: [{ prompt: 'user: Add 2 and 3.\nassistant: ', group: 'case-1' }],
	provenance: localProvenance,
	rounds: 1,
	seed: CORRECTION_SEED,
	sample: () => [{ index: 0, completion: '5' }],
	check: (candidate) => candidate.completion === '5',
	fit: (_rows, base) => ({ model: 'round-1', base }),
	keep: { expected: ['ok', 'ok'], baseline: ['ok', 'ok'], predict: () => ['ok', 'ok'] },
	unseen: { baseline: 0.5, score: () => 0.8 },
})
corrected.promotions // 1

const overlapIndex: OverlapIndexInterface = createOverlapIndex({ window: 3 })
overlapIndex.add('alpha beta gamma delta')
overlapIndex.scan('alpha beta gamma')
overlapIndex.clear()

const directOverlap = new OverlapIndex({ window: 3 })
directOverlap.add('alpha beta gamma')
directOverlap.scan('alpha beta gamma')

const minHashIndex: MinHashIndexInterface = createMinHashIndex({
	bands: MINHASH_BANDS,
	threshold: MINHASH_THRESHOLD,
	signature: { shingle: 3, permutations: MINHASH_PERMUTATIONS, seed: MINHASH_SEED },
})
minHashIndex.add('the quick brown fox jumps over the lazy dog')
minHashIndex.query('the quick brown fox jumps over the lazy dog')
minHashIndex.clear()

const directMinHash = new MinHashIndex({
	bands: MINHASH_BANDS,
	threshold: MINHASH_THRESHOLD,
	signature: { shingle: 3, permutations: MINHASH_PERMUTATIONS, seed: MINHASH_SEED },
})
directMinHash.add('the quick brown fox jumps over the lazy dog')
directMinHash.query('the quick brown fox jumps over the lazy dog')
```

### Verify grounding, think traces, and corpus admission

Validate grounding consistency, format bounded think completions, audit number-blind lexical
shortcuts, and admit leak-free local corpora:

```ts
import {
	admitCorpus,
	computeShortcutAudit,
	CORPUS_WINDOWS,
	extractShortcutFeatures,
	GROUNDED_RECORD_FLAG,
	GROUNDED_TOLERANCE,
	isCorpusSplit,
	isGroundedRecordInput,
	isGroundedRecordReason,
	isShortcutOptions,
	isShortcutRow,
	isThinkCompletionInput,
	matchesNumberMultiset,
	renderThinkCompletion,
	resolveShortcutOptions,
	scanGroundedRecord,
	SHORTCUT_CEILING,
} from '@orkestrel/train'

const shortcutRow = { text: 'Morning log holds 11.2 m.', positive: false, group: 'clean' }
const shortcutConfig = { ceiling: SHORTCUT_CEILING }
const thinkInput = { trace: ['conflict: none'], answer: '{"abstain":false,"draft":11.2}' }
const groundInput = {
	candidate: { [GROUNDED_RECORD_FLAG]: false, draft: 11.2 },
	source: [11.2],
	fields: ['draft'],
}
const holdoutSplit = { name: 'seen', texts: ['Berth memo states 9.4 m.'], examples: [shortcutRow] }

isShortcutRow(shortcutRow) // true
isShortcutOptions(shortcutConfig) // true
isThinkCompletionInput(thinkInput) // true
isGroundedRecordReason('ungrounded') // true
isGroundedRecordInput(groundInput) // true
isCorpusSplit(holdoutSplit) // true

extractShortcutFeatures('Draft 11.2 m.').includes('draft') // true
resolveShortcutOptions(shortcutConfig).ceiling // 0.65
const completion = renderThinkCompletion(thinkInput)
completion.includes('\n</think>\n') // true
matchesNumberMultiset([138, 11.2], [11.2, 138], GROUNDED_TOLERANCE) // true
scanGroundedRecord(groundInput).valid // true

const shortcutGate = computeShortcutAudit(
	[
		{ text: 'alpha signal', positive: true, group: 'clean' },
		{ text: 'beta signal', positive: false, group: 'clean' },
	],
	{
		eval: [
			{ text: 'alpha signal', positive: false, group: 'clean' },
			{ text: 'beta signal', positive: true, group: 'clean' },
		],
	},
	shortcutConfig,
)
shortcutGate.passed // true

const corpus = admitCorpus({
	rows: [
		{
			prompt: 'user: extract\nassistant: ',
			completion: '{"abstain":false}',
			provenance: localProvenance,
		},
	],
	texts: ['Harbor log reads eleven point two meters safely.'],
	splits: [
		{ name: 'seen', texts: ['Quay memo records nine point four meters.'], examples: [shortcutRow] },
	],
	examples: [
		{ text: 'alpha signal', positive: true, group: 'clean' },
		{ text: 'beta signal', positive: false, group: 'clean' },
	],
	windows: CORPUS_WINDOWS,
	shortcut: shortcutConfig,
})
corpus.clean // true
```

### Seeded bases and byte-level BPE tokenizers

Train a deterministic byte-level BPE `tokenizer.json` with single-token digits (`smollm`
pre-tokenizer) through `buildTokenizerJSON`, and build a seeded tied-embedding `F32` `llama` base
file with `buildInitialGGUF` using `INITIAL_DEVIATION` by default:

```ts
import { createTokenizer, tokenizerToMetadata } from '@orkestrel/infer'
import { buildInitialGGUF, buildTokenizerJSON, INITIAL_DEVIATION } from '@orkestrel/train'

const tokenizerJson = buildTokenizerJSON({
	texts: ['Schema: berth\nDraft 11.2 m.\n', 'Schema: berth\nDraft 10.4 m.\n'],
	vocabulary: 260,
	specials: ['<|bos|>', '<|eos|>'],
})
const metadata = tokenizerToMetadata(tokenizerJson)
const tokenizer = createTokenizer(metadata)
const bytes = buildInitialGGUF({
	architecture: {
		family: 'llama',
		dimension: 96,
		layers: 6,
		queries: 6,
		groups: 3,
		width: 256,
		vocabulary: tokenizer.size,
	},
	context: 1024,
	metadata,
	seed: 1,
	deviation: INITIAL_DEVIATION,
})
bytes.byteLength > 0 // true
```

### Train on Node

The following fence trains across Node worker threads, reads the rows from a file, and writes the
head file into a directory, where `BASE_PATH` names a base file, `ROWS_PATH` an NDJSON file of
rows, and `HEAD_DIRECTORY` an existing directory. The `refund` question is the one the section on
training a head declares:

```ts
import { basename } from 'node:path'
import { createBackbone, createHead, createThreadExecutor } from '@orkestrel/infer'
import { createFileSource, createNodeThreadHost } from '@orkestrel/infer/server'
import { Trainer } from '@orkestrel/train'
import { readRowFile, writeHeadFile } from '@orkestrel/train/server'

const backbone = await createBackbone(await createFileSource(BASE_PATH), {
	executor: createThreadExecutor(createNodeThreadHost()),
	strict: true,
})
try {
	const trainer = new Trainer({ backbone, depth: 2, question: refund, target: 'refund', folds: 3 })
	const result = await trainer.execute(await readRowFile(ROWS_PATH))
	const path = await writeHeadFile(HEAD_DIRECTORY, result.bytes)
	const head = await createHead(await createFileSource(path), { backbone })
	basename(path) === `${head.digest}.gguf` // true
} finally {
	await backbone.destroy()
}
```

The file's name is the digest `HeadInterface.digest` reports, followed by `HEAD_FILE_EXTENSION`.

### Train in a page

The following fence continues the fence of the section on training a head, inside its `try`
block, on a page, where `ROWS_FILE` stands for a `File` an input holds. A fetch body reads the same
way, through the `readRowStream` function over the response's body stream:

```ts
import { digestBytes } from '@orkestrel/infer'
import { buildHeadFile, readRowStream } from '@orkestrel/train/browser'

const uploaded = await readRowStream(ROWS_FILE)
const fitted = await trainer.execute(uploaded)
const file = await buildHeadFile(fitted.bytes)
file.name === `${await digestBytes(fitted.bytes)}.gguf` // true
```

The file's type is `HEAD_FILE_TYPE`, opaque bytes, because GGUF has no registered media type. A
page stores the file, or offers it for download through `URL.createObjectURL`.

## Fit across threads

Each fold fit of a repeat and each inner fit of a penalty is an independent job: it reads only its
rows, their labels, and its penalty. Pass the `threads` option a function that creates a thread
host of `@orkestrel/infer`, and the trainer runs every job of the penalty choice as one batch, and
every fold fit of every repeat as another, across the host's workers. The trainer calls the
function once per `execute`, before the first forward, and owns the host it returns: it destroys
the host before `execute` settles, on every path. It never holds a host it did not create, so it
destroys none. The following fence continues inside the `try` block of the section on training a
head, and fits the same head across 4 Node workers:

```ts
import { createNodeThreadHost } from '@orkestrel/infer/server'

const threaded = new Trainer({
	backbone,
	depth: 2,
	question: refund,
	target: 'refund',
	folds: 3,
	threads: () => createNodeThreadHost({ size: 4 }),
})
const parallel = await threaded.execute(rows)
parallel.bytes.join() === result.bytes.join() // true
```

The head file is byte-identical at any worker count, and so is every reading. A `ThreadFitter`
copies the features and labels into shared memory once. Each worker claims job indexes through
`Atomics.add`, fits each claimed job whole through the arithmetic of the `SerialFitter`, and writes
the job's model into that job's own result slot, so the heads are read by job index and no
completion order moves them. The calling thread waits in the host's `wait` for slices of
`FIT_SLICE` milliseconds and reads the signal between them; an abort stops every worker at its next
Adam step and rejects with the `ABORT` code. The workers run `FIT_PROGRAM`, a hand-written copy of
the fit arithmetic, because a function's own text is the text the running build holds, and both
Vite's module runner and a consumer's minifier rewrite the names in it. The tests hold every head
the program fits byte-equal to the `SerialFitter`'s at 1, 2, 3, and 7 workers.

On a page, pass the `createWebThreadHost` factory of `@orkestrel/infer/browser`, whose workers
share memory only on a cross-origin isolated page. On a host without `SharedArrayBuffer`, `execute`
rejects with the `HOST` code before the first forward; a host whose own `start` refuses, such as a
page that holds `SharedArrayBuffer` but is not isolated, rejects with that code after the forwards.

Both fitters run alone, over any rows and jobs a caller holds. The following fence fits two jobs
over six labelled rows, in turn and then across 2 Node workers, where `FEATURES` stands for six
feature rows of one width:

```ts
import { createNodeThreadHost } from '@orkestrel/infer/server'
import { SerialFitter, ThreadFitter } from '@orkestrel/train'

const context = { features: FEATURES, labels: [0, 1, 0, 1, 0, 1], classes: 2 }
const jobs = [
	{ rows: [0, 1, 2, 3], penalty: 0.1 },
	{ rows: [2, 3, 4, 5], penalty: 0.1 },
]
const serial = new SerialFitter()
await serial.start(context)
const expected = await serial.fit(jobs)
await serial.destroy()

const fitter = new ThreadFitter(createNodeThreadHost({ size: 2 }))
try {
	await fitter.start(context)
	const heads = await fitter.fit(jobs)
	heads[1]?.matrix.join() === expected[1]?.matrix.join() // true
} finally {
	await fitter.destroy()
}
```

A job lists its rows strictly ascending and holds a row of every label, as the `checkFitJobs`
function states. A thread fitter holds `FIT_BATCH` jobs at once, or as many as its host has workers
if more, and runs a longer list in batches.

## The method

The `execute` method runs these steps in order:

- **Admit and label.** The `admitRows` function copies the rows, the `inferRowLabels` function maps
  each to a head label, and the `checkLabels` function checks that every label has at least as
  many rows as folds.
- **Fold.** The `inferStrata` function gives each row a stratum from its own label, in the order
  the labels first appear. The `assignFolds` function shuffles each stratum's rows by a
  `seededRandom` stream of `@orkestrel/contract` and deals them across the folds, so each
  category's rows split across the folds with counts that differ by at most one. Repeat `r` seeds
  its assignment with `seed + r`, and the `checkFolds` function refuses an assignment that leaves
  a head label out of a fold.
- **Embed.** The `encodeStates` function encodes each state with the backbone's tokenizer. The
  backbone embeds each row at `depth`: the mean, over the state's tokens, of the final-normalized
  hidden state after that many decoder blocks, which the head file records as its `mean` pooling.
- **Weight.** Each fit weights a row by `rows / (classes * count)` over the rows it fits on, where
  `count` is the row count of the row's label, through the `computeClassWeights` function, so every
  label carries the same total weight.
- **Fit.** Each fit standardizes the features by the mean and the population deviation of each
  column over its own rows, through the `computeStandard` function. It then runs `FIT_STEPS`
  full-batch steps of the Adam (adaptive moment estimation) optimizer at `FIT_RATE` from zero, on
  the weighted cross-entropy plus an L2 penalty on every weight but the biases. A two-label head
  fits one logistic output, the first label's log-odds, and the file carries it as that label's
  row, with the other label's row and bias at zero, so the head's softmax gives the logistic
  probability. Any other label count fits one softmax output per label.
- **Choose the L2 strength.** With more than one penalty, the trainer cross-validates each one over
  the first repeat's folds other than the held fold, inside the rows the head fits on, and keeps
  the highest mean label-against-rest AUC. A tie goes to the stronger penalty. With one penalty,
  the trainer skips the choice and `selection` is empty.
- **Cross-validate.** Each repeat fits one head per fold on the other folds' rows, and scores the
  fold's rows through the `computeHeadLogits` function, which computes the logits from the
  single-precision head weights in double precision, as `@orkestrel/infer`'s head does. Each label's AUC reads
  the uncalibrated out-of-fold probabilities, and the AUCs and the accuracy average the repeats.
- **Hold and calibrate.** Fold 0 of the first repeat is the held fold, and `result.held` lists its
  rows. The head fitted with that fold left out is the head the file carries, so its fit never
  read a held row. The `fitCalibration` function then fits a temperature and per-label biases on
  the held rows' logits alone, by `CALIBRATION_STEPS` Adam steps at `CALIBRATION_RATE` from a
  temperature of 1, under a unit Gaussian prior of weight `CALIBRATION_PRIOR` on the log
  temperature and on each bias. The first label's bias stays 0, because the softmax ignores a shift
  every label shares.
- **Read.** Each label's operating table reads the first repeat's out-of-fold logits under the
  head's calibration.
- **Write.** The `buildHeadGGUF` function of `@orkestrel/infer` writes the head file. Its record
  binds the head to its base by `backbone.digest`, to its question by the `computeSignature` digest
  of the question, and to its rows by the `computeDatasetDigest` digest, which covers the row order
  because the order fixes the folds. The record also carries the depth, the labels, the
  calibration, the seed, and the metrics.

### No Python anywhere

The package holds no Python and needs none at any step. The fit, the calibration, and the readings
run as TypeScript arithmetic in double precision, the features come from the TypeScript and
WebAssembly forward of `@orkestrel/infer`, and the rows are NDJSON. A head file is a GGUF file, and
the `@orkestrel/infer` guide documents the head format field by field (see
[the head-file section of the `@orkestrel/infer` guide](https://github.com/orkestrel/infer/blob/main/guides/infer.md#head-files)),
so a trainer in any language writes a head that loads beside the heads this package writes.

## Costs and claim 5

Claim 5 of the `@orkestrel/infer` campaign states that this trainer reproduces the cross-validated
correction AUC of P1, the campaign's first probe, within 0.01 on the same rows. It holds exactly.
Every figure here is a reading of the on-demand `tmp/probes/claim5` probe, run on 2026-11-19
against the trainer of train `cb96126` and learn `c6ed6f2` on a 16-processor host under Node
22.23.5, as the campaign plan records it. The probe reads 2,770 labelled conversation rows in 7 categories, 17 of them
corrections, from the E1 evaluation set in an `@orkestrel/agent` checkout. Each row's feature
holds 576 values, from depth 18 of SmolLM2-135M. The probe runs 5 folds and 5 repeats under seeds
1101 to 1105, with L2 fixed at 0.1, and reads these figures:

- **The binary head:** a `correction` AUC of 0.9301767, equal to P1's reference, a difference of 0.
- **The 7-way head**, with inverse-frequency class weights: a `correction` AUC of 0.9202581, equal
  to P1's reference.
- **The control:** the binary head on labels permuted by a seeded shuffle reads 0.574, inside P1's
  band of 0.35 to 0.65.
- **Forwards:** 71.7 s to embed the 2,770 rows on 15 Node workers.
- **The binary fit:** 18.4 s on one thread for its 25 fold fits, its calibration, and its readings,
  measured as the run's time less its forwards.
- **The 7-way fit:** 108.7 s on one thread, over the features the binary run embedded.

Without the `threads` option, the fit runs on the calling thread, outside the backbone's workers.
These fit readings are that serial fit's.

**Across threads.** The same probe at train `5a1b5a0`, with learn `4d2d4c0`, was run with the `threads` option at 1, 4, 8, and 15 Node workers. Every worker count read the same AUCs and the same head-file digest as the serial fit.

- **The binary fit:** 19.0 s serial; 7.1 s on 4 workers, 7.1 s on 8, and 6.1 s on 15.
- **The 7-way fit:** 108.9 s serial; 36.8 s on 4 workers, 28.1 s on 8, and 24.9 s on 15.

### Step 4 measured readings

Step 4 verifies WebGPU browser fine-tuning parity, linear-time head tracing, held-fold adapter
calibration, sealed `studies/records/` domain fits, and four-runtime artifact interoperability. Every
figure here comes from the 2026-12-01 and 2026-12-02 Wave 4E runs against `@orkestrel/infer`
(`f210b148`) on an Intel Core i7-10700 host with an NVIDIA GeForce GTX 1660 SUPER GPU, Node 24,
Playwright Chromium, bundled `llama-server.exe`, and isolated `ollama.exe` `0.40.19`.

The Chromium WebGPU integration suite in [`tests/src/browser/integration.test.ts`](../tests/src/browser/integration.test.ts)
confirms browser backward parity, IndexedDB resume, full `trainer.md` matrix execution, and offline
streaming merge (Claims `S4-C5` and `S4-C6`):

- **WebGPU `GraphicsBackward` parity:** 20 AdamW steps from identical seeds on tiny Llama and tiny
  Qwen3.5 architectures decrease loss monotonically (`final < 0.6 * initial`) and match
  `KernelBackward` within `<= 1e-4` step-by-step loss and `>= 0.9999` parameter cosine.
- **Browser `trainer.md` matrix coverage:** All `96` live `host: 'webgpu'` cells (`trainer-1`
  through `trainer-13` plus planted drift control) execute over Chromium `GraphicsBackward` alongside
  the CPU matrix run in [`tests/src/core/integration.test.ts`](../tests/src/core/integration.test.ts).
- **Bit-exact IndexedDB resume:** 5 steps, save to `IndexedDBCheckpointStore`, restore, and 5 more
  steps match an uninterrupted 10-step WebGPU run byte-for-byte in both `adapter` and `section`
  modes.
- **Offline browser streaming merge:** `streamMergedGGUF` and `streamMergedSafetensors` merge
  WebGPU-trained adapter and section artifacts offline in Chromium within `<= 1e-4` logit difference
  and preserve unchanged tensors at zero scale.

The sealed `studies/records/` pipeline in [`tests/studies/finetune.test.ts`](../tests/studies/finetune.test.ts)
verifies `studies/records/seal.json` SHA-256 `a6d4e09c424675c5b66f1f4402f090f050fd9ecdb62aee0c74a773958f6518e3`
intact, trains strictly on `berth`, `loan`, and `lease` rows passing `checkRowProvenance`, and holds
out `shipment.jsonl` (all `40 / 40` verdicts and all `40 / 40` rewords) and `permit.jsonl`
(`N = 160` keep domain). The Step 3 sealed confirmation split (`seal.json`) was executed across Wave
4D iterations prior to the final Wave 4E recipe lock; `seal.json`, `headroom.json`, and every sealed
`*.jsonl` file remained untouched byte-for-byte throughout. Every trained run is compared directly
against the untrained base model evaluated on the identical `slice`, `shipment`, and `permit` splits
(`baseSlice`, `baseShip`, `basePermit`):

- **Linear-time tracing and section ranking (`S4-C8`):** `traceHead` over 113 tokens runs in
  `162.6 ms` versus `10,990.7 ms` for prefix-by-prefix recomputation (`67.60x` speedup, identity
  error `9.77e-15`). Five-fold `berth`+`loan` `Head` cross-validation reads `0.850` accuracy and
  `0.958` AUC; `refitTracedHead` on `lease` records `44` traces with flips
  `{ kept: 16, positive: 44, negative: 20, wrong: 0 }`; `traceSections` ranks top blocks
  `[11 (8.190), 2 (4.934), 0 (4.724), 29 (4.042)]`.
- **Held-fold calibration and quantization shifts (`S4-C9`):** Group-preserving 5-fold calibration
  (`0` group leaks; planted leak throws `ARGUMENT`) selects `scale = 1` over `O(1)` zero-copy
  `adapter.scaled(scale)` views, lifting held-fold score from `0.157` to `0.638` (`+11` positive,
  `0` negative flips, `bound = 0.0625`). Across quantizations, `BF16` vs `Q8_0` adapted verdict
  shift rate is `0` (`0.50` adapted accuracy on `BF16`, `Q8_0`, and `Q4_K_M`, `Q8_0` reword overlap
  `0.360 -> 0.758`), while `Q4_K_M` shows `0.75` adapted shift relative to `BF16`.
- **`SmolLM2-135M` (`q8_0`) sealed fits (`S4-C10`, `S4-C11`, `S4-C16`):** Untrained same-split
  baselines read `baseSlice`: `0.100` verdict accuracy (`0.250` parseable), `0.285` reword overlap,
  `13 / 16` `prompts.jsonl` exact matches; `baseShip`: `0.000` verdict accuracy, `0.269` reword
  overlap (`40 / 40`); `basePermit`: `20 / 160` correct. On this 135M backbone, zero-CoT
  single-token numerical-inequality verdicts hit a documented capacity floor of `0.500` accuracy
  with `1.000` parseable output (paired with the `0.850` CV `Head` in `S4-C8`). Rank-8 LoRA
  (`83.7 s`) lifts `slice` to `0.500` verdict / `0.768` reword and `shipment` (`40 / 40`) to `0.500`
  verdict / `0.670` reword, with `permit` flips `+72 / -0` (`bound = 0.01875`) and `16 / 16` prompt
  matches. Surgical LISA `section` (`84.7 s`, `BF16`, `norms: false`) lifts `slice` to `0.500`
  verdict / `0.590` reword and `shipment` (`40 / 40`) to `0.500` verdict / `0.603` reword, with
  `permit` flips `+60 / -0` (`bound = 0.01875`) and `13 / 16` prompt matches. Four-runtime checks
  confirm `llama-server.exe --lora` `20 / 20` top-1 agreement (`meanDiff = 0.0292`,
  `maxDiff = 0.0778`, `scale = 0` matches base); unadapted `Q8_0` base parity against
  `llama-server.exe` without `--lora` already carries a 30-layer CPU `Q8_0` quantization floor of
  `18 / 20` (`baseMeanDiff = 0.0374`, `baseMaxDiff = 0.1788`), so the adapter-induced delta stays
  inside `meanAdapterDeltaDiff = 0.0082` and `maxAdapterExcessDiff = 0` (a `BF16` 30-layer LoRA
  control reads `20 / 20`, `meanDiff = 0.0078`, `maxDiff = 0.0282`). Streaming `mergeGGUF` `Q8_0`
  holds size ratio `1.00` (`14.5 MiB` RSS delta, `0.9991` cosine) and `section` cosine `1.000` with
  exact isolated `ollama.exe` `0.40.19` next-token parity, `ggufToPEFT` / `peftToGGUF` `120`-pair
  `0`-byte diff, `mergeSafetensors` exact tensor payload size, `combineAdapters` `shipment`
  (`40 / 40`) `0.500` verdict / `0.688` reword, and `diffWeights` `248` unchanged frozen tensors
  (`exact: true`, `0` bytes changed).
- **`Qwen3.5-0.8B` (`q8_0`) sealed fits (`S4-C10`, `S4-C11`, `S4-C16`):** Untrained same-split
  baselines read `baseSlice`: `0.500` verdict accuracy, `0.700` reword overlap, `15 / 16`
  `prompts.jsonl` exact matches; `baseShip`: `0.525` verdict accuracy, `0.501` reword overlap
  (`40 / 40`); `basePermit`: `80 / 160` correct. Composing decoupled `verdict` (`459.3 s`) and
  `reword` (`122.5 s`) rank-8 LoRAs through `combineAdapters` yields one unified GGUF adapter
  scoring `0.950` (`slice`) and `0.975` (`shipment`, `39 / 40`) verdict accuracy, `0.824` (`slice`)
  and `0.816` (`shipment`, `40 / 40`) reword overlap, `permit` flips `+78 / -0` (`bound = 0.01875`),
  and `15 / 16` `prompts.jsonl` exact matches. Surgical mixed `section` (`576.3 s`,
  `layers: [0, 3, 7, 11, 15, 19, 23]`,
  `targets: ['attn_qkv', 'ssm_out', 'attn_q', 'attn_v', 'attn_output', 'ffn_down']`, `norms: false`,
  `format: 'Q8_0'`, 4:1 verdict:reword, `40` steps, `rate: 1.2e-5`) lifts `slice` to `0.850` verdict
  / `0.811` reword and `shipment` (`40 / 40`) to `0.975` verdict (`39 / 40`) / `0.752` reword, with
  `permit` flips `+66 / -0` (`bound = 0.01875`) and `14 / 16` prompt matches. Four-runtime checks
  confirm `llama-server.exe --lora` `20 / 20` top-1 agreement (`meanDiff = 0.0082`,
  `maxDiff = 0.0374`, `scale = 0` matches base; unadapted `Q8_0` base `20 / 20`,
  `baseMeanDiff = 0.0150`, `baseMaxDiff = 0.0556`, `meanAdapterDeltaDiff = 0.0068`,
  `maxAdapterExcessDiff = 0`), `mergeGGUF` `Q8_0` size ratio `1.00` (`774.2 MiB`, `71.3 MiB` RSS
  delta, `0.9998` cosine) and `section` `Q8_0` size ratio `1.00` (`0.9999` cosine) with exact
  isolated `ollama.exe` `0.40.19` next-token parity, `ggufToPEFT` / `peftToGGUF` `78`-pair `0`-byte
  diff, and `diffWeights` `293` unchanged frozen tensors (`exact: true`, `0` bytes changed).

## Surface

Every table uses `Name | Kind | Signature | Summary`, and each `Signature` cell is the compiler's
projection of the declaration.

### The trainer and its contracts

The trainer class and the types its options and result take, from
[`Trainer.ts`](../src/core/trainers/Trainer.ts) and [`types.ts`](../src/core/types.ts):

| Name                | Kind      | Signature                                                                               | Summary                                                                                                                                                              |
| ------------------- | --------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Trainer`           | class     | `new (options: TrainerOptions) => TrainerInterface`                                     | Fits and calibrates a frozen-feature decision head over an `@orkestrel/infer` backbone's features, and writes the head file `@orkestrel/infer`'s `createHead` loads. |
| `TrainerInterface`  | interface | `{ execute() }`                                                                         | Fits and calibrates a frozen-feature decision head over an `@orkestrel/infer` backbone's features.                                                                   |
| `TrainerOptions`    | interface | `{ backbone, depth, question, target?, folds?, repeats?, seed?, penalties?, threads? }` | Configures a trainer: the backbone it reads features through, the depth, the question the head answers, and the cross-validation it runs.                            |
| `TrainerSettings`   | interface | `{ depth, labels, target, folds, repeats, seed, penalties }`                            | Carries a trainer's options with every default applied and every value checked.                                                                                      |
| `TrainerRow`        | interface | `{ state, label, group? }`                                                              | Carries one labelled training row: the state text a backbone reads, its category label, and an optional group identifier kept together in one fold.                  |
| `TrainerCSVColumns` | interface | `{ state?, label?, group? }`                                                            | Maps CSV header column names to the fields of a `TrainerRow`.                                                                                                        |
| `TrainerCSVOptions` | interface | `{ columns?, delimiter? }`                                                              | Configures CSV training row parsing through `@orkestrel/csv`.                                                                                                        |
| `TrainerResult`     | interface | `{ bytes, record, weights, labels, selection, held }`                                   | Carries a trained head: its file, its record and weights, and the readings of its fit.                                                                               |
| `TrainerLabel`      | interface | `{ label, rows, auc, table }`                                                           | Carries one head label's readings: its row count, its cross-validated AUC, and its operating table.                                                                  |
| `TrainerCut`        | interface | `{ cutoff, caught, mistaken }`                                                          | Carries one point of an operating table: a cutoff on a label's calibrated probability and the rows it flags.                                                         |
| `TrainerSelection`  | interface | `{ penalty, auc }`                                                                      | Carries one L2 strength's reading in the trainer's choice.                                                                                                           |

### Fit types

The shapes one fit passes between its steps, from [`types.ts`](../src/core/types.ts):

| Name              | Kind      | Signature                                       | Summary                                                                                               |
| ----------------- | --------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `FeatureStandard` | interface | `{ mean, scale }`                               | Carries the per-column mean and scale a fit standardizes its features with.                           |
| `FeatureMatrix`   | interface | `{ rows, columns, values, transpose }`          | Carries standardized features in both layouts a fit reads.                                            |
| `FitTask`         | interface | `{ matrix, labels, weights, outputs, penalty }` | Carries one fit's problem: its standardized rows, their head labels and weights, and its L2 strength. |
| `AdamState`       | interface | `{ model, first, second }`                      | Carries Adam's parameters and moment estimates between steps.                                         |
| `FoldSplit`       | interface | `{ train, test }`                               | Carries the rows one fold fits on and the rows it scores.                                             |
| `FoldOutcome`     | interface | `{ weights, logits }`                           | Carries one fold's fitted head and its logits over the fold's scored rows.                            |

### Constants

The trainer's defaults, the optimizer's settings, and the row and file names, from
[`constants.ts`](../src/core/constants.ts):

| Name                  | Kind  | Signature                                  | Summary                                                                                          |
| --------------------- | ----- | ------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `TRAINER_FOLDS`       | const | `5`                                        | Holds the stratified fold count a trainer runs when its options name none.                       |
| `TRAINER_FOLD_FLOOR`  | const | `3`                                        | Holds the fewest stratified folds a trainer runs.                                                |
| `TRAINER_REPEATS`     | const | `1`                                        | Holds the fold assignment count a trainer runs when its options name none.                       |
| `TRAINER_SEED`        | const | `0`                                        | Holds the seed of the first fold assignment when a trainer's options name none.                  |
| `TRAINER_PENALTIES`   | const | `readonly number[]`                        | Holds the L2 grid a trainer chooses from when its options name none.                             |
| `FIT_STEPS`           | const | `300`                                      | Holds the number of full-batch Adam steps one head fit runs.                                     |
| `FIT_RATE`            | const | `0.01`                                     | Holds the Adam learning rate of a head fit.                                                      |
| `ADAM_FIRST`          | const | `Readonly<{ decay: 0.9; gain: 0.1; }>`     | Holds Adam's first moment decay and the gain of each incoming gradient.                          |
| `ADAM_SECOND`         | const | `Readonly<{ decay: 0.999; gain: 0.001; }>` | Holds Adam's second moment decay and the gain of each incoming squared gradient.                 |
| `ADAM_EPSILON`        | const | `1e-8`                                     | Holds the term Adam adds to each step's denominator.                                             |
| `CALIBRATION_STEPS`   | const | `2000`                                     | Holds the number of Adam steps a calibration fit runs.                                           |
| `CALIBRATION_RATE`    | const | `0.01`                                     | Holds the Adam learning rate of a calibration fit.                                               |
| `CALIBRATION_PRIOR`   | const | `1`                                        | Holds the weight of the unit Gaussian prior on the log temperature and on each calibration bias. |
| `ROW_KEYS`            | const | `readonly string[]`                        | Lists the members of a training row, in the order a refusal names them.                          |
| `HEAD_FILE_EXTENSION` | const | `".gguf"`                                  | Holds the extension of a head file's name.                                                       |

### Rows, settings, and digests

The functions that admit options and rows and digest a dataset, from
[`helpers.ts`](../src/core/helpers.ts) and [`validators.ts`](../src/core/validators.ts):

| Name                       | Kind     | Signature                                                                                                                                                                                                                | Summary                                                                                                                                                                                                |
| -------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `resolveTrainerSettings`   | function | `(options: TrainerOptions) => TrainerSettings`                                                                                                                                                                           | Resolves a trainer's options into its settings, applying each default and refusing each value it cannot run.                                                                                           |
| `isTrainerRow`             | function | `(value: unknown) => value is TrainerRow`                                                                                                                                                                                | Checks whether a value is a training row: a plain record of a string `state`, a string `label`, and an optional non-empty string `group`.                                                              |
| `admitRows`                | function | `(rows: readonly unknown[]) => readonly TrainerRow[]`                                                                                                                                                                    | Admits a list of training rows, copying each one.                                                                                                                                                      |
| `renderRowRefusal`         | function | `(value: unknown, subject: string) => string`                                                                                                                                                                            | Renders the refusal of a value that is not a training row, naming each fault.                                                                                                                          |
| `readTrainerRows`          | function | `(chunks: AsyncIterable<string> \| Iterable<string>, signal?: AbortSignal) => Promise<readonly TrainerRow[]>`                                                                                                            | Reads training rows from NDJSON text chunks, each line one row.                                                                                                                                        |
| `streamTrainerRows`        | function | `(chunks: AsyncIterable<string> \| Iterable<string>, signal?: AbortSignal) => AsyncGenerator<TrainerRow, void, void>`                                                                                                    | Streams validated training rows incrementally from UTF-8 NDJSON text chunks through `@orkestrel/ndjson`, validating every record against `isTrainerRow`.                                               |
| `resolveTrainerCSVOptions` | function | `(options?: TrainerCSVOptions) => { readonly stateColumn: string; readonly labelColumn: string; readonly explicitGroup: string \| undefined; readonly hasCustomColumns: boolean; readonly parseOptions: ParseOptions; }` | Validates CSV reader options and emits normalized column settings and `@orkestrel/csv` parse options.                                                                                                  |
| `readTrainerCSV`           | function | `(text: string, options?: TrainerCSVOptions) => readonly TrainerRow[]`                                                                                                                                                   | Reads training rows from CSV text through `@orkestrel/csv`, validating every row against `isTrainerRow`.                                                                                               |
| `streamTrainerCSV`         | function | `(chunks: AsyncIterable<string> \| Iterable<string>, options?: TrainerCSVOptions, signal?: AbortSignal) => AsyncGenerator<TrainerRow, void, void>`                                                                       | Streams validated training rows incrementally from UTF-8 CSV text chunks through `@orkestrel/csv`, enforcing the same header, column-mapping, delimiter, and `isTrainerRow` rules as `readTrainerCSV`. |
| `encodeStates`             | function | `(rows: readonly TrainerRow[], tokenizer: TokenizerInterface, limit: number) => ReadonlyArray<readonly number[]>`                                                                                                        | Encodes each row's state with a backbone's tokenizer, refusing a state the backbone cannot embed.                                                                                                      |
| `inferRowLabels`           | function | `(rows: readonly TrainerRow[], settings: TrainerSettings) => readonly number[]`                                                                                                                                          | Infers each row's head label index from its label and the trainer's settings.                                                                                                                          |
| `checkLabels`              | function | `(labels: readonly number[], settings: TrainerSettings) => void`                                                                                                                                                         | Refuses rows that do not cover a question's labels or that hold a label with fewer rows than folds.                                                                                                    |
| `computeDatasetDigest`     | function | `(rows: readonly TrainerRow[]) => Promise<Digest>`                                                                                                                                                                       | Computes the digest of a list of rows: the SHA-256 of one JSON line per row, `[state, label]` when `group` is absent and `[state, label, group]` when present, joined by line feeds.                   |

### Rows from judgments

The options, the result, and the functions that read training rows from recorded judgments, from
[`types.ts`](../src/core/types.ts) and [`helpers.ts`](../src/core/helpers.ts):

| Name                  | Kind      | Signature                                                                            | Summary                                                                                                                                                                        |
| --------------------- | --------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `JudgmentRowOptions`  | interface | `{ question, filter? }`                                                              | Configures which recorded judgments become training rows: the question they answer and the records to keep.                                                                    |
| `JudgmentRowResult`   | interface | `{ rows, refusals, ties }`                                                           | Carries the training rows read from recorded judgments, and the kept records no row carries.                                                                                   |
| `collectJudgmentRows` | function  | `(judgments: readonly Judgment[], options: JudgmentRowOptions) => JudgmentRowResult` | Collects training rows from recorded judgments of one question, so a head trains on what a conversation's judge recorded and on the corrections recorded beside it.            |
| `inferAnswerLabel`    | function  | `(answer: JudgeAnswer) => string \| undefined`                                       | Infers the training label a judge answer reads: the one candidate that holds the greatest probability, as the `measureAnswer` function of `@orkestrel/agent` names its winner. |

### Folds

The stratified folds and their splits, from [`helpers.ts`](../src/core/helpers.ts):

| Name           | Kind     | Signature                                                                                                                                    | Summary                                                                                                             |
| -------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `inferStrata`  | function | `(rows: readonly TrainerRow[]) => readonly number[]`                                                                                         | Infers each row's stratum: the position of its label among the labels in the order they first appear.               |
| `assignFolds`  | function | `(strata: readonly number[], folds: number, seed: number, groups?: ReadonlyArray<string \| undefined>) => readonly number[]`                 | Assigns each row a stratified fold under a seed, keeping rows sharing a group in one fold when groups are supplied. |
| `checkFolds`   | function | `(assignment: readonly number[], labels: readonly number[], settings: TrainerSettings, groups?: ReadonlyArray<string \| undefined>) => void` | Refuses a fold assignment that leaves a head label out of some fold or splits a row group across folds.             |
| `buildSplits`  | function | `(assignment: readonly number[], folds: number, skip: number \| undefined) => readonly FoldSplit[]`                                          | Builds the fold splits of an assignment: each fold's rows to score and the other rows to fit.                       |
| `collectRows`  | function | `<T>(values: readonly T[], indexes: readonly number[]) => readonly T[]`                                                                      | Collects the entries of a list at the given indexes, in index order.                                                |
| `poolOutcomes` | function | `(splits: readonly FoldSplit[], outcomes: readonly Float64Array[], rows: readonly number[], width: number) => Float64Array`                  | Pools the folds' per-row values over a list of rows, each read from the split that scored it.                       |

### Fitting

The class weights, the standardization, and the optimizer, from
[`helpers.ts`](../src/core/helpers.ts):

| Name                   | Kind     | Signature                                                                                                              | Summary                                                                                                     |
| ---------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `computeClassWeights`  | function | `(labels: readonly number[], classes: number) => Float64Array`                                                         | Computes per-row class weights inverse to each class's frequency, with a mean of 1 over the rows.           |
| `computeOutputs`       | function | `(classes: number) => number`                                                                                          | Computes the number of model outputs a head over a label count fits.                                        |
| `computeStandard`      | function | `(rows: readonly Float32Array[]) => FeatureStandard`                                                                   | Computes each column's mean and population deviation over feature rows, with a constant column scaled by 1. |
| `buildFeatureMatrix`   | function | `(rows: readonly Float32Array[], standard: FeatureStandard) => FeatureMatrix`                                          | Builds the standardized matrix of feature rows, row by row and column by column.                            |
| `computeLogistic`      | function | `(value: number) => number`                                                                                            | Computes the logistic function without overflow on either side.                                             |
| `computeProbabilities` | function | `(model: Float64Array, matrix: FeatureMatrix, outputs: number) => Float64Array`                                        | Computes a model's probabilities over standardized rows.                                                    |
| `computeErrors`        | function | `(probabilities: Float64Array, labels: readonly number[], weights: Float64Array, outputs: number) => Float64Array`     | Computes each output's weighted error over the rows, output by output.                                      |
| `computeGradient`      | function | `(errors: Float64Array, matrix: FeatureMatrix, outputs: number, model: Float64Array, penalty: number) => Float64Array` | Computes the gradient of the mean weighted cross-entropy plus an L2 penalty on every weight but the biases. |
| `stepAdam`             | function | `(state: AdamState, gradient: Float64Array, step: number, rate: number) => AdamState`                                  | Takes one Adam step, returning the next parameters and moment estimates.                                    |
| `buildHeadWeights`     | function | `(model: Float64Array, standard: FeatureStandard, classes: number) => HeadWeights`                                     | Builds a head's weights from a fitted model and its standardization, in single precision.                   |

### Fitters

The fitters the trainer runs its jobs through, the jobs and rows they take, and the checks that
refuse them, from [`SerialFitter.ts`](../src/core/fitters/SerialFitter.ts),
[`ThreadFitter.ts`](../src/core/fitters/ThreadFitter.ts), [`types.ts`](../src/core/types.ts), and
[`helpers.ts`](../src/core/helpers.ts):

| Name                 | Kind      | Signature                                                                       | Summary                                                                                               |
| -------------------- | --------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `FitterInterface`    | interface | `{ start(), fit(), destroy() }`                                                 | Fits one head per job over the rows of one context, and returns the heads in job order.               |
| `SerialFitter`       | class     | `new () => FitterInterface`                                                     | Fits one head per job in turn on the calling thread.                                                  |
| `ThreadFitter`       | class     | `new (host: ThreadHostInterface) => FitterInterface`                            | Fits one head per job across the worker threads of a host, over one shared copy of the rows.          |
| `FitJob`             | interface | `{ rows, penalty }`                                                             | Carries one fit a fitter runs: the rows it fits on and its L2 strength.                               |
| `FitterContext`      | interface | `{ features, labels, classes }`                                                 | Carries the rows a fitter fits its jobs over: each row's feature and head label, and the label count. |
| `checkFitterContext` | function  | `(context: FitterContext) => void`                                              | Refuses a fitter context whose rows a fit cannot read.                                                |
| `checkFitJobs`       | function  | `(jobs: readonly FitJob[], labels: ArrayLike<number>, classes: number) => void` | Refuses a fit job list that a fitter over rows with these labels cannot run.                          |

### The thread protocol

The shared memory and the program a thread fitter's workers run, from
[`types.ts`](../src/core/types.ts), [`constants.ts`](../src/core/constants.ts), and
[`helpers.ts`](../src/core/helpers.ts):

| Name             | Kind      | Signature                                                                                              | Summary                                                                                                                           |
| ---------------- | --------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `FitSetup`       | interface | `{ features, labels, members, penalties, results, message, rows, columns, classes, capacity, stride }` | Carries what a thread fitter sends each worker of `FIT_PROGRAM`: the control slots, the shared rows and regions, and their shape. |
| `buildFitSetup`  | function  | `(context: FitterContext, capacity: number) => FitSetup`                                               | Builds the shared memory a thread fitter hands every worker of `FIT_PROGRAM`, with the context's features and labels copied in.   |
| `readFitWeights` | function  | `(results: Float64Array, job: number, setup: FitSetup) => HeadWeights`                                 | Reads one job's head weights from a thread fitter's result region.                                                                |
| `FIT_PROGRAM`    | const     | `ThreadProgram`                                                                                        | Holds the program a thread fitter runs on every worker: the fit arithmetic and the job loop.                                      |
| `FIT_SLOTS`      | const     | `Readonly<{ generation: 0; count: 1; next: 2; idle: 3; halt: 4; fault: 5; ready: 6; }>`                | Maps each control slot of a thread fitter's shared protocol to its index in the control buffer.                                   |
| `FIT_SLICE`      | const     | `25`                                                                                                   | Holds the longest time, in milliseconds, a thread fitter blocks in its host's `wait` before it reads the signal.                  |
| `FIT_BATCH`      | const     | `64`                                                                                                   | Holds the fewest jobs a thread fitter's shared regions hold at once.                                                              |
| `FIT_MESSAGE`    | const     | `256`                                                                                                  | Holds the most UTF-16 code units of a worker fault's text a thread fitter reports, its ending 0 included.                         |

### Scoring and calibration

The logits, the readings, the penalty choice, the calibration, and the head file's name, from
[`helpers.ts`](../src/core/helpers.ts):

| Name                         | Kind      | Signature                                                                                                                        | Summary                                                                                                                                                                                                                                     |
| ---------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `computeHeadLogits`          | function  | `(weights: HeadWeights, rows: readonly Float32Array[]) => Float64Array`                                                          | Computes a head's logits over feature rows, before calibration, as `@orkestrel/infer`'s head computes them.                                                                                                                                 |
| `computeDistributions`       | function  | `(logits: Float64Array, classes: number, calibration: Calibration, strict: boolean) => Float64Array`                             | Computes the calibrated distribution of each row's logits, as `@orkestrel/infer`'s head computes it.                                                                                                                                        |
| `extractScores`              | function  | `(values: Float64Array, width: number, column: number) => readonly number[]`                                                     | Extracts one column of row-by-row values.                                                                                                                                                                                                   |
| `computeAUC`                 | function  | `(scores: readonly number[], positive: readonly boolean[]) => number`                                                            | Computes the ROC AUC of scores against positive marks: the chance a positive row outranks a negative one, ties counted half.                                                                                                                |
| `computeLabelAUCs`           | function  | `(distributions: Float64Array, labels: readonly number[], classes: number) => readonly number[]`                                 | Computes each label's label-against-rest AUC of row-by-row distributions.                                                                                                                                                                   |
| `computeAccuracy`            | function  | `(distributions: Float64Array, labels: readonly number[], classes: number) => number`                                            | Computes the share of rows whose most probable label is their own, the first label on a tie.                                                                                                                                                |
| `selectPenalty`              | function  | `(selection: readonly TrainerSelection[]) => number`                                                                             | Selects the L2 strength with the highest AUC, the stronger penalty on a tie.                                                                                                                                                                |
| `buildOperatingTable`        | function  | `(scores: readonly number[], positive: readonly boolean[]) => readonly TrainerCut[]`                                             | Builds an operating table: at each distinct score of a positive row, falling, the positive rows and the negative rows that reach it.                                                                                                        |
| `computeCalibrationGradient` | function  | `(parameters: Float64Array, logits: Float64Array, labels: readonly number[], classes: number, strict?: boolean) => Float64Array` | Computes the gradient of the calibration objective at its parameters.                                                                                                                                                                       |
| `fitCalibration`             | function  | `(logits: Float64Array, labels: readonly number[], classes: number, strict?: boolean) => Calibration`                            | Fits a temperature and per-label biases to rows' logits and labels.                                                                                                                                                                         |
| `fitTemperature`             | function  | `(samples: readonly TemperatureSample[], options?: TemperatureOptions) => TemperatureResult`                                     | Fits a single positive scalar temperature `T*` minimizing mean cross-entropy NLL across variable-length order-symmetric candidate logit vectors.                                                                                            |
| `readLabelLogits`            | function  | `(backbone: BackboneInterface, rows: readonly LabelScoreRow[], options: LabelScoreOptions) => Promise<LabelScoreResult>`         | Scores pre-tokenized rows on one backbone grouped by adapter key to minimize prefix-cache clears across adapter switches.                                                                                                                   |
| `extractCheckpointAdapter`   | function  | `(checkpoint: Checkpoint, options?: CheckpointAdapterOptions) => Promise<Uint8Array<ArrayBuffer>>`                               | Extracts a serialized GGUF v3 LoRA adapter from a saved `'adapter'` training checkpoint.                                                                                                                                                    |
| `TEMPERATURE_BOUNDS`         | const     | `readonly [min: number, max: number]`                                                                                            | Holds the default `[min, max]` positive search bounds for `fitTemperature`.                                                                                                                                                                 |
| `TEMPERATURE_STEPS`          | const     | `48`                                                                                                                             | Holds the default coarse log-grid interval count used by `fitTemperature`.                                                                                                                                                                  |
| `TEMPERATURE_ITERATIONS`     | const     | `24`                                                                                                                             | Holds the default golden-section refinement iteration count used by `fitTemperature`.                                                                                                                                                       |
| `CheckpointAdapterOptions`   | interface | `{ format?, base? }`                                                                                                             | Configures GGUF LoRA adapter extraction from a saved training checkpoint through `extractCheckpointAdapter`.                                                                                                                                |
| `TemperatureSample`          | interface | `{ logits, target }`                                                                                                             | Pairs one variable-length candidate logit vector with its winning candidate index for scalar post-hoc temperature calibration through `fitTemperature`.                                                                                     |
| `TemperatureOptions`         | interface | `{ bounds?, steps?, iterations? }`                                                                                               | Configures the 1-parameter positive scalar search run by `fitTemperature`.                                                                                                                                                                  |
| `TemperatureResult`          | interface | `{ temperature, raw, calibrated, count, bounded }`                                                                               | Carries the scalar temperature fit returned by `fitTemperature`: `temperature` mirrors `Calibration.temperature`, with uncalibrated and calibrated mean NLL, sample count, and whether the coarse grid minimum landed on a search endpoint. |
| `LabelScoreRow`              | interface | `{ id, tokens, labels, adapter? }`                                                                                               | Carries one pre-tokenized prompt and candidate label token IDs scored by `readLabelLogits`.                                                                                                                                                 |
| `LabelScoreEntry`            | interface | `{ id, logits, top, hit, elapsed, adapter? }`                                                                                    | Carries one row's candidate label logits, top full-vocabulary token ID, offer hit flag, and latency measured by `readLabelLogits`.                                                                                                          |
| `LabelScoreOptions`          | interface | `{ backend, adapters?, signal? }`                                                                                                | Configures adapter-grouped label-logit scoring through `readLabelLogits`.                                                                                                                                                                   |
| `LabelScoreResult`           | interface | `{ backend, rows, elapsed }`                                                                                                     | Carries the backend stamp, scored rows in caller order, and total elapsed milliseconds returned by `readLabelLogits`.                                                                                                                       |
| `computeHeadName`            | function  | `(bytes: Uint8Array<ArrayBuffer>) => Promise<string>`                                                                            | Computes a head file's name: its SHA-256 digest, which `@orkestrel/infer`'s `HeadInterface.digest` reports, followed by `HEAD_FILE_EXTENSION`.                                                                                              |

### Attribution and flip counts

The per-token head tracer, traced refit helper, held-fold adapter calibration, and labelled and
label-free decision comparison helpers, from [`types.ts`](../src/core/types.ts),
[`constants.ts`](../src/core/constants.ts), [`validators.ts`](../src/core/validators.ts), and
[`helpers.ts`](../src/core/helpers.ts):

| Name                          | Kind      | Signature                                                                                                                                         | Summary                                                                                                                                                                                                                               |
| ----------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HeadTraceOptions`            | interface | `{ backbone, record, weights, state, signal? }`                                                                                                   | Configures a per-token head attribution trace over a backbone, a head record and weights, and a state text.                                                                                                                           |
| `HeadTraceToken`              | interface | `{ token, text, vector, shares }`                                                                                                                 | Carries one token's identifier, decoded text, reconstructed double-precision normalized vector, and per-label additive logit shares from a head trace.                                                                                |
| `HeadTraceResult`             | interface | `{ labels, tokens, embedding, logits, probabilities }`                                                                                            | Carries the result of tracing a head over a state: each token's attribution, the full embedding, the uncalibrated logits, and the calibrated label probabilities.                                                                     |
| `traceHead`                   | function  | `(options: HeadTraceOptions) => Promise<HeadTraceResult>`                                                                                         | Traces a mean-pooled decision head across every causal prefix of a state, reconstructing each token's normalized vector in double precision and projecting its additive share onto each label's logit.                                |
| `RefitHeadOptions`            | interface | `{ backbone, question, record, weights, train, development, augment?, weight?, target?, folds?, repeats?, seed?, penalties?, threads?, signal? }` | Configures a traced head refit over initial training rows and labelled development rows.                                                                                                                                              |
| `RefitHeadTrace`              | interface | `{ index, row, expected, predicted, trace }`                                                                                                      | Carries one misclassified development row alongside its initial prediction and token trace.                                                                                                                                           |
| `RefitHeadResult`             | interface | `{ result, traces, flips, augmented, before, after }`                                                                                             | Carries the refitted head, per-token error traces, augmented training rows, and labelled flip report returned by `refitTracedHead`.                                                                                                   |
| `refitTracedHead`             | function  | `(options: RefitHeadOptions) => Promise<RefitHeadResult>`                                                                                         | Scores labelled development rows with an initial head, traces every misclassified row through `traceHead`, refits a replacement head through `Trainer` over augmented training rows, and reports labelled flips through `countFlips`. |
| `HeadCalibrationOptions`      | interface | `{ backbone, question, record, weights, rows, target?, signal? }`                                                                                 | Configures frozen-weight readout recalibration (`temperature` and per-label `bias`) for a trained decision head over target-domain labelled rows without updating linear weights.                                                     |
| `HeadCalibrationResult`       | interface | `{ bytes, record, weights, calibration, before, labels }`                                                                                         | Carries the serialized recalibrated head GGUF bytes, updated `HeadRecord`, frozen weights, before/after `Calibration` states, and calibrated target operating tables returned by `calibrateHead`.                                     |
| `calibrateHead`               | function  | `(options: HeadCalibrationOptions) => Promise<HeadCalibrationResult>`                                                                             | Recalibrates a trained linear head's scalar readout temperature and per-label biases over a target-domain labelled dataset while keeping all linear projection weights frozen.                                                        |
| `ADAPTER_CALIBRATION_SCALES`  | const     | `readonly number[]`                                                                                                                               | Lists the default candidate LoRA scales swept by `calibrateAdapter`.                                                                                                                                                                  |
| `AdapterScaleEvaluation`      | interface | `{ predictions, score? }`                                                                                                                         | Carries one candidate scale's held-fold predictions and optional custom objective score returned by a `calibrateAdapter` evaluator callback.                                                                                          |
| `AdapterScaleCandidate`       | interface | `{ scale, score, flips, predictions, wager? }`                                                                                                    | Carries one evaluated scale candidate from a held-fold `calibrateAdapter` sweep.                                                                                                                                                      |
| `FlipWagerOptions`            | interface | `{ rate?, alpha?, batch? }`                                                                                                                       | Configures the anytime betting e-process that `advanceFlipWager` runs against the null hypothesis that a candidate's negative flip rate is at most `rate`.                                                                            |
| `FlipWager`                   | interface | `{ rows, negative, evidence, rejected }`                                                                                                          | Carries the running state of the anytime negative-flip betting e-process advanced by `advanceFlipWager`.                                                                                                                              |
| `FLIP_WAGER_RATE`             | const     | `0.01875`                                                                                                                                         | Holds the default tolerated per-row negative flip rate the `advanceFlipWager` e-process bets against.                                                                                                                                 |
| `FLIP_WAGER_ALPHA`            | const     | `0.05`                                                                                                                                            | Holds the default anytime Type-I bound at which the `advanceFlipWager` e-process rejects.                                                                                                                                             |
| `FLIP_WAGER_BATCH`            | const     | `8`                                                                                                                                               | Holds the default held-fold rows `calibrateAdapter` evaluates between wager checks.                                                                                                                                                   |
| `FLIP_WAGER_START`            | const     | `FlipWager`                                                                                                                                       | Holds the initial state of the `advanceFlipWager` e-process: no rows, no flips, zero log-wealth, not rejected.                                                                                                                        |
| `isFlipWagerOptions`          | function  | `(value: unknown) => value is FlipWagerOptions`                                                                                                   | Checks whether a value is a valid `FlipWagerOptions` record: an optional `rate` and `alpha` each finite inside `(0, 1)` and an optional safe-integer `batch` of at least `1`.                                                         |
| `isFlipWager`                 | function  | `(value: unknown) => value is FlipWager`                                                                                                          | Checks whether a value is a valid `FlipWager` state: safe-integer `rows` of at least `0`, safe-integer `negative` from `0` to `rows`, a finite `evidence`, and a boolean `rejected`.                                                  |
| `resolveFlipWagerOptions`     | function  | `(options?: FlipWagerOptions) => Required<FlipWagerOptions>`                                                                                      | Resolves and validates `FlipWagerOptions`, filling omitted fields with the flip-wager defaults.                                                                                                                                       |
| `checkAdapterScaleEvaluation` | function  | `(evaluation: unknown, count: number, scale: number) => AdapterScaleEvaluation`                                                                   | Validates one `AdapterScaleEvaluation` returned by `calibrateAdapter`'s evaluator and returns an owned copy of its predictions and optional score.                                                                                    |
| `advanceFlipWager`            | function  | `(wager: FlipWager, flipped: boolean, options?: FlipWagerOptions) => FlipWager`                                                                   | Advances the anytime negative-flip betting e-process by one observed row, returning the next immutable `FlipWager` state.                                                                                                             |
| `AdapterCalibrationOptions`   | interface | `{ adapter, rows, evaluate, scales?, folds?, fold?, seed?, assignment?, baseline?, expected?, wager?, signal? }`                                  | Configures a held-fold LoRA scale calibration sweep through zero-copy `adapter.scaled(scale)` views with group-leak validation through `checkFolds`.                                                                                  |
| `AdapterCalibrationResult`    | interface | `{ scale, adapter, score, flips, safe, held, assignment, candidates }`                                                                            | Carries the selected zero-copy scaled adapter, held-fold flip metrics, fold assignment, and every candidate scale evaluated by `calibrateAdapter`.                                                                                    |
| `calibrateAdapter`            | function  | `(options: AdapterCalibrationOptions) => Promise<AdapterCalibrationResult>`                                                                       | Sweeps candidate LoRA scales through zero-copy `adapter.scaled(scale)` views over a held fold verified against group leaks through `checkFolds`, selecting the highest-scoring scale with zero negative flips whenever one exists.    |
| `FlipCountOptions`            | interface | `{ expected, before, after }`                                                                                                                     | Configures a labelled flip comparison between baseline and candidate predictions against expected labels.                                                                                                                             |
| `FlipIndexes`                 | interface | `{ kept, negative, positive, wrong, changed }`                                                                                                    | Carries the exact row indexes for each partition of a labelled flip comparison.                                                                                                                                                       |
| `FlipCountResult`             | interface | `{ total, kept, negative, positive, wrong, changed, rate, bound, indexes }`                                                                       | Carries the counts, observed negative flip rate, 95% one-sided upper bound, and exact row indexes of a labelled flip comparison.                                                                                                      |
| `countFlips`                  | function  | `<T = string>(options: FlipCountOptions<T>) => FlipCountResult`                                                                                   | Counts labelled prediction flips between baseline and candidate outputs and computes the 95% one-sided upper bound on the negative flip rate.                                                                                         |
| `PrecisionFormat`             | type      | `'BF16' \| 'Q8_0' \| 'Q4_K_M'`                                                                                                                    | Names a model precision or quantization format compared by full-vs-compressed decision shift helpers (`'BF16'`, `'Q8_0'`, or `'Q4_K_M'`).                                                                                             |
| `PRECISION_FORMATS`           | const     | `readonly PrecisionFormat[]`                                                                                                                      | Lists the precision and quantization formats admitted by full-vs-compressed shift comparisons.                                                                                                                                        |
| `isPrecisionFormat`           | function  | `(value: unknown) => value is PrecisionFormat`                                                                                                    | Checks whether a value is an admitted precision format for full-vs-compressed decision shift comparisons (`'BF16'`, `'Q8_0'`, or `'Q4_K_M'`).                                                                                         |
| `ChangeFormatPair`            | interface | `{ before, after }`                                                                                                                               | Pairs the baseline and candidate precision formats compared by `countChanges`.                                                                                                                                                        |
| `ChangeCountOptions`          | interface | `{ before, after, formats? }`                                                                                                                     | Configures a label-free decision shift comparison between baseline and candidate predictions, optionally tagged with their precision formats.                                                                                         |
| `ChangeCountResult`           | interface | `{ total, unchanged, changed, rate, indexes, formats? }`                                                                                          | Carries the counts, observed change rate, shifted row indexes, and optional precision format pair of a label-free decision comparison.                                                                                                |
| `countChanges`                | function  | `<T = string>(options: ChangeCountOptions<T>) => ChangeCountResult`                                                                               | Counts label-free decision shifts between baseline and candidate outputs and lists each shifted row index, optionally recording the compared precision formats (`'BF16'`, `'Q8_0'`, `'Q4_K_M'`).                                      |
| `FormatOutputMap`             | type      | `Readonly<Partial<Record<PrecisionFormat, readonly T[]>>>`                                                                                        | Maps precision formats (`'BF16'`, `'Q8_0'`, `'Q4_K_M'`) to their per-row model outputs.                                                                                                                                               |
| `FormatChangeOptions`         | interface | `{ reference?, base, adapted?, expected? }`                                                                                                       | Configures a full-vs-compressed decision shift comparison across `'BF16'`, `'Q8_0'`, and `'Q4_K_M'` outputs before and optionally after adaptation.                                                                                   |
| `FormatChangeEntry`           | interface | `{ format, base, adapted?, delta?, flips?, gain? }`                                                                                               | Carries one compressed format's label-free shifts and optional labelled flips against the reference format and across adaptation.                                                                                                     |
| `FormatChangeResult`          | interface | `{ reference, total, delta?, gain?, formats }`                                                                                                    | Carries full-vs-compressed decision shift and optional flip reports across `'BF16'`, `'Q8_0'`, and `'Q4_K_M'` outputs.                                                                                                                |
| `countFormatChanges`          | function  | `<T = string>(options: FormatChangeOptions<T>) => FormatChangeResult`                                                                             | Compares full-vs-compressed outputs across `'BF16'`, `'Q8_0'`, and `'Q4_K_M'` formats before and optionally after adaptation using `countChanges` and optional `countFlips`.                                                          |

### Provenance and conversation rows

The row provenance gate and the grouped conversation-row collector, from
[`types.ts`](../src/core/types.ts) and [`helpers.ts`](../src/core/helpers.ts):

| Name                      | Kind      | Signature                                                                                                                                                                    | Summary                                                                                                                                                                                            |
| ------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RowProvenance`           | interface | `{ source, licence, generator, date, digest }`                                                                                                                               | Carries the provenance fields required for training rows admitted into a fit: origin, licence, local generator, date, and source digest.                                                           |
| `ConversationRowOptions`  | interface | `{ template, provenance, context? }`                                                                                                                                         | Configures how conversation snapshots render into grouped prompt-completion training rows.                                                                                                         |
| `ConversationRow`         | interface | `{ prompt, completion, group, provenance }`                                                                                                                                  | Carries one rendered prompt-completion training row collected from an `@orkestrel/agent` conversation snapshot, grouped by its source conversation identifier.                                     |
| `checkRowProvenance`      | function  | `(provenance: RowProvenance) => void`                                                                                                                                        | Refuses a provenance record that omits any required field or names a hosted-model service or family marker.                                                                                        |
| `checkRowLicence`         | function  | `(provenance: RowProvenance, allowed: readonly string[]) => void`                                                                                                            | Verifies that a local provenance record carries both valid non-hosted provenance and a licence identifier admitted by `allowed`.                                                                   |
| `streamProvenanceRows`    | function  | `(chunks: AsyncIterable<string> \| Iterable<string>, options?: { readonly licences?: readonly string[]; }, signal?: AbortSignal) => AsyncGenerator<FinetuneRow, void, void>` | Streams validated `FinetuneRow` records from UTF-8 NDJSON text chunks through `@orkestrel/ndjson`, verifying inline provenance (and optional SPDX `licences`) per row as it arrives.               |
| `collectConversationRows` | function  | `(snapshots: readonly ConversationSnapshot[], options: ConversationRowOptions) => readonly ConversationRow[]`                                                                | Collects grouped prompt-completion training rows from `@orkestrel/agent` conversation snapshots, checking row provenance first and rendering each turn prefix through `@orkestrel/template`.       |
| `buildStaticVectorizer`   | function  | `(options: StaticVectorizerBuildOptions) => Promise<StaticVectorizerBuildResult>`                                                                                            | Builds a deterministic quantized `"OSV1"` static word-embedding vectorizer from a GGUF base model's `token_embd.weight` tensor and a background text corpus, requiring zero runtime BPE tokenizer. |

### Checkpoints

The GGUF v3 checkpoint contract, codec, validators, optimizer step, and explicit generator helpers,
from [`types.ts`](../src/core/types.ts), [`constants.ts`](../src/core/constants.ts),
[`validators.ts`](../src/core/validators.ts), and [`helpers.ts`](../src/core/helpers.ts):

| Name                         | Kind      | Signature                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Summary                                                                                                                                                       |
| ---------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CheckpointMode`             | type      | `'adapter' \| 'section'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Names the training mode a resumable checkpoint records, either adapter or section retraining.                                                                 |
| `CheckpointTarget`           | interface | `{ name, rows, columns, experts?, parameters, first, second }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Carries one trainable target's shape, parameters, and Adam first and second moments in single precision.                                                      |
| `Checkpoint`                 | interface | `{ mode, base, dataset, step, epoch, cursor, seed, rng, fold?, config, targets }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Carries a resumable training checkpoint: its mode, bindings, counters, generator state, hyperparameters, and ordered trainable targets.                       |
| `CheckpointReadOptions`      | interface | `{ base?, dataset?, signal? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Configures expected bindings and cancellation when reading a GGUF v3 training checkpoint.                                                                     |
| `CheckpointEntry`            | interface | `{ id, bytes }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Carries a stored checkpoint's identifier alongside its serialized GGUF v3 bytes.                                                                              |
| `CheckpointStoreInterface`   | interface | `{ save(), load(), has(), list(), remove(), clear() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Persists serialized training checkpoints across host storage backends by validated identifier.                                                                |
| `CHECKPOINT_TYPE`            | const     | `"checkpoint"`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Holds the `general.type` value written into every GGUF v3 training checkpoint.                                                                                |
| `CHECKPOINT_VERSION`         | const     | `1`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Holds the schema version written to `orkestrel.checkpoint.version`.                                                                                           |
| `CHECKPOINT_MODES`           | const     | `readonly ['adapter', 'section']`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Lists the admitted training checkpoint modes.                                                                                                                 |
| `CHECKPOINT_KEYS`            | const     | `Readonly<{ readonly type: 'general.type'; readonly version: 'orkestrel.checkpoint.version'; readonly mode: 'orkestrel.checkpoint.mode'; readonly base: 'orkestrel.checkpoint.base'; readonly dataset: 'orkestrel.checkpoint.dataset'; readonly step: 'orkestrel.checkpoint.step'; readonly epoch: 'orkestrel.checkpoint.epoch'; readonly cursor: 'orkestrel.checkpoint.cursor'; readonly seed: 'orkestrel.checkpoint.seed'; readonly rng: 'orkestrel.checkpoint.rng'; readonly fold: 'orkestrel.checkpoint.fold'; readonly config: 'orkestrel.checkpoint.config'; readonly targets: 'orkestrel.checkpoint.targets'; }>` | Maps each GGUF metadata key of a training checkpoint to its canonical key name.                                                                               |
| `CHECKPOINT_TENSOR_PREFIXES` | const     | `Readonly<{ readonly parameters: 'param.'; readonly first: 'adam.m.'; readonly second: 'adam.v.'; }>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Maps each tensor role in a target triple to its GGUF tensor name prefix.                                                                                      |
| `CHECKPOINT_ID_PATTERN`      | const     | `RegExp`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Holds the frozen pattern that every valid checkpoint store identifier matches.                                                                                |
| `CHECKPOINT_FILE_EXTENSION`  | const     | `".gguf"`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Holds the extension appended to stored checkpoint GGUF files.                                                                                                 |
| `isCheckpointId`             | function  | `(value: unknown) => value is string`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Checks whether a value is a valid checkpoint store identifier matching `CHECKPOINT_ID_PATTERN`.                                                               |
| `isCheckpointMode`           | function  | `(value: unknown) => value is CheckpointMode`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Checks whether a value is an admitted checkpoint training mode (`'adapter'` or `'section'`).                                                                  |
| `isCheckpointTarget`         | function  | `(value: unknown) => value is CheckpointTarget`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Checks whether a value is a valid checkpoint target with positive dimensions and finite single-precision parameter and Adam moment arrays of matching length. |
| `isCheckpoint`               | function  | `(value: unknown) => value is Checkpoint`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Checks whether a value is a valid resumable training checkpoint record.                                                                                       |
| `checkCheckpointId`          | function  | `(id: string) => void`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Checks that a checkpoint identifier satisfies `CHECKPOINT_ID_PATTERN` and refuses malformed, empty, or path-traversing identifiers.                           |
| `buildCheckpointGGUF`        | function  | `(checkpoint: Checkpoint) => Uint8Array<ArrayBuffer>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Builds the bytes of a self-describing GGUF v3 training checkpoint file from its metadata and single-precision parameter and Adam moment triples.              |
| `readCheckpointGGUF`         | function  | `(source: ByteSourceInterface, options?: CheckpointReadOptions) => Promise<Checkpoint>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Reads and validates a self-describing GGUF v3 training checkpoint from a byte source, verifying optional base and dataset bindings.                           |
| `computeStackedExtents`      | function  | `(dimensions: readonly number[], experts: number \| undefined) => readonly number[]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Appends an expert stack count to the GGUF extents of one expert's matrix, or returns the extents unchanged when the count is undefined.                       |
| `computeSectionExtents`      | function  | `(entry: SectionEntry) => readonly number[]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Computes the GGUF extents of one section entry: `[columns]` in 1D, `[columns, rows]` in 2D, or `[columns, rows, experts]` in 3D.                              |
| `stateToTarget`              | function  | `(state: ParameterState) => CheckpointTarget`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Projects one backward engine `ParameterState` onto a checkpoint target, reading a 3D shape as `[experts, rows, columns]`.                                     |
| `targetToState`              | function  | `(target: CheckpointTarget, flat: boolean) => ParameterState`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Projects one checkpoint target onto a backward engine `ParameterState`, restoring a 3D `[experts, rows, columns]` shape when the target carries `experts`.    |
| `stepCheckpointAdam`         | function  | `(target: CheckpointTarget, gradient: Float32Array, step: number, rate: number) => CheckpointTarget`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Advances one single-precision checkpoint target by one Adam optimizer step, returning fresh `Float32Array` parameters and moments.                            |
| `stepRandom`                 | function  | `(state: number) => readonly [value: number, next: number]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Advances an explicit unsigned 32-bit Mulberry32 generator state by one draw, matching `@orkestrel/contract`'s `seededRandom` sequence bit-for-bit.            |

### Adapter formats and streaming merges

The PEFT and GGUF LoRA bijection, safetensors serializer, value-head permutation, and bounded-memory
streaming merge primitives, from [`types.ts`](../src/core/types.ts),
[`constants.ts`](../src/core/constants.ts), [`validators.ts`](../src/core/validators.ts), and
[`helpers.ts`](../src/core/helpers.ts):

| Name                        | Kind      | Signature                                                                                                                                                                                            | Summary                                                                                                                                                                                                                                                     |
| --------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PEFTConfig`                | interface | `{ peft_type, r, lora_alpha, target_modules, bias, use_rslora?, use_dora?, task_type?, base_model_name_or_path? }`                                                                                   | Transliterates Hugging Face PEFT's `adapter_config.json` wire body for standard LoRA adapters.                                                                                                                                                              |
| `PEFTBundle`                | interface | `{ config, weights }`                                                                                                                                                                                | Carries one Hugging Face PEFT LoRA adapter as its validated `adapter_config.json` wire record and its serialized `adapter_model.safetensors` bytes.                                                                                                         |
| `PEFTTargetSpec`            | interface | `{ module, leaf, families }`                                                                                                                                                                         | Describes one GGUF-to-PEFT target stem mapping: its Hugging Face module path, its leaf stem for `target_modules`, and the decoder families that admit it.                                                                                                   |
| `PEFTConversionOptions`     | interface | `{ family?, architecture?, base?, signal? }`                                                                                                                                                         | Configures bidirectional conversion between GGUF v3 LoRA adapters and Hugging Face PEFT bundles.                                                                                                                                                            |
| `SafetensorsWriteEntry`     | interface | `{ name, format, shape, bytes }`                                                                                                                                                                     | Carries one tensor written by `buildSafetensors`: its name, format, row-major shape, and raw little-endian bytes.                                                                                                                                           |
| `ByteSinkInterface`         | interface | `{ write(), close(), abort?() }`                                                                                                                                                                     | Receives streamed byte chunks without binding to Node streams or browser writable streams.                                                                                                                                                                  |
| `AdapterFormat`             | type      | `(typeof ADAPTER_FORMATS)[number]`                                                                                                                                                                   | Names a tensor format a GGUF v3 LoRA adapter file stores, one of `@orkestrel/infer`'s `ADAPTER_FORMATS` members (`'F32'`, `'F16'`, or `'BF16'`).                                                                                                            |
| `MergeGGUFFormat`           | type      | `'F32' \| 'BF16' \| 'Q8_0' \| 'Q4_K'`                                                                                                                                                                | Names the output tensor format written for targeted LoRA-merged tensors in a merged GGUF file.                                                                                                                                                              |
| `MergeSafetensorsOptions`   | interface | `{ source, adapter?, section?, architecture?, base?, scale?, chunk?, strip?, signal? }`                                                                                                              | Configures streaming LoRA adapter or full-rank section merge (or both) over a base safetensors `ByteSourceInterface`.                                                                                                                                       |
| `MergeGGUFOptions`          | interface | `{ source, adapter?, section?, format?, base?, scale?, chunk?, strip?, signal? }`                                                                                                                    | Configures streaming LoRA adapter or full-rank section merge (or both) over a base GGUF v3 `ByteSourceInterface`.                                                                                                                                           |
| `PEFT_LAYERS_PREFIX`        | const     | `"base_model.model.model.layers."`                                                                                                                                                                   | Holds the canonical Hugging Face PEFT layer prefix for Llama-family adapters and the alias prefix admitted on Qwen3.5 PEFT import.                                                                                                                          |
| `PEFT_QWEN35_PREFIX`        | const     | `"base_model.model.model.language_model.layers."`                                                                                                                                                    | Holds the canonical Hugging Face PEFT layer prefix for Qwen3.5 adapters.                                                                                                                                                                                    |
| `PEFT_BASE_LAYERS_PREFIX`   | const     | `"model.layers."`                                                                                                                                                                                    | Holds the base Hugging Face safetensors layer prefix for Llama checkpoints and Qwen3.5 aliases.                                                                                                                                                             |
| `PEFT_BASE_QWEN35_PREFIX`   | const     | `"model.language_model.layers."`                                                                                                                                                                     | Holds the canonical base Hugging Face safetensors layer prefix for Qwen3.5 checkpoints.                                                                                                                                                                     |
| `PEFT_TARGET_SPECS`         | const     | `Readonly<Partial<Record<AdapterTarget, PEFTTargetSpec>>>`                                                                                                                                           | Maps each GGUF LoRA target stem to its Hugging Face PEFT module path, leaf stem, and admitted decoder families.                                                                                                                                             |
| `PEFT_TENSOR_PATTERN`       | const     | `RegExp`                                                                                                                                                                                             | Matches one Hugging Face PEFT LoRA safetensors tensor name under either the canonical Llama prefix or the canonical Qwen3.5 `language_model` prefix.                                                                                                        |
| `MERGE_GGUF_FORMATS`        | const     | `readonly MergeGGUFFormat[]`                                                                                                                                                                         | Lists the output tensor formats admitted for targeted merged tensors in `mergeGGUF`.                                                                                                                                                                        |
| `MERGE_SOURCE_FORMATS`      | const     | `readonly GGUFFormat[]`                                                                                                                                                                              | Lists the base GGUF tensor formats that `mergeGGUF` widens when a LoRA pair targets the tensor.                                                                                                                                                             |
| `MERGE_CHUNK_BYTES`         | const     | `1048576`                                                                                                                                                                                            | Holds the default maximum slice size in bytes when streaming untargeted tensors during merge.                                                                                                                                                               |
| `MERGE_ROW_STRIP`           | const     | `256`                                                                                                                                                                                                | Holds the default row strip height processed per slice when merging targeted weight tensors.                                                                                                                                                                |
| `isPEFTConfig`              | function  | `(value: unknown) => value is PEFTConfig`                                                                                                                                                            | Checks whether a value is an admitted `adapter_config.json` wire record for standard LoRA adapters (`peft_type: 'LORA'`, `bias: 'none'`, neither `use_rslora` nor `use_dora` enabled).                                                                      |
| `isPEFTBundle`              | function  | `(value: unknown) => value is PEFTBundle`                                                                                                                                                            | Checks whether a value is a `PEFTBundle` carrying a valid `config` and `Uint8Array` `weights`.                                                                                                                                                              |
| `isMergeGGUFFormat`         | function  | `(value: unknown) => value is MergeGGUFFormat`                                                                                                                                                       | Checks whether a value is an admitted output tensor format for `mergeGGUF` (`'F32'`, `'BF16'`, `'Q8_0'`, or `'Q4_K'`).                                                                                                                                      |
| `isByteSink`                | function  | `(value: unknown) => value is ByteSinkInterface`                                                                                                                                                     | Checks whether a value implements `ByteSinkInterface` (`write`, `close`, and optional `abort`).                                                                                                                                                             |
| `checkPEFTConfig`           | function  | `(value: unknown) => PEFTConfig`                                                                                                                                                                     | Validates an untrusted `adapter_config.json` value and returns an owned `PEFTConfig` record.                                                                                                                                                                |
| `encodeSafetensorsValues`   | function  | `(values: Float32Array, format: SafetensorsFormat) => Uint8Array<ArrayBuffer>`                                                                                                                       | Encodes single-precision float values to little-endian `F32`, IEEE 754 `F16`, or round-to-nearest-even `BF16` bytes.                                                                                                                                        |
| `encodeQ80Values`           | function  | `(values: Float32Array) => Uint8Array<ArrayBuffer>`                                                                                                                                                  | Encodes single-precision weights into GGUF `Q8_0` blocks (34 bytes per 32-element block: a little-endian IEEE 754 binary16 scale followed by 32 signed 8-bit quants).                                                                                       |
| `encodeQ4KValues`           | function  | `(values: Float32Array) => Uint8Array<ArrayBuffer>`                                                                                                                                                  | Encodes single-precision weights into GGUF `Q4_K` superblocks (144 bytes per 256-element block: binary16 superblock scale `d`, binary16 minimum scale `dmin`, 12 packed bytes of 6-bit sub-block scales and minimums, and 128 bytes of 4-bit nibbles).      |
| `encodeGGUFValues`          | function  | `(values: Float32Array, format: MergeGGUFFormat) => Uint8Array<ArrayBuffer>`                                                                                                                         | Encodes a single-precision tensor strip into an admitted `mergeGGUF` output format (`'F32'`, `'BF16'`, `'Q8_0'`, or `'Q4_K'`).                                                                                                                              |
| `permuteHeadBlocks`         | function  | `(values: Float32Array, outer: number, heads: number, keys: number, block: number, tiled: boolean) => Float32Array<ArrayBuffer>`                                                                     | Permutes `heads` head blocks of `block` floats across `outer` outer slices between Hugging Face grouped order (`[keys, heads / keys]`) and GGUF tiled order (`[heads / keys, keys]`).                                                                       |
| `permuteDeltaPair`          | function  | `(pair: AdapterPair, architecture: Architecture \| undefined, tiled: boolean) => AdapterPair`                                                                                                        | Permutes one Qwen3.5 Gated DeltaNet `AdapterPair` between Hugging Face grouped value-head order and GGUF tiled value-head order when `architecture.delta.values !== architecture.delta.keys`.                                                               |
| `deinterleaveRotary`        | function  | `(bytes: Uint8Array, heads: number, row: number) => Uint8Array<ArrayBuffer>`                                                                                                                         | Reorders rows of a GGUF adjacent-pair rotary projection back into Hugging Face split-half order, inverting `@orkestrel/infer`'s `interleaveRotary`.                                                                                                         |
| `permuteRotaryPair`         | function  | `(pair: AdapterPair, architecture: Architecture \| undefined, interleaved: boolean) => AdapterPair`                                                                                                  | Permutes `up` output rows of one rotary-interleaved `attn_q` or `attn_k` `AdapterPair` between Hugging Face split-half order and GGUF adjacent-pair order.                                                                                                  |
| `checkAdapterArchitecture`  | function  | `(family: ArchitectureFamily, targets: readonly AdapterTarget[], architecture: Architecture \| undefined) => void`                                                                                   | Refuses omitting `architecture` when an adapter targets layout-sensitive projections requiring head counts: `llama` rotary projections (`attn_q`, `attn_k`) or `qwen35` DeltaNet projections (`attn_qkv`, `attn_gate`, `ssm_alpha`, `ssm_beta`, `ssm_out`). |
| `checkPEFTFamily`           | function  | `(family: ArchitectureFamily, targets?: ReadonlyArray<{ readonly experts?: number; }>) => void`                                                                                                      | Refuses a Hugging Face PEFT or safetensors route for a decoder family that `PEFT_TARGET_SPECS` admits for no target, or for any 3D expert-stacked pair or section entry.                                                                                    |
| `addLoRAStrip`              | function  | `(base: Float32Array, pair: AdapterPair, rowStart: number, rowCount: number, factor: number, expert?: number) => Float32Array<ArrayBuffer>`                                                          | Adds a scaled LoRA delta `factor * (up[rowStart..rowStart+rowCount) @ down)` into one row strip of a widened base weight matrix, accumulating in double precision and rounding each element with `Math.fround`.                                             |
| `buildSafetensors`          | function  | `(entries: readonly SafetensorsWriteEntry[], metadata?: Readonly<Record<string, string>>) => Uint8Array<ArrayBuffer>`                                                                                | Serializes tensor entries and optional string metadata into one safetensors binary buffer.                                                                                                                                                                  |
| `buildAdapterGGUF`          | function  | `(options: AdapterOptions \| AdapterInterface, format?: AdapterFormat) => Uint8Array<ArrayBuffer>`                                                                                                   | Serializes validated LoRA adapter options or an `AdapterInterface` into GGUF v3 adapter bytes readable by `@orkestrel/infer`'s `readAdapter`.                                                                                                               |
| `buildAdapterPEFT`          | function  | `(options: AdapterOptions \| AdapterInterface, conversion?: PEFTConversionOptions) => PEFTBundle`                                                                                                    | Serializes validated LoRA adapter options or an `AdapterInterface` into a Hugging Face `PEFTBundle` (`adapter_config.json` record and `adapter_model.safetensors` bytes).                                                                                   |
| `readAdapterPEFT`           | function  | `(bundle: PEFTBundle, options?: PEFTConversionOptions) => Promise<AdapterOptions>`                                                                                                                   | Reads and validates a Hugging Face `PEFTBundle` into `AdapterOptions` ready for `new Adapter(...)` or `buildAdapterGGUF(...)`.                                                                                                                              |
| `ggufToPEFT`                | function  | `(source: ByteSourceInterface \| Uint8Array, options?: PEFTConversionOptions) => Promise<PEFTBundle>`                                                                                                | Converts a GGUF v3 LoRA adapter into a Hugging Face `PEFTBundle`.                                                                                                                                                                                           |
| `peftToGGUF`                | function  | `(bundle: PEFTBundle, options?: PEFTConversionOptions) => Promise<Uint8Array<ArrayBuffer>>`                                                                                                          | Converts a Hugging Face `PEFTBundle` into GGUF v3 LoRA adapter bytes.                                                                                                                                                                                       |
| `writeByteSink`             | function  | `(chunks: AsyncIterable<Uint8Array>, sink: ByteSinkInterface, signal?: AbortSignal) => Promise<number>`                                                                                              | Streams an async chunk iterable into a `ByteSinkInterface`, closing on completion and aborting the sink on error or signal cancellation.                                                                                                                    |
| `readSafetensorsHeader`     | function  | `(source: ByteSourceInterface, signal?: AbortSignal) => Promise<{ readonly tensors: readonly SafetensorsTensor[]; readonly offset: number; readonly metadata?: Readonly<Record<string, string>>; }>` | Reads only the safetensors JSON header from a `ByteSourceInterface` without buffering the tensor payload bytes.                                                                                                                                             |
| `mergeSafetensors`          | function  | `(options: MergeSafetensorsOptions) => AsyncGenerator<Uint8Array<ArrayBuffer>, void, void>`                                                                                                          | Streams a LoRA- or section-merged (or combined) safetensors file from a base safetensors `ByteSourceInterface`, an optional `AdapterInterface`, and an optional `SectionInterface`, never holding the base file in memory.                                  |
| `mergeGGUF`                 | function  | `(options: MergeGGUFOptions) => AsyncGenerator<Uint8Array<ArrayBuffer>, void, void>`                                                                                                                 | Streams a LoRA- or section-merged (or combined) GGUF v3 file from a base GGUF `ByteSourceInterface`, keeping untargeted quantized tensors unchanged and memory strictly bounded.                                                                            |
| `WeightDiffOptions`         | interface | `{ before, after, chunk?, strip?, signal? }`                                                                                                                                                         | Configures a bounded-memory streaming GGUF weight comparison over two `ByteSourceInterface` inputs.                                                                                                                                                         |
| `TensorWeightDiff`          | interface | `{ name, dimensions, before, after, exact, bytes, frobenius, relative, maximum }`                                                                                                                    | Carries one tensor's streaming weight-difference metrics and raw-byte identity status.                                                                                                                                                                      |
| `WeightDiffResult`          | interface | `{ tensors, frobenius, relative, maximum, unchanged, changed }`                                                                                                                                      | Carries per-tensor and aggregate streaming GGUF weight-difference metrics returned by `diffWeights`.                                                                                                                                                        |
| `diffWeights`               | function  | `(options: WeightDiffOptions) => Promise<WeightDiffResult>`                                                                                                                                          | Streams a bounded-memory weight comparison between two GGUF `ByteSourceInterface` files, reporting per-tensor Frobenius norm, relative delta, max abs delta, and raw-byte identity.                                                                         |
| `AdapterCombinationEntry`   | interface | `{ adapter, weight? }`                                                                                                                                                                               | Pairs one `AdapterInterface` with its scalar combination weight for `combineAdapters`.                                                                                                                                                                      |
| `AdapterCombinationOptions` | interface | `{ alpha?, base?, signal? }`                                                                                                                                                                         | Configures multi-adapter combination through `combineAdapters`.                                                                                                                                                                                             |
| `combineAdapters`           | function  | `(entries: readonly AdapterCombinationEntry[], options?: AdapterCombinationOptions) => Promise<Adapter>`                                                                                             | Combines `N >= 1` weighted `AdapterInterface` instances into one immutable `Adapter` whose weight delta equals the weighted sum of every input adapter's delta.                                                                                             |

### Fine-tuning, section patches, and section attribution

The cross-host `Finetuner`, its factory, schedule and row guards, GGUF section patch codec, layout
permutation helper, and per-block gradient-norm attribution helper, from
[`Finetuner.ts`](../src/core/finetuners/Finetuner.ts), [`factories.ts`](../src/core/factories.ts),
[`types.ts`](../src/core/types.ts), [`constants.ts`](../src/core/constants.ts),
[`validators.ts`](../src/core/validators.ts), and [`helpers.ts`](../src/core/helpers.ts):

| Name                           | Kind      | Signature                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Summary                                                                                                                                                                                                                                                                            |
| ------------------------------ | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Finetuner`                    | class     | `new (options: FinetunerOptions) => FinetunerInterface`                                                                                                                                                                                                                                                                                                                                                                                                               | Drives cross-host LoRA adapter fine-tuning and static surgical or LISA rotating full-rank section retraining over an `@orkestrel/infer` `BackwardInterface`.                                                                                                                       |
| `FinetunerInterface`           | interface | `{ emitter, execute() }`                                                                                                                                                                                                                                                                                                                                                                                                                                              | Drives cross-host LoRA adapter and surgical/LISA section fine-tuning over a `BackwardInterface`.                                                                                                                                                                                   |
| `createFinetuner`              | function  | `(options: FinetunerOptions) => FinetunerInterface`                                                                                                                                                                                                                                                                                                                                                                                                                   | Creates a cross-host `Finetuner` driving LoRA adapter fine-tuning or static surgical / LISA full-rank section retraining over a `BackwardInterface`.                                                                                                                               |
| `FinetunerSchedule`            | type      | `'cosine' \| 'constant'`                                                                                                                                                                                                                                                                                                                                                                                                                                              | Names the learning-rate decay schedule a `Finetuner` runs after optional linear warmup.                                                                                                                                                                                            |
| `FinetuneRow`                  | interface | `{ prompt?, messages?, completion, rejected?, group?, label?, provenance }`                                                                                                                                                                                                                                                                                                                                                                                           | Carries one supervised fine-tuning example: either rendered `prompt` text or chat `messages` rendered through a template, its supervised `completion`, optional fold `group` and `label`, and its checked local `provenance`.                                                      |
| `FinetunerOptimizerOptions`    | interface | `{ rate?, decay?, first?, second?, epsilon?, clip?, warmup?, schedule? }`                                                                                                                                                                                                                                                                                                                                                                                             | Configures decoupled AdamW hyperparameters and learning-rate schedule for `Finetuner`.                                                                                                                                                                                             |
| `FinetunerLoopOptions`         | interface | `{ epochs?, batch?, segment?, limit?, steps?, seed?, fold?, folds? }`                                                                                                                                                                                                                                                                                                                                                                                                 | Configures deterministic epoch, batch, segment, step, seed, and fold settings for `Finetuner`.                                                                                                                                                                                     |
| `FinetunerAdapterOptions`      | interface | `{ rank, alpha, targets?, layers?, format? }`                                                                                                                                                                                                                                                                                                                                                                                                                         | Configures LoRA adapter rank, scaling numerator, targets, and layers for `Finetuner`.                                                                                                                                                                                              |
| `FinetunerSectionOptions`      | interface | `{ blocks?, interval?, targets?, layers?, norms?, format?, stochastic?, seed? }`                                                                                                                                                                                                                                                                                                                                                                                      | Configures static surgical or LISA rotating full-rank section retraining for `Finetuner`.                                                                                                                                                                                          |
| `FinetunerCheckpointOptions`   | interface | `{ store, id, every, resume?, pause? }`                                                                                                                                                                                                                                                                                                                                                                                                                               | Configures periodic GGUF v3 checkpointing and exact resume for `Finetuner`.                                                                                                                                                                                                        |
| `FinetunerOptions`             | interface | `{ mode, backward, tokenizer, architecture, base, rows, template?, optimizer?, loop?, adapter?, section?, checkpoint?, preference?, licences?, on?, error? }`                                                                                                                                                                                                                                                                                                         | Configures a cross-host `Finetuner` driving an `@orkestrel/infer` `BackwardInterface`.                                                                                                                                                                                             |
| `FinetunerSettings`            | interface | `{ mode, base, optimizer, loop, adapter?, section?, checkpoint?, preference?, licences? }`                                                                                                                                                                                                                                                                                                                                                                            | Carries a `Finetuner`'s validated options with every default resolved.                                                                                                                                                                                                             |
| `TrainMetricName`              | type      | `(typeof TRAIN_METRICS)[number]`                                                                                                                                                                                                                                                                                                                                                                                                                                      | Names one runtime boundary timing emitted by `Finetuner`.                                                                                                                                                                                                                          |
| `FinetunerStartEvent`          | interface | `{ mode, step, epoch, resumed, total }`                                                                                                                                                                                                                                                                                                                                                                                                                               | Carries the payload emitted when a `Finetuner` starts or resumes execution.                                                                                                                                                                                                        |
| `FinetunerStepEvent`           | interface | `{ step, epoch, cursor, loss, tokens, rate, norm, preference?, wins? }`                                                                                                                                                                                                                                                                                                                                                                                               | Carries the metrics emitted after one completed optimizer step of `Finetuner`.                                                                                                                                                                                                     |
| `FinetunerRowEvent`            | interface | `{ step, index, loss, count, label?, group? }`                                                                                                                                                                                                                                                                                                                                                                                                                        | Carries per-example forward cross-entropy loss emitted during an optimizer batch when a `row` listener subscribes.                                                                                                                                                                 |
| `FinetunerEpochEvent`          | interface | `{ epoch, step, loss }`                                                                                                                                                                                                                                                                                                                                                                                                                                               | Carries the metrics emitted when `Finetuner` finishes one full pass over the training rows.                                                                                                                                                                                        |
| `FinetunerCheckpointEvent`     | interface | `{ id, step, epoch, bytes }`                                                                                                                                                                                                                                                                                                                                                                                                                                          | Carries the payload emitted after `Finetuner` persists a GGUF v3 checkpoint.                                                                                                                                                                                                       |
| `FinetunerEventMap`            | type      | `{ readonly start: readonly [event: FinetunerStartEvent]; readonly step: readonly [event: FinetunerStepEvent]; readonly row: readonly [event: FinetunerRowEvent]; readonly epoch: readonly [event: FinetunerEpochEvent]; readonly checkpoint: readonly [event: FinetunerCheckpointEvent]; readonly pause: readonly [result: FinetunerResult]; readonly done: readonly [result: FinetunerResult]; readonly metric: readonly [name: TrainMetricName, value: number]; }` | Maps each `Finetuner` lifecycle event name to its listener argument tuple.                                                                                                                                                                                                         |
| `FinetunerResult`              | interface | `{ mode, step, epoch, cursor, rng, dataset, loss, history, held, adapter?, section?, bytes }`                                                                                                                                                                                                                                                                                                                                                                         | Carries the exported weights, serialized GGUF v3 bytes, counters, and step history returned by `Finetuner.execute`.                                                                                                                                                                |
| `FINETUNER_RATE`               | const     | `0.0001`                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Holds the default peak learning rate for `Finetuner`.                                                                                                                                                                                                                              |
| `FINETUNER_DECAY`              | const     | `0.01`                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Holds the default decoupled AdamW weight decay for `Finetuner`.                                                                                                                                                                                                                    |
| `FINETUNER_FIRST`              | const     | `0.9`                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Holds the default AdamW first-moment decay (`beta1`) for `Finetuner`.                                                                                                                                                                                                              |
| `FINETUNER_SECOND`             | const     | `0.999`                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Holds the default AdamW second-moment decay (`beta2`) for `Finetuner`.                                                                                                                                                                                                             |
| `FINETUNER_EPSILON`            | const     | `1e-8`                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Holds the default AdamW denominator stability floor for `Finetuner`.                                                                                                                                                                                                               |
| `FINETUNER_CLIP`               | const     | `1`                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Holds the default global L2 gradient norm clip ceiling for `Finetuner`.                                                                                                                                                                                                            |
| `FINETUNER_WARMUP`             | const     | `0`                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Holds the default linear warmup step count for `Finetuner`.                                                                                                                                                                                                                        |
| `TRAIN_METRICS`                | const     | `readonly ["step", "accumulate", "update", "rotation", "checkpoint", "export"]`                                                                                                                                                                                                                                                                                                                                                                                       | Lists every boundary timing metric name emitted by `Finetuner`, in milliseconds.                                                                                                                                                                                                   |
| `FINETUNER_SCHEDULES`          | const     | `readonly FinetunerSchedule[]`                                                                                                                                                                                                                                                                                                                                                                                                                                        | Lists the learning-rate decay schedules admitted by `Finetuner`.                                                                                                                                                                                                                   |
| `FINETUNER_EPOCHS`             | const     | `1`                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Holds the default epoch count for `Finetuner`.                                                                                                                                                                                                                                     |
| `FINETUNER_BATCH`              | const     | `1`                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Holds the default mini-batch example accumulation count for `Finetuner`.                                                                                                                                                                                                           |
| `FINETUNER_LIMIT`              | const     | `2048`                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Holds the default token length limit for `Finetuner` examples.                                                                                                                                                                                                                     |
| `FINETUNER_SEED`               | const     | `0`                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Holds the default deterministic PRNG seed for `Finetuner`.                                                                                                                                                                                                                         |
| `SECTION_PATCH_TYPE`           | const     | `"patch"`                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Holds the `general.type` value written into every GGUF v3 section patch file.                                                                                                                                                                                                      |
| `SECTION_PATCH_VERSION`        | const     | `1`                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Holds the schema version written to `orkestrel.patch.version` in every section patch GGUF file.                                                                                                                                                                                    |
| `SECTION_SAFETENSORS_SPECS`    | const     | `Readonly<Partial<Record<SectionTarget, SectionTargetSpec>>>`                                                                                                                                                                                                                                                                                                                                                                                                         | Maps each full-rank `SectionTarget` stem to its Hugging Face safetensors tensor suffix, root placement flag, and admitted decoder families.                                                                                                                                        |
| `SectionReadOptions`           | interface | `{ architecture?, base?, signal? }`                                                                                                                                                                                                                                                                                                                                                                                                                                   | Configures binding checks and cancellation when reading a GGUF v3 section patch through `readSectionGGUF`.                                                                                                                                                                         |
| `SectionTargetSpec`            | interface | `{ suffix, top, families }`                                                                                                                                                                                                                                                                                                                                                                                                                                           | Describes how one GGUF `SectionTarget` maps to its Hugging Face safetensors tensor suffix and admitted decoder families.                                                                                                                                                           |
| `SectionTraceOptions`          | interface | `{ backward, architecture, examples, layers?, targets?, norms?, segment?, signal? }`                                                                                                                                                                                                                                                                                                                                                                                  | Configures per-block and per-target empirical-Fisher sensitivity attribution through `traceSections`.                                                                                                                                                                              |
| `SectionTraceTarget`           | interface | `{ name, layer?, target, elements, norm, rms, maximum, fisher, coherence }`                                                                                                                                                                                                                                                                                                                                                                                           | Carries one target tensor's uncancelled empirical-Fisher and mean-gradient sensitivity attribution returned by `traceSections`.                                                                                                                                                    |
| `SectionTraceBlock`            | interface | `{ layer, norm, rms, elements, fisher, coherence, targets }`                                                                                                                                                                                                                                                                                                                                                                                                          | Carries one decoder block's aggregated empirical-Fisher and mean-gradient sensitivity attribution returned by `traceSections`.                                                                                                                                                     |
| `SectionTraceResult`           | interface | `{ loss, tokens, total, fisher, coherence, blocks, targets }`                                                                                                                                                                                                                                                                                                                                                                                                         | Carries the ranked per-block and per-target empirical-Fisher attributions returned by `traceSections`.                                                                                                                                                                             |
| `isFinetunerSchedule`          | function  | `(value: unknown) => value is FinetunerSchedule`                                                                                                                                                                                                                                                                                                                                                                                                                      | Checks whether a value is an admitted `Finetuner` learning-rate decay schedule (`'cosine'` or `'constant'`).                                                                                                                                                                       |
| `isFinetuneRow`                | function  | `(value: unknown) => value is FinetuneRow`                                                                                                                                                                                                                                                                                                                                                                                                                            | Checks whether a value is a structurally valid `FinetuneRow` carrying either a string `prompt` or a non-empty `messages` array, a string `completion`, optional non-empty `group` and `label`, and a record `provenance`.                                                          |
| `permuteSectionEntry`          | function  | `(entry: SectionEntry, architecture: Architecture \| undefined, toGGUF: boolean) => SectionEntry`                                                                                                                                                                                                                                                                                                                                                                     | Permutes one full-rank `SectionEntry` between GGUF layout and Hugging Face safetensors layout for `llama` rotary projections (`attn_q`, `attn_k`) and `qwen35` grouped-value DeltaNet projections (`values !== keys`).                                                             |
| `buildSectionGGUF`             | function  | `(options: SectionOptions \| SectionInterface, format?: SectionFormat) => Uint8Array<ArrayBuffer>`                                                                                                                                                                                                                                                                                                                                                                    | Serializes validated full-rank section patch options or a live `SectionInterface` into a GGUF v3 section patch file (`general.type = "patch"`, `orkestrel.patch.version = 1`, optional `orkestrel.base`) readable by `readSectionGGUF` and `@orkestrel/infer`'s `createSection`.   |
| `readSectionGGUF`              | function  | `(source: ByteSourceInterface, options?: SectionReadOptions) => Promise<SectionInterface>`                                                                                                                                                                                                                                                                                                                                                                            | Reads and validates a GGUF v3 full-rank section patch from a `ByteSourceInterface`, returning an immutable `SectionInterface` and verifying optional architecture and base bindings.                                                                                               |
| `computeFinetunerRate`         | function  | `(step: number, total: number, rate: number, warmup: number, schedule: FinetunerSchedule) => number`                                                                                                                                                                                                                                                                                                                                                                  | Computes the learning rate for 1-based optimizer step `step` out of `total` steps under linear warmup followed by `'cosine'` or `'constant'` schedule.                                                                                                                             |
| `resolveFinetunerSettings`     | function  | `(options: FinetunerOptions) => FinetunerSettings`                                                                                                                                                                                                                                                                                                                                                                                                                    | Validates and resolves a `FinetunerOptions` record into checked `FinetunerSettings` with every default applied.                                                                                                                                                                    |
| `admitFinetuneRows`            | function  | `(rows: readonly FinetuneRow[], tokenizer: TokenizerInterface, limit: number, template?: ChatTemplateInterface \| TemplateTreeInterface \| TemplateDocument \| string) => readonly TokenSpan[]`                                                                                                                                                                                                                                                                       | Validates every `FinetuneRow` (including `checkRowProvenance`), renders any `messages` row through `ChatTemplate` or `@orkestrel/template`, and tokenizes `(prompt, completion)` pairs into prompt-masked `TokenSpan` records before step 1.                                       |
| `renderFinetunePrompt`         | function  | `(messages: readonly Message[], rowIndex: number, chatTemplate: ChatTemplateInterface \| undefined, compiledTemplate: TemplateDocument \| undefined) => string`                                                                                                                                                                                                                                                                                                       | Renders one chat-message fine-tuning row into prompt text through either a `ChatTemplateInterface` or a compiled `@orkestrel/template` tree.                                                                                                                                       |
| `computeFinetuneDatasetDigest` | function  | `(rows: readonly FinetuneRow[]) => Promise<Digest>`                                                                                                                                                                                                                                                                                                                                                                                                                   | Computes the deterministic SHA-256 dataset digest binding a sequence of `FinetuneRow` records to a resumable training checkpoint.                                                                                                                                                  |
| `traceSections`                | function  | `(options: SectionTraceOptions) => Promise<SectionTraceResult>`                                                                                                                                                                                                                                                                                                                                                                                                       | Attributes per-block and per-target uncancelled empirical-Fisher sensitivity over frozen base weights through a `BackwardInterface` and development `TokenSpan` rows, ranking highest-sensitivity decoder blocks and targets to guide static surgical `mode: 'section'` selection. |

### Background training queue

The resource-backed job queue factory and its job and result contracts over `@orkestrel/worker`,
from [`factories.ts`](../src/core/factories.ts) and [`types.ts`](../src/core/types.ts):

| Name                            | Kind      | Signature                                                                                                                                                                              | Summary                                                                                                                                                                                                                                                                        |
| ------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `TrainQueueResource`            | interface | `{ backbone?, backward? }`                                                                                                                                                             | Carries the pooled execution resources leased to each job in `createTrainQueue`.                                                                                                                                                                                               |
| `TrainQueueFinetuneJob`         | interface | `{ job, options, signal? }`                                                                                                                                                            | Requests one fine-tuning run through `createTrainQueue` using the leased `backward` resource.                                                                                                                                                                                  |
| `TrainQueueCalibrateJob`        | interface | `{ job, options, signal? }`                                                                                                                                                            | Requests one held-fold adapter scale calibration sweep through `createTrainQueue`.                                                                                                                                                                                             |
| `TrainQueueTraceJob`            | interface | `{ job, options, signal? }`                                                                                                                                                            | Requests one per-token `traceHead` attribution through `createTrainQueue`.                                                                                                                                                                                                     |
| `TrainQueueSectionsJob`         | interface | `{ job, options, signal? }`                                                                                                                                                            | Requests one `traceSections` empirical-Fisher sensitivity attribution through `createTrainQueue`.                                                                                                                                                                              |
| `TrainQueueCheckpointJob`       | interface | `{ job, id, checkpoint, store?, signal? }`                                                                                                                                             | Requests one GGUF v3 checkpoint serialization and optional store write through `createTrainQueue`.                                                                                                                                                                             |
| `TrainQueueMergeGGUFJob`        | interface | `{ job, options, sink?, signal? }`                                                                                                                                                     | Requests one streaming GGUF merge through `createTrainQueue`.                                                                                                                                                                                                                  |
| `TrainQueueMergeSafetensorsJob` | interface | `{ job, options, sink?, signal? }`                                                                                                                                                     | Requests one streaming safetensors merge through `createTrainQueue`.                                                                                                                                                                                                           |
| `TrainQueueJob`                 | type      | `TrainQueueFinetuneJob \| TrainQueueCalibrateJob \| TrainQueueTraceJob \| TrainQueueSectionsJob \| TrainQueueCheckpointJob \| TrainQueueMergeGGUFJob \| TrainQueueMergeSafetensorsJob` | Discriminates every background training job accepted by `createTrainQueue`.                                                                                                                                                                                                    |
| `TrainQueueFinetuneResult`      | interface | `{ job, result }`                                                                                                                                                                      | Carries the result of a `TrainQueueFinetuneJob`.                                                                                                                                                                                                                               |
| `TrainQueueCalibrateResult`     | interface | `{ job, result }`                                                                                                                                                                      | Carries the result of a `TrainQueueCalibrateJob`.                                                                                                                                                                                                                              |
| `TrainQueueTraceResult`         | interface | `{ job, result }`                                                                                                                                                                      | Carries the result of a `TrainQueueTraceJob`.                                                                                                                                                                                                                                  |
| `TrainQueueSectionsResult`      | interface | `{ job, result }`                                                                                                                                                                      | Carries the result of a `TrainQueueSectionsJob`.                                                                                                                                                                                                                               |
| `TrainQueueCheckpointResult`    | interface | `{ job, id, bytes }`                                                                                                                                                                   | Carries the result of a `TrainQueueCheckpointJob`.                                                                                                                                                                                                                             |
| `TrainQueueMergeResult`         | interface | `{ job, bytes }`                                                                                                                                                                       | Carries the result of a `TrainQueueMergeGGUFJob` or `TrainQueueMergeSafetensorsJob`.                                                                                                                                                                                           |
| `TrainQueueResult`              | type      | `TrainQueueFinetuneResult \| TrainQueueCalibrateResult \| TrainQueueTraceResult \| TrainQueueSectionsResult \| TrainQueueCheckpointResult \| TrainQueueMergeResult`                    | Discriminates every result returned by `createTrainQueue`.                                                                                                                                                                                                                     |
| `TrainQueueOptions`             | interface | `{ pool, concurrency?, retries?, timeout?, store?, on?, error? }`                                                                                                                      | Configures `createTrainQueue`, composing `@orkestrel/worker`'s `createWorker` over pooled `{ backbone, backward }` training resources.                                                                                                                                         |
| `createTrainQueue`              | function  | `(options: TrainQueueOptions) => QueueInterface<TrainQueueJob, TrainQueueResult>`                                                                                                      | Creates a resource-backed background training queue over `@orkestrel/worker`'s `createWorker` composing pooled `{ backbone, backward }` resources for fine-tuning, adapter calibration, head and section tracing, checkpoint export, and streaming GGUF or safetensors merges. |

### Data cleaning, overlap, paired bootstrap, and checked correction

The provenance sidecar admission, word-shingle MinHash/LSH deduplication, contiguous word-window
sealed overlap scanner, cluster-aware paired bootstrap, and multi-round checked self-correction
contracts, defaults, guards, and helpers, from [`types.ts`](../src/core/types.ts),
[`constants.ts`](../src/core/constants.ts), [`validators.ts`](../src/core/validators.ts), and
[`helpers.ts`](../src/core/helpers.ts):

| Name                           | Kind      | Signature                                                                                                                                                     | Summary                                                                                                                                                                                                                                                                                  |
| ------------------------------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ProvenanceRow`                | interface | `{ prompt?, messages?, completion, group?, label?, provenance? }`                                                                                             | Carries one supervised fine-tuning row prior to provenance admission, where `provenance` can be supplied inline or paired from a sidecar ledger.                                                                                                                                         |
| `ProvenanceEntry`              | interface | `{ index, provenance }`                                                                                                                                       | Pairs one zero-based row index with its verified local provenance metadata in a sidecar ledger.                                                                                                                                                                                          |
| `ProvenanceResult`             | interface | `{ rows, paired, inline, sources }`                                                                                                                           | Carries fine-tuning rows admitted after sidecar provenance pairing and `checkRowProvenance` verification.                                                                                                                                                                                |
| `MinHashOptions`               | interface | `{ shingle?, permutations?, seed? }`                                                                                                                          | Configures seeded word-shingle MinHash signature generation.                                                                                                                                                                                                                             |
| `DeduplicateReason`            | type      | `'exact' \| 'near' \| 'group'`                                                                                                                                | Names why a fine-tuning row was dropped during exact and MinHash near-duplicate filtering.                                                                                                                                                                                               |
| `DeduplicateOptions`           | interface | `{ signature?, bands?, threshold?, atomic? }`                                                                                                                 | Configures exact and seeded MinHash/LSH near-duplicate filtering over fine-tuning rows.                                                                                                                                                                                                  |
| `DeduplicateDrop`              | interface | `{ index, match, reason, similarity }`                                                                                                                        | Carries the witness record for one row dropped by `deduplicateFinetuneRows`.                                                                                                                                                                                                             |
| `DeduplicateResult`            | interface | `{ rows, kept, dropped, exact, near, grouped }`                                                                                                               | Carries the deduplicated fine-tuning rows, kept indexes, drop witnesses, and drop counts returned by `deduplicateFinetuneRows`.                                                                                                                                                          |
| `SealedOverlapMatch`           | interface | `{ candidate, sealed, offset, shingle }`                                                                                                                      | Carries one exact contiguous normalized word-window overlap witness between a candidate text and a sealed text.                                                                                                                                                                          |
| `SealedOverlapResult`          | interface | `{ clean, window, scanned, indexed, flagged, matches }`                                                                                                       | Carries the structured findings returned by `scanSealedOverlap` without throwing on overlap.                                                                                                                                                                                             |
| `OverlapWitness`               | interface | `{ index, offset, shingle }`                                                                                                                                  | Carries one exact contiguous normalized word-window overlap witness matched inside an `OverlapIndex`.                                                                                                                                                                                    |
| `OverlapIndexOptions`          | interface | `{ window? }`                                                                                                                                                 | Configures an incremental normalized word-window overlap index (`createOverlapIndex`).                                                                                                                                                                                                   |
| `OverlapIndexInterface`        | interface | `{ window, count, add(), scan(), clear() }`                                                                                                                   | Indexes sealed or reference texts once and scans incoming candidate texts for exact word-window overlap.                                                                                                                                                                                 |
| `OverlapIndex`                 | class     | `new (options?: OverlapIndexOptions) => OverlapIndexInterface`                                                                                                | Indexes sealed or reference texts incrementally by contiguous normalized word windows and scans candidate texts for exact shingle overlaps.                                                                                                                                              |
| `MinHashMatch`                 | interface | `{ index, similarity }`                                                                                                                                       | Carries one near-duplicate match found inside a `MinHashIndex` above the Jaccard threshold.                                                                                                                                                                                              |
| `MinHashIndexOptions`          | interface | `{ signature?, bands?, threshold? }`                                                                                                                          | Configures an incremental MinHash/LSH near-duplicate index (`createMinHashIndex`).                                                                                                                                                                                                       |
| `MinHashIndexInterface`        | interface | `{ count, add(), query(), clear() }`                                                                                                                          | Indexes texts incrementally into locality-sensitive MinHash bands and queries verified near-duplicates.                                                                                                                                                                                  |
| `MinHashIndex`                 | class     | `new (options?: MinHashIndexOptions) => MinHashIndexInterface`                                                                                                | Indexes texts incrementally into locality-sensitive MinHash bands and queries verified near-duplicates above a Jaccard threshold.                                                                                                                                                        |
| `StaticVectorizerBuildOptions` | interface | `{ source, corpus, dimension?, vocabulary?, sifAlpha?, dropComponents?, whitenPower?, seed?, signal? }`                                                       | Configures offline construction of a quantized `"OSV1"` static word-embedding vectorizer from a GGUF base model's `token_embd.weight` tensor and a background text corpus.                                                                                                               |
| `StaticVectorizerBuildResult`  | interface | `{ bytes, words, dimension, eigenvalues, sourceWords }`                                                                                                       | Carries the packed `"OSV1"` static vectorizer binary artifact and build diagnostics produced by `buildStaticVectorizer`.                                                                                                                                                                 |
| `BootstrapOptions`             | interface | `{ groups?, resamples?, confidence?, seed?, permutations? }`                                                                                                  | Configures cluster-aware paired bootstrap confidence intervals and seeded label-shuffle null controls in `computePairedBootstrap`.                                                                                                                                                       |
| `BootstrapInterval`            | interface | `{ lower, upper, level }`                                                                                                                                     | Carries the percentile confidence interval bounds and confidence level of a paired bootstrap.                                                                                                                                                                                            |
| `BootstrapControl`             | interface | `{ delta, probability, seed }`                                                                                                                                | Carries one seeded paired label-shuffle null control reading produced alongside a paired bootstrap.                                                                                                                                                                                      |
| `BootstrapResult`              | interface | `{ delta, baseline, candidate, error, interval, probability, observations, clusters, control }`                                                               | Carries the paired mean delta, confidence interval, two-sided null probability, and seeded label-shuffle control returned by `computePairedBootstrap`.                                                                                                                                   |
| `CorrectionPrompt`             | interface | `{ prompt?, messages?, group?, label? }`                                                                                                                      | Carries one prompt row sampled during checked self-correction.                                                                                                                                                                                                                           |
| `CorrectionCandidate`          | interface | `{ index, completion, provenance? }`                                                                                                                          | Carries one sampled completion candidate paired with its prompt index and optional provenance.                                                                                                                                                                                           |
| `CorrectionFit`                | interface | `{ model, base }`                                                                                                                                             | Carries one refitted model paired with the pinned base model digest it was fitted from.                                                                                                                                                                                                  |
| `CorrectionKeep`               | interface | `{ expected, baseline?, wager?, limit?, predict }`                                                                                                            | Configures the keep-set regression gate (`countFlips` and `advanceFlipWager`) for checked self-correction.                                                                                                                                                                               |
| `CorrectionUnseen`             | interface | `{ baseline?, margin?, score }`                                                                                                                               | Configures the unseen evaluation slice gate for checked self-correction.                                                                                                                                                                                                                 |
| `CorrectionReason`             | type      | `'empty' \| 'wager' \| 'flips' \| 'unseen'`                                                                                                                   | Names why a checked self-correction round was rejected.                                                                                                                                                                                                                                  |
| `CorrectionRound`              | interface | `{ round, accepted, reason?, base, sampled, admitted, total, attempts?, recipe?, flips?, wager?, score?, delta?, model? }`                                    | Carries one round's audit record from `executeCheckedCorrection`.                                                                                                                                                                                                                        |
| `CorrectionOptions`            | interface | `{ base, initial, anchors, prompts, provenance, rounds, seed?, balance?, ratio?, recipes?, sample, check, fit, keep, unseen, signal? }`                       | Configures multi-round checked self-correction executed by `executeCheckedCorrection`.                                                                                                                                                                                                   |
| `CorrectionResult`             | interface | `{ model, base, baseline, score, rows, promotions, rounds }`                                                                                                  | Carries the final accepted model, cumulative admitted rows, scores, and per-round audit trail returned by `executeCheckedCorrection`.                                                                                                                                                    |
| `MINHASH_SHINGLE`              | const     | `5`                                                                                                                                                           | Holds the default contiguous normalized word-shingle width for `computeMinHashSignature`.                                                                                                                                                                                                |
| `MINHASH_PERMUTATIONS`         | const     | `64`                                                                                                                                                          | Holds the default hash permutation count for `computeMinHashSignature`.                                                                                                                                                                                                                  |
| `MINHASH_BANDS`                | const     | `16`                                                                                                                                                          | Holds the default locality-sensitive hashing band count for `deduplicateFinetuneRows`.                                                                                                                                                                                                   |
| `MINHASH_THRESHOLD`            | const     | `0.8`                                                                                                                                                         | Holds the default minimum Jaccard similarity treated as a near-duplicate by `deduplicateFinetuneRows`.                                                                                                                                                                                   |
| `MINHASH_SEED`                 | const     | `0`                                                                                                                                                           | Holds the default deterministic unsigned 32-bit seed for `computeMinHashSignature`.                                                                                                                                                                                                      |
| `OVERLAP_WINDOW`               | const     | `13`                                                                                                                                                          | Holds the default contiguous normalized word window length checked by `scanSealedOverlap`.                                                                                                                                                                                               |
| `BOOTSTRAP_RESAMPLES`          | const     | `1000`                                                                                                                                                        | Holds the default bootstrap resample count for `computePairedBootstrap`.                                                                                                                                                                                                                 |
| `BOOTSTRAP_CONFIDENCE`         | const     | `0.95`                                                                                                                                                        | Holds the default two-sided confidence level for `computePairedBootstrap`.                                                                                                                                                                                                               |
| `BOOTSTRAP_PERMUTATIONS`       | const     | `1000`                                                                                                                                                        | Holds the default cluster sign-flip permutation count for `computePairedBootstrap`.                                                                                                                                                                                                      |
| `BOOTSTRAP_SEED`               | const     | `0`                                                                                                                                                           | Holds the default deterministic unsigned 32-bit seed for `computePairedBootstrap`.                                                                                                                                                                                                       |
| `CORRECTION_SEED`              | const     | `0`                                                                                                                                                           | Holds the default deterministic unsigned 32-bit seed for `executeCheckedCorrection`.                                                                                                                                                                                                     |
| `isRowProvenance`              | function  | `(value: unknown) => value is RowProvenance`                                                                                                                  | Checks whether a value is a structurally valid `RowProvenance` record carrying non-empty `source`, `licence`, `generator`, `date`, and `digest` strings and no undeclared members.                                                                                                       |
| `isProvenanceEntry`            | function  | `(value: unknown) => value is ProvenanceEntry`                                                                                                                | Checks whether a value is a valid `ProvenanceEntry` pairing a non-negative integer `index` with a structurally valid `RowProvenance` record.                                                                                                                                             |
| `isMinHashOptions`             | function  | `(value: unknown) => value is MinHashOptions`                                                                                                                 | Checks whether a value is a valid `MinHashOptions` record: optional positive safe-integer `shingle` and `permutations`, and an optional unsigned 32-bit integer `seed`.                                                                                                                  |
| `isBootstrapOptions`           | function  | `(value: unknown) => value is BootstrapOptions`                                                                                                               | Checks whether a value is a valid `BootstrapOptions` record: optional `groups`, positive safe-integer `resamples` and `permutations`, `confidence` strictly inside `(0, 1)`, and unsigned 32-bit integer `seed`.                                                                         |
| `isCorrectionPrompt`           | function  | `(value: unknown) => value is CorrectionPrompt`                                                                                                               | Checks whether a value is a structurally valid `CorrectionPrompt` carrying either a string `prompt` or a non-empty `messages` array, plus optional non-empty `group` and `label` strings.                                                                                                |
| `isCorrectionCandidate`        | function  | `(value: unknown) => value is CorrectionCandidate`                                                                                                            | Checks whether a value is a structurally valid `CorrectionCandidate` carrying a non-negative safe-integer `index`, a string `completion`, and an optional valid `provenance` record.                                                                                                     |
| `extractNormalizedWords`       | function  | `(text: string) => readonly string[]`                                                                                                                         | Extracts lowercase Unicode-normalized alphanumeric word tokens from text.                                                                                                                                                                                                                |
| `buildWordShingleSet`          | function  | `(words: readonly string[], shingle: number) => ReadonlySet<string>`                                                                                          | Builds the deduplicated contiguous normalized word-shingle set of width `shingle` from normalized words.                                                                                                                                                                                 |
| `computeShingleJaccard`        | function  | `(left: ReadonlySet<string>, right: ReadonlySet<string>) => number`                                                                                           | Computes exact Jaccard similarity (`\|A ∩ B\| / \|A ∪ B\|`) between two word-shingle sets, returning `0` when either set is empty.                                                                                                                                                       |
| `createOverlapIndex`           | function  | `(options?: OverlapIndexOptions) => OverlapIndexInterface`                                                                                                    | Creates an incremental contiguous normalized word-window overlap index (`OverlapIndex`).                                                                                                                                                                                                 |
| `createMinHashIndex`           | function  | `(options?: MinHashIndexOptions) => MinHashIndexInterface`                                                                                                    | Creates an incremental locality-sensitive MinHash near-duplicate index (`MinHashIndex`).                                                                                                                                                                                                 |
| `admitProvenanceRows`          | function  | `(rows: readonly ProvenanceRow[], ledger?: readonly ProvenanceEntry[] \| string) => ProvenanceResult`                                                         | Admits supervised fine-tuning rows paired with inline or sidecar NDJSON provenance, verifying every record through `checkRowProvenance`.                                                                                                                                                 |
| `computeMinHashSignature`      | function  | `(text: string, options?: MinHashOptions) => Uint32Array`                                                                                                     | Computes a deterministic seeded word-shingle MinHash signature over normalized text.                                                                                                                                                                                                     |
| `deduplicateFinetuneRows`      | function  | `(rows: readonly FinetuneRow[], options?: DeduplicateOptions) => DeduplicateResult`                                                                           | Filters exact and seeded MinHash/LSH near-duplicate fine-tuning rows while preserving group integrity.                                                                                                                                                                                   |
| `scanSealedOverlap`            | function  | `(candidates: readonly string[], sealed: readonly string[], window?: number) => SealedOverlapResult`                                                          | Scans candidate texts for exact contiguous normalized word-window overlaps against sealed texts without throwing on overlap.                                                                                                                                                             |
| `computePairedBootstrap`       | function  | `(baseline: readonly number[], candidate: readonly number[], options?: BootstrapOptions) => BootstrapResult`                                                  | Computes a cluster-aware paired bootstrap delta, percentile confidence interval, two-sided null probability, and seeded label-shuffle control.                                                                                                                                           |
| `executeCheckedCorrection`     | function  | `<TModel = unknown, TLabel = string, TRecipe = undefined>(options: CorrectionOptions<TModel, TLabel, TRecipe>) => Promise<CorrectionResult<TModel, TRecipe>>` | Executes multi-round checked self-correction, sampling and checking candidates, refitting from the pinned base, enforcing optional per-round label balance and real-anchor shares, sweeping optional ordered fallback recipes, and gating each round on keep-set flips and unseen score. |

### Rewrite rules, preference optimization, and Wave `B2` closure

The Phase `6` Wave 3A/3B contracts verify rewrite candidates deterministically (`scanRewriteRules` and
`selectRewrite`), balance blind pairwise comparisons for judge head calibration (`buildPreferenceRows`
and `computePreferenceBias`), and drive reference-free `'orpo'` / `'simpo'` LoRA optimization inside
`Finetuner` (`computePreferenceScale` with analytical gradient multipliers using signed finite
non-zero `TokenSpan.scale`). In the sealed Qwen3.5-0.8B live WebGPU studies (`studies/rewrite/` and
`studies/preference/`), Wave 3A `F*` (`plain` LoRA) scored `40 / 40` `shipmentReword`, `108 / 160`
`permit` (`+28 / -0` against `80 / 160` base), `15 / 16` base prompt matches, and `25 / 40`
`shipmentVerdict` (`19` positive and `15` negative flips against `21 / 40` base; `15 / 240` negative
flips vs base overall while clearing `0 / 160` `permit`), while Wave 3B calibrated judge (`40 / 40`
agreement, `0` flips, `vsShuffled` and `vsLengthBaseline` `p = 0.000999`) and standalone `simpo`
(`P*`) achieved `31 / 40` held-out pair wins against `12 / 40` `base` and `12 / 40`
`simpo-shuffled` (`p = 0.000999`, `CI [+0.325, +0.625]`) with `0 / 240` standalone negative flips vs
base and `14 / 16` base prompt matches, and `exact-stack` (`F* + simpo@1`) scored `0 / 240` negative
flips against `F*`, `15 / 240` negative flips against `base`, `113 / 160` `permit`, `25 / 40`
`shipmentVerdict`, `40 / 40` `shipmentReword`, `0 / 40` stack pair agreement, `item11Triggered: false`,
and `state: "kept"`. In Wave `B2` (`b8bf13b`), `TB-18b` settled item `11` on **two separate adapters**
(`f-star.gguf` + `p-star.gguf`) and retired `preference-15/16/18/20` to `out` in `preference.md`,
`studies/correction/results.json` reached `promotions = 1` (`sFinal` verdict `0.50 -> 1.0`, `permit`
`+59 / -0`, `0 / 360` sealed `studies/holdout/` negative flips with `audit` `+190 / -0` and `freight`
`+12 / -0`), and `studies/decisions/results.json` verified frozen-weight `calibrateHead`
(`weightsPreserved = true`, `qwen35.permit` `0.6875 -> 0.8359` / ECE `0.3092 -> 0.0143`, `qwen35.audit`
`0.50 -> 0.8071` / ECE `0.50 -> 0.1478`). From [`types.ts`](../src/core/types.ts),
[`constants.ts`](../src/core/constants.ts), [`validators.ts`](../src/core/validators.ts), and
[`helpers.ts`](../src/core/helpers.ts):

| Name                          | Kind      | Signature                                                                                                                               | Summary                                                                                                                                                                         |
| ----------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RewriteRule`                 | type      | `'verify' \| 'ground' \| 'opener' \| 'hedge' \| 'question' \| 'length' \| 'repeat' \| 'copy'`                                           | Names one deterministic structural or verification rule a rewrite must pass.                                                                                                    |
| `RewriteReference`            | interface | `{ line, source, cues, values }`                                                                                                        | Carries the canonical reference strings one rewrite is checked against.                                                                                                         |
| `RewriteVerification`         | interface | `{ passed, unexpected }`                                                                                                                | Carries the caller's read-back verdict and ungrounded number count for one rewrite.                                                                                             |
| `RewriteRuleOptions`          | interface | `{ verify?, rules?, ratio?, window?, hedges?, signal? }`                                                                                | Configures deterministic rewrite rule scanning and selection (`scanRewriteRules` and `selectRewrite`).                                                                          |
| `RewriteRuleResult`           | interface | `{ passed, failed, words, ratio }`                                                                                                      | Carries deterministic rule findings for one rewrite candidate.                                                                                                                  |
| `RewriteSelection`            | interface | `{ index?, text?, passed, results }`                                                                                                    | Carries the shortest passing best-of-`k` rewrite choice among candidates.                                                                                                       |
| `RewriteSettings`             | interface | `{ words, source, rules, ratio, window, hedges, verify?, signal? }`                                                                     | Carries resolved rewrite rule defaults, reference counts, and verification callbacks.                                                                                           |
| `PreferenceChoice`            | type      | `'first' \| 'second'`                                                                                                                   | Names which of two shown rewrites a judge chose.                                                                                                                                |
| `PreferenceRow`               | interface | `{ context, first, second, choice, group, provenance }`                                                                                 | Carries one blind preference comparison between two distinct rule-passing texts (`first !== second`).                                                                           |
| `PreferenceComparison`        | interface | `{ forward, reverse, choice, lengths }`                                                                                                 | Carries a preference judge head's forward and reverse slot probabilities for one pair.                                                                                          |
| `PreferenceBiasResult`        | interface | `{ pairs, agreement, flips, rate, lean, longer, baseline }`                                                                             | Carries order-swap consistency, position lean, and length bias metrics over held-out preference pairs.                                                                          |
| `PreferenceLoss`              | type      | `'orpo' \| 'simpo'`                                                                                                                     | Names a supported reference-free pairwise preference loss objective.                                                                                                            |
| `FinetunerPreferenceOptions`  | type      | `{ readonly loss: 'orpo'; readonly weight?: number; } \| { readonly loss: 'simpo'; readonly beta?: number; readonly margin?: number; }` | Configures pairwise reference-free preference optimization inside `Finetuner`.                                                                                                  |
| `FinetunerPreferenceSettings` | type      | `{ readonly loss: 'orpo'; readonly weight: number; } \| { readonly loss: 'simpo'; readonly beta: number; readonly margin: number; }`    | Carries resolved reference-free preference optimization hyperparameters with defaults populated.                                                                                |
| `PreferenceScale`             | interface | `{ chosen, rejected, loss, margin }`                                                                                                    | Carries analytical gradient scales, pairwise loss, and margin computed for one preference pair.                                                                                 |
| `PreferenceState`             | type      | `'paired' \| 'chosen' \| 'judged' \| 'fitted' \| 'scaled' \| 'sealed' \| 'stacked' \| 'merged' \| 'kept' \| 'rejected'`                 | Names a preference adapter candidate's lifecycle state in `tests/fixtures/matrices/preference.md`.                                                                              |
| `REWRITE_RULES`               | const     | `readonly RewriteRule[]`                                                                                                                | Lists the deterministic rewrite rule names in canonical evaluation order.                                                                                                       |
| `REWRITE_HEDGES`              | const     | `readonly string[]`                                                                                                                     | Lists default hedge words and phrases refused by the rewrite `hedge` rule.                                                                                                      |
| `REWRITE_RATIO`               | const     | `1.5`                                                                                                                                   | Holds the default maximum candidate-to-reference word ratio for `scanRewriteRules`.                                                                                             |
| `REWRITE_WINDOW`              | const     | `8`                                                                                                                                     | Holds the default copied contiguous word-run threshold for `scanRewriteRules`.                                                                                                  |
| `PREFERENCE_CHOICES`          | const     | `readonly PreferenceChoice[]`                                                                                                           | Lists valid slot choice literals for blind preference pairs.                                                                                                                    |
| `PREFERENCE_LOSSES`           | const     | `readonly PreferenceLoss[]`                                                                                                             | Lists supported reference-free preference optimization loss objectives.                                                                                                         |
| `PREFERENCE_WEIGHT`           | const     | `0.1`                                                                                                                                   | Holds the default ORPO odds-ratio weighting coefficient (`lambda`).                                                                                                             |
| `PREFERENCE_BETA`             | const     | `2`                                                                                                                                     | Holds the default SimPO reward scaling factor (`beta`).                                                                                                                         |
| `PREFERENCE_MARGIN`           | const     | `0.5`                                                                                                                                   | Holds the default SimPO target reward margin (`gamma`).                                                                                                                         |
| `PREFERENCE_FLOOR`            | const     | `0.000001`                                                                                                                              | Holds the lower mean NLL clamp keeping ORPO `1 - P` numerically bounded away from zero.                                                                                         |
| `PREFERENCE_STATES`           | const     | `readonly PreferenceState[]`                                                                                                            | Lists canonical lifecycle states modeled in `tests/fixtures/matrices/preference.md`.                                                                                            |
| `isRewriteRule`               | function  | `(value: unknown) => value is RewriteRule`                                                                                              | Checks whether a value names a canonical deterministic rewrite rule.                                                                                                            |
| `isRewriteVerification`       | function  | `(value: unknown) => value is RewriteVerification`                                                                                      | Checks whether a value is a well-formed `RewriteVerification` read-back outcome.                                                                                                |
| `isPreferenceChoice`          | function  | `(value: unknown) => value is PreferenceChoice`                                                                                         | Checks whether a value names one of the two preference candidate slots (`'first'` or `'second'`).                                                                               |
| `isPreferenceRow`             | function  | `(value: unknown) => value is PreferenceRow`                                                                                            | Checks whether a value is a well-formed `PreferenceRow` carrying non-empty context/candidates/group, valid `choice`, and valid `provenance`.                                    |
| `isPreferenceComparison`      | function  | `(value: unknown) => value is PreferenceComparison`                                                                                     | Checks whether a value is a valid `PreferenceComparison` carrying bounded forward/reverse probabilities, reference choice, and non-negative integer word lengths.               |
| `isPreferenceLoss`            | function  | `(value: unknown) => value is PreferenceLoss`                                                                                           | Checks whether a value names a supported reference-free preference optimization loss (`'orpo'` or `'simpo'`).                                                                   |
| `isPreferenceState`           | function  | `(value: unknown) => value is PreferenceState`                                                                                          | Checks whether a value names a valid preference adapter lifecycle state.                                                                                                        |
| `resolveFinetunerPreference`  | function  | `(raw: unknown) => NonNullable<FinetunerSettings['preference']>`                                                                        | Validates and populates defaults for discriminated `FinetunerPreferenceOptions`.                                                                                                |
| `resolveRewriteOptions`       | function  | `(reference: RewriteReference, options?: RewriteRuleOptions) => RewriteSettings`                                                        | Validates `RewriteReference` and resolves `RewriteRuleOptions` defaults using `resolveOptions`.                                                                                 |
| `scanRewriteRules`            | function  | `(text: string, reference: RewriteReference, options?: RewriteRuleOptions) => Promise<RewriteRuleResult>`                               | Evaluates a candidate rewrite against deterministic structural rules and optional caller read-back verification without throwing on failing text.                               |
| `selectRewrite`               | function  | `(texts: readonly string[], reference: RewriteReference, options?: RewriteRuleOptions) => Promise<RewriteSelection>`                    | Selects the shortest rule-passing rewrite candidate (word count, then character count, then index).                                                                             |
| `renderPreferenceState`       | function  | `(context: string, first: string, second: string) => string`                                                                            | Formats a shared context and two ordered candidate completions into one judge head input state.                                                                                 |
| `buildPreferenceRows`         | function  | `(rows: readonly PreferenceRow[]) => readonly TrainerRow[]`                                                                             | Converts blind pairwise `PreferenceRow` judgments into order-balanced `TrainerRow` records keeping both `(first, second)` and `(second, first)` inside one shared `group` fold. |
| `computePreferenceBias`       | function  | `(comparisons: readonly PreferenceComparison[]) => PreferenceBiasResult`                                                                | Summarizes order-averaged preference agreement, slot-swap flips, slot-1 lean, length affinity, and best fixed-length baseline across paired forward and reverse judge readings. |
| `computePreferenceScale`      | function  | `(chosenLoss: number, rejectedLoss: number, options?: FinetunerOptions['preference']) => PreferenceScale`                               | Computes exact ORPO or SimPO pairwise loss, margin, and analytical backward multipliers `(chosen, rejected)` from current per-token mean negative log-likelihoods.              |

### Lexical shortcut auditing, bounded think traces, numeric grounding, and corpus admission

The `@orkestrel/interpret`-free lexical shortcut audit, bounded `<think>` trace formatter, unlabeled
numeric grounding verifier, and combined corpus admission helpers, from [`types.ts`](../src/core/types.ts),
[`constants.ts`](../src/core/constants.ts), [`validators.ts`](../src/core/validators.ts), and
[`helpers.ts`](../src/core/helpers.ts):

| Name                      | Kind      | Signature                                                                                                                                   | Summary                                                                                                                                                                                 |
| ------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ShortcutRow`             | interface | `{ text, positive, group? }`                                                                                                                | Carries one text example and binary class flag for `computeShortcutAudit`.                                                                                                              |
| `ShortcutOptions`         | interface | `{ steps?, rate?, penalty?, ceiling?, top? }`                                                                                               | Configures number-blind lexical shortcut classification inside `computeShortcutAudit`.                                                                                                  |
| `ShortcutSettings`        | interface | `{ steps, rate, penalty, ceiling, top }`                                                                                                    | Carries resolved shortcut classifier hyperparameters with defaults populated.                                                                                                           |
| `ShortcutFeature`         | interface | `{ token, weight }`                                                                                                                         | Carries one lexical n-gram token and its fitted classifier weight.                                                                                                                      |
| `ShortcutSplit`           | interface | `{ count, positive, negative, accuracy, groups }`                                                                                           | Carries evaluation accuracy and per-group rates for one split scored by `computeShortcutAudit`.                                                                                         |
| `ShortcutResult`          | interface | `{ count, vocabulary, settings, splits, passed, positive, negative }`                                                                       | Carries complete training, split, and ranked feature metrics from `computeShortcutAudit`.                                                                                               |
| `ThinkCompletionInput`    | interface | `{ trace, answer, open?, separator? }`                                                                                                      | Configures a bounded think-trace completion assembled by `renderThinkCompletion`.                                                                                                       |
| `GroundedRecordReason`    | type      | `(typeof GROUNDED_RECORD_REASONS)[number]`                                                                                                  | Names a deterministic fault reason reported by `scanGroundedRecord`.                                                                                                                    |
| `GroundedRecordFault`     | interface | `{ field, reason, value? }`                                                                                                                 | Carries one numeric grounding or abstain-null violation flagged by `scanGroundedRecord`.                                                                                                |
| `GroundedRecordInput`     | interface | `{ candidate, source, fields, flag?, tolerance?, counted? }`                                                                                | Configures unlabeled numeric grounding and abstain-null validation in `scanGroundedRecord`.                                                                                             |
| `GroundedRecordResult`    | interface | `{ valid, abstained, faults }`                                                                                                              | Carries grounding and abstain-null verification status from `scanGroundedRecord`.                                                                                                       |
| `CorpusSplit`             | interface | `{ name, texts, examples? }`                                                                                                                | Declares one held-out evaluation split checked for text overlap and optional lexical shortcuts.                                                                                         |
| `CorpusInput`             | interface | `{ rows, texts, splits, examples?, windows?, shortcut?, ledger? }`                                                                          | Configures combined provenance, cross-split overlap, and optional shortcut admission in `admitCorpus`.                                                                                  |
| `CorpusOverlap`           | interface | `{ split, exact, windows }`                                                                                                                 | Carries exact and windowed n-gram overlap counts between training texts and one evaluation split.                                                                                       |
| `CorpusResult`            | interface | `{ rows, provenance, overlaps, shortcut?, clean }`                                                                                          | Carries admitted fine-tuning rows, provenance summary, overlap counts, and optional shortcut verdict.                                                                                   |
| `SHORTCUT_STEPS`          | const     | `300`                                                                                                                                       | Holds default gradient-descent steps run by `computeShortcutAudit`.                                                                                                                     |
| `SHORTCUT_RATE`           | const     | `0.25`                                                                                                                                      | Holds default gradient-descent learning rate used by `computeShortcutAudit`.                                                                                                            |
| `SHORTCUT_PENALTY`        | const     | `0.01`                                                                                                                                      | Holds default L2 penalty weight used by `computeShortcutAudit`.                                                                                                                         |
| `SHORTCUT_CEILING`        | const     | `0.65`                                                                                                                                      | Holds default maximum allowed accuracy on evaluation splits in `computeShortcutAudit`.                                                                                                  |
| `SHORTCUT_TOP`            | const     | `8`                                                                                                                                         | Holds default top positive/negative lexical feature count kept by `computeShortcutAudit`.                                                                                               |
| `SHORTCUT_NUMBER_TOKEN`   | const     | `"<NUM>"`                                                                                                                                   | Holds placeholder token substituted for numeric literals by `extractShortcutFeatures`.                                                                                                  |
| `GROUNDED_TOLERANCE`      | const     | `0.000001`                                                                                                                                  | Holds default numeric comparison tolerance used by `matchesNumberMultiset` and `scanGroundedRecord`.                                                                                    |
| `GROUNDED_RECORD_FLAG`    | const     | `"abstain"`                                                                                                                                 | Holds default boolean abstain field key inspected by `scanGroundedRecord`.                                                                                                              |
| `GROUNDED_RECORD_REASONS` | const     | `readonly ["ungrounded", "nonnull", "nonfinite"]`                                                                                           | Lists closed fault reasons emitted by `scanGroundedRecord`.                                                                                                                             |
| `CORPUS_WINDOWS`          | const     | `readonly number[]`                                                                                                                         | Lists default token n-gram shingle windows scanned by `admitCorpus`.                                                                                                                    |
| `isShortcutRow`           | function  | `(value: unknown) => value is ShortcutRow`                                                                                                  | Checks whether a value is a valid lexical shortcut example row for `computeShortcutAudit`.                                                                                              |
| `isShortcutOptions`       | function  | `(value: unknown) => value is ShortcutOptions`                                                                                              | Checks whether a value is a valid `ShortcutOptions` configuration record.                                                                                                               |
| `isThinkCompletionInput`  | function  | `(value: unknown) => value is ThinkCompletionInput`                                                                                         | Checks whether a value is a valid bounded think-trace completion input (`ThinkCompletionInput`).                                                                                        |
| `isGroundedRecordReason`  | function  | `(value: unknown) => value is GroundedRecordReason`                                                                                         | Checks whether a value names a valid deterministic grounding fault reason.                                                                                                              |
| `isGroundedRecordInput`   | function  | `(value: unknown) => value is GroundedRecordInput`                                                                                          | Checks whether a value is a valid `GroundedRecordInput` record for `scanGroundedRecord`.                                                                                                |
| `isCorpusSplit`           | function  | `(value: unknown) => value is CorpusSplit`                                                                                                  | Checks whether a value is a valid held-out `CorpusSplit` descriptor.                                                                                                                    |
| `extractShortcutFeatures` | function  | `(text: string) => readonly string[]`                                                                                                       | Extracts distinct lowercased unigram and bigram tokens with numeric literals replaced by `SHORTCUT_NUMBER_TOKEN`.                                                                       |
| `resolveShortcutOptions`  | function  | `(options?: ShortcutOptions) => ShortcutSettings`                                                                                           | Resolves lexical shortcut classifier hyperparameters into complete defaults.                                                                                                            |
| `computeShortcutAudit`    | function  | `(training: readonly ShortcutRow[], splits: Readonly<Record<string, readonly ShortcutRow[]>>, options?: ShortcutOptions) => ShortcutResult` | Fits a deterministic L2-regularized number-blind logistic classifier on `training`, scores every split in `splits`, and checks whether split accuracies stay within `settings.ceiling`. |
| `renderThinkCompletion`   | function  | `(input: ThinkCompletionInput) => string`                                                                                                   | Formats a think-trace fine-tuning completion closing the think trace with `THINK_CLOSE` ahead of `answer` without emitting duplicate or nested think delimiters.                        |
| `matchesNumberMultiset`   | function  | `(actual: readonly number[], expected: readonly number[], tolerance?: number) => boolean`                                                   | Compares two finite numeric arrays as unordered multisets within `tolerance`.                                                                                                           |
| `scanGroundedRecord`      | function  | `(input: GroundedRecordInput) => GroundedRecordResult`                                                                                      | Verifies unlabeled numeric grounding and `flag: true => null` consistency across `fields` of a candidate record against numeric literals present in `source`.                           |
| `admitCorpus`             | function  | `(input: CorpusInput) => CorpusResult`                                                                                                      | Admits local-provenance fine-tuning rows while verifying zero cross-split exact or n-gram leakage and running the optional number-blind lexical shortcut gate.                          |

### Seeded bases, byte-level BPE tokenizers, and growth options

The seeded random `llama` base builder, deterministic byte-level BPE `tokenizer.json` trainer,
and function-preserving growth option contracts, from [`types.ts`](../src/core/types.ts),
[`constants.ts`](../src/core/constants.ts), and [`helpers.ts`](../src/core/helpers.ts):

| Name                                        | Kind      | Signature                                                                  | Summary                                                                                                                                                                |
| ------------------------------------------- | --------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INITIAL_DEVIATION`                         | const     | `0.02`                                                                     | Holds the default standard deviation of seeded weight noise in `buildInitialGGUF`, `growDimension`, and `growLayers`.                                                  |
| `STATIC_VECTORIZER_BUILD_MAGIC`             | const     | `827741007`                                                                | Holds the Little-Endian `"OSV1"` wire magic written by `buildStaticVectorizer`.                                                                                        |
| `STATIC_VECTORIZER_BUILD_VERSION`           | const     | `1`                                                                        | Holds the `"OSV1"` wire version written by `buildStaticVectorizer`.                                                                                                    |
| `STATIC_VECTORIZER_BUILD_HEADER_BYTES`      | const     | `24`                                                                       | Holds the fixed byte length of the `"OSV1"` wire header.                                                                                                               |
| `DEFAULT_STATIC_VECTORIZER_DIMENSION`       | const     | `256`                                                                      | Holds the default output embedding width produced by `buildStaticVectorizer`.                                                                                          |
| `DEFAULT_STATIC_VECTORIZER_VOCABULARY`      | const     | `32000`                                                                    | Holds the default maximum lowercase alpha vocabulary size packed by `buildStaticVectorizer`.                                                                           |
| `DEFAULT_STATIC_VECTORIZER_SIF_ALPHA`       | const     | `0.001`                                                                    | Holds the default Smooth Inverse Frequency smoothing constant `a`.                                                                                                     |
| `DEFAULT_STATIC_VECTORIZER_DROP_COMPONENTS` | const     | `2`                                                                        | Holds the default count of top principal components removed during anisotropy reduction.                                                                               |
| `DEFAULT_STATIC_VECTORIZER_WHITEN_POWER`    | const     | `0.5`                                                                      | Holds the default singular-value whitening exponent `sigma ** -whitenPower`.                                                                                           |
| `InitialGGUFOptions`                        | interface | `{ architecture, context, metadata?, seed, deviation? }`                   | Configures a seeded random `llama` base file with a tied embedding for `buildInitialGGUF`.                                                                             |
| `GrowDimensionOptions`                      | interface | `{ source, dimension, queries, groups, width, seed, deviation?, signal? }` | Configures a function-preserving residual-width growth of a tied `F32` `llama` file for `growDimension`.                                                               |
| `GrowLayersOptions`                         | interface | `{ source, layers, seed, deviation?, signal? }`                            | Configures appending identity decoder blocks to a tied `F32` `llama` file for `growLayers`.                                                                            |
| `TokenizerJSONOptions`                      | interface | `{ texts, vocabulary, specials? }`                                         | Configures deterministic byte-level BPE training into a `tokenizer.json` text for `buildTokenizerJSON`.                                                                |
| `buildTokenizerJSON`                        | function  | `(options: TokenizerJSONOptions) => string`                                | Trains a deterministic byte-level BPE vocabulary over input texts and formats a Hugging Face `tokenizer.json` string using the `smollm` pre-tokenizer.                 |
| `buildInitialGGUF`                          | function  | `(options: InitialGGUFOptions) => Uint8Array<ArrayBuffer>`                 | Builds a deterministic GGUF v3 `F32` base file for a tied `llama` architecture with unit normalization weights and Box-Muller Gaussian `N(0, deviation)` weight noise. |

### Node face

The Node adapters, published through `@orkestrel/train/server`, from
[`helpers.ts`](../src/server/helpers.ts), [`types.ts`](../src/server/types.ts),
[`factories.ts`](../src/server/factories.ts), and
[`FileCheckpointStore.ts`](../src/server/stores/FileCheckpointStore.ts):

| Name                         | Kind      | Signature                                                                                    | Summary                                                                                                                                                                                           |
| ---------------------------- | --------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `readRowFile`                | function  | `(path: string \| URL, signal?: AbortSignal) => Promise<readonly TrainerRow[]>`              | Reads training rows from an NDJSON file, one row per line.                                                                                                                                        |
| `writeHeadFile`              | function  | `(directory: string, bytes: Uint8Array<ArrayBuffer>) => Promise<string>`                     | Writes a head file into a directory under its content name, and returns its path.                                                                                                                 |
| `buildFileByteSink`          | function  | `(handle: FileHandle) => ByteSinkInterface`                                                  | Wraps an open Node `FileHandle` as a `ByteSinkInterface` that writes each chunk sequentially and closes the handle at most once on `close` or `abort`.                                            |
| `writeMergedFile`            | function  | `(path: string, chunks: AsyncIterable<Uint8Array>, signal?: AbortSignal) => Promise<string>` | Streams an async iterable of byte chunks into an exclusive temporary `.part` file beside `path`, atomically renames it over `path` on completion, and removes the `.part` file on error or abort. |
| `writeMergedSafetensorsFile` | function  | `(path: string, options: MergeSafetensorsOptions) => Promise<string>`                        | Streams an adapter- or section-merged safetensors file to `path` atomically through an exclusive `.part` file.                                                                                    |
| `writeMergedGGUFFile`        | function  | `(path: string, options: MergeGGUFOptions) => Promise<string>`                               | Streams an adapter- or section-merged GGUF v3 file to `path` atomically through an exclusive `.part` file.                                                                                        |
| `FileCheckpointStoreOptions` | interface | `{ directory }`                                                                              | Configures a filesystem-backed checkpoint store.                                                                                                                                                  |
| `FileCheckpointStore`        | class     | `new (options: FileCheckpointStoreOptions) => CheckpointStoreInterface`                      | Persists training checkpoints as atomic GGUF v3 files in a local directory.                                                                                                                       |
| `createFileCheckpointStore`  | function  | `(options: FileCheckpointStoreOptions) => CheckpointStoreInterface`                          | Creates a filesystem-backed checkpoint store over a local directory.                                                                                                                              |

### Browser face

The browser adapters, published through `@orkestrel/train/browser`, from
[`helpers.ts`](../src/browser/helpers.ts), [`constants.ts`](../src/browser/constants.ts),
[`types.ts`](../src/browser/types.ts), [`factories.ts`](../src/browser/factories.ts), and
[`IndexedDBCheckpointStore.ts`](../src/browser/stores/IndexedDBCheckpointStore.ts):

| Name                              | Kind      | Signature                                                                                              | Summary                                                                                                                               |
| --------------------------------- | --------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `readRowStream`                   | function  | `(source: Blob \| ReadableStream<Uint8Array>, signal?: AbortSignal) => Promise<readonly TrainerRow[]>` | Reads training rows from NDJSON bytes a page holds: a `Blob`, such as a `File` from an input, or a byte stream, such as a fetch body. |
| `readStreamText`                  | function  | `(stream: ReadableStream<Uint8Array>, signal?: AbortSignal) => Promise<string>`                        | Reads a byte stream to the end as UTF-8 text.                                                                                         |
| `readStreamBytes`                 | function  | `(stream: ReadableStream<Uint8Array>, signal?: AbortSignal) => Promise<Uint8Array<ArrayBuffer>>`       | Reads a byte stream to the end as raw bytes.                                                                                          |
| `readCheckpointStream`            | function  | `(source: Blob \| ReadableStream<Uint8Array>, options?: CheckpointReadOptions) => Promise<Checkpoint>` | Reads and validates a GGUF v3 training checkpoint from a browser `Blob`, `File`, or `ReadableStream`.                                 |
| `buildHeadFile`                   | function  | `(bytes: Uint8Array<ArrayBuffer>) => Promise<File>`                                                    | Builds the `File` a page hands back for a head file, named by its content.                                                            |
| `buildCheckpointFile`             | function  | `(bytes: Uint8Array<ArrayBuffer>, id?: string) => Promise<File>`                                       | Builds the `File` a page hands back for a checkpoint GGUF file, named by an explicit identifier or its SHA-256 content digest.        |
| `buildByteStream`                 | function  | `(chunks: AsyncIterable<Uint8Array<ArrayBuffer>>) => ReadableStream<Uint8Array<ArrayBuffer>>`          | Wraps an async iterable of byte chunks as a pull-driven browser `ReadableStream`.                                                     |
| `streamMergedSafetensors`         | function  | `(options: MergeSafetensorsOptions) => ReadableStream<Uint8Array<ArrayBuffer>>`                        | Streams an adapter- or section-merged safetensors file in the browser as a pull-driven `ReadableStream`.                              |
| `streamMergedGGUF`                | function  | `(options: MergeGGUFOptions) => ReadableStream<Uint8Array<ArrayBuffer>>`                               | Streams an adapter- or section-merged GGUF v3 file in the browser as a pull-driven `ReadableStream`.                                  |
| `buildMergedSafetensorsFile`      | function  | `(options: MergeSafetensorsOptions, name?: string) => Promise<File>`                                   | Builds a browser `File` containing adapter- or section-merged safetensors bytes assembled from `mergeSafetensors`.                    |
| `HEAD_FILE_TYPE`                  | const     | `"application/octet-stream"`                                                                           | Holds the media type of a head file a page receives.                                                                                  |
| `CHECKPOINT_FILE_TYPE`            | const     | `"application/octet-stream"`                                                                           | Holds the media type of a checkpoint file a page receives.                                                                            |
| `SAFETENSORS_FILE_TYPE`           | const     | `"application/octet-stream"`                                                                           | Holds the media type of a merged safetensors file a page receives.                                                                    |
| `SAFETENSORS_FILE_NAME`           | const     | `"model.safetensors"`                                                                                  | Holds the default file name assigned by `buildMergedSafetensorsFile` when no name is supplied.                                        |
| `CHECKPOINT_DATABASE_NAME`        | const     | `"orkestrel-train-checkpoints"`                                                                        | Holds the default IndexedDB database name used by `IndexedDBCheckpointStore`.                                                         |
| `CHECKPOINT_STORE_NAME`           | const     | `"checkpoints"`                                                                                        | Holds the IndexedDB object store name holding checkpoint records.                                                                     |
| `CHECKPOINT_STORES`               | const     | `Readonly<{ checkpoints: Readonly<{ path: "id"; }>; }>`                                                | Holds the `@orkestrel/indexeddb` store schema for browser checkpoint persistence.                                                     |
| `IndexedDBCheckpointStoreOptions` | interface | `{ name? }`                                                                                            | Configures an IndexedDB-backed checkpoint store.                                                                                      |
| `IndexedDBCheckpointStore`        | class     | `new (options?: IndexedDBCheckpointStoreOptions) => CheckpointStoreInterface`                          | Persists training checkpoints in browser IndexedDB through `@orkestrel/indexeddb`.                                                    |
| `createIndexedDBCheckpointStore`  | function  | `(options?: IndexedDBCheckpointStoreOptions) => CheckpointStoreInterface`                              | Creates an IndexedDB-backed checkpoint store for browser persistence.                                                                 |

## Methods

The public methods of each behavioral interface, one table per type. The `Trainer` class implements
`TrainerInterface` and exposes exactly its method. The `SerialFitter` and `ThreadFitter` classes
implement `FitterInterface`, expose exactly its methods, and each carries its own table. The
`FileCheckpointStore` and `IndexedDBCheckpointStore` classes implement `CheckpointStoreInterface` and
expose exactly its methods.

#### `TrainerInterface`

| Method    | Returns                  | Summary                                                                              |
| --------- | ------------------------ | ------------------------------------------------------------------------------------ |
| `execute` | `Promise<TrainerResult>` | Embeds the rows, cross-validates, fits, and calibrates a head, and returns its file. |

#### `FinetunerInterface`

| Method    | Returns                    | Summary                                                                                                                                |
| --------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `execute` | `Promise<FinetunerResult>` | Executes the configured fine-tuning run, resuming from a checkpoint when requested, and returns the exported adapter or section patch. |

#### `Finetuner`

| Method    | Returns                    | Summary                                                                                                                                                                     |
| --------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `execute` | `Promise<FinetunerResult>` | Executes the configured fine-tuning run, resuming from a checkpoint when configured, and returns the exported immutable weights, GGUF v3 bytes, counters, and step history. |

#### `FitterInterface`

| Method    | Returns                           | Summary                                                     |
| --------- | --------------------------------- | ----------------------------------------------------------- |
| `start`   | `Promise<void>`                   | Takes the rows every later fit reads.                       |
| `fit`     | `Promise<readonly HeadWeights[]>` | Fits one head per job and returns the heads in job order.   |
| `destroy` | `Promise<void>`                   | Releases what the fitter holds; a second call does nothing. |

#### `SerialFitter`

| Method    | Returns                           | Summary                                                   |
| --------- | --------------------------------- | --------------------------------------------------------- |
| `start`   | `Promise<void>`                   | Takes the rows every later fit reads.                     |
| `fit`     | `Promise<readonly HeadWeights[]>` | Fits one head per job and returns the heads in job order. |
| `destroy` | `Promise<void>`                   | Releases the rows; a second call does nothing.            |

#### `ThreadFitter`

| Method    | Returns                           | Summary                                                                      |
| --------- | --------------------------------- | ---------------------------------------------------------------------------- |
| `start`   | `Promise<void>`                   | Copies the rows into shared memory and starts the host's workers on them.    |
| `fit`     | `Promise<readonly HeadWeights[]>` | Fits one head per job across the workers and returns the heads in job order. |
| `destroy` | `Promise<void>`                   | Halts the workers and destroys the host; a second call does nothing.         |

#### `CheckpointStoreInterface`

| Method   | Returns                                 | Summary                                                                    |
| -------- | --------------------------------------- | -------------------------------------------------------------------------- |
| `save`   | `Promise<void>`                         | Writes a checkpoint entry under its own identifier.                        |
| `load`   | `Promise<CheckpointEntry \| undefined>` | Loads a stored checkpoint entry by identifier, or `undefined` when absent. |
| `has`    | `Promise<boolean>`                      | Checks whether a checkpoint identifier is present in the store.            |
| `list`   | `Promise<readonly string[]>`            | Lists the stored checkpoint identifiers in ascending order.                |
| `remove` | `Promise<void>`                         | Deletes a checkpoint entry by identifier; a missing identifier is a no-op. |
| `clear`  | `Promise<void>`                         | Deletes every stored checkpoint entry.                                     |

#### `FileCheckpointStore`

| Method   | Returns                                 | Summary                                                                     |
| -------- | --------------------------------------- | --------------------------------------------------------------------------- |
| `save`   | `Promise<void>`                         | Writes a checkpoint entry atomically under its validated identifier.        |
| `load`   | `Promise<CheckpointEntry \| undefined>` | Loads a stored checkpoint entry by identifier, or `undefined` when absent.  |
| `has`    | `Promise<boolean>`                      | Checks whether a checkpoint identifier is present in the store.             |
| `list`   | `Promise<readonly string[]>`            | Lists the stored checkpoint identifiers in ascending order.                 |
| `remove` | `Promise<void>`                         | Deletes a stored checkpoint by identifier; a missing identifier is a no-op. |
| `clear`  | `Promise<void>`                         | Deletes every stored checkpoint in the store directory.                     |

#### `IndexedDBCheckpointStore`

| Method   | Returns                                 | Summary                                                                     |
| -------- | --------------------------------------- | --------------------------------------------------------------------------- |
| `save`   | `Promise<void>`                         | Writes a checkpoint entry into IndexedDB under its validated identifier.    |
| `load`   | `Promise<CheckpointEntry \| undefined>` | Loads a stored checkpoint entry by identifier, or `undefined` when absent.  |
| `has`    | `Promise<boolean>`                      | Checks whether a checkpoint identifier is present in the store.             |
| `list`   | `Promise<readonly string[]>`            | Lists the stored checkpoint identifiers in ascending order.                 |
| `remove` | `Promise<void>`                         | Deletes a stored checkpoint by identifier; a missing identifier is a no-op. |
| `clear`  | `Promise<void>`                         | Deletes every stored checkpoint from IndexedDB.                             |

#### `ByteSinkInterface`

| Method  | Returns                 | Summary                                                      |
| ------- | ----------------------- | ------------------------------------------------------------ |
| `write` | `Promise<void> \| void` | Writes one byte chunk to the sink.                           |
| `close` | `Promise<void> \| void` | Finalizes the sink after the last chunk is written.          |
| `abort` | `Promise<void> \| void` | Aborts and releases the sink after an error or cancellation. |

#### `OverlapIndexInterface`

| Method  | Returns                     | Summary                                                                                              |
| ------- | --------------------------- | ---------------------------------------------------------------------------------------------------- |
| `add`   | `number`                    | Indexes every `window`-word shingle of `text` under the next insertion index and returns that index. |
| `scan`  | `readonly OverlapWitness[]` | Scans `text` against indexed shingles and returns structured overlap witnesses.                      |
| `clear` | `void`                      | Clears all indexed texts and shingles and resets `count` to zero.                                    |

#### `OverlapIndex`

| Method  | Returns                     | Summary                                                                                              |
| ------- | --------------------------- | ---------------------------------------------------------------------------------------------------- |
| `add`   | `number`                    | Indexes every `window`-word shingle of `text` under the next insertion index and returns that index. |
| `scan`  | `readonly OverlapWitness[]` | Scans `text` against indexed shingles and returns structured overlap witnesses.                      |
| `clear` | `void`                      | Clears all indexed texts and shingles and resets `count` to zero.                                    |

#### `MinHashIndexInterface`

| Method  | Returns                   | Summary                                                                                                             |
| ------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `add`   | `number`                  | Indexes `text` under its MinHash LSH bands and verified shingle set, returning its insertion index.                 |
| `query` | `readonly MinHashMatch[]` | Queries indexed texts sharing any LSH band bucket with `text` and returns verified matches at or above `threshold`. |
| `clear` | `void`                    | Clears all indexed texts, LSH buckets, and shingles and resets `count` to zero.                                     |

#### `MinHashIndex`

| Method  | Returns                   | Summary                                                                                                             |
| ------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `add`   | `number`                  | Indexes `text` under its MinHash LSH bands and verified shingle set, returning its insertion index.                 |
| `query` | `readonly MinHashMatch[]` | Queries indexed texts sharing any LSH band bucket with `text` and returns verified matches at or above `threshold`. |
| `clear` | `void`                    | Clears all indexed texts, LSH buckets, and shingles and resets `count` to zero.                                     |

## Tests

The proofs behind this guide, by subject:

- [`tests/guides.test.ts`](../tests/guides.test.ts): the parity of this guide with the source, and
  the executed flagship fences.
- [`tests/src/core/trainers/Trainer.test.ts`](../tests/src/core/trainers/Trainer.test.ts): the
  fits, the held fold, the calibration on held rows alone, the penalty choice, the refusals, the
  cancel, and the round trip through `@orkestrel/infer`'s judge.
- [`tests/src/core/finetuners/Finetuner.test.ts`](../tests/src/core/finetuners/Finetuner.test.ts):
  20-step loss convergence on tiny Llama and Qwen3.5 bases, base SHA-256 immutability, static
  surgical and LISA rotating section retraining, bit-exact 10 vs 5+5 resume across modes,
  `ChatTemplate` and `@orkestrel/template` prompt loss masking, and planted negative controls.
- [`tests/src/core/factories.test.ts`](../tests/src/core/factories.test.ts): `createFinetuner` and
  `createTrainQueue` over `@orkestrel/worker` with `pause`/`resume`, `AbortSignal` resource release,
  idempotent `destroy()`, and the ignored-signal negative control.
- [`tests/src/core/indexes/OverlapIndex.test.ts`](../tests/src/core/indexes/OverlapIndex.test.ts):
  incremental `OverlapIndex` lifecycle, shingle witness ordering, and invalid-window refusals.
- [`tests/src/core/indexes/MinHashIndex.test.ts`](../tests/src/core/indexes/MinHashIndex.test.ts):
  incremental `MinHashIndex` near-duplicate recall, deterministic ordering, and invalid-option
  refusals.
- [`tests/src/core/helpers.test.ts`](../tests/src/core/helpers.test.ts): the settings, the folds
  and group-preserving fold checks, the class weights, the gradients against their definitions, the
  AUC, the operating table, the calibration, the digests, the NDJSON row reader, the rows and the
  labels read from recorded judgments, per-token head tracing, flip and change counts, provenance
  checks, `checkRowLicence`, streaming NDJSON/CSV/provenance row readers, conversation-row
  collection, the GGUF v3 checkpoint codec, Adam steps, explicit generator steps, PEFT and GGUF LoRA
  bijection (`C7` rectangular rank-4 round-trips, 4B value-head permutation, and planted negative
  controls), and streaming `mergeSafetensors` and `mergeGGUF`.
- [`tests/src/core/integration.test.ts`](../tests/src/core/integration.test.ts): judgments that
  stored conversations recorded, a reviewer's corrections included, read as rows that train a head
  `@orkestrel/infer`'s judge answers with; a head on a two-block Qwen3.5 base at a depth ending on its Gated
  DeltaNet block and one ending on its attention block; paired reason-record prefix tracing;
  bit-exact Adam resume after GGUF v3 checkpoint serialization; and the `provenance.md`,
  `checkpoint.md`, `adapterFormat.md`, `trainer.md`, and `preference.md` decision matrices verified against
  `@orkestrel/reason` with planted negative controls.
- [`tests/studies/rewrite.test.ts`](../tests/studies/rewrite.test.ts): Wave 3A composite `verifyRewriteComposite`
  calibration (`0` false rejections, `0` false passes) and sealed `F*` local rewrite study checks.
- [`tests/studies/preference.test.ts`](../tests/studies/preference.test.ts): Wave 3B 120/40 dataset hygiene,
  non-unit length ratio, `repeat`/`length`/`copy` negative controls, runtime `preference.md` transition
  parity (`evaluatePreferenceTransition`), and sealed `P*` SimPO promotion checks.
- [`tests/src/core/fitters/SerialFitter.test.ts`](../tests/src/core/fitters/SerialFitter.test.ts):
  the serial fits against the one-sum baseline, the owned copy of the rows, and the refusals.
- [`tests/src/core/fitters/ThreadFitter.test.ts`](../tests/src/core/fitters/ThreadFitter.test.ts):
  the shared setup a host receives, and the refusals before and after the host starts.
- [`tests/src/server/integration.test.ts`](../tests/src/server/integration.test.ts): the threaded
  fits and the threaded trainer byte-identical to the serial ones at 1, 2, 3, and 7 Node workers,
  on the Llama base and on the Qwen3.5 base, the completion-order control, the abort mid-batch,
  a refused host start, bit-exact Adam resume through `FileCheckpointStore`, and the full Node
  `checkpoint.md` lifecycle matrix.
- [`tests/src/browser/integration.test.ts`](../tests/src/browser/integration.test.ts): the `HOST`
  refusal on a page that is not cross-origin isolated, and a head on the Qwen3.5 base in Chromium
  whose features and fitted weights equal Node's bit for bit, loaded and answering through `@orkestrel/infer`'s
  judge, alongside bit-exact Adam resume through `IndexedDBCheckpointStore` and browser streams. Its
  calibration can differ from Node's in the last bits, so the head file's digest can too.
- [`tests/src/core/validators.test.ts`](../tests/src/core/validators.test.ts): the row, checkpoint identifier, mode, target, and checkpoint guards.
- [`tests/src/server/helpers.test.ts`](../tests/src/server/helpers.test.ts): NDJSON files and
  head-file writes.
- [`tests/src/server/stores/FileCheckpointStore.test.ts`](../tests/src/server/stores/FileCheckpointStore.test.ts):
  atomic `.part` writes, lifecycle operations, identifier validation, and abort cleanup on Node.
- [`tests/src/server/factories.test.ts`](../tests/src/server/factories.test.ts): `createFileCheckpointStore`.
- [`tests/src/browser/helpers.test.ts`](../tests/src/browser/helpers.test.ts): Blobs, byte
  streams, raw byte reads, checkpoint streams, and the head and checkpoint `File` builders.
- [`tests/src/browser/stores/IndexedDBCheckpointStore.test.ts`](../tests/src/browser/stores/IndexedDBCheckpointStore.test.ts):
  `HOST` availability refusal, lifecycle operations, identifier validation, and abort handling in Chromium IndexedDB.
- [`tests/src/browser/factories.test.ts`](../tests/src/browser/factories.test.ts): `createIndexedDBCheckpointStore`.
- [`tests/services/models/merged.test.ts`](../tests/services/models/merged.test.ts) and
  [`tests/studies/mergedOllama.test.ts`](../tests/studies/mergedOllama.test.ts): Ollama-free streaming
  merged GGUF checks (`qwen3.5:0.8b` under a 512 MiB merge RSS ceiling and `smollm2:135m-instruct-q8_0`
  matching `@orkestrel/infer`'s dynamic `Backbone + Adapter` logits with a `scale: 0` control), plus
  opt-in live isolated `ollama.exe` `0.40.19` serving (`C8`).

### Building a static vectorizer

Pack a GGUF base model's `token_embd.weight` rows and a background corpus into a deterministic Little-Endian `"OSV1"` static word-embedding vectorizer buffer:

```ts
import { MemorySource } from '@orkestrel/infer'
import { buildStaticVectorizer } from '@orkestrel/train'

const artifact = await buildStaticVectorizer({
	source: new MemorySource(ggufBytes),
	corpus: ['valve pressure sensor reading', 'ledger invoice audit balance'],
	dimension: 256,
	vocabulary: 32000,
	dropComponents: 2,
	whitenPower: 0.5,
	seed: 1,
})
artifact.words // count of lowercase alpha words stored
```

## See also

The guides of the packages this one builds on, in their repositories: see
[the `@orkestrel/infer` guide](https://github.com/orkestrel/infer/blob/main/guides/infer.md) for
the backbone, the head file, and the judge,
[the `@orkestrel/agent` guide](https://github.com/orkestrel/agent/blob/main/guides/agent.md) for
`JudgeQuestion` and the judge contract,
[the `@orkestrel/contract` guide](https://github.com/orkestrel/contract/blob/main/guides/contract.md)
for `seededRandom` and the guards, and
[the `@orkestrel/ndjson` guide](https://github.com/orkestrel/ndjson/blob/main/guides/ndjson.md) for
the row parser.

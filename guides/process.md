# Process

> A typed child-process toolkit in tiers: the supervised `Process` with framed stdout lines and a
> writable stdin channel, the byte-oriented `Duplex`, the buffered `execute` and `executeSync`
> runs, the fire-and-forget `detach`, and the keyed `ProcessManager` registry, none of them spawning
> through a shell.

`Process` holds its framed lines under a bounded backlog, keeps a byte-bounded stderr tail as
`evidence` beside a live `stderr` event, publishes a typed lifecycle emitter, and ends every
observation channel at one terminal moment through a bounded termination. `Duplex` publishes one
owned `Uint8Array` per stdout chunk instead, with an `end` that closes stdin without terminating
anything and the child's own `ended` beside the terminal `exit`. A buffered run settles with an
`ExecuteResult` carrying the captured output and the exit, while a detached child owns no stdio and
is unreferenced, so nothing in this process observes its outcome. `ProcessManager` launches and
stops its children by id and reports each moment through its own emitter. An argument a batch
target could corrupt is refused rather than passed, so a metacharacter in an argument is data
rather than syntax. The host-independent contracts, errors, constants, and types ship from
`@orkestrel/process`, and the Node implementations and Node-side contracts from
`@orkestrel/process/server`. Source: [`src/core`](../src/core) (the contracts) and
[`src/server`](../src/server) (the Node engine).

## Surface

The tiers divide by lifetime. Reach for `Process` when you need the live stream, the stdin
channel, or the lifecycle events. Reach for `Duplex` when the child speaks a protocol and you need
its exact bytes rather than framed lines. Reach for `execute` or `executeSync` when you want the
buffered output and the exit in one call. Reach for `ProcessManager` when you supervise several
children by id.

### Supervise a child and read its lines

Spawn a supervised child from `@orkestrel/process/server`, read its framed lines, and await its exit:

```ts
import { createProcess } from '@orkestrel/process/server'

const child = createProcess({
	command: { file: 'node', arguments: ['-e', 'console.log("ready"); console.log("done")'] },
	workspace: process.cwd(),
	grace: 5_000, // POSIX only: the window between SIGTERM and SIGKILL
})

const lines: string[] = []
for await (const line of child.lines) lines.push(line)
lines // ['ready', 'done']

const exit = await child.exit
exit.code // 0
await child.destroy()
```

### Factories

The interface-oriented constructors, from `@orkestrel/process/server`.

| Name                   | Kind     | Signature                                                      | Summary                                                                                                                                                                                        |
| ---------------------- | -------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createProcess`        | function | `(options: ProcessOptions) => ProcessInterface`                | Creates one supervised child process and returns it as a `ProcessInterface`, so a caller holds the published contract rather than the `Process` class.                                         |
| `createDuplex`         | function | `(options: DuplexOptions) => DuplexInterface`                  | Creates one raw byte duplex over a supervised child process and returns it as a `DuplexInterface`, so a caller holds the published contract rather than the `Duplex` class.                    |
| `createProcessManager` | function | `(options?: ProcessManagerOptions) => ProcessManagerInterface` | Creates one empty keyed registry of supervised child processes and returns it as a `ProcessManagerInterface`, so a caller holds the published contract rather than the `ProcessManager` class. |

### Spawns

The one-shot and fire-and-forget spawns, from `@orkestrel/process/server`.

| Name          | Kind     | Signature                                                                       | Summary                                                                                      |
| ------------- | -------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `execute`     | function | `(command: ProcessCommand, options?: ExecuteOptions) => Promise<ExecuteResult>` | Runs one command to completion, buffering its output, and settles with the outcome.          |
| `executeSync` | function | `(command: ProcessCommand, options?: ExecuteSyncOptions) => ExecuteResult`      | Runs one command to completion synchronously, buffering its output, and returns the outcome. |
| `detach`      | function | `(command: ProcessCommand, options?: DetachOptions) => void`                    | Spawns one command as a detached process and returns without waiting for it.                 |

### Classes

The classes a factory constructs and the `Supervisor` and `ProcessExecution` engines a consumer
constructs directly, from `@orkestrel/process/server`, and the error type from `@orkestrel/process`.

| Name               | Kind  | Signature                                                                              | Summary                                                                                                                                          |
| ------------------ | ----- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Process`          | class | `new (options: ProcessOptions) => ProcessInterface`                                    | Supervises one child, frames its standard output into lines under a bounded backlog, and keeps every observation channel aligned at termination. |
| `Duplex`           | class | `new (options: DuplexOptions) => DuplexInterface`                                      | Supervises one child and publishes its standard output as raw bytes.                                                                             |
| `Supervisor`       | class | `new (options: ProcessOptions, face: SupervisorFace) => SupervisorInterface`           | Supervises one child process and reports each lifecycle moment to the face composing it.                                                         |
| `ProcessExecution` | class | `new (command: ProcessCommand, options?: ExecuteOptions) => ProcessExecutionInterface` | Owns the child, capture, cancellation, and terminal state of one buffered execution.                                                             |
| `ProcessManager`   | class | `new (options?: ProcessManagerOptions) => ProcessManagerInterface`                     | Launches supervised children under caller-chosen ids, evicts each one as it settles, and destroys every live child on teardown.                  |
| `ProcessError`     | class | `new (message: string, options: ProcessErrorOptions) => ProcessError`                  | Represents a child-process failure with a stable machine-readable category.                                                                      |

### Guards

The total guard, from `@orkestrel/process`.

| Name             | Kind     | Signature                                   | Summary                                              |
| ---------------- | -------- | ------------------------------------------- | ---------------------------------------------------- |
| `isProcessError` | function | `(value: unknown) => value is ProcessError` | Checks whether an unknown value is a `ProcessError`. |

### Error factories

The constructors for each failure category, from `@orkestrel/process`.

| Name                   | Kind     | Signature                                                  | Summary                                                                                                       |
| ---------------------- | -------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `createDuplicateError` | function | `(id: string) => ProcessError`                             | Creates the `duplicate`-coded failure raised when a manager launch reuses a live id.                          |
| `createProtocolError`  | function | `(id: string) => ProcessError`                             | Creates the `protocol`-coded failure raised when a launch is attempted on a registry that is being destroyed. |
| `createInvalidError`   | function | `(subject: string, value: unknown) => ProcessError`        | Creates the `invalid`-coded failure raised when a public input is refused before anything is spawned.         |
| `createExecuteError`   | function | `(result: ExecuteResult, cause?: unknown) => ProcessError` | Creates the failure raised when a run does not complete successfully and rejection is requested.              |

### Command helpers

The resolution and environment building blocks every spawn composes, from
`@orkestrel/process/server`.

| Name                        | Kind     | Signature                                                                                                                                                                                                                                    | Summary                                                                                                                                 |
| --------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `snapshotCommand`           | function | `(command: ProcessCommand) => ProcessCommand`                                                                                                                                                                                                | Takes one owned frozen snapshot of a caller's command.                                                                                  |
| `formatCommand`             | function | `(command: ProcessCommand) => string`                                                                                                                                                                                                        | Renders one command into its diagnostic command line.                                                                                   |
| `quoteArgument`             | function | `(value: string) => string`                                                                                                                                                                                                                  | Quotes one command-line token for a `cmd.exe` command line.                                                                             |
| `buildSpawn`                | function | `(command: ProcessCommand, options?: ExecutableOptions) => SpawnInput`                                                                                                                                                                       | Builds the resolved spawn form of one command for the current host.                                                                     |
| `buildPlatformSpawn`        | function | `(command: ProcessCommand, file: string, environment: Readonly<Record<string, string \| undefined>>, platform: NodeJS.Platform) => SpawnInput`                                                                                               | Builds a spawn form from a resolved file and an explicit platform.                                                                      |
| `buildExecutableCandidates` | function | `(file: string, workspace: string, environment: Readonly<Record<string, string \| undefined>>, platform: NodeJS.Platform) => readonly string[]`                                                                                              | Builds the executable candidates an explicit platform would search.                                                                     |
| `resolveExecutable`         | function | `(file: string, options?: ExecutableOptions) => string \| undefined`                                                                                                                                                                         | Resolves a command file to the executable path the host would launch, or to `undefined` on a POSIX host, which performs its own lookup. |
| `namesFile`                 | function | `(target: string) => boolean`                                                                                                                                                                                                                | Checks whether a path names a regular file.                                                                                             |
| `readVariable`              | function | `(environment: Readonly<Record<string, string \| undefined>>, name: string) => string \| undefined`                                                                                                                                          | Reads one environment variable the way the current host resolves it.                                                                    |
| `readPlatformVariable`      | function | `(environment: Readonly<Record<string, string \| undefined>>, name: string, platform: NodeJS.Platform) => string \| undefined`                                                                                                               | Reads one environment variable under an explicit platform's key rules.                                                                  |
| `mergeEnvironment`          | function | `(isolated: boolean, base?: Readonly<Record<string, string \| undefined>>, override?: Readonly<Record<string, string \| undefined>>) => NodeJS.ProcessEnv`                                                                                   | Merges environment overrides into the environment one child receives on the current host.                                               |
| `mergePlatformEnvironment`  | function | `(platform: NodeJS.Platform, parent: Readonly<Record<string, string \| undefined>>, isolated: boolean, base?: Readonly<Record<string, string \| undefined>>, override?: Readonly<Record<string, string \| undefined>>) => NodeJS.ProcessEnv` | Merges environment layers under an explicit platform's key rules.                                                                       |

### Capture helpers

The byte-bounding and result-assembly building blocks, from `@orkestrel/process/server`.

| Name                 | Kind     | Signature                                               | Summary                                                                                      |
| -------------------- | -------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `trimHead`           | function | `(bytes: Uint8Array, limit: number) => Buffer`          | Trims a buffer to at most `limit` leading bytes without splitting a UTF-8 sequence.          |
| `trimTail`           | function | `(bytes: Uint8Array, limit: number) => Buffer`          | Trims a buffer to at most `limit` trailing bytes without splitting a UTF-8 sequence.         |
| `captureChunk`       | function | `(chunk: unknown, room: number) => Buffer \| undefined` | Bounds one delivered stream chunk to the bytes a capture still has room for.                 |
| `buildExecuteResult` | function | `(input: ExecuteInput) => ExecuteResult`                | Builds one settled `ExecuteResult` from a completed run's captured bytes and terminal facts. |

### Termination helpers

The signalling and confirmation building blocks a bounded stop composes, from
`@orkestrel/process/server`.

| Name             | Kind     | Signature                                                                                                               | Summary                                                                                     |
| ---------------- | -------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `inspectProcess` | function | `(pid: number) => boolean \| undefined`                                                                                 | Reports whether a process or POSIX process group still exists.                              |
| `isExited`       | function | `(child: Pick<ProcessChildInterface, 'exitCode' \| 'signalCode'>) => boolean`                                           | Checks whether a child process has reached its native exit.                                 |
| `killProcess`    | function | `(child: Pick<ProcessChildInterface, 'pid' \| 'kill'>, signal: NodeJS.Signals) => void`                                 | Signals one owned child process, or its detached process group on a POSIX host.             |
| `killTree`       | function | `(pid: number, timeout: number) => Promise<boolean>`                                                                    | Kills one Windows process tree through `taskkill`.                                          |
| `waitForExit`    | function | `(child: Pick<ProcessChildInterface, 'exitCode' \| 'signalCode' \| 'once' \| 'off'>, timeout: number) => Promise<void>` | Waits for one child process's native exit, bounded by a deadline.                           |
| `waitForClose`   | function | `(child: Pick<ProcessChildInterface, 'once' \| 'off'>, timeout: number) => Promise<boolean>`                            | Waits for one child process's streams to close, bounded by a deadline.                      |
| `stopChild`      | function | `(child: ProcessChildInterface, grace: number, confirm: number) => Promise<boolean>`                                    | Terminates one child process tree and reports whether its native exit was observed.         |
| `stopGroup`      | function | `(child: ProcessChildInterface, grace: number, members: readonly ProcessMember[]) => Promise<void>`                     | Terminates the POSIX process group an exited child led, while the group still has a member. |

`inspectProcess` returns `true` while the process or POSIX process group exists, including
when the host refuses the probe with `EPERM`. It returns `false` after the target is gone
(`ESRCH`), and `undefined` for any other host failure. It throws a `ProcessError` coded
`invalid` for a value that is not a safe integer, zero, or minus one. Windows accepts only
positive process ids and refuses every negative id before the host call. On POSIX, a negative
id other than minus one probes the process group identified by its magnitude. A zombie still
answers the probe signal, so where the host publishes a `/proc` process table, `inspectProcess`
returns `false` for an id whose every thread, or every group member's every thread, reads `Z` or
`X` in two readings taken one after the other. A reading it cannot take reads as live, and so does
every group while the table's mount carries a `hidepid` option other than `0` or `off`, because
that mount hides other users' processes and a hidden member can be live. A host without the table,
and a table whose `self/stat` names a process other than this one or cannot be read, keep the signal's answer.

### Process-table readers

The Linux `/proc` reading `inspectProcess` reads a zombie through and `stopGroup` confirms a
group's identity through, from `@orkestrel/process/server`. Each reader takes the table's root as
an argument that defaults to `PROCESS_TABLE`, so a proof can point it at an inert table, and
`matchesProcessEnded` also takes the scan it repeats.

| Name                  | Kind     | Signature                                                                                                              | Summary                                                                                                              |
| --------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `parseProcessStat`    | function | `(text: string) => ProcessStat \| undefined`                                                                           | Parses one process-table `stat` line into the state, the process group, and the start time a liveness reading needs. |
| `scanProcessThreads`  | function | `(pid: string, table?: string) => readonly ProcessTask[] \| undefined`                                                 | Scans the state of every thread of one process from a process table.                                                 |
| `scanGroupMembers`    | function | `(group: number, table?: string) => readonly ProcessMember[] \| undefined`                                             | Scans the members of one process group from a process table, each with its start time.                               |
| `scanProcessTasks`    | function | `(pid: number, table?: string) => readonly ProcessTask[] \| undefined`                                                 | Scans every thread of one process, or of every member of one process group, from a process table.                    |
| `matchesEndedTasks`   | function | `(first: readonly ProcessTask[], second: readonly ProcessTask[]) => boolean`                                           | Checks whether two process-table readings show the same threads, every one of them exited.                           |
| `matchesOwnTable`     | function | `(table?: string) => boolean`                                                                                          | Checks whether a process table numbers processes the way this process signals them.                                  |
| `matchesTableHidden`  | function | `(table?: string) => boolean`                                                                                          | Checks whether the mount of a process table hides other users' processes from this reader.                           |
| `matchesProcessEnded` | function | `(pid: number, table?: string, scan?: (pid: number, table: string) => readonly ProcessTask[] \| undefined) => boolean` | Checks whether a process or a process group has ended while the host still answers its id.                           |
| `matchesGroupMembers` | function | `(group: number, members: readonly ProcessMember[], table?: string) => boolean`                                        | Checks whether a process group still holds a member a snapshot of that group named.                                  |
| `collectGroupMembers` | function | `(child: Pick<ProcessChildInterface, 'pid'>, table?: string) => readonly ProcessMember[]`                              | Collects the members of the POSIX process group an exited child led, as of the call.                                 |

### Validators

The input refusals every public entry point runs before it spawns anything, from
`@orkestrel/process/server`.

| Name                  | Kind     | Signature                                                                           | Summary                                                             |
| --------------------- | -------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `validateText`        | function | `(value: unknown, subject: string, required: boolean) => void`                      | Validates one spawn-bound string.                                   |
| `validateTimer`       | function | `(value: number \| undefined, subject: string) => void`                             | Validates one timer-valued option in milliseconds.                  |
| `validateBytes`       | function | `(value: number \| undefined, subject: string, minimum: number) => void`            | Validates one byte-valued option.                                   |
| `validateEnvironment` | function | `(environment: Readonly<Record<string, string \| undefined>> \| undefined) => void` | Validates every spawn-bound string of one environment override map. |
| `validateCommand`     | function | `(command: ProcessCommand) => void`                                                 | Validates every spawn-bound string of one command.                  |
| `validateWorkspace`   | function | `(workspace: string \| undefined) => void`                                          | Validates the working directory one child starts in.                |

### Constants

The defaults and host bounds, from `@orkestrel/process`.

| Name                   | Kind  | Signature                                                                    | Summary                                                                                                                                                                                       |
| ---------------------- | ----- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PROCESS_GRACE`        | const | `5000`                                                                       | Names the default cooperative POSIX window, 5000 ms, between `SIGTERM` and `SIGKILL` during termination.                                                                                      |
| `PROCESS_CONFIRMATION` | const | `5000`                                                                       | Names the window, 5000 ms, a termination waits for the child's native exit after the final kill.                                                                                              |
| `PROCESS_DRAIN`        | const | `1000`                                                                       | Names the default window, 1000 ms, the package waits for the child's read ends to close after the child's native exit or after a termination this package initiated, before cutting them off. |
| `PROCESS_EVIDENCE`     | const | `2048`                                                                       | Names the default maximum retained stderr tail, 2048 bytes, for a supervised `ProcessInterface`.                                                                                              |
| `PROCESS_BACKLOG`      | const | `10485760`                                                                   | Names the default soft high-water mark, 10485760 bytes, for a supervised `ProcessInterface` line backlog.                                                                                     |
| `PROCESS_OUTPUT`       | const | `10485760`                                                                   | Names the default maximum captured bytes, 10485760 each, for a one-shot run's stdout and stderr.                                                                                              |
| `PROCESS_TIMER`        | const | `2147483647`                                                                 | Names the largest timer delay, 2147483647 ms, the host schedules without truncating it to one.                                                                                                |
| `PROCESS_PATHEXT`      | const | `".COM;.EXE;.BAT;.CMD"`                                                      | Lists the executable extensions a Windows lookup applies when the environment declares no `PATHEXT`, `.COM;.EXE;.BAT;.CMD`.                                                                   |
| `PROCESS_TABLE`        | const | `"/proc"`                                                                    | Names the directory where a Linux host publishes its process table, `/proc`.                                                                                                                  |
| `PROCESS_ENDED`        | const | `readonly string[]`                                                          | Lists the process-table states of a thread that has exited: `Z` for a zombie its parent has not reaped, and `X` for one the kernel is releasing.                                              |
| `PROCESS_ERROR_CODES`  | const | `readonly ["spawn", "timeout", "input", "duplicate", "protocol", "invalid"]` | Lists the machine-readable failure categories a `ProcessError` carries, in declaration order: `spawn`, `timeout`, `input`, `duplicate`, `protocol`, and `invalid`.                            |

### Types

The contracts and options, all from `@orkestrel/process`.

| Name                      | Kind      | Signature                                                                                                                                                                               | Summary                                                                                                                                                                      |
| ------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ProcessCommand`          | interface | `{ file, arguments, environment?, input?, isolated? }`                                                                                                                                  | Represents one spawnable command: the executable, its argument vector, and optional environment overrides and initial standard input.                                        |
| `ProcessExit`             | interface | `{ code, signal, drained }`                                                                                                                                                             | Represents the observed terminal state of a child process: its exit code or the signal that ended it, and how its observation ended.                                         |
| `SpawnInput`              | interface | `{ file, arguments, verbatim }`                                                                                                                                                         | Represents the resolved spawn form of one command: the executable to launch, the argument vector to pass, and whether the host receives that vector verbatim.                |
| `ExecutableOptions`       | interface | `{ workspace?, environment? }`                                                                                                                                                          | Supplies the lookup inputs for resolving a command file to an executable path.                                                                                               |
| `ProcessEventMap`         | type      | `{ readonly stderr: readonly [chunk: string]; readonly error: readonly [error: unknown]; readonly exit: readonly [exit: ProcessExit]; }`                                                | Represents the push observation surface of a `ProcessInterface` — the moments a fire-and-forget observer subscribes to, alongside the `lines` stream and the `exit` promise. |
| `ProcessOptions`          | interface | `{ on?, error?, command, workspace, grace?, drain?, evidence?, backlog?, delivery?, writable?, signal? }`                                                                               | Configures one supervised child process.                                                                                                                                     |
| `ProcessInterface`        | interface | `{ pid, code, signal, emitter, lines, evidence, truncated, settled, terminated, exit, send(), stop(), destroy() }`                                                                      | Represents one supervised child process with framed output, a bounded backlog, and bounded termination.                                                                      |
| `DuplexEventMap`          | type      | `{ readonly stdout: readonly [chunk: Uint8Array]; readonly stderr: readonly [chunk: string]; readonly error: readonly [error: unknown]; readonly exit: readonly [exit: ProcessExit]; }` | Represents the push observation surface of a `DuplexInterface` — the moments a byte-oriented observer subscribes to, alongside the `ended` and `exit` promises.              |
| `DuplexOptions`           | interface | `{ on?, error?, command, workspace, grace?, drain?, evidence?, delivery?, signal? }`                                                                                                    | Configures one raw byte duplex over a supervised child.                                                                                                                      |
| `DuplexInterface`         | interface | `{ pid, code, signal, emitter, evidence, settled, terminated, ended, exit, write(), end(), stop(), destroy() }`                                                                         | Represents one supervised child process read as raw bytes, with an open standard-input channel and bounded termination.                                                      |
| `ExecuteResult`           | interface | `{ command, stdout, stderr, code, signal, failed, expired, aborted, truncated }`                                                                                                        | Represents the settled outcome of a one-shot run: the buffered output and the terminal state.                                                                                |
| `ExecuteInput`            | interface | `{ command, stdout, stderr, code, signal, expired, aborted, truncated, limit, cause? }`                                                                                                 | Represents the captured bytes and terminal facts one settled `ExecuteResult` is built from.                                                                                  |
| `ExecuteOptions`          | interface | `{ workspace?, environment?, input?, timeout?, grace?, signal?, strict?, limit? }`                                                                                                      | Configures a one-shot run.                                                                                                                                                   |
| `ExecuteSyncOptions`      | interface | `{ workspace?, environment?, input?, timeout?, strict?, limit? }`                                                                                                                       | Configures a synchronous one-shot run.                                                                                                                                       |
| `DetachOptions`           | interface | `{ workspace? }`                                                                                                                                                                        | Configures a detached fire-and-forget spawn.                                                                                                                                 |
| `ProcessManagerEventMap`  | type      | `{ readonly launch: readonly [id: string]; readonly exit: readonly [id: string, exit: ProcessExit]; }`                                                                                  | Represents the push observation surface of a `ProcessManagerInterface` — the fleet-level moments a fire-and-forget observer subscribes to.                                   |
| `ProcessManagerOptions`   | interface | `{ on?, error? }`                                                                                                                                                                       | Configures a `ProcessManagerInterface`.                                                                                                                                      |
| `ProcessManagerInterface` | interface | `{ emitter, count, process(), processes(), launch(), stop(), destroy() }`                                                                                                               | Represents a keyed registry of live supervised child processes.                                                                                                              |
| `ProcessErrorCode`        | type      | `(typeof PROCESS_ERROR_CODES)[number]`                                                                                                                                                  | Names the machine-readable `ProcessError` categories, derived from `PROCESS_ERROR_CODES`: `spawn`, `timeout`, `input`, `duplicate`, `protocol`, and `invalid`.               |
| `ProcessErrorContext`     | interface | `{ id?, command?, code?, signal?, value? }`                                                                                                                                             | Represents structured context carried by a `ProcessError`.                                                                                                                   |
| `ProcessErrorOptions`     | interface | `{ code, context?, cause?, result? }`                                                                                                                                                   | Configures a `ProcessError`.                                                                                                                                                 |

### Server contracts

The Node-side contracts, from `@orkestrel/process/server`. Each sits in this face rather than
the host-independent one for its own reason: `ProcessChildInterface` names `NodeJS.Signals`, which
a host-independent contract cannot, and `SupervisorFace` names no Node type but its consumer is the
Node-only `Supervisor` engine, so the contract sits with the face that constructs one.
`ProcessStat`, `ProcessTask`, and `ProcessMember` describe what the Node-side process-table readers
parse. See
[Vocabulary](#vocabulary) for the `Face` suffix.

| Name                        | Kind      | Signature                                                                                                        | Summary                                                                                                                                                                                             |
| --------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ProcessChildInterface`     | interface | `{ pid?, exitCode, signalCode, kill(), once(), off() }`                                                          | Represents the child boundary the termination helpers drive.                                                                                                                                        |
| `ProcessExecutionInterface` | interface | `{ read() }`                                                                                                     | Represents one buffered command execution — exposes outcome settlement and strict-mode failure delivery through the `read` method.                                                                  |
| `SupervisorFace`            | interface | `{ chunk, fault, relieve?, close, terminal, teardown }`                                                          | Represents the composing face's callbacks for each lifecycle moment of one supervised child.                                                                                                        |
| `SupervisorInterface`       | interface | `{ stdout, pid, code, signal, evidence, settled, terminated, ended, exit, deliver(), end(), stop(), destroy() }` | Represents the Node supervision engine composed by the `Process` class and `Duplex` class — exposes the live child stream, exit facts, stderr evidence, and bounded input and termination controls. |
| `ProcessStat`               | interface | `{ state, group, start }`                                                                                        | Represents the fields of one process-table `stat` entry a liveness reading needs.                                                                                                                   |
| `ProcessMember`             | interface | `{ pid, start }`                                                                                                 | Represents one process-group member as a group snapshot names it: its id and its start time.                                                                                                        |
| `ProcessTask`               | interface | `{ id, state }`                                                                                                  | Represents one thread a process-table reading found: its `<pid>/<tid>` key and its state.                                                                                                           |

### Surface notes

Every member a `Signature` cell names without parentheses is a readonly data property, so it stays a Surface
row. `ended` and `exit` are among them: a promise you await is a value the entity holds, not a call
you make. A `SupervisorFace` member is among them too: it holds a function the caller supplies
rather than declaring one the contract implements. The members it names with parentheses are
documented under [Methods](#methods).

`SupervisorInterface` publishes `stdout`, `pid`, `code`, `signal`, `evidence`, `settled`,
`terminated`, `ended`, and `exit` as readonly data members. `stdout` holds the child's
standard-output stream, and it is the stream a composing face attaches its own consumer to, because
the engine frames no output and owns no observation surface. `pid`, `code`, and `signal` read the
host child directly and `ended` settles with it, while `evidence`, `settled`, and `exit` reach
[the terminal moment](#the-terminal-moment) after the read channels close or the `drain` window cuts
them off.

## Methods

The public methods of each behavioral interface. `Process` implements `ProcessInterface` exactly,
`Duplex` implements `DuplexInterface` exactly, `ProcessManager` implements `ProcessManagerInterface`
exactly, `Supervisor` implements `SupervisorInterface` exactly, and `ProcessExecution` implements
`ProcessExecutionInterface` exactly, so each table doubles as the class's instance-method surface.

#### `ProcessInterface`

`send` writes one line to the child's stdin; `stop` and `destroy` are the lifecycle verbs. None of
them rejects. `stop` shares one termination across every call, and `destroy` returns one stable
barrier shared by every call. Each verb reaches
[the terminal moment](#the-terminal-moment) before it settles, so a caller that resumes from either
one holds a frozen `evidence`, an ended `lines`, and a settled `exit`.

| Method    | Returns            | Summary                                                                                                                |
| --------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `send`    | `Promise<boolean>` | Writes one line to the open standard-input channel.                                                                    |
| `stop`    | `Promise<boolean>` | Terminates the child process tree, awaits its observed exit, and reaches the terminal moment.                          |
| `destroy` | `Promise<void>`    | Stops the child, closes its standard-input channel, reaches the terminal moment, and destroys the observation emitter. |

#### `DuplexInterface`

`write` puts raw bytes on the open stdin channel and `end` closes that channel; `stop` and `destroy`
are the lifecycle verbs. None of them rejects, and each of `end`, `stop`, and `destroy` returns one
stable barrier shared by every call. `stop` and `destroy` reach
[the terminal moment](#the-terminal-moment) before they settle. `end` does not, and that is the
distinction the member exists to carry: it closes the input channel and leaves the child running.

| Method    | Returns            | Summary                                                                                                                |
| --------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `write`   | `Promise<boolean>` | Writes raw bytes to the open standard-input channel.                                                                   |
| `end`     | `Promise<void>`    | Closes the standard-input channel and leaves the child running.                                                        |
| `stop`    | `Promise<boolean>` | Terminates the child process tree, awaits its observed exit, and reaches the terminal moment.                          |
| `destroy` | `Promise<void>`    | Stops the child, closes its standard-input channel, reaches the terminal moment, and destroys the observation emitter. |

#### `ProcessManagerInterface`

`process` and `processes` query the live registry; `launch` spawns and registers; `stop` is an
overloaded terminator; `destroy` tears the registry down. `stop` returns a `boolean` when you
name ids and `void` when you stop every child.

| Method      | Returns                               | Summary                                                                                           |
| ----------- | ------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `process`   | `ProcessInterface \| undefined`       | Returns the live child under `id`, or `undefined` when none is.                                   |
| `processes` | `readonly ProcessInterface[]`         | Returns a snapshot of every live child.                                                           |
| `launch`    | `ProcessInterface`                    | Spawns and registers one child under `id`.                                                        |
| `stop`      | `Promise<boolean>` or `Promise<void>` | Terminates the named children, or every live child when a call names none, and awaits their exit. |
| `destroy`   | `Promise<void>`                       | Stops every child, then destroys the registry emitter last.                                       |

#### `ProcessChildInterface`

`kill` delivers one signal, and `once` and `off` register and release the one-shot `exit` or `close`
listener each bounded wait needs. A `ChildProcess` satisfies each of them structurally, so a caller can
drive `stopChild`, `waitForExit`, and `waitForClose` over a child it spawned itself.

| Method | Returns   | Summary                                                            |
| ------ | --------- | ------------------------------------------------------------------ |
| `kill` | `boolean` | Delivers one signal to the process.                                |
| `once` | `unknown` | Registers a one-shot listener for the native exit or stream close. |
| `off`  | `unknown` | Releases one previously registered exit or close listener.         |

#### `ProcessExecutionInterface`

`read` awaits the buffered execution outcome and applies strict failure delivery.

| Method | Returns                  | Summary                                                                    |
| ------ | ------------------------ | -------------------------------------------------------------------------- |
| `read` | `Promise<ExecuteResult>` | Awaits the buffered execution outcome and applies strict failure delivery. |

#### `SupervisorInterface`

`deliver` writes raw bytes to the open stdin channel and `end` closes that channel; `stop` and
`destroy` are the lifecycle verbs. None of them rejects. `Process` and `Duplex` each forward their
own member to one of these, so the engine's contract is the one both faces publish under their own
names.

| Method    | Returns            | Summary                                                                           |
| --------- | ------------------ | --------------------------------------------------------------------------------- |
| `deliver` | `Promise<boolean>` | Writes raw bytes to the open standard-input channel.                              |
| `end`     | `Promise<void>`    | Closes the standard-input channel while leaving the child running.                |
| `stop`    | `Promise<boolean>` | Terminates the child process tree and reaches the terminal observation moment.    |
| `destroy` | `Promise<void>`    | Stops the child and releases the composing face after the terminal state freezes. |

## Supervised children

`Process` spawns one child and captures both its streams. Standard output is framed through
`readline`, including a final line written without a trailing newline. A line feed, a CRLF pair, and
a bare carriage return each terminate a line, and a CRLF split across delivered chunks joins as one
break. A child that redraws a progress bar with a carriage return therefore yields one line per
redraw, and consecutive carriage returns yield an empty line between them. This line stream is the
package's progress surface: a consumer reads a child's progress off the lines it already receives,
so the package exposes no separate progress channel. Standard error is decoded
and forwarded live as the `stderr` event, while a byte-bounded raw tail is retained as `evidence` —
the diagnostic to attach to a failed exit. The typed `emitter` also carries the child `error` cause
on a spawn fault, a `ProcessError` coded `protocol` whose cause is a host-reported standard-input
fault, and the terminal `exit`, alongside the `exit` promise.

`ProcessOptions` requires `command` and `workspace`; the rest are optional:

| Option      | Type                            | Required | Meaning                                                                                                                                                                        |
| ----------- | ------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `command`   | `ProcessCommand`                | yes      | The executable, its argument vector, and optional environment overrides and stdin `input`.                                                                                     |
| `workspace` | `string`                        | yes      | The working directory the child runs in.                                                                                                                                       |
| `grace`     | `number`                        | no       | POSIX milliseconds between `SIGTERM` and `SIGKILL`. Default: `PROCESS_GRACE` (`5_000`).                                                                                        |
| `drain`     | `number`                        | no       | Milliseconds the package waits for the child's read ends to close after its ended, before cutting them off; `0` cuts them off immediately. Default: `PROCESS_DRAIN` (`1_000`). |
| `evidence`  | `number`                        | no       | Maximum retained stderr tail in bytes. Default: `PROCESS_EVIDENCE` (`2_048`).                                                                                                  |
| `backlog`   | `number`                        | no       | Soft high-water mark in bytes; termination retains at most twice `backlog`. Default: `PROCESS_BACKLOG`.                                                                        |
| `delivery`  | `number`                        | no       | Milliseconds an unconfirmed `send` waits before resolving `false`; `0` or omitted disables the bound.                                                                          |
| `writable`  | `boolean`                       | no       | When `true`, stdin stays open for `send`; when `false` or omitted, stdin closes after any initial `input`.                                                                     |
| `signal`    | `AbortSignal`                   | no       | Aborting this signal terminates the child through the same bounded `stop`; a signal already aborted refuses the spawn.                                                         |
| `on`        | `EmitterHooks<ProcessEventMap>` | no       | Initial `stderr`, `error`, and `exit` listeners installed at construction.                                                                                                     |
| `error`     | `EmitterErrorHandler`           | no       | Receives a listener's throw, isolated from the engine.                                                                                                                         |

There is no completion deadline for a running child. Nothing here ends a child that is still
working, the `exit` promise carries no deadline of its own, and a caller that wants one arms its own
timer and calls `stop`. `drain` does not weaken that: it bounds the window between the child's
ending and the release of its read ends. The child's native exit arms that window, and a termination
this package initiated arms it too, so every ending reaches the bound. The cutoff ends
observation; it does not terminate the child.

Every numeric option is validated at construction. A timer value outside `[0, PROCESS_TIMER]`, a
negative or fractional byte value, and a `backlog` under `1` each throw a `ProcessError` coded
`invalid` before anything is spawned, and so does a spawn-bound command string that is empty when
required or carries a NUL character. `input` is standard-input payload and carries no NUL
restriction.

Every option and command property is read once, before the child is spawned. Reading a property runs
whatever getter you put behind it, so hoisting those reads is what keeps a construction failure from
leaving a live child nobody holds: a getter that throws does so while nothing has started.

### Byte duplexes

`Duplex` supervises the same child and publishes its standard output as raw bytes. Each chunk the
host delivers becomes one `stdout` event carrying an owned `Uint8Array` — the duplex's own copy, and
a plain `Uint8Array` rather than a Node `Buffer` — so you keep it, mutate it, and concatenate it
without reaching memory the host still manages and without depending on a host type. Nothing is
framed and nothing is decoded on that side. A chunk boundary is the host's, so one event is not one
message and a line feed inside a payload starts no new event; you frame the concatenated bytes
yourself. Standard error is decoded and forwarded as `stderr` with the same byte-bounded `evidence`
tail a `Process` retains, because a diagnostic stream is read rather than parsed.

Choose by what the child's output is. `Process` frames output a person or a log reads. `Duplex`
delivers output a parser reads — a length-prefixed protocol, a binary payload, anything a line framer
would corrupt.

`DuplexOptions` is `ProcessOptions` without `backlog` and without `writable`. A duplex retains no
lines, so no backlog bound applies to it; its stdin channel is open from the spawn until `end` closes
it, so no switch selects whether one exists.

`DuplexOptions` requires `command` and `workspace`; the rest are optional:

| Option      | Type                           | Required | Meaning                                                                                                                                                                        |
| ----------- | ------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `command`   | `ProcessCommand`               | yes      | The executable, its argument vector, and optional environment overrides and stdin `input`.                                                                                     |
| `workspace` | `string`                       | yes      | The working directory the child runs in.                                                                                                                                       |
| `grace`     | `number`                       | no       | POSIX milliseconds between `SIGTERM` and `SIGKILL`. Default: `PROCESS_GRACE` (`5_000`).                                                                                        |
| `drain`     | `number`                       | no       | Milliseconds the package waits for the child's read ends to close after its ended, before cutting them off; `0` cuts them off immediately. Default: `PROCESS_DRAIN` (`1_000`). |
| `evidence`  | `number`                       | no       | Maximum retained stderr tail in bytes. Default: `PROCESS_EVIDENCE` (`2_048`).                                                                                                  |
| `delivery`  | `number`                       | no       | Milliseconds an unconfirmed `write` waits before resolving `false`; `0` or omitted disables the bound.                                                                         |
| `signal`    | `AbortSignal`                  | no       | Aborting this signal terminates the child through the same bounded `stop`; a signal already aborted refuses the spawn.                                                         |
| `on`        | `EmitterHooks<DuplexEventMap>` | no       | Initial `stdout`, `stderr`, `error`, and `exit` listeners installed at construction.                                                                                           |
| `error`     | `EmitterErrorHandler`          | no       | Receives a listener's throw, isolated from the engine.                                                                                                                         |

A duplex names the child's ending and the supervision's ending apart, because a transport acts on
each differently. `ended` settles at the child's own native exit and resolves no value: `code` and
`signal` already carry the terminal facts, so a second copy of them here could only drift from them.
`exit` settles at [the terminal moment](#the-terminal-moment), which is that native exit plus at most
`drain` while a descendant holds the inherited read ends. Race a cooperative shutdown window against
`ended`; a window raced against `exit` escalates against a child that already ended.

`end` closes the stdin channel and leaves the child running. That is the cooperative shutdown a
protocol client runs: end the input, let the child finish its own work, and terminate only when it
does not. It is the one member on either face that does not reach the terminal moment.

```ts
import { Buffer } from 'node:buffer'
import { createDuplex } from '@orkestrel/process/server'

const duplex = createDuplex({
	command: { file: 'node', arguments: ['-e', 'process.stdin.pipe(process.stdout)'] },
	workspace: process.cwd(),
})

const received: Uint8Array[] = []
duplex.emitter.on('stdout', (chunk) => received.push(chunk))

await duplex.write(new TextEncoder().encode('ping')) // true — the host accepted the bytes
await duplex.end() // the child sees end of input; nothing terminated it
await duplex.ended // it exited on its own

Buffer.concat(received).toString('utf8') // 'ping' — the exact bytes, with no terminator added
const exit = await duplex.exit
exit.code // 0
duplex.terminated // false — no termination was initiated
await duplex.destroy()
```

### The terminal moment

The child's ending and the supervision's ending are distinct, and telling them apart is what this
surface is shaped around.

- **The child's ending** is the host's own record of the process: `pid`, `code`, and `signal`. They
  carry the native exit as soon as the host records it.
- **The supervision's ending** is the terminal moment: `settled`, `exit`, `evidence`, and `lines`.
  They reach it together.

`Duplex` gives the child's exit a member of its own, `ended`, which settles at the native exit
and resolves no value. `Process` carries no such member: a line consumer reads that ending from
`code` and `signal`, which have always reported it.

The terminal moment arrives when the child's streams close, or when the `drain` bound elapses first.
The child's native exit arms that bound, and so does a termination this package initiated, so a
natural exit, a spawn fault, `stop`, `destroy`, and an abort of the `signal` option each reach the
moment. `ProcessExit.drained` reports which way it arrived: `true` for the close, `false` for the
cutoff.

The endings separate whenever a descendant inherited the child's stdio, because that descendant
holds the pipe open after the child itself is gone. Inside that window `code` and `signal` carry the
terminal pair while `exit` is still pending, so read the child's ending from those fields and the
supervision's ending from `settled`.

At the terminal moment every observation surface stops moving, together:

- `evidence` freezes and never moves again. Every later read returns the same string, so a consumer
  needs no private copy of the tail and cannot watch it move under them.
- `lines` ends rather than throwing, so teardown is not an error path: a pending `next` call resolves
  `done: true` and a `for await` loop exits normally. Every line already framed and queued is
  delivered before that end, so a consumer that stops a chatty child still reads what the child had
  framed. A cutoff loses more than the bytes that arrive after it: only a stream's own end flushes a
  trailing partial, so a final line the child wrote without a newline is dropped however early it
  was written.
- `exit` settles with its `ProcessExit` value, and `settled` turns `true`.
- The abort listener registered on the caller's `signal` option is released here, rather than at the
  `destroy` call that preceded it.

A `Duplex` reaches the same moment through the same paths, with its byte events in place of `lines`:
the last `stdout` and `stderr` events are delivered before the `exit` event, and none follows it.

`end` is the one member on either face that does not reach the moment. It closes a duplex's stdin
channel and leaves the child running, so `terminated` stays false, no drain window is armed, and `exit`
stays pending until the child ends itself or something terminates it. Every other verb here ends the
observation; `end` ends only the input.

`stop` reaches the terminal moment as well as `destroy` does. A caller that terminates a child and
keeps reading it therefore reaches the end of the stream instead of waiting on a child it already
ended, and needs no second call to release it. `terminated` reports the initiation rather than the
arrival: it turns `true` when `stop`, `destroy`, or an abort of `signal` begins a termination, and it stays
`true` from then on, including after `settled` turns `true`. A child that exited on its own reports
`terminated` as `false` with `settled` as `true`.

A consumer handed the terminal value never reads a child that still reports itself unfinished. The
latch runs before the `exit` event and before the read ends are released, so a listener on that
event reads `settled` as `true` from inside the delivery that handed it the value.

`drained` lives on `ProcessExit` rather than on the child, because that value exists only at the
terminal moment. A getter would admit a read before the moment arrives, which is the defect this
contract removes.

```ts
import { createProcess } from '@orkestrel/process/server'

const child = createProcess({
	command: { file: 'node', arguments: ['-e', 'console.error("done")'] },
	workspace: process.cwd(),
	drain: 1_000, // the bound on the wait for the child's read ends to close
})

const exit = await child.exit
exit.drained // true — the child's own streams closed
child.settled // true — evidence is frozen and lines has ended
child.terminated // false — this child ended on its own
child.evidence // 'done\n' — the frozen tail every later read returns
await child.destroy()
```

#### The drain bound

`drain` bounds how long the package waits for the child's read ends to close, and defaults to
`PROCESS_DRAIN`. The TSDoc on that constant carries the measurement behind the value and the date it
was taken.

The child's native exit arms the bound, which is what carries a natural exit to
the terminal moment when a descendant holds the read ends open. The return of a termination this
package initiated arms it too, confirmed or not, so a `stop` whose confirmation window elapsed while
the child was still running reaches the cutoff with `code` and `signal` still `null`.

The close latency is bimodal rather than long-tailed, so `drain` is a bound on the unbounded case
and not a percentile of a distribution. Measured on Windows 11 with Node v24.18.1 on 2026-08-21,
every ordinary close landed within 0.02ms of the native exit, and a `taskkill /F /T` that reaped a
descendant while the root was still alive closed within 0.01ms. Every late close in that fixture set
came from a descendant holding the inherited pipe: one that ends on its own closes late by its own
remaining life, and one that never ends never closes at all. There is no finite tail for a
percentile to cover.

Pass `drain: 0` for an immediate cutoff. That reads against the sibling `delivery`, whose `0`
disables its bound, and the difference is deliberate: an unbounded drain is the defect `drain`
exists to prevent, so no value requests one.

Read `drained` when the diagnostics matter. `drained: true` reports that the child's streams closed,
so `evidence` holds everything the child wrote. `drained: false` reports that the bound elapsed
first, so `evidence` is the tail as of the cutoff and later diagnostics may have existed. `drained`
and `truncated` are independent facts about different streams, and one child reports both when a
retention bound dropped stdout lines and the drain bound cut stderr off.

### The line backlog

`lines` is a single-consumer stream. Each line goes to exactly one waiting iterator, so concurrent
iterators over the same child split the output between them rather than each receiving all of it.
Iterate it once, and fan out from that loop when several readers need the same lines.

The `lines` policy follows consumer intent, and `backlog` bounds the unconsumed backlog in bytes.

- After an iterator has been requested, stdout pauses at the `backlog` mark and resumes at half of
  it. That consumer loses nothing before termination, and the child feels real backpressure.
- While no iterator has ever been requested, stdout keeps draining so `exit` still resolves, and
  retention stops at the mark. A consumer attaching after that point receives the retained head, then
  a gap, then the live stream.

The mark is soft in the pausing direction. `readline` frames every line a delivered chunk carries
before a pause takes effect, so the ordinary backlog can pass the mark by the line that crossed it
plus the rest of that chunk. Termination releases the pause and never reapplies it, because a paused
stdout holds the child's own write and therefore its exit. The teardown drain retains at most twice
`backlog`; it drops later lines without pausing stdout. The `truncated` property becomes `true` when
either the no-consumer mark or the termination cap omits a line, so a consumer can detect the gap.

A retained line costs its payload bytes plus one byte for the break that framed it, whichever
terminator the child wrote, so a line carrying no payload still costs a byte. That is what bounds a
flood of empty lines, which would otherwise be free and defeat the mark entirely.

### Standard input

`writable: true` keeps stdin open for `send`. `send` never rejects and never throws: it resolves
`true` when the host accepted the bytes without reporting a fault, and `false` when the channel was
closed, destroyed, ended, failed, or left the write unconfirmed through `delivery`. Acceptance is a
fact about the host's pipe rather than about the child: it does not prove that the child read the
bytes, and it does not prove that the child ever will.

After `stop` or `destroy` begins, a later `send` call resolves `false`. Version 0.0.4 could resolve
that call `true` before teardown destroyed the pipe. The narrower answer avoids claiming delivery
for bytes the package is about to discard.

A host-reported fault on the channel surfaces rather than being swallowed. The affected `send`
resolves `false`, and the `error` event carries a `ProcessError` coded `protocol` whose `cause` is
the host fault, so a message lost to a dying child is an event you can act on. The channel holds one
failure state: the write callback and the stream error report the same fault once, and every later
`send` resolves `false` with no further event.

A channel the package or consumer has ended stays quiet for its remaining life. A `stop`, a
`destroy`, or a channel that was never writable settles every pending write `false` and emits
nothing. The constructor-supplied `input` write and its closing `end` form the initial input phase;
a fault arising from that sequence also emits nothing and creates no channel-failure state. Only a
`writable: true` channel that has not yet ended surfaces a later host fault as `protocol`.

An ordinary write settles as soon as the kernel accepts it. A write larger than the host's pipe
buffer to a child that never reads it can fill the pipe and remain unconfirmed. `delivery` bounds
that wait: an unconfirmed write resolves `false` after the given milliseconds, and no event fires,
because the bound expiring is not a fault the host reported. Omit `delivery`, or pass `0`, and the
write stays pending until the channel faults or teardown settles it.

Neither mechanism proves delivery, so a consumer that needs a deadline still arms its own timer and
calls `stop`. On Windows 11 with Node v24.18.1, measured on 2026-08-21, a child that closes its own
file descriptor 0 can leave the parent's pipe writable: `send` resolves `true` and no fault is ever
reported while that child stays alive, so `true` there records bytes taken into a pipe nobody will
read. After that child exits, `send` resolves `false` because the channel is closed, and a write
still pending when it exits fails with the host's `EOF` and arrives as the `protocol` error.

```ts
import { createProcess } from '@orkestrel/process/server'

const echo = createProcess({
	command: {
		file: 'node',
		arguments: ['-e', 'process.stdin.on("data", (chunk) => process.stdout.write(chunk))'],
	},
	workspace: process.cwd(),
	writable: true,
})

await echo.send('ping') // true — the host accepted the bytes
await echo.stop() // true — the native exit was observed
await echo.destroy()
```

A `Duplex` opens the same channel with no switch and writes to it with `write` rather than `send`.
`write` puts the exact bytes on the channel and appends nothing, so a caller framing its own protocol
composes the header and the delimiter itself. Every preceding refusal holds for `write` unchanged: it
never rejects, and it resolves `false` for a channel that was closed, destroyed, ended, or failed,
for a write left unconfirmed through `delivery`, and for a call made after `stop` or `destroy` began.
The host can queue the payload, so treat the array you passed as owned by the channel until the
returned promise settles.

`end` closes a duplex's channel without terminating anything. Every call shares one barrier, which
resolves after the host flushes the writes it had already accepted. That flush carries no bound of
its own: a child that stops reading its input leaves the accepted bytes in the pipe, and the barrier
stays pending for as long as they sit there. Race `end` against a window of your own when you need a
bound, the way [Close a byte duplex cooperatively](#close-a-byte-duplex-cooperatively) does, rather
than awaiting it bare. A `write` after `end` resolves
`false`, because the host stops reporting an ended channel writable — that refusal is derived from
the channel's state rather than declared by a second flag. The ended channel then stays quiet for its
remaining life, exactly as a package-ended one does: a later host fault on it settles pending writes
and emits no `error` event.

`ProcessInterface` carries no `end`, because a `Process` fixes its channel's lifetime at
construction. `writable: false` or omitted closes stdin after any initial `input`, and `writable:
true` keeps it open until termination.

### Termination

`stop` terminates the child tree, awaits its observed exit, and reports whether that exit arrived. It
resolves `true` when the child's native exit was observed and `false` when the confirmation wait
elapsed without it. Every call shares one termination, and the liveness fields are read again before
each signal, so no signal reaches the child's own pid after an observed exit. On a POSIX host the
group the child led can still receive one, through `stopGroup`, as the host table later in this
section states. The window between initiating a signal and the host delivering it belongs to the
operating system, which is the limit of what any caller can hold. `destroy` runs `stop`, destroys stdin so every pending `send` settles, then destroys
the emitter last; it always resolves, including when termination was never confirmed.

`stop` and `destroy` each settle after [the terminal moment](#the-terminal-moment), bounded by
`drain`, so a descendant holding an inherited pipe cannot hold either one open. `destroy` destroys the emitter
after the frozen state exists, so a consumer watching the `stderr` event and a consumer reading
`evidence` end on the same bytes.

`Duplex` terminates through the same verbs with the same bounds and the same barriers. Run its
cooperative shutdown first where the child supports one: call `end`, race `ended` against a window
of your own, and call `stop` when that window expires.

POSIX detachment creates the process group that tree termination signals. The child therefore
survives the supervisor's `SIGKILL` and does not receive the terminal's `SIGINT`. Call `stop` or
`destroy` during an orderly shutdown.

No bounded wait leaks a listener. `destroy` removes the abort listener it registered on the caller's
`signal`, so a long-lived controller does not accumulate one per child; the release happens at the
terminal moment, which is where every other observation surface is released, rather than at the
`destroy` call. `waitForExit` releases its own `exit` listener when its deadline elapses before the
exit, and `waitForClose` releases its own `close` listener the same way, so a child driven through
several bounded waits accumulates none either. `ProcessChildInterface` declares the `off` that
release needs, so a caller composing a stop of its own from the published contract releases it too.

`PROCESS_CONFIRMATION` bounds each awaited step of a stop rather than the stop as a whole, so a
worst-case termination spends more than one of them. On a POSIX host the cooperative wait after
`SIGTERM` is bounded by `grace` and the wait after `SIGKILL` by `PROCESS_CONFIRMATION`. On Windows
the `taskkill` call is bounded by `PROCESS_CONFIRMATION` and the wait that follows it by another.

`executeSync` ends only the root process when its `timeout` elapses. A descendant can remain live
because the synchronous host exposes no tree-termination phase. Use `execute` or `Process` when the
timeout must terminate the child tree.

POSIX and Windows terminate differently, and only POSIX has a cooperative phase.

| Host    | Sequence                                                                                                                                                                                                                                                                                                                                  | `grace`  |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| POSIX   | `SIGTERM` to the process group, wait `grace`, then `SIGKILL` to the group — each signal reaching the child directly when no group owns its pid. After the child's exit, the same pair reaches the group while a member recorded at that exit remains and a member has not exited, the `grace` wait ending early when the read ends close. | used     |
| Windows | `taskkill /F /T` on the whole tree at once, with a direct kill after the utility reports failure.                                                                                                                                                                                                                                         | not used |

Windows has no signal a process group can receive, so `killTree` ends the tree through the
`taskkill.exe` utility addressed by its absolute `System32` path, which stops a `PATH` override
substituting another program. That call is bounded by the confirmation window and is killed itself
when the window elapses. A tree is discoverable only while its root lives, so a descendant that
outlives the root is beyond this mechanism; Windows job objects, which would close that gap, are not
part of this package.

`stopChild` therefore returns for an already-exited child before any route to its pid runs, on every
host. The host has reaped that number and can have handed it to another process, so signalling it or
naming it to `taskkill` reaches a process this package never spawned. Nothing recoverable is given
up by returning: measured on Windows 11 with Node v24.18.1 on 2026-08-21, `taskkill /F /T` against a
live root reaped every descendant in the fixture set, and against an exited root it reported the
process as not found while the descendant kept the pipe open and delivered for a further 2.28s. On
Windows a descendant whose root has exited is beyond every mechanism here, and the `drain` bound is
what ends the wait for it.

A POSIX process group outlives its leader's exit while it has a member, but its id alone does not
prove that: after every member has left, the host can hand the id to an unrelated group. `Process`,
`Duplex`, and `execute` spawn every POSIX child as the leader of its own group, apart from the
caller's. When they observe the child's exit, `collectGroupMembers` records the members the group
still holds, each as its id and its start time. After `stopChild` returns they call `stopGroup`,
which signals the group only while `inspectProcess` reads a member that has not exited and, checked
last, the group still holds a member with an identical id and start time from that record. One
identity scan is all that separates that check from each signal. An exited child that left no
descendant therefore costs no wait. An empty or unreadable record signals nothing, and so does a
host that publishes no `/proc` process table, or a table whose `self/stat` names another process,
as one mounted from another PID namespace does; there only the drain bound ends the wait. A
descendant that left the group, by starting a session of its own, is beyond this route. So is a
descendant forked after the child's exit, from the moment no recorded member remains in the group,
its own ancestors included; the drain bound is what ends the wait for either.

After an undrained cutoff, no mechanism here can report whether further diagnostics existed, and that
is a limit rather than an omission. Node exposes no count of the writers still holding a pipe, and a
descendant that outlives its root is beyond `taskkill /F /T`, so nothing observable settles the
question. `drained: true` carries no such limit: the read ends closed, so `evidence` holds everything
the child wrote. Start a teardown while the root is still alive to keep the ordinary case on that
branch.

`killProcess` is the direct signalling helper underneath. On a POSIX host it signals the negated pid,
which reaches the detached child's whole process group. When the host reports that no group owns the
pid, it falls back to signalling the child directly, so `killProcess` and `stopChild` also support a
non-detached child. On Windows, or when no pid is available, it signals the child alone. Every other
throw during signalling is swallowed, because the process can exit between the caller's liveness
check and the call, and the child's native exit stays the authoritative terminal state.

`pid` is the host id of the spawned child, and `code` and `signal` are the terminal pair the host
recorded for it. The spawn is eager, so `pid` carries a number by the time `createProcess` returns,
and a spawn that produced no child reports `undefined` for that child's whole lifetime. A `signal`
that already aborted refuses the spawn: no child starts, `pid` stays `undefined`, `terminated` reads
`true`, and the terminal moment arrives after the constructor's caller yields, with
`{ code: null, signal: null, drained: true }`. `code` and
`signal` are `null` while the child runs; the host records them at the native exit, which arrives
before the terminal moment whenever a descendant holds the child's stdio open, so a supervisor
inside that window reads the child's own ending from them. A spawn fault records the host's negative
errno as the `code`, the same value the `exit` promise carries.

An assigned id survives the exit, so `pid` reports no liveness on its own. Derive liveness as
`pid !== undefined && code === null && signal === null`, and derive it again before each use of the
id, because the host reuses a dead child's id and a signal sent to a reused id reaches the process
that holds it. Address a live child yourself with `process.kill(pid, 'SIGTERM')`; on a POSIX host,
negate the id to reach the detached child's whole process group, which is the route `killProcess`
takes.

```ts
import { createProcess } from '@orkestrel/process/server'

const controller = new AbortController()
const child = createProcess({
	command: { file: 'node', arguments: ['server.js'] },
	workspace: process.cwd(),
	grace: 2_000, // POSIX only: the window between SIGTERM and SIGKILL
	signal: controller.signal, // abort terminates through the same bounded stop
	on: {
		stderr: (chunk) => process.stderr.write(chunk),
		exit: ({ code }) => console.log(`server exited with code ${String(code)}`),
	},
})

controller.abort()
const { drained } = await child.exit // false when the drain bound cut the streams off
console.log(child.evidence) // the frozen stderr tail, at most PROCESS_EVIDENCE bytes
console.log(drained)
await child.destroy()
```

## Command resolution

No spawn in this package uses an implicit shell. `buildSpawn` resolves one command into the file, the
argument vector, and a `verbatim` flag, and every entry point — `Process`, `execute`, `executeSync`,
and `detach` — spawns through it. The host boundary passes its platform into the pure candidate and
batch decisions. A metacharacter in an argument therefore reaches the child as data rather than as
syntax: the one path that builds a command line at all — a Windows `.cmd` or `.bat` script — runs
through an explicit quoted `cmd.exe /d /s /c` invocation, and the one argument that invocation could
corrupt is refused rather than passed.

A POSIX platform input leaves the file lookup to `execvp`, so `resolveExecutable` returns
`undefined` and the command file is spawned as written. A Windows platform input needs the lookup,
because the host searches the working directory before `PATH` and applies `PATHEXT`, and Node
reproduces neither for a direct spawn. `buildExecutableCandidates` makes that decision and the
ordered candidate list pure, so every platform input executes on every test host.
Within each searched directory, `buildExecutableCandidates` enumerates `PATHEXT` candidates for an
extensionless name. For an extension-bearing name, it enumerates the literal path before `PATHEXT`
candidates: `report.txt` resolves to a `report.txt` file where one exists, and to `report.txt.cmd`
where none does. The lookup reads the child's effective environment, so an overridden `PATH`
selects the executable the child would have found, it falls back to `PROCESS_PATHEXT` when the
environment declares no `PATHEXT`, and it accepts a candidate only when `namesFile` reports a regular
file. When no candidate is a regular file, `resolveExecutable` returns `undefined` and `buildSpawn`
preserves the command file as written for native spawning.

A resolved `.cmd` or `.bat` script cannot be spawned directly. `buildSpawn` runs it through an
explicitly quoted `cmd.exe /d /s /c` command line and sets `verbatim`, so the host receives that line
as written. `quoteArgument` wraps a token carrying whitespace or a metacharacter in double quotes and
doubles an embedded quote. `quoteArgument` includes `%` in the quoted set, so `quoteArgument('%1')`
returns `"%1"`. Quoting does not prevent percent expansion, which is why the batch path refuses that
argument before spawning.

One argument cannot survive that command line: `cmd.exe` expands `%NAME%` before it parses quotes,
so no quoting carries a percent sign through to a batch target. On Windows, `buildSpawn` refuses an
argument carrying `%` when the resolved target is `.cmd` or `.bat`, with a `ProcessError` coded
`invalid` carrying the argument on `context.value`. The batch path has these outcomes: an argument
reaches the child as written, or the call fails. No path rewrites one. Off the batch path a percent
sign is ordinary text and passes untouched.

Because no spawn passes `shell: true`, Node's `DEP0190` deprecation warning — which fires when a
`.bat` or `.cmd` file is spawned through a shell with arguments — cannot come from this package.

The whole batch path is Windows-only, extension and all. A POSIX host has no `cmd.exe` and no
restriction on spawning a file directly, so a target named `worker.cmd` spawns directly there, keeps
`verbatim` at `false`, and receives a percent sign as literal text. The extension classifies a target
only on the host where the extension means something.

Every entry point snapshots the command before it validates, through `snapshotCommand`. The object
validated is the object spawned: each property is read exactly once, so a `file` getter that returns
one executable to the validator and another to the spawn cannot exist, and the argument vector and
the environment record are copied and frozen, so a caller mutating either after the call cannot reach
the child.

```ts
import {
	buildExecutableCandidates,
	buildSpawn,
	formatCommand,
	quoteArgument,
	snapshotCommand,
} from '@orkestrel/process/server'

snapshotCommand({ file: 'git', arguments: ['status'] }) // { file: 'git', arguments: ['status'] }

formatCommand({ file: 'git', arguments: ['status'] }) // 'git status'
quoteArgument('status') // 'status'
quoteArgument('a&b') // '"a&b"'
quoteArgument('%1') // '"%1"'
buildExecutableCandidates('git', 'C:\\work', { PATH: 'C:\\bin' }, 'win32')
// [
//   'C:\\work\\git.COM', 'C:\\work\\git.EXE', 'C:\\work\\git.BAT', 'C:\\work\\git.CMD',
//   'C:\\bin\\git.COM', 'C:\\bin\\git.EXE', 'C:\\bin\\git.BAT', 'C:\\bin\\git.CMD',
// ]
buildSpawn({ file: 'node', arguments: ['--version'] }).verbatim // false
```

### The child environment

`mergeEnvironment` builds the environment one child receives. Later maps override earlier ones, an
`undefined` value unsets a key, and on Windows the keys fold case-insensitively with the last writer
winning, so `PATH` followed by `Path` yields one variable rather than a rival pair the host would
resolve unpredictably. On every other host the parent environment drops each variable whose
lower-cased name an override claims, an unset included, because a tool such as npm reads its
`npm_config_` variables case-insensitively there too; the overrides keep their exact-case keys. `readVariable` reads one variable back under the same folding rule. Their
`mergePlatformEnvironment` and `readPlatformVariable` leaves accept an explicit platform, so every
folding decision executes on every test host.

`ProcessCommand.isolated` decides whether the parent environment is a layer at all. Omitted or
`false`, the overrides merge over the parent environment; `true`, the child environment is the
overrides alone from this package's side. That qualification is exact on Windows: libuv injects a
host set — `PATH`, `SYSTEMROOT`, `TEMP`, `USERPROFILE`, and several more — into any explicit
environment, so an isolated child there still receives those variables from the host.
On a POSIX host, `isolated: true` removes `PATH`, so pass an absolute file or include `PATH` in the
overrides when the child uses a bare command name.

```ts
import { mergeEnvironment } from '@orkestrel/process/server'

mergeEnvironment(true, { TOKEN: 'a' }) // { TOKEN: 'a' } — the overrides alone
mergeEnvironment(false, { TOKEN: 'a' }, { TOKEN: undefined }).TOKEN // undefined — the override unset it
```

Read the difference back from the child rather than from the merge, because the host has the last
word on it:

```ts
import { executeSync } from '@orkestrel/process/server'

const printer = 'process.stdout.write(Object.keys(process.env).sort().join(","))'
const keys = executeSync({
	file: process.execPath,
	arguments: ['-e', printer],
	environment: { TOKEN: 'a' },
	isolated: true,
}).stdout.split(',')

keys.includes('TOKEN') // true — the override reached the child
keys.includes('SYSTEMROOT') // true on Windows, false on a POSIX host
```

## One-shot runs

The `execute` function runs a command to completion, buffers its output, and resolves an
`ExecuteResult`. The `executeSync` function is the blocking counterpart. Use either when you want
the exit and the captured output together, without managing a live stream.

`ExecuteOptions` are all optional:

| Option        | Type                                  | Default               | Meaning                                                                                                                   |
| ------------- | ------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `workspace`   | `string`                              | current directory     | The working directory.                                                                                                    |
| `environment` | `Record<string, string \| undefined>` | inherit the parent    | Overrides applied last; `undefined` unsets a key.                                                                         |
| `input`       | `string`                              | the command's `input` | Standard-input payload, including NUL, overriding `command.input`.                                                        |
| `timeout`     | `number`                              | `0` (disabled)        | Milliseconds before the child is terminated; `0` or omitted disables it.                                                  |
| `grace`       | `number`                              | `PROCESS_GRACE`       | The POSIX `SIGTERM` to `SIGKILL` window when a timeout or abort ends it.                                                  |
| `signal`      | `AbortSignal`                         | none                  | Aborting this signal terminates the run and reports `aborted`; a signal already aborted refuses the run before the spawn. |
| `strict`      | `boolean`                             | `true`                | When `false`, resolve with the result on failure instead of rejecting.                                                    |
| `limit`       | `number`                              | `PROCESS_OUTPUT`      | Maximum captured bytes for stdout and for stderr, each.                                                                   |

`ExecuteSyncOptions` carries the same set without `grace` and without `signal`, because the
synchronous host offers neither a cooperative termination window nor in-flight cancellation.

Every option and command property is read once, before the child is spawned, in `execute` and in
`executeSync` alike. The value validated is therefore the value spawned, whatever a getter behind an
option returns on a later read, and a getter that throws does so while nothing has started.

`input` is standard-input payload and carries no NUL restriction on either option shape:

```ts
import { executeSync } from '@orkestrel/process/server'

const input = `left${String.fromCodePoint(0)}right`
const echoed = executeSync(
	{ file: process.execPath, arguments: ['-e', 'process.stdin.pipe(process.stdout)'] },
	{ input },
)
echoed.stdout === input // true
```

The `execute` function writes `input` with a host callback. A fault while that write is pending,
before any timeout or abort began, ends the run by design and makes `failed` true. With
`strict: true`, the rejection is coded `input`, its message states that standard-input writing
failed, and it carries the host fault as its `cause`; with `strict: false`, the result carries no
cause member. A fault that arrives after a termination began is that termination's consequence, so
the run rejects as `timeout` or `spawn` instead. This behavior is distinct from the quiet
constructor input phase of `Process`.

A run with no `timeout` and no `signal` is unbounded, and what it waits for is stdio completion
rather than process exit. A descendant that inherits the child's stdio holds those pipes open after
the child itself has exited, and the run stays pending for as long as the descendant lives. Give
`execute` a `timeout` wherever the command may start a descendant that inherits its stdio; the bound
that the later [Where `execute` and `executeSync` differ](#where-execute-and-executesync-differ)
section describes applies to a terminated run and cannot rescue one that was never bounded.

### The result family

`ExecuteResult` reports the outcome through booleans. `failed` is derived from the rest of the
result, and `expired`, `aborted`, and `truncated` each report one specific thing that happened.

| Field       | True when                                                                  |
| ----------- | -------------------------------------------------------------------------- |
| `failed`    | The run did not complete successfully, whatever ended it.                  |
| `expired`   | The run's own `timeout` elapsed before completion.                         |
| `aborted`   | The caller's `signal` aborted the run before completion.                   |
| `truncated` | Either stream exceeded `limit`, so the captured text is the retained head. |

`failed` is derived: a run failed when it timed out, was aborted, ended on a host fault, was ended by
a signal, or exited with a code other than `0`. A `null` code from a spawn fault is therefore a
failure, an abort is a failure, and a synchronous overflow is a failure. `expired` and `aborted` are
the ways the run ended the child rather than the child ending itself, and only the earliest observed
is recorded, so they are mutually exclusive. For a `strict: false` caller, `failed: true` with
`expired`, `aborted`, and `truncated` false, `code: 0`, and `signal: null` is the residual signature
that a host fault ended the run.

A spawn fault reports the host's negative errno in `ProcessExit.code` and an asynchronous
`ExecuteResult.code`. The synchronous `executeSync` result reports `null` instead.

By default a failed run rejects with a `ProcessError` carrying the `ExecuteResult` on its `result`
property. An expired run carries code `timeout`, and a host fault while writing standard input,
before any termination began, carries code `input`; every other failure carries code `spawn`. Passing `strict: false` settles with
the result even on failure, so you inspect `failed` yourself.

```ts
import { execute } from '@orkestrel/process/server'

// Rejecting form (the default): a failed run throws.
const version = await execute({ file: 'node', arguments: ['--version'] })
version.failed // false
version.stdout.startsWith('v') // true

// Non-rejecting form: inspect the outcome directly.
const outcome = await execute(
	{ file: 'node', arguments: ['-e', 'process.exit(3)'] },
	{ strict: false },
)
outcome.failed // true
outcome.code // 3
```

### Output bounds

Each of `stdout` and `stderr` is capped at `limit` bytes, keeping the captured head and never
splitting a UTF-8 sequence. `truncated` reports that a cap was reached; `execute` and `executeSync`
differ in what they do about it.

`execute` captures one byte past that bound, so the final trim reads the first excluded byte and
retreats off a sequence the cut split. `executeSync` hands `limit` to the host as `maxBuffer` and
arrives at the same place from the other side: a child that overruns that ceiling still returns the
bytes the host had already read, which reach past `limit`, so the trim has its excluded byte there
too. Neither function returns a split sequence, and the returned text is bounded by `limit` in each
case. `captureChunk` applies the per-chunk bound `execute` captures under:

```ts
import { Buffer } from 'node:buffer'
import { captureChunk } from '@orkestrel/process/server'

captureChunk(Buffer.from('hello'), 3)?.toString('utf8') // 'hel'
captureChunk('hello', 3) // undefined
```

One `truncated` flag covers both streams, so a consumer that parses `stdout` structurally cannot
tell from the result which stream overflowed. Nothing in the result recovers that: both captured
strings are trimmed to `limit`, so a stream that stopped exactly at the cap and a stream that ran
past it read the same length. Where the distinction matters, re-run with a `limit` high enough that
`truncated` is `false`, then compare each captured length against the original bound — or supervise
the child with `Process`, which bounds `lines` and `evidence` separately.

`execute` keeps reading past the cap, discards the excess, and reports `truncated` without failing
the run. `executeSync` has no such option: the host ends the child with `SIGKILL` when the overflow
arrives, so its result reports `truncated` and `failed` together, with the partial output trimmed to
`limit`.

```ts
import { execute, executeSync } from '@orkestrel/process/server'

const script = 'process.stdout.write("x".repeat(4096))'

const streamed = await execute(
	{ file: 'node', arguments: ['-e', script] },
	{ limit: 16, strict: false },
)
streamed.truncated // true
streamed.failed // false

const blocking = executeSync(
	{ file: 'node', arguments: ['-e', script] },
	{ limit: 16, strict: false },
)
blocking.truncated // true
blocking.failed // true
blocking.signal // 'SIGKILL'
```

### Where `execute` and `executeSync` differ

`executeSync` is not a synchronous mirror of `execute`. Read the differences before you swap one
for the other.

| Subject         | `execute`                                                 | `executeSync`                                        |
| --------------- | --------------------------------------------------------- | ---------------------------------------------------- |
| Cooperative end | `grace` between `SIGTERM` and `SIGKILL` on a POSIX host.  | None; a timeout ends the root alone with `SIGKILL`.  |
| Descendants     | A timeout or abort terminates the child tree.             | A timeout can leave descendants running.             |
| Cancellation    | An `AbortSignal` terminates the run and sets `aborted`.   | None; the host offers no in-flight cancellation.     |
| Overflow        | Reports `truncated` and keeps the run successful.         | Reports `truncated` and `failed`, killing the child. |
| Spawn fault     | Reports the host's negative errno in `code`.              | Reports `null` in `code`.                            |
| Refusal         | Rejects before spawning, because it is an async function. | Throws before spawning.                              |

`execute` and `executeSync` share the rest: the same resolver and no implicit shell, the same
environment merge, the same `input` override, the same `limit` bounding, and the same `strict`
behavior.

`execute` also bounds what follows termination. After a timeout or an abort ends the child,
`stopChild` runs, then `stopGroup` ends a POSIX descendant still in the child's group, and the
outcome is then awaited for one further `PROCESS_CONFIRMATION`, so a descendant still holding the
child's stdio cannot keep a terminated run pending forever. Nothing
bounds a run that was never terminated: with no `timeout` and no `signal` there is no deadline to
reach, and the run waits on stdio completion for as long as the descendant holds the pipe.

## Detached spawns

`detach` spawns a command and returns immediately. The child owns no stdio, is unreferenced, and
outlives this process, so nothing here observes its outcome. Its environment comes from the command's
own `environment` and `isolated` rather than from a per-invocation override, and `DetachOptions`
carries only the directory the child starts in.

`detach` returns nothing, not a process id. Fire-and-forget is the whole contract: an id you cannot
observe an exit for invites a supervision you would have to build yourself. Use `Process` when you
need the pid, the streams, the events, or a bounded stop.

`detach` validates first, so a malformed working directory or command string throws a `ProcessError`
coded `invalid` before anything is spawned. It reads each option once, so the working directory it
validated is the one the child starts in. After the spawn, a host fault is swallowed rather than
crashing the caller.

```ts
import { detach } from '@orkestrel/process/server'

detach({ file: process.execPath, arguments: ['-e', ''] }, { workspace: process.cwd() })
```

## The keyed registry

`ProcessManager` holds live children by id. `launch` spawns a `Process` under an id, registers it,
and emits `launch`. A child that settles removes itself from the registry and emits `exit`, so
`count` and `processes` reflect only live children, and that eviction needs no polling. `destroy`
destroys every child, clears the registry, then destroys the registry emitter last, so `count` is `0`
afterwards.

`destroy` tears each child down rather than only stopping it, so each child's own observation emitter
is destroyed too and every subscription on it goes silently inert: a `stderr` or `exit` listener
registered on a child stops firing, and nothing reports that it did. The registry emitter is
destroyed after all of them. Read a terminal state you still need from the child's `exit` promise,
which settles independently of any emitter.

Eviction follows the child's own `exit` promise, which no listener can forge, so it lands one
microtask after the child's public `exit` event. A listener on that event still sees the child
registered; a listener on the manager's `exit` event sees it gone.

```ts
import { createProcessManager } from '@orkestrel/process/server'

const manager = createProcessManager({
	on: {
		launch: (id) => console.log(`launched ${id}`),
		exit: (id, { code }) => console.log(`${id} exited with code ${String(code)}`),
	},
})

const child = manager.launch('probe', {
	command: { file: 'node', arguments: ['--version'] },
	workspace: process.cwd(),
})
manager.count // 1
manager.process('probe') === child // true
manager.processes().length // 1

await child.exit
manager.count // 0 — the settled child evicted itself

await manager.destroy()
```

`launch` refuses in these ways, and a spawn fault is none of them: a child that fails to spawn is
returned, and its fault surfaces through its own `exit` and `error` event rather than from `launch`.

- A `duplicate`-coded `ProcessError` when the id is already live.
- A `protocol`-coded `ProcessError` after `destroy` has begun. The check runs again after the child
  exists, because reading an option runs your own code and that code can start the teardown; a
  registry being destroyed adopts nothing, so the child it has already spawned is destroyed and the
  launch is still refused. The `protocol` refusal throws synchronously, and the `destroy` barrier
  covers that child's teardown, so the refused child reaches its terminal moment before the barrier
  resolves.
- An `invalid`-coded `ProcessError` when an option or command string is malformed. The id is
  reserved before the child is constructed and released when construction throws, so a refused launch
  strands no key.

The `stop` overloads terminate by scope. `stop(id)` resolves `true` only when the child was live and
its native exit was confirmed, so a not-live id and an unconfirmed termination both resolve `false`.
`stop(ids)` resolves `true` only when every named child did. `stop()` with no argument terminates
every live child and resolves `void`.

## Errors

`ProcessError` is the one failure type, carrying a stable machine-readable `code`. Narrow a caught
value with `isProcessError`, then branch on `code`.

| Code        | Raised when                                                                                               |
| ----------- | --------------------------------------------------------------------------------------------------------- |
| `spawn`     | A rejecting run failed outside its own timeout or input write.                                            |
| `timeout`   | A rejecting run's own `timeout` elapsed before completion.                                                |
| `input`     | `execute` alone: a rejecting run's standard-input write reported a host fault before any termination.     |
| `duplicate` | `ProcessManager.launch` reused an id that is already live.                                                |
| `protocol`  | `ProcessManager.launch` ran after `destroy` began, or a supervised channel's open stdin reported a fault. |
| `invalid`   | A public input was refused before anything was spawned.                                                   |

`isProcessError` recognizes an error thrown by another installed copy of the package. It reads a
global own-property brand rather than `instanceof`, so a duplicate installation and an ESM/CommonJS
module copy both narrow. Recognition holds across copies that stamp their own identity under
`Symbol.for('@orkestrel/process.ProcessError')` as a non-enumerable, non-writable own property. The guard
requires the native `Error` base, a prototype other than `Error.prototype`, a declared code, and
correctly shaped optional context and result members. It never reads `name`, so subclass instances
pass. Older boolean brands, transparent proxies, and branded plain objects fail recognition.

A run failure carries its `ExecuteResult` on `error.result`, and its command line, exit `code`, and
`signal` on `error.context`. A duplicate-id and a protocol failure carry the offending `id` on
`error.context`. A validation failure carries the rejected input on `error.context.value`. The
underlying cause, when one exists, is retained on `error.cause`; an aborted run carries the
`reason` of the caller's signal there. A standard-input fault that arrives after a timeout or an abort
began is that termination's consequence, so the run still rejects as `timeout` or `spawn`. A signal
that already aborted refuses the run before the spawn and rejects the way an abort during the run
does, as a `spawn`-coded error whose `result` reports `aborted`; its `code` and `signal` are both
`null`, because no child ran.

```ts
import { createDuplicateError, createInvalidError, createProtocolError } from '@orkestrel/process'

createDuplicateError('build').code // 'duplicate'
createProtocolError('build').code // 'protocol'
createInvalidError("option 'grace'", -1).code // 'invalid'
createInvalidError("option 'grace'", -1).context?.value // -1
```

Every public entry point validates before it spawns. `execute` rejects rather than throwing, because
an async function cannot throw synchronously; the `Process` constructor, `executeSync`, and `detach`
all throw.

```ts
import { executeSync } from '@orkestrel/process/server'
import { isProcessError } from '@orkestrel/process'

try {
	executeSync({ file: 'node', arguments: ['--version'] }, { timeout: -1 })
} catch (error) {
	if (isProcessError(error)) {
		error.code // 'invalid'
		error.context?.value // -1
	}
}
```

`createExecuteError` constructs rejecting run failures other than standard-input write faults, and
`buildExecuteResult` assembles the result each error carries.

```ts
import { buildExecuteResult } from '@orkestrel/process/server'
import { createExecuteError } from '@orkestrel/process'

const result = buildExecuteResult({
	command: 'node -e process.exit(1)',
	stdout: new TextEncoder().encode('ok'),
	stderr: new Uint8Array(0),
	code: 1,
	signal: null,
	expired: false,
	aborted: false,
	truncated: false,
	limit: 1_024,
})

result.failed // true
createExecuteError(result).code // 'spawn'
createExecuteError(result).result === result // true
```

## Observing

`Process`, `Duplex`, and `ProcessManager` each expose a typed `emitter` for fire-and-forget
observers — logging, metrics, tracing. Subscribe through `child.emitter.on(...)` or
`manager.emitter.on(...)`, or wire initial listeners through the `on` option; supply an `error`
handler to receive a listener's throw. The `error` handler and the `error` event are distinct: the
handler receives a listener's own throw, while the `error` event carries a child or channel fault.
Emitting is observation-only: every event fires after the transition it reports, and a throwing
listener is isolated and routed to the `error` handler, never onto a domain event, so a faulty
observer cannot corrupt the engine.

| Event map                | Events                                                            |
| ------------------------ | ----------------------------------------------------------------- |
| `ProcessEventMap`        | `stderr(chunk)` · `error(cause)` · `exit(exit)`                   |
| `DuplexEventMap`         | `stdout(chunk)` · `stderr(chunk)` · `error(cause)` · `exit(exit)` |
| `ProcessManagerEventMap` | `launch(id)` · `exit(id, exit)`                                   |

A `Process` emits `stderr` for each decoded standard-error chunk, `error` when the child fails to
spawn, when the child itself errors, and when the host reports a fault on the standard-input
channel after the constructor input phase, and `exit` once, with the terminal `ProcessExit`, when
the child settles. A spawn or child fault carries its cause directly; a standard-input fault carries
a `ProcessError` coded `protocol` whose `cause` is the host fault. A fault arising from constructor
`input` or its closing `end` stays quiet. A spawn fault emits `error` and then still resolves `exit`. A
`ProcessManager` emits `launch` when a child joins the registry and `exit`, with the child's id and
terminal state, when it settles and leaves.

A `Duplex` emits the same `stderr`, `error`, and `exit` moments, and adds `stdout` for each chunk of
raw bytes the host delivered. The `stdout` payload is the duplex's own owned array, so a listener
can keep it past the call, and no `stdout` event follows the `exit` event.

```ts
import { createProcess } from '@orkestrel/process/server'

const child = createProcess({
	command: { file: 'node', arguments: ['worker.js'] },
	workspace: process.cwd(),
})

child.emitter.on('stderr', (chunk) => log.warn(chunk))
child.emitter.on('exit', ({ code, signal }) => metrics.record('worker.exit', { code, signal }))
```

## Patterns

### Collect output in one call

The fence that follows runs one command to completion and reads its captured standard output.

```ts
import { execute } from '@orkestrel/process/server'

const { stdout } = await execute({ file: 'git', arguments: ['rev-parse', 'HEAD'] })
const commit = stdout.trim()
```

### Stream a long-running child and cancel it

The fence that follows reads a child line by line and lets an `AbortController` end it.

```ts
import { createProcess } from '@orkestrel/process/server'

const controller = new AbortController()
const child = createProcess({
	command: { file: 'node', arguments: ['tail.js'] },
	workspace: process.cwd(),
	grace: 1_000,
	signal: controller.signal,
})

setTimeout(() => controller.abort(), 10_000) // stop after ten seconds
for await (const line of child.lines) console.log(line) // ends at the terminal moment
await child.exit
await child.destroy()
```

The abort reaches the terminal moment through the same bounded `stop`, so the loop exits on its own
and the `exit` promise is already settled when the loop returns.

### Close a byte duplex cooperatively

The fence that follows ends the duplex's input, waits out a window of the caller's own, and terminates the child only when that window elapses.

```ts
import { createDuplex } from '@orkestrel/process/server'

const duplex = createDuplex({
	command: { file: 'node', arguments: ['language-server.js', '--stdio'] },
	workspace: process.cwd(),
})

// …on shutdown: end the input, give the child a window of your own, then terminate if it overruns.
const window = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2_000))
const flushed = await Promise.race([duplex.end().then(() => true), window])
const finished = flushed ? await Promise.race([duplex.ended.then(() => true), window]) : false
if (!finished) await duplex.stop()
await duplex.destroy()
```

The window covers `end` as well as the child's own exit, because the flush `end` awaits carries no
bound: a child that stopped reading its input leaves the accepted bytes in the pipe, and awaiting
that barrier bare waits on them indefinitely.

The window is yours rather than the package's. `grace` bounds the gap between `SIGTERM` and
`SIGKILL` once a termination starts, and `drain` bounds the wait for the read ends afterwards;
neither one bounds how long you let a child finish work it was already doing.

### Supervise a fleet by id

The fence that follows launches one child per task under its own id and tears the whole registry down at shutdown.

```ts
import { createProcessManager } from '@orkestrel/process/server'

const manager = createProcessManager()
for (const task of ['lint', 'test', 'build']) {
	manager.launch(task, {
		command: { file: 'npm', arguments: ['run', task] },
		workspace: process.cwd(),
	})
}
// …on shutdown, stop everything and tear down:
await manager.destroy()
```

### Build a bounded stop of your own

The termination helpers are the pieces `stop` composes, and they are exported so a caller supervising
a child it spawned itself gets the same bounded sequence. Reach for `stopChild` first: it is the
whole sequence, and it is host-aware. It returns for a child that has already exited before any
route to its pid runs, because the host has reaped that number and can have handed it to another
process. A descendant whose root exited between your decision and that liveness read is therefore
unreachable, on either host; `drain` is what bounds the wait for it.

```ts
import { spawn } from 'node:child_process'
import { stopChild } from '@orkestrel/process/server'

const worker = spawn(process.execPath, ['-e', 'setInterval(() => undefined, 50)'], {
	detached: process.platform !== 'win32',
	stdio: 'ignore',
})

const confirmed = await stopChild(worker, 5_000, 5_000)
confirmed // true when the native exit arrived
```

`stopChild` reports the child's own ending. Pair it with `waitForClose` to reach the supervision's
ending over a child you spawned yourself, and register that wait before the termination so a close
landing between them is still observed.

```ts
import { spawn } from 'node:child_process'
import { stopChild, waitForClose } from '@orkestrel/process/server'

const collector = spawn(process.execPath, ['-e', 'setInterval(() => undefined, 50)'], {
	detached: process.platform !== 'win32',
})

const closing = waitForClose(collector, 1_000) // registered before the termination
await stopChild(collector, 5_000, 5_000)
const closed = await closing
closed // true when the streams closed inside the bound
```

Drive the pieces yourself only when you want a different sequence — a shorter cooperative window, an
extra warning signal, a step of your own between them. Guard each step with `isExited`, and drive a
child `stopChild` has not been called on: after the host reuses a dead child's process id, signalling
that id reaches its new process.

```ts
import { spawn } from 'node:child_process'
import { isExited, killProcess, killTree, waitForExit } from '@orkestrel/process/server'

const reporter = spawn(process.execPath, ['-e', 'setInterval(() => undefined, 50)'], {
	detached: process.platform !== 'win32',
	stdio: 'ignore',
})

if (!isExited(reporter)) {
	killProcess(reporter, 'SIGTERM') // POSIX: the whole process group
	await waitForExit(reporter, 1_000)
}
if (!isExited(reporter) && process.platform === 'win32') {
	await killTree(reporter.pid ?? 0, 5_000)
}
if (!isExited(reporter)) {
	killProcess(reporter, 'SIGKILL')
	await waitForExit(reporter, 5_000)
}
isExited(reporter) // whether the native exit arrived
```

### Practices

- **Set `grace` to the child's real cleanup budget on a POSIX host** — `stop` waits that long after
  `SIGTERM` before `SIGKILL`, so a child that flushes on shutdown needs enough of a window to finish.
  Windows has no cooperative phase, so the value does nothing there.
- **Read `truncated` rather than assuming captured output is complete** — a `Process` reports a
  `lines` omission, and a run reports the `limit` it hit; a synchronous run fails on that limit while
  an asynchronous run does not.
- **Raise `backlog` for a chatty child you iterate slowly** — the default holds `PROCESS_BACKLOG`
  bytes of unconsumed lines before stdout pauses. Pausing keeps that consumer lossless before
  termination; from the moment a stop begins, retention is capped at twice `backlog`, later lines are
  dropped without pausing, and `truncated` reports the gap.
- **Attach a consumer before the child speaks, or accept the gap** — a `lines` iterator requested
  after the mark was exceeded receives the retained head, a gap, then the live stream.
- **Iterate `lines` once and fan out from that loop** — the stream is single-consumer, so another
  iterator takes lines away from the one already iterating rather than repeating them.
- **Reach for `Duplex` when the child speaks a protocol** — `lines` frames text, and a
  length-prefixed header, a binary payload, or a NUL byte survives no line framer. A duplex hands
  you the exact bytes and lets you frame them.
- **Close a duplex with `end`, then race `ended`, then `stop`** — `end` closes the input and
  terminates nothing, `ended` reports the child's own exit, and `stop` is the escalation for a child
  that overruns the window you gave it. Race `ended` rather than `exit`: `exit` waits out `drain`
  for a descendant holding the pipe, so a window raced against it escalates against a child that
  already ended.
- **Give `execute` a `timeout` when the command can start a descendant** — an unbounded run waits on
  stdio completion, and a descendant that inherited the child's pipes holds it open past the child's
  own exit.
- **Derive liveness before you address `pid`** — a live child is
  `pid !== undefined && code === null && signal === null`, and the host reuses a dead child's id, so
  a signal sent without that check reaches whatever process holds the id.
- **Read `evidence` on a failed exit** — the byte-bounded stderr tail is the diagnostic to attach,
  bounded by `evidence` (default `PROCESS_EVIDENCE`). It freezes at the terminal moment, so read it
  after `exit` settles and keep no copy of your own.
- **Read `drained` before you treat the diagnostics as complete** — `true` reports that the child's
  streams closed, so the diagnostics are everything the child wrote. `false` reports that the `drain`
  bound cut them off, and nothing can report whether more existed, because a descendant the tree
  kill cannot reach can hold an inherited pipe, and the host counts no remaining writers. That is a
  descendant outside the child's POSIX process group, or one whose Windows root already exited.
- **Lower `drain` for a shutdown with a deadline of its own** — the default `PROCESS_DRAIN` bounds
  the wait for a descendant that never releases the pipe. Pass `drain: 0` to cut the streams off as
  soon as the bound is armed.
- **Observe, do not drive** — subscribe to `emitter` for lifecycle moments; emitting is a pure
  side-channel, so a listener never changes what the engine does.

## Vocabulary

Each name on this surface that reads against a house rule is settled here rather than rediscovered.

| Name                     | Ruling                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `execute`, `executeSync` | Use the fixed lifecycle verb for primary work to completion. `executeSync` keeps the ecosystem `Sync` suffix.                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `detach`                 | Retained as a bare verb where the standalone-helper default reads `{verb}{Noun}`. The call site is unmistakable without the noun: `detach` takes a `ProcessCommand` and its own `DetachOptions`, and it is the one word for the spawn that is not awaited. `detachProcess` was refused for repeating the type the argument already carries.                                                                                                                                                                                                                                  |
| `process`, `processes`   | Retained. A registry exposes its contents as accessors named for what they hold, so the manager reads `manager.process(id)` and `manager.processes()`.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `strict`                 | Replaces `reject`. A boolean reads as an adjective asserting a state, and `reject` named the reaction rather than the mode. `strict: false` resolves with the failed result.                                                                                                                                                                                                                                                                                                                                                                                                 |
| `evidence`, `backlog`    | Byte bounds are named for their subject where an entity has several, so a `Process` carries `evidence` and `backlog` rather than flavours of `limit`. A run has one bound, so it is named for the bound: `limit`.                                                                                                                                                                                                                                                                                                                                                            |
| `truncated`              | One name on both surfaces, because it reports one fact: the surface omitted output. Each entity names its own bound — a `Process` omits `lines` past a retention bound, and an `ExecuteResult` omits captured text past `limit`.                                                                                                                                                                                                                                                                                                                                             |
| `run`                    | Kept as the English noun for one invocation — a terminated run, a run that stays pending. It never names a function; `execute` and `executeSync` are named by their identifiers, so the concept carries one term.                                                                                                                                                                                                                                                                                                                                                            |
| `settled`                | Derives literally: it is `true` exactly when `exit` has settled. `closed` was refused because it borrows a Node event name into `ProcessInterface`, which is host-independent enough to type `signal` as a `string`.                                                                                                                                                                                                                                                                                                                                                         |
| `terminated`             | A latched fact that records an initiated termination. It reports that a termination was initiated, not that one is in flight, because the initiation is what a consumer acts on: a child that was asked to end is not a child to send new work to.                                                                                                                                                                                                                                                                                                                           |
| `drain`, `drained`       | The option names the window and the result names its outcome, so one concept carries one term across the option and the result. `drain: 0` is an immediate cutoff rather than a disabled bound, unlike the sibling `delivery`, because an unbounded drain is the defect the option prevents.                                                                                                                                                                                                                                                                                 |
| `Duplex`                 | A second entity rather than a byte mode on `Process`, because a mode would falsify `lines`, `truncated`, and `backlog` on half the instances of one class. It names the two-way byte channel the entity is: bytes in through `write`, bytes out through `stdout`. `Session` belongs to `@orkestrel/middleware`, `Child` collides with the published `ProcessChildInterface` contract, and `Channel` is this package's word for the stdin pipe. The contract borrows only the word from the Node `Duplex` class and types no host stream.                                     |
| `Supervisor`             | The spawn, capture, channel, and termination engine `Process` and `Duplex` compose. It is barrelled because its constructor takes a `ProcessOptions` and a `SupervisorFace`, and a consumer holds both, so a consumer composing a face of its own reaches the same engine `Process` and `Duplex` do.                                                                                                                                                                                                                                                                         |
| `SupervisorFace`         | The callback record a face hands the engine at construction, not a face and not the `Supervisor`'s own face. It carries `Face` rather than the `{Entity}Hooks` form `EmitterHooks` uses, because hooks are optional listeners on an entity that runs without them, while every callback here is a moment the engine must deliver. `{Entity}Interface` was refused because the type declares no behavior of its own: each member holds a function the composing face supplies. It is published because `types.ts` declares it and the server barrel star-exports that module. |
| `ended`, `exit`          | The endings are named apart, because a transport acts on each differently. `ended` is the child's own exit and resolves no value, because `code` and `signal` already carry the facts and a second copy could only drift. `exit` stays on the terminal moment, so `exit`, `settled`, and the `exit` event name one moment on both faces.                                                                                                                                                                                                                                     |
| `end`                    | The consistency class of `destroy`: an idempotent lifecycle member returning the barrier every call shares. `close` was refused for borrowing a Node event name, the reason `settled` already records. It resolves `void` because every fact a result could carry is derivable — a later `write` reports `false`, and `ended` reports the exit.                                                                                                                                                                                                                              |
| `write`, `send`          | Different verbs because they promise different things. `send` frames a line and appends the terminator; `write` puts the exact bytes on the channel and appends nothing. One name over both would hide the terminator at the call site, which is the defect the split prevents.                                                                                                                                                                                                                                                                                              |
| `stdout`, `stderr`       | One face decodes one stream and not the other, because they are read differently. Standard output is a payload a parser consumes, so it stays bytes; standard error is a diagnostic a person reads, so it is decoded, and `evidence` bounds those same bytes.                                                                                                                                                                                                                                                                                                                |
| `backlog`, `writable`    | Omitted from `DuplexOptions` rather than falsified on it. A duplex retains no lines, so no backlog bound applies; its channel is open until `end` closes it, so no switch selects whether one exists. An option that could only ever hold one value is a member a consumer must learn and can never use.                                                                                                                                                                                                                                                                     |

## Tests

Every proof that starts a real child runs in the `src:server` project, because spawning is this
package's server subject. Such a proof is an expensive one, and the fixed isolated projects carry
different subjects: the `distribution` project proves what the packed artifact installs, and the
`service` project proves a live external service. This package drives no external service, so it
declares no `service` project at all. Filing a spawn proof under either subject moves it out of the
default gate, and the package's own behavior then goes unproven until a publish.

Size every budget in a spawning suite — a case timeout, a termination wait, a condition budget —
from a full contended run rather than from an isolated one. Those suites start real children
concurrently, so each case pays for the children every other file starts beside it. On Linux with
Node v22.22.2 on 2026-08-25, `npm run test:src` reported a 6.94s wall duration over 12.86s of
aggregate test time, while the `tests/src/server/processes/ProcessManager.test.ts` file alone
reported 1.97s.
A budget sized from the isolated cost turns that contention into a red gate reporting a timeout, and
a timeout carries no diagnostic about the code.

The pure platform-decision rows execute both `win32` and POSIX inputs on every host. They cover
environment-key folding and merging, `PATHEXT` candidate order, batch routing, argument quoting, and
the percent-sign refusal. The 2026-08-20 Linux reading predates the candidate-order correction.
The corrected candidate-order row has a Windows reading on 2026-09-13 and no Linux reading.
The live POSIX rows were proven on Linux on 2026-08-20, before the terminal-moment fixtures landed.

The live Windows filesystem, `cmd.exe`, and `taskkill.exe` rows execute on Windows only. The
2026-08-21 Windows run settled `killTree` through `taskkill.exe` and grandchild tree termination
through a live root. On Windows 11 with Node v24.20.0 on 2026-09-13, the selected resolution run
settled the `PATHEXT` candidates and the real sibling `.cmd` launch. This command produced that
reading:

```text
npm run test:src:server -- tests/src/server/helpers.test.ts -t "Windows extensionless candidates|Windows sibling launchers"
```

The unproven residue is the live POSIX rows against the same terminal-moment fixtures,
which cover the terminal moment, the drain cutoff, and the descendant that outlives its root. On a
POSIX host, settle them and re-run every server row with this command:

```text
npx vitest run --config vite.config.ts --no-cache --project src:server
```

The standard-input fault rows execute on every host, and only their Windows reading has been taken,
on 2026-08-21. A write still pending when the child exits reports the host's `EOF` there and `EPIPE`
on POSIX, and both arrive through the same `protocol` error, so the rows assert that shape rather
than the errno. The POSIX `EPIPE` fast path is therefore the unproven residue, alongside the delivery
matrix and the line framing across the supported Node lines. A POSIX child that closes its own file
descriptor 0 is also expected to fault where the measured Windows child does not. On a POSIX host,
settle each with the same command.

The pure decision rows do not prove Windows end to end. They prove the decisions.

- [`tests/src/core/errors.test.ts`](../tests/src/core/errors.test.ts) — the error surface:
  `isProcessError` narrowing its own error and refusing a plain `Error`, the codes the guard admits
  compared against the declared `PROCESS_ERROR_CODES` tuple with a refusal control drawn from
  outside it, and recognition of an error constructed by another source copy of the module.
- [`tests/src/server/processes/Process.test.ts`](../tests/src/server/processes/Process.test.ts) —
  the supervised child:
  line framing across every terminator, a split CRLF pair, a carriage-return redraw, and a trailing
  partial line, the bounded backlog under each consumer policy and under a flood of empty lines, the
  byte-bounded `evidence` tail and live `stderr` event, `send` over an open and a closed channel, the
  `delivery` bound against its unbounded control, the `protocol` fault a host-reported channel
  failure raises beside the silence a package-initiated teardown keeps, bounded termination and its
  confirmation, the POSIX escalation from a trapped `SIGTERM` to `SIGKILL`, abort-signal termination,
  the isolated environment, the `invalid` refusals, and `destroy`. The terminal moment carries its
  own rows: the frozen `evidence` tail read against a descendant that keeps writing, the `stderr`
  event and the tail stopping together, `lines` ending an in-flight read after its queued lines, the
  `exit` promise settling after `destroy` ends a descendant through the group its exited root led
  where a POSIX group reaches it and at the cutoff where none does, the `drain` bound driven shorter
  and longer than a descendant release, `stop` alone reaching the moment with no `destroy` call, the
  latched `terminated` refusing a `send`, the released abort listener, the spawn-fault path, and the
  `drain` refusals at each end of its range. The child leads a process group apart from the
  parent's, a signal that already aborted refuses the spawn and still reaches the terminal moment, a
  teardown after a natural exit with no descendant waits out no `grace`, and the multibyte
  `evidence` tail reads the same whatever chunks the stderr pipe delivers.
- [`tests/src/server/processes/Duplex.test.ts`](../tests/src/server/processes/Duplex.test.ts) —
  the byte face: a binary payload carrying NUL bytes, an invalid UTF-8 sequence, a lone carriage return, and an embedded line
  feed arriving byte-identical in one event, a half-megabyte stream reassembled byte for byte, and
  each emitted chunk read as a plain owned array against a raw spawn of the same child as the
  control. `write` echoing its exact bytes with no terminator added, refused after `end`, inside a
  `stop`, and after the child settles, bounded by `delivery` against an unbounded control, settled
  `false` by teardown with no event, and raising one `protocol` error on a host-reported channel
  fault. `end` leaving the child running against a reading child as the control, sharing one barrier,
  carrying a self-exiting child to each ending with no `stop` call, escalating to `stop` when the
  child overruns, keeping an ended channel quiet when a pending write later faults, and changing
  nothing after a `stop`. The endings pulled apart by a descendant holding the pipe, the `exit` event
  and promise agreeing once, the pid and the frozen `evidence` tail beside the live `stderr` chunks,
  the spawn-fault path, the spawn a signal that already aborted refuses, and the `invalid` refusals.
- [`tests/src/server/processes/Supervisor.test.ts`](../tests/src/server/processes/Supervisor.test.ts)
  — the engine driven through a literal face: the moment order that ends the face's read pipeline, freezes the
  terminal state, and only then releases the face; the backpressure release reaching a face holding
  a paused stdout before the termination sequence rather than after it; `ended` settling at the
  native exit while `exit` waits out the drain a descendant holds open; a `deliver` refused once a
  termination has begun; and the one barrier every `end` call shares, with the child ending itself
  because its input ended.
- [`tests/src/server/factories.test.ts`](../tests/src/server/factories.test.ts) — the
  interface-oriented constructors: each `create*` return carrying every member its interface
  declares, the construction options reaching the entity's own command and emitter rather than
  stopping at the factory, and the `backlog` refusal proven to precede the spawn against a control
  child whose marker dates one.
- [`tests/src/server/processes/ProcessManager.test.ts`](../tests/src/server/processes/ProcessManager.test.ts)
  — the registry: `launch` registration and its `duplicate`, `protocol`, and `invalid` refusals, including
  a teardown started from inside the caller's own option getter, the terminal moment of the child
  that refusal spawned arriving before the barrier resolves, the eviction of a child whose
  descendant holds the pipe at the drain cutoff, the unforgeable eviction and its ordering, the
  query surface, the `stop` overloads, and emitter-last `destroy`.
- [`tests/src/server/cloners.test.ts`](../tests/src/server/cloners.test.ts) — the command
  snapshot: each property read exactly once through a caller's own getter, the frozen argument
  vector and environment record a later mutation cannot reach, and the absent optional that stays
  absent rather than becoming an explicit `undefined`.
- [`tests/src/server/helpers.test.ts`](../tests/src/server/helpers.test.ts) — the building blocks
  and the spawns that compose them: `PATHEXT` candidates for extensionless names, the literal path
  before `PATHEXT` candidates for extension-bearing names, the real Windows sibling `.cmd` selected
  across bare, relative, and absolute inputs and run through `executeSync` and `execute`, unresolved
  command-file preservation through `buildSpawn`, each platform input to the quoted batch builder
  and its percent-sign refusal, the environment merge under each platform input, the UTF-8-safe
  byte bounds retreating a cut to a code-point boundary, the per-chunk capture bound and the byte it
  keeps past `limit`, the validators, the termination helpers, and `waitForClose` across a close
  inside its deadline, a deadline that elapsed first, and the listeners it leaves behind. The
  environment rows drop an inherited variable an added name claims under every platform input. The
  tail trim keeps the longest code-point suffix at every cut of a mixed-width text, and
  [`tests/src/server/helpers.bench.ts`](../tests/src/server/helpers.bench.ts) reads its cost at a
  64 KiB bound against the array walk it replaced. `inspectProcess` reads a real unreaped zombie and
  its group as ended, the process-table readers run over inert tables, each reading they cannot take
  included, `matchesTableHidden` reads a `hidepid` mount whose line carries an optional field and an
  escaped mount point as hiding, a table whose `self/stat` names another process yields no reading and no
  member, and a second scan that gains a task reads as live through an injected scan. `stopGroup`
  ends the descendant an exited group leader left behind while it leaves a live root's group alone,
  sends no `SIGKILL` after the last recorded member has gone though an unrecorded member lives, and
  signals nothing for a group id an unrelated process leads, against a control that carries that
  process's own id and start time. The fire-and-forget spawn covers owned inputs, detached process-group behavior,
  invalid-input refusal, and the validated working directory.
- [`tests/src/server/execution/execute.test.ts`](../tests/src/server/execution/execute.test.ts)
  — the asynchronous one-shot run: owned inputs, buffered outcomes, failure delivery,
  cancellation, timeout, capture bounds, spawn faults, and pre-spawn refusal. A signal that already
  aborted refuses the run before the spawn, an abort carries the signal's `reason` as the rejection
  `cause`, and a timeout ends a POSIX descendant that holds the pipe after the root exited, settling
  near the timeout.
- [`tests/src/server/processes/ProcessExecution.test.ts`](../tests/src/server/processes/ProcessExecution.test.ts)
  — the buffered execution engine: direct construction, strict and non-strict `read()` delivery,
  pre-aborted signal refusal, `input`-coded failure delivery, absence of a public `settled` member,
  and throwing option-getter passthrough.
- [`tests/src/server/parsers.test.ts`](../tests/src/server/parsers.test.ts) — the process-table
  `stat` parser: the state, the group, and the start time read after the last parenthesis of a
  command name that holds spaces and parentheses, and the refusal of text that carries no state, no
  numeric group, or no numeric start time.
- [`tests/src/server/execution/executeSync.test.ts`](../tests/src/server/execution/executeSync.test.ts)
  — the blocking run: root-only timeout and argument integrity beside owned inputs, buffered
  outcomes, failure delivery, capture bounds, spawn faults, and pre-spawn refusal.
- [`tests/guides.test.ts`](../tests/guides.test.ts) — this guide: the `## Surface` bijection against
  each published face's barrel, the interface-to-class method bijections, and the equality gate:
  every `Summary` cell against its declaration's description paragraph, the titled
  `Supervise a child and read its lines` fence against the `@example` block of that title (pinned so
  the titled pair cannot be retired silently), and the README pitch against this guide's tagline. It
  also runs the flagship fences and asserts the values their comments claim.
- [`tests/distribution.test.ts`](../tests/distribution.test.ts) — the artifact a consumer installs:
  it packs the package, installs the tarball into a directory outside this repository, and compares
  the runtime exports of each built format against the declarations the compiler parses, under each
  supported `moduleResolution` mode.
- [`tests/setup.test.ts`](../tests/setup.test.ts) — `resolveChildFixture` and `childCommand`, the
  fixture command builders this suite spawns through: where the fixture resolves, and the argument
  vector each mode produces.
- [`tests/setupServer.test.ts`](../tests/setupServer.test.ts) — the same builders spawned for real:
  the fixture's own exit code, stdout, and stderr for a supplied detail, its own default when the
  caller omits one, and the argument vector reaching it unmodified; the exit-boundary fixture's
  listener identity and removal behavior.
- [`tests/tree.test.ts`](../tests/tree.test.ts) — structural, statechart-transition, catalog,
  rationale, real-instance parity, and planted negative-control proofs over
  `tests/fixtures/matrices/process.md`.

## See also

- [`@orkestrel/emitter`](https://github.com/orkestrel/emitter#readme) — the typed push-observation
  primitive each `emitter` is built on.
- [`@orkestrel/contract`](https://github.com/orkestrel/contract#readme) — the guard primitive
  `isProcessError` composes.
- [`AGENTS.md`](../AGENTS.md) — the repository coding, naming, and lifecycle rules.
- [`README.md`](README.md) — the guides index.

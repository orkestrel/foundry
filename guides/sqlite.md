# SQLite

> A lean, typed, synchronous wrapper over Node's built-in `node:sqlite` — a thin skin on
> `DatabaseSync` / `StatementSync` that exposes prepared statements, transactions, and pragmas,
> with one runtime dependency, `@orkestrel/contract`, for boundary narrowing.

The wrapper is the raw native handle rather than an ORM: it carries no query, filter, sort, or
aggregate builder, so a caller reaching for typed querying builds that layer on top.
`@orkestrel/database`'s SQLite driver is that layer, adapting these synchronous calls to its own
asynchronous driver contract. Source: [`src/server`](../src/server). Surfaced through the
`@src/server` barrel. Requires Node.js ^22.18 || >=24.4 for
[`node:sqlite`](https://nodejs.org/api/sqlite.html) (the releases carrying the `timeout`,
`isTransaction`, and `readBigInts` options and `StatementSync.iterate`).

## Surface

Creates the database, connects, creates a table, then inserts and queries a row:

```ts
import { createSQLiteDatabase } from '@orkestrel/sqlite'

const db = createSQLiteDatabase({ path: ':memory:' }) // omit `path` for the same in-memory default
db.connect() // open the handle (lazy + idempotent); calls before this throw a CLOSED SQLiteError
db.execute('CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT, age INTEGER)')

// `readonly`, `timeout`, and `foreignKeys` thread straight to node:sqlite's native
// options; the database itself also implements `[Symbol.dispose]` (same as
// `close`), so `using db = createSQLiteDatabase()` releases it automatically.

db.prepare('INSERT INTO users VALUES (?, ?, ?)').execute(['u1', 'Ada', 36]) // → { changes: 1, rowid: 1 }
db.prepare('SELECT name FROM users WHERE age >= ?').all([18]) // → [{ name: 'Ada' }] — every adult
```

### Factories

| Name                   | Kind     | Signature                                                      | Summary                                                                                      |
| ---------------------- | -------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `createSQLiteDatabase` | function | `(options?: SQLiteDatabaseOptions) => SQLiteDatabaseInterface` | Creates a synchronous SQLite database over `node:sqlite`, defaulting its path to `:memory:`. |

### Classes

| Name              | Kind  | Signature                                                                           | Summary                                                                                                                                                                                                            |
| ----------------- | ----- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `SQLiteDatabase`  | class | `new (options: SQLiteDatabaseOptions) => SQLiteDatabaseInterface`                   | Implements `SQLiteDatabaseInterface` over a lazily opened `DatabaseSync` the instance owns, gating every operation on that connection and mapping each native fault to a `SQLiteError`.                            |
| `SQLiteStatement` | class | `new (statement: StatementSync, closed: () => boolean) => SQLiteStatementInterface` | Implements `SQLiteStatementInterface` over one compiled `StatementSync`, gating each call on its owning connection still being open and mapping every native fault, a mid-stream one included, to a `SQLiteError`. |

### Constants

| Name                | Kind  | Signature | Summary                                                                          |
| ------------------- | ----- | --------- | -------------------------------------------------------------------------------- |
| `SQLITE_CONSTRAINT` | const | `19`      | Names the SQLite result code whose low byte, `19`, flags a constraint violation. |
| `SQLITE_BUSY`       | const | `5`       | Names the SQLite result code whose low byte, `5`, flags a locked-database fault. |

### Validators

| Name                | Kind  | Signature                                                             | Summary                                                                                                                                                        |
| ------------------- | ----- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `isPragmaName`      | const | `Guard<string>`                                                       | Checks whether a value is a pragma name `pragma` can write into `PRAGMA` text: ASCII letters, digits, and underscores, opening with a letter or an underscore. |
| `isPragmaValue`     | const | `Guard<string \| number>`                                             | Checks whether a value is a pragma value `pragma` can write into `PRAGMA` text: a 32-bit signed integer, or a keyword of ASCII letters and underscores.        |
| `isSQLiteErrorCode` | const | `Guard<"BUSY" \| "CLOSED" \| "CONSTRAINT" \| "INVALID" \| "UNKNOWN">` | Checks whether a value is a code a `SQLiteError` carries: `CLOSED`, `CONSTRAINT`, `BUSY`, `INVALID`, or `UNKNOWN`.                                             |

Each pragma guard returns `false` for any input that is neither a string nor a number and never throws.
A name admits no schema prefix, quote, space, bracket, or `;`, so `main.journal_mode` and
`table_info(users)` are refused. A value admits an integer from `-2147483648` to `2147483647`, such as `-2000`, and
refuses every other number, such as `1.5`, `1e21`, and `2147483648`, as well as `NaN`, the infinities, a quoted literal, and a numeric string such as `'7'`.

### Helpers and errors

| Name             | Kind     | Signature                                                                                                  | Summary                                                                                                                                             |
| ---------------- | -------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wrapError`      | function | `(error: unknown) => SQLiteError`                                                                          | Converts a thrown native `node:sqlite` error into a typed `SQLiteError` at the wrapper's one boundary.                                              |
| `bindParameters` | function | `(parameters?: SQLiteParameterSet) => SQLiteBinding`                                                       | Normalizes a `SQLiteParameterSet` value to the binding shape a native `StatementSync` call expects — a positional spread, or a single named record. |
| `SQLiteError`    | class    | `new (code: SQLiteErrorCode, message: string, context?: Readonly<Record<string, unknown>>) => SQLiteError` | Represents an error thrown by the SQLite wrapper, carrying a machine-readable `code` — `CLOSED`, `CONSTRAINT`, `BUSY`, `INVALID`, or `UNKNOWN`.     |
| `isSQLiteError`  | function | `(value: unknown) => value is SQLiteError`                                                                 | Checks whether a value is a `SQLiteError`.                                                                                                          |

`isSQLiteError` recognizes the own identity brand and declared members across package copies
and module formats. It accepts subclass instances without requiring their name and refuses
unbranded look-alikes, transparent proxies, and objects carrying only the brand. The constructor
stores the error itself under `Symbol.for('@orkestrel/sqlite.SQLiteError')` as a non-enumerable,
non-writable own property.

### Types

| Name                       | Kind      | Signature                                                                                                                                             | Summary                                                                                                                                                                                                          |
| -------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SQLiteValue`              | type      | `null \| number \| bigint \| string \| Uint8Array`                                                                                                    | Represents a value SQLite stores and returns natively — the bridge between SQLite's storage classes and their JS types.                                                                                          |
| `SQLiteRow`                | type      | `Record<string, SQLiteValue>`                                                                                                                         | Represents a result row — a record of column name to `SQLiteValue`.                                                                                                                                              |
| `SQLiteParameterSet`       | type      | `readonly SQLiteValue[] \| Readonly<Record<string, SQLiteValue>>`                                                                                     | Represents the bind values one prepared-statement call takes — positional (an array, bound to `?`) or named (a record, bound to bare `:name` placeholders).                                                      |
| `SQLiteBinding`            | type      | `{ readonly positional: readonly SQLiteValue[]; } \| { readonly named: Readonly<Record<string, SQLiteValue>>; }`                                      | Represents the normalized binding shape a native `StatementSync` call expects — what a `SQLiteParameterSet` value becomes on the way into `node:sqlite`.                                                         |
| `SQLiteExecuteResult`      | interface | `{ changes, rowid }`                                                                                                                                  | Represents the outcome of a non-query statement (`INSERT` / `UPDATE` / `DELETE` / DDL).                                                                                                                          |
| `SQLiteErrorCode`          | type      | `'CLOSED' \| 'CONSTRAINT' \| 'BUSY' \| 'INVALID' \| 'UNKNOWN'`                                                                                        | Represents a machine-readable `SQLiteError` code.                                                                                                                                                                |
| `SQLiteDatabaseOptions`    | interface | `{ path?, readonly?, timeout?, foreignKeys?, bigints? }`                                                                                              | Represents the options for opening a SQLite connection, accepted by the `createSQLiteDatabase` function and the `SQLiteDatabase` constructor.                                                                    |
| `SQLiteStatementInterface` | interface | `{ execute(), get(), all(), iterate() }`                                                                                                              | Represents a prepared statement — the only way the wrapper runs SQL.                                                                                                                                             |
| `SQLiteDatabaseInterface`  | interface | `{ path, connected, transacting, connect(), close(), execute(), prepare(), transact(), begin(), commit(), rollback(), pragma(), [Symbol.dispose]() }` | Represents the contract a synchronous SQLite database fulfills over `node:sqlite`'s `DatabaseSync` — prepared statements, transactions, and pragmas, every call returning a plain value rather than a `Promise`. |

The `path`, `connected`, and `transacting` members of `SQLiteDatabaseInterface` are `readonly` data members (the preceding Surface row) — its call-signature methods are documented under [Methods](#methods).

Row values arrive as the native `SQLiteValue` types and are handed back as-is — the precise per-row shape is imposed one layer up, by `@orkestrel/database`'s SQLite driver, through a contract, never re-narrowed here. Keys and columns are plain SQL: this layer moves `SQLiteValue`s in and out, and typing each row is the job of the layer above.

## Methods

Each class implements its interface exactly — no extra public method. Every one of these calls is **synchronous** and returns a plain value, never a `Promise`.

The `transacting` member of `SQLiteDatabaseInterface` reports whether a transaction is open on this connection (node:sqlite's `isTransaction`, wrapping `sqlite3_get_autocommit()`), and reads `false` when not connected. `transact(scope)` sets it for the scope's duration; `begin()` / `commit()` / `rollback()` set and clear it identically, because `transact` is itself built on those same primitives. `transact(scope)` remains the right tool whenever the whole transaction fits in one synchronous scope; `begin` / `commit` / `rollback` exist for a long-lived or externally-driven transaction that spans async caller code and so cannot be expressed as a single synchronous scope.

`SQLiteDatabaseInterface` also declares `[Symbol.dispose](): void` — a symbol-keyed member, so it is documented here in prose rather than as a `Methods` table row (the guide-parity tooling keys method rows by identifier name). It closes the connection exactly like `close`, letting `using db = createSQLiteDatabase(...)` release it deterministically at the end of a block.

#### `SQLiteDatabaseInterface`

| Method     | Returns                    | Summary                                                                                                                                              |
| ---------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connect`  | `void`                     | Opens the underlying connection — lazy and idempotent, so a second call is a no-op.                                                                  |
| `close`    | `void`                     | Releases the connection; afterward every operation gates `CLOSED` until reconnect.                                                                   |
| `execute`  | `void`                     | Runs one or more result-less SQL statements (DDL, pragmas) in a single call.                                                                         |
| `prepare`  | `SQLiteStatementInterface` | Compiles SQL into a reusable prepared statement — the only path that runs queries.                                                                   |
| `transact` | `R`                        | Runs `scope` between `BEGIN` and `COMMIT`, rolling the whole scope back and rethrowing on a throw.                                                   |
| `begin`    | `void`                     | Opens a transaction (`BEGIN`); throws the native fault, a nested `BEGIN` included, as a `SQLiteError`.                                               |
| `commit`   | `void`                     | Commits the open transaction (`COMMIT`); throws the native fault as a `SQLiteError` when none is open.                                               |
| `rollback` | `void`                     | Rolls back the open transaction (`ROLLBACK`); throws the native fault as a `SQLiteError` when none is open.                                          |
| `pragma`   | `SQLiteValue \| undefined` | Reads a single PRAGMA, or sets then reads it when a `value` is passed; throws `INVALID` before any SQL for a name or value the pragma guards refuse. |

#### `SQLiteStatementInterface`

| Method    | Returns                       | Summary                                                                                        |
| --------- | ----------------------------- | ---------------------------------------------------------------------------------------------- |
| `execute` | `SQLiteExecuteResult`         | Runs a non-query (`INSERT` / `UPDATE` / `DELETE` / DDL) and returns its `changes` and `rowid`. |
| `get`     | `SQLiteRow \| undefined`      | Runs the statement and returns its first row, or `undefined` when none matched.                |
| `all`     | `readonly SQLiteRow[]`        | Runs the statement and returns every matching row eagerly, as an array.                        |
| `iterate` | `IterableIterator<SQLiteRow>` | Streams the matching rows lazily, one row materialized at a time, for a large result set.      |

## Contract

These invariants hold across `src/server` ↔ `sqlite.md`:

1. **One barrel, one surface.** Every name a consumer imports comes from `src/server/index.ts`, published as the `.` entry of the `exports` field. `.` is the only code entry; `./package.json` is the manifest.
2. **Synchronous.** Every operation runs synchronously, because `node:sqlite` does — no Promises. `@orkestrel/database`'s SQLite driver adapts it to that package's asynchronous driver contract, one layer up.
3. **Native, not a second query engine.** The wrapper exposes only what `node:sqlite` offers natively — prepared statements, transactions, and pragmas. It has **no** `where` / `filter` / `order` / aggregate builder; that is the core database engine over `scan`, the same discipline as the IndexedDB wrapper.
4. **`SQLiteValue` values, plain SQL.** Reads return `SQLiteRow`s of native `SQLiteValue`s; writes bind `SQLiteValue`s. Per-row typing belongs above this layer, in the core database's contracts.
5. **Native faults become `SQLiteError`.** Every native `node:sqlite` throw is mapped at the boundary to a `SQLiteError` carrying a machine-readable `code` — a constraint violation (a UNIQUE / PRIMARY KEY conflict) maps to `'CONSTRAINT'`, a locked-database fault to `'BUSY'`, a wrapper-lifecycle fault to `'CLOSED'`, the wrapper's own invalid-argument refusal to `'INVALID'`, and every unclassified native fault to `'UNKNOWN'`. This holds for `iterate` too: its lazy native iterator is stepped inside `@orkestrel/contract`'s `attempt`, so a fault surfacing mid-stream (for example an out-of-range integer on a later row) maps to a `SQLiteError` exactly like an eager fault, never escaping raw from the caller's `for...of`. Finalizing is the exception to that mapping: on every exit after the first step the wrapper finalizes the native iterator, and a fault from that finalize call is discarded rather than mapped, so leaving the loop never throws. Narrow a caught value with `isSQLiteError`.
6. **`CLOSED` before connect, and after close for any statement too.** The database connects lazily; an operation before `connect` (or after `close`) throws a `CLOSED` `SQLiteError`. `connect` is idempotent. A `SQLiteStatementInterface` retains a liveness check to its owning connection: after that connection is closed, every one of the statement's methods (`execute` / `get` / `all` / `iterate`) also throws `CLOSED` — even a statement prepared before the close and still held by the caller. Reconnecting afterward does not revive it: a statement prepared on the earlier connection stays `CLOSED` permanently; prepare a fresh statement on the new connection.
7. **`BUSY` on lock contention — `SQLITE_LOCKED` is not `BUSY`.** A write that finds the database locked by another connection retries for `timeout` milliseconds (default `0` — fail immediately), then throws a `BUSY` `SQLiteError` — retryable, unlike the other codes. A `SQLITE_LOCKED` fault (result code `6`, a same-connection table-lock conflict, distinct from `SQLITE_BUSY`'s cross-connection database lock) is **not** mapped to `'BUSY'` — `wrapError` only recognizes `SQLITE_BUSY`, so a `SQLITE_LOCKED` fault surfaces as `'UNKNOWN'` and is not retryable the same way.
8. **`transacting` mirrors native autocommit state.** `db.transacting` is `true` exactly while a transaction is open (inside `transact(scope)`, or between a manual `BEGIN` and its `COMMIT` / `ROLLBACK`) and `false` otherwise, including when disconnected.
9. **`transact(scope)` requires a synchronous scope.** If `scope` returns a thenable (an `async` function or a function returning a `Promise`), the transaction is rolled back immediately and a `SQLiteError` with code `'INVALID'` is thrown — an async scope would otherwise return before its awaited work runs, letting `transact` commit prematurely. A transaction that must span async caller code uses `begin()` / `commit()` / `rollback()` directly instead.
10. **`pragma` owns the syntax of its input.** A pragma name and value cannot be bound as parameters, so `pragma` writes them into the SQL text only after `isPragmaName` admits the name and `isPragmaValue` admits the value. Either refusal throws a `SQLiteError` with code `'INVALID'` before any SQL runs, on an open or a closed connection, and its `context` carries the refused input as `@orkestrel/contract`'s `preview` renders it. A string renders as a double-quoted JSON string, with a newline as `\n`, clipped to a trailing `…` when its quoted form passes 64 characters. Any other value renders without its content: a number as its text, an array as `array`, a plain or null-prototype record as `object`, and any other object, such as a class instance, a `Map`, or a `Date`, as `instance`. A numeric value is an integer from `-2147483648` to `2147483647`. SQLite misreads every other number without an error: an integer pragma keeps `2147483647`, sets `0` for `2147483648`, and sets `1` for `1e21`. The limit: a pragma that takes a 64-bit value above that range, such as `mmap_size` past 2 GiB, is refused until a consumer needs it, which reopens the bound. A keyword reads back as the engine reports it, so `'WAL'` reads `'wal'`. The guards check syntax, not whether the engine knows the name: an admitted name the engine does not know reads `undefined`.

## Patterns

### Connect, execute, and round-trip a row

Connects, creates a table, inserts a row, and reads it back by id:

```ts
import { createSQLiteDatabase } from '@orkestrel/sqlite'

const db = createSQLiteDatabase() // path defaults to ':memory:'
db.connect()
db.execute('CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT, age INTEGER)')
const result = db.prepare('INSERT INTO users VALUES (?, ?, ?)').execute(['u1', 'Ada', 36])
result.changes // 1
db.prepare('SELECT * FROM users WHERE id = ?').get(['u1']) // { id: 'u1', name: 'Ada', age: 36 }
```

### Positional and named parameters

Binds parameters positionally or by name:

```ts
// Positional — an array bound to `?` placeholders:
db.prepare('INSERT INTO users VALUES (?, ?, ?)').execute(['u2', 'Lin', 29])

// Named — a record bound to bare `:name` placeholders (no prefix needed in JS):
db.prepare('INSERT INTO users VALUES (:id, :name, :age)').execute({
	id: 'u3',
	name: 'Max',
	age: 41,
})
```

### Reading: get, all, iterate

Reads a single row, every row, or a lazy stream of rows:

```ts
db.prepare('SELECT name FROM users WHERE id = ?').get(['u1']) // first row or undefined
db.prepare('SELECT * FROM users ORDER BY age').all() // every row
for (const row of db.prepare('SELECT id FROM users').iterate()) handle(row) // lazy stream
```

### Atomic transactions

Runs several statements inside one committed-or-rolled-back scope:

```ts
db.transact(() => {
	db.prepare('INSERT INTO users VALUES (?, ?, ?)').execute(['u4', 'Sam', 22])
	db.prepare('UPDATE users SET age = age + 1 WHERE id = ?').execute(['u1'])
}) // commits together; a throw rolls the whole scope back and rethrows
```

### Long-lived transactions with begin / commit / rollback

Opens, holds across awaited caller code, then commits or rolls back a transaction with the primitives directly:

```ts
// A transaction that must span async caller code (a request handle held open
// across awaits) can't fit in one synchronous transact(scope) — use the
// primitives directly instead.
db.begin()
try {
	db.prepare('INSERT INTO users VALUES (?, ?, ?)').execute(['u5', 'Kai', 19])
	await doSomethingAsync() // caller-driven work between begin and commit
	db.commit()
} catch (error) {
	db.rollback()
	throw error
}

// Branch on `transacting` instead of catching a nested-BEGIN fault:
if (!db.transacting) db.begin()
```

### Branching on a typed fault

Catches a native fault and branches on its `code`:

```ts
import { createSQLiteDatabase, isSQLiteError } from '@orkestrel/sqlite'

try {
	db.prepare('INSERT INTO users VALUES (?, ?, ?)').execute(['u1', 'Dup', 30]) // 'u1' already exists
} catch (error) {
	if (isSQLiteError(error) && error.code === 'CONSTRAINT') {
		// a UNIQUE / PRIMARY KEY conflict — distinguished by `code`, not a parsed message
	}
}
```

### Pragmas

Reads a PRAGMA, then sets and reads it:

```ts
db.pragma('user_version') // read → 0
db.pragma('user_version', 7) // set then read → 7 (a cheap on-disk schema-version counter)
db.pragma('journal_mode', 'WAL') // set then read → 'wal' — durable write-ahead logging for a file db
```

A name outside `isPragmaName`, such as `main.journal_mode`, and a value outside `isPragmaValue`,
such as `'WAL; PRAGMA case_sensitive_like = ON'` or the fraction `1.5`, throw an `INVALID` `SQLiteError` and run no SQL. A numeric value is an integer from `-2147483648` to `2147483647`, because SQLite sets an integer pragma to `0` for `2147483648`; a pragma that takes a larger 64-bit value, such as `mmap_size` past 2 GiB, is refused. A keyword reads back as the engine reports it, so `'WAL'` reads `'wal'`.
Call either guard first when an input arrives from outside your code and you want a `false`
rather than a throw.

### Closing a connection

Closes the connection and reads `connected` afterward:

```ts
db.close() // releases the connection; every operation gates CLOSED until reconnect
db.connected // false
```

### Production options: readonly, timeout, foreignKeys

Opens a connection with `readonly`, `timeout`, `foreignKeys`, and `bigints`:

```ts
// Open an existing file read-only — a write throws (the file must already exist):
const reader = createSQLiteDatabase({ path: '/data/app.db', readonly: true })

// A busy timeout retries a locked database before failing BUSY:
const writer = createSQLiteDatabase({ path: '/data/app.db', timeout: 2000 })

// Foreign-key enforcement (node:sqlite defaults this to true when omitted):
const enforced = createSQLiteDatabase({ foreignKeys: true })

// Writes always accept a bigint; a stored integer beyond Number.MAX_SAFE_INTEGER
// throws on read unless `bigints` is enabled — enabling it returns every integer
// column as bigint, not the out-of-range ones alone:
const exact = createSQLiteDatabase({ bigints: true })
```

### Disposing with `using`

Releases the connection automatically at the end of a `using` block:

```ts
{
	using db = createSQLiteDatabase()
	db.connect()
	db.execute('CREATE TABLE t (id INTEGER)')
} // db.close() runs automatically at the end of the block
```

### Retrying on BUSY

Catches a `BUSY` fault from a locked database to retry:

```ts
import { isSQLiteError } from '@orkestrel/sqlite'

try {
	db.prepare('INSERT INTO t VALUES (?)').execute([1]) // another connection holds the lock
} catch (error) {
	if (isSQLiteError(error) && error.code === 'BUSY') {
		// retryable — back off briefly and retry, or raise the `timeout` option
	}
}
```

### The boundary helpers directly

Calls the boundary helpers directly to normalize parameters and wrap a native throw:

```ts
import { bindParameters, wrapError } from '@orkestrel/sqlite'

bindParameters(['u1', 'Ada']) // → { positional: ['u1', 'Ada'] }
bindParameters({ id: 'u1' }) // → { named: { id: 'u1' } }

try {
	db.execute('not sql')
} catch (error) {
	wrapError(error) // a typed SQLiteError, mapped from the native throw
}
```

### Practices

- **Use prepared statements with bound parameters**, never string-interpolated values — binding is the SQL-injection-safe path. A pragma can't bind, so `pragma` admits only the bare name `isPragmaName` accepts and the 32-bit integer or keyword `isPragmaValue` accepts.
- **Keep a transaction scope synchronous and tight** — the wrapper is synchronous, so a scope is a plain function body that commits on return and rolls back on a throw.
- **Branch on `error.code`** (through `isSQLiteError`) rather than parsing a message — `'CONSTRAINT'` distinguishes a key conflict from any other fault, and `'INVALID'` distinguishes the wrapper's own refusal from an unclassified native fault.
- **Retry `'BUSY'`, not the others** — it is the one retryable code; back off briefly (or raise `timeout`) before retrying the same operation.
- **Prefer `using`** over a manual `try` / `finally close()` when a database's lifetime matches one block scope.
- **Enable `bigints` when integers may exceed `Number.MAX_SAFE_INTEGER`** — writes already accept `bigint`, but a read of an out-of-range stored integer throws unless `bigints` is set; note the option applies to every integer column, not selectively.
- **Branch on `transacting` instead of catching a nested-`BEGIN` error** — a consumer composing its own `begin()` (for example a migration step joining an enclosing transaction) checks `db.transacting` first and skips its own `begin()` / `commit()` when one is already open, rather than issuing `begin()` unconditionally and handling the "cannot start a transaction within a transaction" fault.
- **Use `begin()` / `commit()` / `rollback()` only for a long-lived or externally-driven transaction** that spans async caller code — `transact(scope)` stays the right tool whenever the whole transaction fits in one synchronous scope.
- **Never pass an `async` scope to `transact(scope)`** — a thenable return is rejected (rolled back, then thrown as `'INVALID'`) rather than silently committing before the awaited work runs; reach for `begin()` / `commit()` / `rollback()` for anything that must `await`.
- **`'BUSY'` is the only retryable code from lock contention** — a `SQLITE_LOCKED` fault (a same-connection conflict) is not mapped to `'BUSY'` and surfaces as `'UNKNOWN'`, so do not treat every lock-shaped fault as retryable; branch on `error.code === 'BUSY'` specifically.

## Tests

- [`tests/guides.test.ts`](../tests/guides.test.ts) — the `## Surface` ↔ `src/server` bijection, the `## Methods` ↔ interface/class method parity, and the equality gate: every `Summary` cell against its declaration's description paragraph, the titled `Connect, execute, and round-trip a row` fence against the `@example` block of that title (pinned so the titled pair cannot be retired silently), and the README pitch against this guide's tagline. It also runs the flagship fences and asserts the values their comments claim.
- [`tests/src/server/SQLiteDatabase.test.ts`](../tests/src/server/SQLiteDatabase.test.ts) — the database in a real `:memory:` SQLite: connect / close lifecycle, the `CLOSED` gate, execute DDL, prepare round-trip, transact commit and rollback, pragma get + set for a keyword and for a positive and a negative number, the `INVALID` refusal of each malformed pragma name and value before any SQL runs, and the production options — `readonly` rejecting a write, `foreignKeys` enforcing a real FK violation, `timeout` surfacing `BUSY` from a genuinely locked second connection, and `[Symbol.dispose]` closing inside a `using` block.
- [`tests/src/server/SQLiteStatement.test.ts`](../tests/src/server/SQLiteStatement.test.ts) — prepared statements: `execute`'s result, positional and named binding, `get` / `all` / `iterate`, an abandoned `iterate` releasing its read lock and finalizing without throwing, a `CONSTRAINT` violation, and statement reuse read at the native `DatabaseSync.prepare` method: one statement compiled for each `prepare` call, and none when a held statement runs `execute`, `get`, `all`, or `iterate` again.
- [`tests/src/server/helpers.test.ts`](../tests/src/server/helpers.test.ts) — the wrapper's boundary helpers as pure units: `wrapError` mapping a thrown value to a typed `SQLiteError` (real constraint fault → `CONSTRAINT`, real locked-database fault → `BUSY`, non-error → `UNKNOWN`, an `errcode` or `message` that cannot be read → `UNKNOWN` without a throw, an empty `Error` message → `unknown failure`, `errcode` read once, pass-through) and `bindParameters` normalizing parameters to the native binding shape (array → positional, record → named).
- [`tests/src/server/errors.test.ts`](../tests/src/server/errors.test.ts) — `isSQLiteError` over a class-instance and a callable `context`, its refusal of a branded error carrying an undeclared `code` or a `context` that is neither an object nor callable, and its reading of the global `Error` captured at load, so a replaced global changes neither the instance check nor the prototype comparison.
- [`tests/src/server/validators.test.ts`](../tests/src/server/validators.test.ts) — `isPragmaName` and `isPragmaValue` over tables of admitted and refused forms, and their totality over every input that is neither a string nor a number, a revoked proxy and a throwing getter included; `isSQLiteErrorCode` over each declared code and the adjacent refusals.
- [`tests/src/server/factories.test.ts`](../tests/src/server/factories.test.ts) — `createSQLiteDatabase` returns a working `SQLiteDatabaseInterface` and defaults its path to `:memory:`.

## See also

- [`AGENTS.md`](../AGENTS.md) — the coding law this package is written against.
- [`README.md`](README.md) — the guides index.

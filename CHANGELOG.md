# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.12.0] - 2026-12-20

### Added

- `wireRealtimeDBProjections` brings the read models of a stream up to date (`projectStream`) when `readStream`, `aggregateStream` or `appendToStream` of the wired event store fail with an `ExpectedVersionConflictError`, and then raises the same error. A caller that holds a version the store has left, from an `If-Match` header for example, reads the read models after the conflict, and the projections are written after the append commits, so a process that stopped in between left them at the earlier version: without this the caller read that earlier version again and met the same conflict. The error is handled once however many wrapped calls it crosses, and a failure of the catch up is logged as a warning and does not replace the conflict. Reads without an expected version and other errors do not touch the read models.
- Tests: integration tests with Emmett's in-memory event store (each of the three calls, repeated conflicts, a read at the expected version, a read without one, a failing catch up, an error that is not a conflict) and an end to end test on the emulator.

### Changed

- The mocked event stores of the unit tests answer `readStream` and `aggregateStream`, as a real event store does.

## [0.11.0] - 2026-12-07

### Added

- `/testing`: the in-memory Realtime Database runs queries, `orderByKey`, `orderByValue`, `orderByChild`, `startAt`, `startAfter`, `endAt`, `endBefore`, `equalTo`, `limitToFirst` and `limitToLast`, so service tests can cover lists that are sorted, filtered and paged by cursor in the database. The conformance suite compares them with the Firebase emulator. Ordering by priority still throws.
- `/testing`: `recordUnindexedQueries()` records the queries that ran without the `.indexOn` they need, from the warning of the SDK, so a test against the emulator can require that every query of a service finds its index. A suite against the emulator loads rules through `firebase.json` and covers a query with its index, one without it, and a client that is not signed in being denied. The README explains how a service tests its rules and indexes.

## [0.10.0] - 2026-11-09

### Added

- `projectStream({ eventStore, database, projections, streamName })`: brings the read models of one stream up to date by applying its stored events to the projections. The inline projections are written after the append commits, so a process that stops in between leaves them behind; each projection skips the events it already applied, so calling it on an up-to-date stream changes nothing. Integration tests with Emmett's in-memory event store cover a lost read model, an up-to-date one, events appended after the rebuild, and a stream that does not exist.

### Changed

- `build_and_test` runs `lint` and `format:check`, and runs on every pull request: one that changes only documentation skips the build and the tests but still reports the check, instead of leaving it pending.
- The mocked event stores of the tests answer `readStream` with an empty stream, as a real event store does.
- The spans `emmett.realtime_db.handle_projections` and `emmett.realtime_db.projection.handle` are active while the projections run, so the projection spans are children of the first, and the read of missed events from the event store is traced under the projection. A unit test with an OpenTelemetry SDK registered covers it (`@opentelemetry/sdk-trace-base` and `@opentelemetry/context-async-hooks` as development dependencies).

### Fixed

- A projection left behind by a process that stopped between the commit and the projection no longer skips the missed events for good. When the events of an append start after a gap in the stored position of a document, or the document is missing while the append result says the stream already existed (`createdNewStream: false`), `wireRealtimeDBProjections` reads the stored events of that range only (between the stored position and the first new event) and the projection applies the missed ones before the new ones. When nothing was missed the stream is not read. The projection context gains the optional `readStoredEvents(range)` and `streamIsNew`, which `handleInlineProjections` passes through. Integration tests cover an event missed in the middle, the first events of a stream, several missed appends, a long stream where only the missed part is read, and an append that misses nothing.

## [0.9.0] - 2026-11-07

### Changed

- `wireRealtimeDBProjections` hands the projections the identity the event store gave each event: when the append result has `messageIds` with one id per event, each event gets its stored `messageId`. Without them the derived `<streamName>-<streamPosition>` stays, as before.
- The metadata given on append (for example a `causationId`) now reaches the projections, under the `streamName`, `streamPosition` and `messageId` set by the wiring. It used to be replaced by those three fields.
- Linting runs again: the ESLint configuration moved to the flat format of ESLint 9 (`eslint.config.mjs`, with `tsconfig.eslint.json` so the tests are type checked), with the same rules. Sources and tests are formatted with Prettier, and the tests no longer use `any`: mocks are typed, snapshot values are read as `unknown` or a declared shape, and `test/support/matchers.ts` types the nested `expect.objectContaining`. No change of behavior.

## [0.8.0] - 2026-10-24

### Added

- Idempotent application: a projection skips the events whose stream position is at or before the `_metadata.streamPosition` stored in the document, so a replayed or redelivered batch is applied once. Documents without a stored position apply every event, as before.
- `toRealtimeDBValue`: returns a copy of a value with every `Date` and Firestore `Timestamp` replaced by an ISO 8601 UTC string.
- `/testing`: `createInMemoryDatabase` and the `InMemoryRealtimeDatabase` class, an in-memory Realtime Database with tree semantics that follows the real database (absent data is `null`, `null` and `{}` remove, `undefined` throws), and supports `update`, `push`, `get`, snapshots with `exists`, `key`, `forEach` and the like, and `goOffline`/`goOnline` as no-ops. Listeners, queries, `transaction` and `onDisconnect` throw a clear error.
- A conformance suite that runs the same operations against the Firebase emulator and the in-memory database and requires the same results.
- README sections on idempotent application, dates, the internal `_metadata` field and the in-memory database.

### Changed

- Projection documents are written through `toRealtimeDBValue`: a `Date` or `Timestamp` in a document is now stored as an ISO 8601 UTC string. The Realtime Database has no date type and drops a `Date` without an error, so such a field used to be missing when the document was read. Code that reads the document gets a string.
- Integration tests use the in-memory database of `/testing` instead of a flat key-value helper. Their event store mocks return a version that advances per stream, as a real event store does: a fixed version gives every append the same position, which idempotent projections skip.
- The shopping cart example uses the in-memory database of `/testing` in its integration tests and checks that `openedAt` is stored as an ISO string.

### Notes

- When `evolve` returns `null` the document is removed together with its stored position, so older events replayed afterwards are applied again. Make `evolve` ignore events for a missing document when that matters.
- The `goOffline()`/`goOnline()` reset after a read timeout is unchanged. Against the Firebase emulator, a write made right after that pair did not complete within 10 seconds. It has not been checked against a real database.

## [0.7.0] - 2026-01-15

### Changed

- Shopping cart example now wires `@emmett-community/emmett-observability` logging into the API, event store, and projections so startup/shutdown events run through the shared logger with configurable log level and HTTP logging flags.
- The example's Docker Compose fixture pins the emulator to `linux/amd64` and injects `NODE_ENV`, `LOG_LEVEL`, and `LOG_HTTP_ENABLED` so the API and tests run with consistent observability defaults while the retry-testing changes are exercised.

## [0.6.0] - 2026-01-14

### Changed

- Realtime DB inline projections now wrap `once('value')` reads with a timeout/retry policy (5s, 8s, 12s) plus short backoff; timed-out reads reset the client via `goOffline()`/`goOnline()` before retrying to avoid stale connections.

## [0.5.0] - 2026-01-05

### Changed

- Updated `firebase-admin` peer dependency from `^12.0.0` to `^13.0.0`
- Minimum Node.js version remains `>=18.0.0` (already required)

### Notes

- firebase-admin v13 dropped support for Node.js 14 and 16
- No code changes required - only Realtime Database APIs are used, which remain compatible

## [0.4.0] - 2026-01-01

### Changed

- Logger interface now uses canonical `(context, message)` signature instead of `(message, data)`
- Logger methods are now required (not optional)
- Error objects are normalized with `err` key for Pino compatibility
- `safeLog` is no longer exported from the package (internal only)

### Added

- Formal Logger contract documentation with semantic rules
- `normalizeContext` and `normalizeErrorContext` internal functions
- Logger contract tests validating Pino and Winston compatibility
- Protection against mutation of context objects

## [0.3.0] - 2025-12-31

### Added

- Optional observability support with logging and tracing
- Logger interface compatible with Pino, Winston, and similar libraries
- Passive OpenTelemetry tracing at I/O boundaries
- `@opentelemetry/api` as a regular dependency
- New `observability` option in `wireRealtimeDBProjections`
- Unit and integration tests for observability
- README section documenting observability features

### Changed

- `InlineProjectionHandlerOptions` now accepts optional `observability` parameter

## [0.2.0] - 2025-12-27

### Added

- In-memory Realtime DB test helper for integration tests
- Testcontainers-based E2E coverage for Realtime DB projections
- Firebase emulator configs under `test/support/firebase`
- GitHub Actions workflows for build/test and publish

### Changed

- Integration tests now use in-memory Realtime DB
- Example E2E tests run against Firebase emulators via Testcontainers
- Example docker-compose uses `myfstartup/firebase-emulator-suite:15` image
- Example OpenAPI spec moved under `examples/shopping-cart/src`
- Example Firebase configs moved under `examples/shopping-cart/test/support/firebase`
- README and example docs aligned with new test strategy

### Removed

- `examples/shopping-cart/Dockerfile.firebase`
- `examples/shopping-cart/.env.example`

## [0.1.0] - 2025-12-14

### Added

- Initial release
- Inline projection support for Google Realtime Database
- `realtimeDBInlineProjection` for defining projections with evolve functions
- `wireRealtimeDBProjections` for integrating projections with any Emmett EventStore
- Testing utilities for projection validation
- Shopping cart example with Firestore + Realtime DB
- Comprehensive unit, integration, and E2E tests
- Full documentation and examples
- First public release
- Core projection functionality
- EventStore-agnostic design (works with any Emmett EventStore)
- Firebase Emulator support for local development
- Docker Compose setup with Firebase UI

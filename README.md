# @emmett-community/emmett-google-realtime-db

Google Realtime Database inline projections for [Emmett](https://event-driven-io.github.io/emmett/), the Node.js event sourcing framework.

[![npm version](https://img.shields.io/npm/v/@emmett-community/emmett-google-realtime-db.svg)](https://www.npmjs.com/package/@emmett-community/emmett-google-realtime-db) [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

## Features

- ✅ **Inline Projections** - Update projections in Realtime Database after each append
- ✅ **EventStore-Agnostic** - Works with any Emmett EventStore (Firestore, PostgreSQL, MongoDB, etc.)
- ✅ **Type-Safe** - Full TypeScript support with projection metadata
- ✅ **Real-time Read Models** - Queryable views stored in Firebase RTDB
- ✅ **Idempotent** - Events already applied (by stream position) are skipped, so a replay does not change the read model
- ✅ **No permanent gaps** - A projection left behind by a stopped process applies the events it missed with the next append of the stream
- ✅ **Catch-up** - `projectStream` rebuilds the read models of a stream from its stored events when they were left behind
- ✅ **Up to date after a conflict** - A version conflict on the wired event store brings the read models of that stream up to date before the error goes on
- ✅ **Testing Utilities** - Helpers for projection validation and an in-memory Realtime Database for service tests
- ✅ **Simple Integration** - Wire projections with a single function call

## Installation

```bash
npm install @emmett-community/emmett-google-realtime-db firebase-admin
```

### Peer Dependencies

- `@event-driven-io/emmett` ^0.39.0
- `firebase-admin` ^12.0.0

## Quick Start

```typescript
import { realtimeDBInlineProjection, wireRealtimeDBProjections } from '@emmett-community/emmett-google-realtime-db';
import {
  getFirestoreEventStore,
  asEventStore,
} from '@emmett-community/emmett-google-firestore';
import * as admin from 'firebase-admin';

admin.initializeApp({ /* config */ });
const database = admin.database();
const firestore = admin.firestore();

type ShoppingCartSummary = {
  totalAmount: number;
  itemCount: number;
};

const shoppingCartSummaryProjection = realtimeDBInlineProjection<
  ShoppingCartSummary,
  ShoppingCartEvent
>({
  name: 'shoppingCartSummary',
  canHandle: ['ProductItemAdded', 'ProductItemRemoved'],
  initialState: () => ({ totalAmount: 0, itemCount: 0 }),
  evolve: (state, event) => {
    switch (event.type) {
      case 'ProductItemAdded':
        return {
          totalAmount: state.totalAmount + event.data.price,
          itemCount: state.itemCount + 1,
        };
      case 'ProductItemRemoved':
        return {
          totalAmount: state.totalAmount - event.data.price,
          itemCount: state.itemCount - 1,
        };
      default:
        return state;
    }
  },
});

const baseEventStore = getFirestoreEventStore(firestore);
const eventStore = wireRealtimeDBProjections({
  eventStore: asEventStore(baseEventStore),
  database,
  projections: [shoppingCartSummaryProjection],
});

await eventStore.appendToStream(streamId, events);
```

```typescript
const summary = await database
  .ref(`projections/shoppingCartSummary/${cartId}`)
  .once('value')
  .then((snapshot) => snapshot.val() ?? null);
```

## How It Works

### Inline Projections

Inline projections are **updated immediately after** `appendToStream` completes. Updates run sequentially for matching projections, which makes them predictable, but they are **not transactional** with the event write. Applying events is idempotent (see below), so a retry or a redelivery is safe.

### Idempotent Application

Every document stores the stream position of the last event it applied in `_metadata.streamPosition`. Before evolving the document, the projection drops the events whose position is at or before the stored one:

- A batch that was already applied changes nothing and writes nothing.
- A batch that overlaps the stored position applies only its new events.
- A document without `_metadata.streamPosition` (written by an older version) applies every event.

This assumes that events of a stream arrive in position order. A projection that deleted its document (its `evolve` returned `null`) has no stored position, so a replay of the older events would apply them again; make `evolve` ignore events for a missing document when that matters (the shopping cart example does this).

### Events Missed by a Projection

The document is written after the append commits, so a process that stops in between leaves it behind the stream: the event is stored, the document is not updated. Applying only the events of the next append would then skip the missed ones for good, since the stored position would move past them.

`wireRealtimeDBProjections` prevents that. When the events of an append start after a gap in the stored position of a document, or the document is missing while the append result says the stream already existed (`createdNewStream: false`), the projection reads the stored events it missed, only the range between the stored position and the first new event, and applies them before the new ones. When nothing was missed it does not read the stream. Until the next append of that stream, the document stays behind; `projectStream` brings it up to date at any time.

A projection is called only for the appends that contain an event type it handles, so its stored position does not move with appends of other types. A projection that handles only some of the event types of a stream therefore also reads the range after such appends, and then ignores those events. The read covers only that range, but it is one more read on the next append of a type it handles.

### Event Metadata Seen by a Projection

`wireRealtimeDBProjections` hands each appended event to the projections with this metadata:

- The metadata given on append, as it was given (for example a `causationId`).
- `streamName` and `streamPosition`, derived from the append result. They take precedence over fields with the same name given on append.
- `messageId`: the id stored by the event store, when its append result has `messageIds` with one id per event, in the order of the events. Otherwise a derived `<streamName>-<streamPosition>`. This way a projection sees the same identity as the event store gave the event.

### Dates

The Realtime Database has no date type. It stores a `Date` as an object without children, which means the field **silently disappears**. To keep dates, the library writes every `Date` and Firestore `Timestamp` found in a document as an **ISO 8601 UTC string** (`2026-10-24T12:30:00.000Z`), at any depth. Your `evolve` can keep working with `Date` values; what you read back from the database is a string, so type the persisted read model with `string` (or convert it when you read it).

### Internal Metadata

Every document is written with a `_metadata` field (`streamId`, `name`, `schemaVersion`, `streamPosition`). It belongs to the library: it drives idempotency and schema versioning, and it is not part of your read model. If a service returns the document as it is, `_metadata` goes out in the API response, so remove it first:

```typescript
const { _metadata, ...readModel } = document;
```

### Realtime Database Structure

Projections are stored in Realtime Database at:

```
/projections/{projection-name}/{stream-id}
```

Example:

```json
{
  "projections": {
    "shoppingCartSummary": {
      "shopping_cart:client-123:current": {
        "totalAmount": 150,
        "itemCount": 3,
        "_metadata": {
          "streamId": "shopping_cart:client-123:current",
          "name": "shoppingCartSummary",
          "schemaVersion": 1,
          "streamPosition": "5"
        }
      }
    }
  }
}
```

## API Reference

### `realtimeDBInlineProjection`

Creates an inline projection definition.

```typescript
function realtimeDBInlineProjection<Doc, EventType>(
  options: RealtimeDBInlineProjectionOptions<Doc, EventType>
): RealtimeDBInlineProjectionDefinition;
```

**Options:**

- `name` (optional): Projection name (default: `'_default'`)
- `schemaVersion` (optional): Schema version for migration support (default: `1`)
- `canHandle`: Array of event types this projection handles
- `evolve`: Function that applies events to the projection state
- `initialState` (optional): Function that returns initial state (required for non-nullable evolve)

**Note on Realtime DB reads:**

`realtimeDBInlineProjection` wraps `ref(...).once('value')` with a timeout + retry mechanism to avoid hangs when the RTDB connection becomes stale. Current defaults: 3 attempts with timeouts of 5s, 8s, and 12s, with a short backoff between tries. When a timeout happens, the Realtime DB client is reset via `goOffline()` + `goOnline()` before retrying. If you need different timeout/retry behavior, you can still wrap RTDB reads in your application where needed.

Known limitation: against the Firebase emulator, a write made right after the `goOffline()` + `goOnline()` pair did not complete within 10 seconds. It has not been checked against a real database yet, so treat the reset as best effort.

**Example:**

```typescript
const projection = realtimeDBInlineProjection({
  name: 'myProjection',
  schemaVersion: 1,
  canHandle: ['EventA', 'EventB'],
  initialState: () => ({ count: 0 }),
  evolve: (state, event) => ({ count: state.count + 1 }),
});
```

### `wireRealtimeDBProjections`

Wires projections to an existing event store.

```typescript
function wireRealtimeDBProjections(
  options: WireRealtimeDBProjectionsOptions
): EventStore;
```

**Options:**

- `eventStore`: Your Emmett event store
- `database`: Firebase Realtime Database instance
- `projections`: Array of projection definitions

**Example:**

```typescript
const eventStore = wireRealtimeDBProjections({
  eventStore: myEventStore,
  database: admin.database(),
  projections: [projection1, projection2],
});
```

### `projectStream`

Brings the read models of one stream up to date from its stored events.

The inline projections are written after the append commits, in a separate store, so a process that stops in between leaves the read models of that stream behind. `projectStream` reads the stream and applies its events to the projections. Each projection skips the events at or before the stream position it already stored, so calling it on a stream whose read models are up to date changes nothing, and the events appended afterwards are applied on top of the rebuilt document.

```typescript
function projectStream(options: ProjectStreamOptions): Promise<void>;
```

**Options:**

- `eventStore`: Your Emmett event store. Its stored events must carry the same stream positions its append results report through `nextExpectedStreamVersion`, which is what `wireRealtimeDBProjections` uses
- `database`: Firebase Realtime Database instance
- `projections`: Array of projection definitions
- `streamName`: The stream to project
- `observability`: Optional logger, as in `wireRealtimeDBProjections`

**Example:** rebuild a read model that a request expected and did not find:

```typescript
const details = await getDetails(database, orderId);
if (!details) {
  await projectStream({
    eventStore,
    database,
    projections: [orderDetailsProjection],
    streamName: orderId,
  });
}
```

### Version conflicts

A caller that holds a version of a stream that the event store has left, an `If-Match` header for example, gets an `ExpectedVersionConflictError` from `readStream`, `aggregateStream` or `appendToStream` of the wired event store. It usually reads the read models next, and the projections are written after the append commits, so a process that stopped in between left them at the earlier version: the caller would read that version again and meet the same conflict.

`wireRealtimeDBProjections` prevents that. When one of the three calls fails with an `ExpectedVersionConflictError`, it brings the read models of that stream up to date with `projectStream` and then raises the same error. The catch up applies only the events the projections missed. A failure of it is logged as a warning and does not replace the conflict. A read without an expected version, and an error that is not a conflict, do not touch the read models.

## Examples

See the [shopping cart example](./examples/shopping-cart) for a complete, production-ready implementation featuring:

- **Two projections**: `ShoppingCartDetails` (full data) and `ShoppingCartShortInfo` (summary)
- **Express.js API** with OpenAPI validation
- **Docker Compose** setup with Firebase emulators
- **Comprehensive tests**: unit, integration, and E2E

### Running the Example

```bash
cd examples/shopping-cart

# Install dependencies
npm install

# Start Firebase emulators
docker-compose up

# Start the application
npm start

# Run tests
npm test
```

Visit:

- API: http://localhost:3000
- Firebase UI: http://localhost:4000

## Testing

### Testing Your Projections

The package includes testing utilities for projection validation:

```typescript
import {
  testProjection,
  getProjectionState,
  clearProjection,
  clearAllProjections,
} from '@emmett-community/emmett-google-realtime-db/testing';

// Test a projection
await testProjection(
  myProjection,
  [event1, event2],
  { database, streamId: 'test-stream' }
);

// Get current state
const state = await getProjectionState(database, 'projectionName', 'streamId');

// Clear specific projection
await clearProjection(database, 'projectionName', 'streamId');

// Clear all projections
await clearAllProjections(database);
```

### In-Memory Realtime Database

Service tests can run the real projection, with no emulator, against an in-memory Realtime Database:

```typescript
import {
  createInMemoryDatabase,
  getProjectionState,
} from '@emmett-community/emmett-google-realtime-db/testing';

const database = createInMemoryDatabase();

const eventStore = wireRealtimeDBProjections({
  eventStore: myEventStore,
  database,
  projections: [myProjection],
});

await eventStore.appendToStream(streamId, events);

const state = await getProjectionState(database, 'projectionName', streamId);
```

The fake follows the real database where projections break, instead of being a plain key-value store:

- Data is a tree: a parent path reads back the nested object, and a child path reads the nested value.
- Absent data reads as `null`; `set(null)` and `set({})` remove, and `null` fields and empty objects are pruned.
- `set` throws on `undefined` (also inside arrays), `NaN`, `Infinity` and invalid keys, as the real SDK does.
- A `Date` that reaches the database is stored as nothing. Projections written with this library never hit it, because they write dates as strings.
- Arrays are read back as arrays when their keys are dense integers, and as objects otherwise.
- Supported: `ref`, `child`, `parent`, `root`, `key`, `set`, `update` (with path keys), `remove`, `push`, `once('value')`, `get`, `goOffline` and `goOnline` (no-ops), and snapshots with `val`, `exists`, `key`, `child`, `hasChild`, `hasChildren`, `numChildren`, `forEach` and `exportVal`.
- Queries read with `once('value')` or `get`: `orderByKey`, `orderByValue`, `orderByChild`, `startAt`, `startAfter`, `endAt`, `endBefore`, `equalTo`, `limitToFirst` and `limitToLast`, in the order of the real database, with `forEach` following it. `startAfter` and `endBefore` with the value and the key of the last item read are how a list is paged by cursor. The fake needs no `.indexOn`, so it does not tell you that an index is missing.
- Not implemented, they throw a clear error: listeners (`on`, `off`), `transaction`, `onDisconnect` and priorities (which includes `startAt`, `startAfter`, `endAt`, `endBefore` and `equalTo` without an `orderBy`).

A conformance suite (`test/e2e/inMemoryDatabase.conformance.e2e.spec.ts`) runs the same operations against the Firebase emulator and the fake and requires the same results. When you need a behavior the fake does not have, add it together with a case in that suite.

### Testing Rules and Indexes

A query that needs an index (`.indexOn` in the security rules) still answers without it: the database sends the whole node and the SDK filters it in your process, writing only a warning. The in-memory database needs no index and gives no warning, so test the rules of a service against the emulator.

1. Load the rules through `firebase.json`. The emulator applies them to the default instance, so connect to `<project id>-default-rtdb` (`databaseURL: http://<host>:<port>?ns=<project id>-default-rtdb`); another namespace keeps open rules.

   ```json
   {
     "emulators": { "database": { "host": "0.0.0.0", "port": 9000 } },
     "database": { "rules": "database.rules.json" }
   }
   ```

2. Record the queries that ran without their index, and require none:

   ```typescript
   import { recordUnindexedQueries } from '@emmett-community/emmett-google-realtime-db/testing';

   const recording = recordUnindexedQueries();
   await listProducts(database, { limit: 20 });
   recording.stop();

   expect(recording.warnings).toEqual([]);
   ```

   Only a query with a limit or a range (`limitToFirst`, `startAt`, `equalTo` and the like) is warned about: a query that only orders reads the whole node anyway. The warning arrives with the answer, through `console.warn`, so wait a moment before stopping when the query ran in the background.

3. To check that a client cannot read, connect a second app with `databaseAuthVariableOverride: null`, which acts as a client that is not signed in. The Admin SDK without it reads and writes everything, whatever the rules say.

The suite `test/e2e/databaseRules.e2e.spec.ts` does these three steps.

### Running Package Tests

```bash
# Unit tests
npm run test:unit

# Integration tests (in-memory Realtime DB)
npm run test:int

# E2E tests (Firebase emulators via Testcontainers, requires Docker),
# including the conformance suite of the in-memory Realtime Database
npm run test:e2e

# All tests
npm test

# Coverage
npm run test:coverage
```

Test files live in `test/` and are selected by filename suffix:

- `*.unit.spec.ts` (unit tests, pure logic)
- `*.int.spec.ts` (integration tests, in-memory Realtime DB)
- `*.e2e.spec.ts` (E2E tests, Firebase emulators via Testcontainers)

Support fixtures live under `test/support` (including Firebase emulator configs in `test/support/firebase`).

### Using Firebase Emulator

For local development and manual testing:

```bash
firebase emulators:start --only database --project demo-project
```

Set environment variables:

```bash
export FIREBASE_DATABASE_EMULATOR_HOST=localhost:9000
```

E2E tests start the emulators automatically via Testcontainers.

## Observability

### Logging

Logging is optional and opt-in. To enable logging, provide a logger instance:

```typescript
import pino from 'pino';

const eventStore = wireRealtimeDBProjections({
  eventStore: asEventStore(baseEventStore),
  database,
  projections: [shoppingCartSummaryProjection],
  observability: {
    logger: pino(),
  },
});
```

The logger interface is compatible with Pino, Winston, and similar libraries:

```typescript
interface Logger {
  debug?(msg: string, data?: unknown): void;
  info?(msg: string, data?: unknown): void;
  warn?(msg: string, data?: unknown): void;
  error?(msg: string, err?: unknown): void;
}
```

Without a logger, the library operates silently.

### Tracing

This package emits OpenTelemetry spans at I/O boundaries. Tracing is passive:

- Spans are created using `@opentelemetry/api`
- If your application initializes OpenTelemetry, spans are captured
- If not initialized, spans are no-ops with zero overhead
- No configuration flags required

Span names follow the `emmett.realtime_db.*` pattern. `emmett.realtime_db.projection.handle`, one per projection, is a child of `emmett.realtime_db.handle_projections` and is active while the projection reads its document, reads the events it missed from the event store and writes, so the spans of the event store read are its children.

## Architecture

### EventStore-Agnostic Design

This package works with **any** Emmett event store:

- ✅ Firestore (as shown in examples)
- ✅ PostgreSQL (`@event-driven-io/emmett-postgresql`)
- ✅ MongoDB (`@event-driven-io/emmett-mongodb`)
- ✅ EventStoreDB (`@event-driven-io/emmett-esdb`)
- ✅ In-memory (for testing)

The projections are triggered by intercepting `appendToStream`, making them compatible with any storage backend.

### Integration with Firestore

While this package is EventStore-agnostic, the most common pattern is:

- **Events**: Stored in Firestore (using `@emmett-community/emmett-google-firestore`)
- **Projections**: Stored in Realtime Database (using this package)

This combination provides:

- Strong consistency for events (Firestore ACID transactions)
- Projection updates immediately after appends
- Real-time read models (Realtime Database synchronization)
- Optimal cost/performance balance

## Firebase Emulator Setup

For local development and testing:

```json
// firebase.json
{
  "emulators": {
    "ui": {
      "enabled": true,
      "host": "0.0.0.0",
      "port": 4000
    },
    "firestore": {
      "host": "0.0.0.0",
      "port": 8080
    },
    "database": {
      "host": "0.0.0.0",
      "port": 9000
    }
  }
}
```

```bash
# Start emulators
firebase emulators:start

# Or with Docker
docker-compose up
```

## Comparison: Inline vs Async Projections

| Feature | Inline Projections (this package) | Async Projections |
|---------|-----------------------------------|-------------------|
| Update Timing | Immediately after append | Asynchronous (background) |
| Consistency | Consistent after append (not transactional) | Eventual |
| Storage | Realtime Database | Separate collections/tables |
| Use Cases | Critical read models, current state | Analytics, reports, denormalized views |
| Complexity | Simple (no background workers) | Complex (requires consumers/subscriptions) |

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

## License

MIT

## Related Packages

- [@event-driven-io/emmett](https://github.com/event-driven-io/emmett) - Core Emmett framework
- [@emmett-community/emmett-google-firestore](https://github.com/emmett-community/emmett-google-firestore) - Firestore event store
- [@event-driven-io/emmett-mongodb](https://github.com/event-driven-io/emmett/tree/main/src/packages/emmett-mongodb) - MongoDB event store with inline projections (inspiration for this package)

## Support

- [GitHub Issues](https://github.com/emmett-community/emmett-google-realtime-db/issues)
- [Emmett Documentation](https://event-driven-io.github.io/emmett/)

---

Made with ❤️ by the Emmett Community

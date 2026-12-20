import type { Database } from 'firebase-admin/database';
import {
  ExpectedVersionConflictError,
  getInMemoryEventStore,
  type EventStore,
} from '@event-driven-io/emmett';
import { wireRealtimeDBProjections } from '../../src/wireRealtimeDBProjections';
import { createInMemoryDatabase, getProjectionState } from '../../src/testing';
import type { Logger } from '../../src/observability';
import {
  counterProjection,
  type PersistedCounterState,
} from '../fixtures/projections';

const added = (itemId: string) => ({
  type: 'ItemAdded',
  data: { itemId, quantity: 1 },
});

const evolve = (state: number) => state + 1;
const initialState = () => 0;

/**
 * The projections are written after the append commits, so a process that stopped in between
 * leaves the read models at an earlier version of the stream. A caller that holds the version the
 * store has left (a conflict) reads the read models next, so they are brought up to date before
 * the conflict goes on.
 */
describe('Read models caught up on a version conflict', () => {
  const streamId = 'stream-1';
  let database: Database;
  let eventStore: EventStore;
  let commit: EventStore['appendToStream'];

  const count = async () =>
    (
      await getProjectionState<PersistedCounterState>(
        database,
        'test-counter',
        streamId,
      )
    )?.count;

  /** An append that committed and stopped before the projections. */
  const commitWithoutProjecting = (...itemIds: string[]) =>
    commit(streamId, itemIds.map(added));

  const append = async (...itemIds: string[]): Promise<bigint> =>
    (
      (await eventStore.appendToStream(streamId, itemIds.map(added))) as {
        nextExpectedStreamVersion: bigint;
      }
    ).nextExpectedStreamVersion;

  beforeEach(() => {
    database = createInMemoryDatabase();
    const store = getInMemoryEventStore();
    commit = store.appendToStream.bind(store);
    eventStore = wireRealtimeDBProjections({
      eventStore: store,
      database,
      projections: [counterProjection],
    });
  });

  it('brings the read models up to date when aggregateStream fails on a stale version', async () => {
    const stale = await append('item-1');
    await commitWithoutProjecting('item-2', 'item-3');
    expect(await count()).toBe(1);

    await expect(
      eventStore.aggregateStream(streamId, {
        evolve,
        initialState,
        read: { expectedStreamVersion: stale },
      }),
    ).rejects.toBeInstanceOf(ExpectedVersionConflictError);

    expect(await count()).toBe(3);
  });

  it('brings the read models up to date when readStream fails on a stale version', async () => {
    const stale = await append('item-1');
    await commitWithoutProjecting('item-2');

    await expect(
      eventStore.readStream(streamId, { expectedStreamVersion: stale }),
    ).rejects.toBeInstanceOf(ExpectedVersionConflictError);

    expect(await count()).toBe(2);
  });

  it('brings the read models up to date when an append fails on a stale version', async () => {
    const stale = await append('item-1');
    await commitWithoutProjecting('item-2');

    await expect(
      eventStore.appendToStream(streamId, [added('item-3')], {
        expectedStreamVersion: stale,
      }),
    ).rejects.toBeInstanceOf(ExpectedVersionConflictError);

    expect(await count()).toBe(2);
  });

  it('applies the events of the stream once, however many conflicts there are', async () => {
    const stale = await append('item-1');
    await commitWithoutProjecting('item-2');

    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(
        eventStore.readStream(streamId, { expectedStreamVersion: stale }),
      ).rejects.toBeInstanceOf(ExpectedVersionConflictError);
    }

    expect(await count()).toBe(2);
  });

  it('does nothing when the read is at the expected version', async () => {
    const current = await append('item-1', 'item-2');

    const result = await eventStore.aggregateStream(streamId, {
      evolve,
      initialState,
      read: { expectedStreamVersion: current },
    });

    expect(result.state).toBe(2);
    expect(await count()).toBe(2);
  });

  it('does not catch up on a read that has no expected version', async () => {
    await append('item-1');
    await commitWithoutProjecting('item-2');

    const { events } = await eventStore.readStream(streamId);

    expect(events).toHaveLength(2);
    expect(await count()).toBe(1);
  });

  describe('when the catch up fails', () => {
    it('goes on with the version conflict and logs a warning', async () => {
      const warnings: Array<[Record<string, unknown>, string | undefined]> = [];
      const logger: Logger = {
        debug: () => undefined,
        info: () => undefined,
        warn: (context, message) => warnings.push([context, message]),
        error: () => undefined,
      };
      const store = getInMemoryEventStore();
      const rawAppend = store.appendToStream.bind(store);
      const down = {
        ref: () => {
          throw new Error('database down');
        },
      } as unknown as Database;
      const wired = wireRealtimeDBProjections({
        eventStore: store,
        database: down,
        projections: [counterProjection],
        observability: { logger },
      });
      const first = (await rawAppend(streamId, [added('item-1')])) as {
        nextExpectedStreamVersion: bigint;
      };
      await rawAppend(streamId, [added('item-2')]);

      await expect(
        wired.readStream(streamId, {
          expectedStreamVersion: first.nextExpectedStreamVersion,
        }),
      ).rejects.toBeInstanceOf(ExpectedVersionConflictError);

      expect(warnings).toHaveLength(1);
      expect(warnings[0][1]).toMatch(/version conflict/);
      expect(String(warnings[0][0].err)).toMatch(/database down/);
    });
  });

  describe('when the read fails for another reason', () => {
    it('does not touch the read models', async () => {
      const store = getInMemoryEventStore();
      store.readStream = () => Promise.reject(new Error('boom'));
      const ref = jest.spyOn(database, 'ref');
      const wired = wireRealtimeDBProjections({
        eventStore: store,
        database,
        projections: [counterProjection],
      });

      await expect(wired.readStream(streamId)).rejects.toThrow('boom');

      expect(ref).not.toHaveBeenCalled();
    });
  });
});

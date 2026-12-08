import type { Database } from 'firebase-admin/database';
import { recordUnindexedQueries } from '../../src/testing';
import {
  startDatabaseEmulator,
  type StartedDatabaseEmulator,
} from '../support/emulator';

jest.setTimeout(120000);

/**
 * How a service tests its rules against the emulator: the rules file is loaded
 * through `firebase.json` (`test/support/firebase/database.rules.json`, where
 * `indexed` has `.indexOn: ["price"]` and `unindexed` has none, and every client
 * read is denied), and `recordUnindexedQueries` catches a query without its
 * index.
 */
const products = {
  a: { price: 30 },
  b: { price: 10 },
  c: { price: 20 },
  d: { price: 40 },
};

const cheapestTwo = async (database: Database, node: string) => {
  const keys: string[] = [];
  (
    await database.ref(node).orderByChild('price').limitToFirst(2).once('value')
  ).forEach((child) => {
    keys.push(child.key);
  });
  return keys;
};

// The warning arrives with the answer of the query; give it time to be logged
const settle = () => new Promise((resolve) => setTimeout(resolve, 500));

describe('Realtime Database rules in the emulator', () => {
  let emulator: StartedDatabaseEmulator;

  beforeAll(async () => {
    emulator = await startDatabaseEmulator({ withRules: true });
  });

  afterAll(async () => {
    await emulator?.stop();
  });

  beforeEach(async () => {
    await emulator.database
      .ref()
      .set({ indexed: products, unindexed: products });
  });

  it('runs a query that has its index without a warning', async () => {
    const recording = recordUnindexedQueries();

    const keys = await cheapestTwo(emulator.database, 'indexed');
    await settle();
    recording.stop();

    expect(keys).toEqual(['b', 'c']);
    expect(recording.warnings).toEqual([]);
  });

  it('records a query without its index, which still answers', async () => {
    const recording = recordUnindexedQueries();

    const keys = await cheapestTwo(emulator.database, 'unindexed');
    await settle();
    recording.stop();

    expect(keys).toEqual(['b', 'c']);
    expect(recording.warnings).toHaveLength(1);
    expect(recording.warnings[0]).toContain(
      '".indexOn": "price" at /unindexed',
    );
  });

  it('denies a client that is not signed in and lets the Admin SDK read', async () => {
    await expect(
      emulator.unauthenticatedDatabase().ref('indexed').once('value'),
    ).rejects.toThrow('permission_denied');

    expect(
      (await emulator.database.ref('indexed').once('value')).val(),
    ).toEqual(products);
  });
});

/**
 * Records the queries that ran without an index, for tests against the
 * Firebase emulator.
 *
 * A query without the `.indexOn` it needs is not refused: the database sends
 * the whole node and the SDK filters it in the process, and only writes a
 * warning to `console.warn` ("Using an unspecified index ... Consider adding
 * ".indexOn": ..."). This helper keeps those warnings, so a test can require
 * that the queries of a service find their indexes in its rules.
 *
 * Only a query with a limit or a range (`limitToFirst`, `startAt`, `equalTo`
 * and the like) is warned about: a query that only orders reads the whole node
 * anyway. The in-memory Realtime Database does not warn: run these tests
 * against the emulator, with the rules of the service loaded.
 */

const UNINDEXED_QUERY = 'Using an unspecified index';

export type UnindexedQueriesRecording = {
  /** The warnings recorded so far, one per query that ran without an index. */
  readonly warnings: readonly string[];
  /** Stops recording and gives `console.warn` back. */
  stop: () => void;
};

export const recordUnindexedQueries = (): UnindexedQueriesRecording => {
  const warnings: string[] = [];
  const original = console.warn;

  const recording = (...args: unknown[]): void => {
    const message = args.map(String).join(' ');
    if (message.includes(UNINDEXED_QUERY)) warnings.push(message);
    // Other warnings, and these too, still reach the console
    original.apply(console, args);
  };

  console.warn = recording;

  return {
    warnings,
    stop: () => {
      // A later recording replaced it: leave that one in place
      if (console.warn === recording) console.warn = original;
    },
  };
};

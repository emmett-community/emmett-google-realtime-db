import { recordUnindexedQueries } from '../../src/testing';

const UNINDEXED =
  '@firebase/database: FIREBASE WARNING: Using an unspecified index. Your data will be downloaded and filtered on the client. Consider adding ".indexOn": "price" at /products to your security rules for better performance.';

describe('recordUnindexedQueries', () => {
  const original = console.warn;
  let printed: unknown[][];

  beforeEach(() => {
    printed = [];
    console.warn = (...args: unknown[]) => {
      printed.push(args);
    };
  });

  afterEach(() => {
    console.warn = original;
  });

  it('records the warnings of queries without an index', () => {
    const recording = recordUnindexedQueries();

    console.warn('[2026-12-08T01:31:58.303Z] ', UNINDEXED);
    recording.stop();

    expect(recording.warnings).toHaveLength(1);
    expect(recording.warnings[0]).toContain('".indexOn": "price"');
  });

  it('ignores other warnings and still prints every warning', () => {
    const recording = recordUnindexedQueries();

    console.warn('something else');
    console.warn(UNINDEXED);
    recording.stop();

    expect(recording.warnings).toEqual([UNINDEXED]);
    expect(printed).toEqual([['something else'], [UNINDEXED]]);
  });

  it('gives console.warn back when it stops, and records nothing after', () => {
    const before = console.warn;
    const recording = recordUnindexedQueries();

    recording.stop();
    console.warn(UNINDEXED);

    expect(console.warn).toBe(before);
    expect(recording.warnings).toEqual([]);
  });

  it('leaves a later recording in place when an earlier one stops', () => {
    const first = recordUnindexedQueries();
    const second = recordUnindexedQueries();

    first.stop();
    console.warn(UNINDEXED);
    second.stop();

    expect(second.warnings).toEqual([UNINDEXED]);
  });
});

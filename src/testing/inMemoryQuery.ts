/**
 * Ordering and filtering of the queries of the in-memory Realtime Database.
 *
 * Children are ordered by their key, their value or a value below them, and
 * then by key. Values of different types are ordered as missing, `false`,
 * `true`, numbers, strings and objects.
 */

export type Tree = Map<string, StoredNode>;
export type StoredNode = string | number | boolean | Tree;

export type QueryValue = string | number | boolean | null;
/** `exclusive` leaves the bound itself out, as `startAfter` and `endBefore` do. */
export type QueryBound = {
  value: QueryValue;
  key?: string;
  exclusive?: boolean;
};

export type QueryOrder =
  | { by: 'key' }
  | { by: 'value' }
  | { by: 'child'; path: string[] };

export type QueryParams = {
  order?: QueryOrder;
  start?: QueryBound;
  end?: QueryBound;
  limit?: { count: number; from: 'first' | 'last' };
};

// Keys that are 32 bit integers come before the other keys, in numeric order
const INT32_KEY = /^(0|-?[1-9]\d{0,9})$/;

const asInt32 = (key: string): number | null => {
  if (!INT32_KEY.test(key)) return null;
  const value = Number(key);
  return value >= -2147483648 && value <= 2147483647 ? value : null;
};

const compare = <T extends string | number>(a: T, b: T): number =>
  a < b ? -1 : a > b ? 1 : 0;

export const compareKeys = (a: string, b: string): number => {
  const intA = asInt32(a);
  const intB = asInt32(b);

  if (intA !== null && intB !== null) {
    return compare(intA, intB) || compare(a.length, b.length);
  }
  if (intA !== null) return -1;
  if (intB !== null) return 1;
  return compare(a, b);
};

type IndexValue = StoredNode | null;

const typeRank = (value: IndexValue): number => {
  if (value === null) return 0;
  if (value === false) return 1;
  if (value === true) return 2;
  if (typeof value === 'number') return 3;
  if (typeof value === 'string') return 4;
  return 5;
};

const compareValues = (a: IndexValue, b: IndexValue): number => {
  const byType = compare(typeRank(a), typeRank(b));
  if (byType !== 0) return byType;
  if (typeof a === 'number') return compare(a, b as number);
  if (typeof a === 'string') return compare(a, b as string);
  return 0;
};

const indexValue = (order: QueryOrder, child: StoredNode): IndexValue => {
  if (order.by !== 'child') return child;

  let node: StoredNode | undefined = child;
  for (const segment of order.path) {
    node = node instanceof Map ? node.get(segment) : undefined;
  }
  return node ?? null;
};

export type QueryResult = {
  node: StoredNode | undefined;
  /** Keys of the result in query order. */
  keys?: string[];
};

export const runQuery = (
  node: StoredNode | undefined,
  { order = { by: 'key' }, start, end, limit }: QueryParams,
): QueryResult => {
  const filtered =
    start !== undefined || end !== undefined || limit !== undefined;

  // A leaf has no children: it is kept only when nothing filters
  if (!(node instanceof Map)) return { node: filtered ? undefined : node };

  const position = (key: string, bound: QueryBound): number => {
    if (order.by === 'key') return compareKeys(key, bound.value as string);

    const byValue = compareValues(
      indexValue(order, node.get(key)!),
      bound.value,
    );
    if (byValue !== 0 || bound.key === undefined) return byValue;
    return compareKeys(key, bound.key);
  };

  let keys = [...node.keys()]
    .sort((a, b) => {
      if (order.by === 'key') return compareKeys(a, b);
      return (
        compareValues(
          indexValue(order, node.get(a)!),
          indexValue(order, node.get(b)!),
        ) || compareKeys(a, b)
      );
    })
    .filter((key) => {
      if (start === undefined) return true;
      const at = position(key, start);
      return start.exclusive ? at > 0 : at >= 0;
    })
    .filter((key) => {
      if (end === undefined) return true;
      const at = position(key, end);
      return end.exclusive ? at < 0 : at <= 0;
    });

  if (limit !== undefined) {
    keys =
      limit.from === 'first'
        ? keys.slice(0, limit.count)
        : keys.slice(-limit.count);
  }

  const result: Tree = new Map(keys.map((key) => [key, node.get(key)!]));
  return { node: result.size === 0 ? undefined : result, keys };
};

import type {
  AccumulatorValue,
  AggregateStageValue,
  BulkOpValue,
  CacheBytes,
  CacheExpiryValue,
  CacheGeoCenter,
  CacheGeoShape,
  DocCollation,
  DocumentFilterValue,
  DocumentUpdateSpec,
  FieldTypeName,
  GroupKeyValue,
  Json,
  JsonObject,
} from './types.js';

/**
 * Builders for the server's `DocumentFilter` wire form. These cover the full
 * vocabulary the server understands, including boolean composition (`and`,
 * `or`, `not`), regular expressions and the geospatial predicates.
 */
export const DocFilter = {
  all: (): DocumentFilterValue => 'All',
  eq: (field: string, value: Json): DocumentFilterValue => ({ Eq: { field, value } }),
  ne: (field: string, value: Json): DocumentFilterValue => ({ Ne: { field, value } }),
  gt: (field: string, value: Json): DocumentFilterValue => ({ Gt: { field, value } }),
  gte: (field: string, value: Json): DocumentFilterValue => ({ Gte: { field, value } }),
  lt: (field: string, value: Json): DocumentFilterValue => ({ Lt: { field, value } }),
  lte: (field: string, value: Json): DocumentFilterValue => ({ Lte: { field, value } }),
  /** `field` equals any of `values`. Named `inList` because `in` is reserved. */
  inList: (field: string, values: Json[]): DocumentFilterValue => ({ In: { field, values } }),
  /** `field` equals none of `values`. */
  nin: (field: string, values: Json[]): DocumentFilterValue => ({ Nin: { field, values } }),
  contains: (field: string, value: Json): DocumentFilterValue => ({ Contains: { field, value } }),
  /** An array `field` contains every one of `values`. */
  containsAll: (field: string, values: Json[]): DocumentFilterValue => ({
    ContainsAll: { field, values },
  }),
  /** `field` exists (or, with `false`, is absent). */
  exists: (field: string, exists = true): DocumentFilterValue => ({ Exists: { field, exists } }),
  /** `field` matches a regular expression. */
  regex: (field: string, pattern: string, caseInsensitive = false): DocumentFilterValue => ({
    Regex: { field, pattern, case_insensitive: caseInsensitive },
  }),
  /** `field` is a string starting with `prefix`. */
  prefix: (field: string, prefix: string, caseInsensitive = false): DocumentFilterValue => ({
    Prefix: { field, prefix, case_insensitive: caseInsensitive },
  }),
  /** A full-text match; `matchAll` requires every term rather than any. */
  text: (field: string, query: string, matchAll = false): DocumentFilterValue => ({
    Text: { field, query, match_all: matchAll },
  }),
  /** An array `field` has an element matching `filter`. */
  elemMatch: (field: string, filter: DocumentFilterValue): DocumentFilterValue => ({
    ElemMatch: { field, filter },
  }),
  /** An array `field` has exactly `size` elements. */
  size: (field: string, size: number): DocumentFilterValue => ({ Size: { field, size } }),
  /** `field` has one of the given JSON types. */
  type: (field: string, types: FieldTypeName[]): DocumentFilterValue => ({ Type: { field, types } }),
  /** A `[lon, lat]` `field` inside the box with the given corners. */
  geoBox: (
    field: string,
    min: readonly [number, number],
    max: readonly [number, number],
  ): DocumentFilterValue => ({ GeoBox: { field, min: [min[0], min[1]], max: [max[0], max[1]] } }),
  /** A `[lon, lat]` `field` within `radiusM` metres of `center`. */
  geoNear: (
    field: string,
    center: readonly [number, number],
    radiusM: number,
  ): DocumentFilterValue => ({ GeoNear: { field, center: [center[0], center[1]], radius_m: radiusM } }),
  /** Apply `filter` under a collation (e.g. case-insensitive comparison). */
  collated: (collation: DocCollation, filter: DocumentFilterValue): DocumentFilterValue => ({
    Collated: { collation, filter },
  }),
  and: (...filters: (DocumentFilterValue | DocumentFilterValue[])[]): DocumentFilterValue => ({
    And: filters.flat(),
  }),
  or: (...filters: (DocumentFilterValue | DocumentFilterValue[])[]): DocumentFilterValue => ({
    Or: filters.flat(),
  }),
  not: (filter: DocumentFilterValue): DocumentFilterValue => ({ Not: filter }),
};

/** Builders for the centre and shape a `cacheGeoSearch` takes. */
export const CacheGeo = {
  /** Search around an existing member of the set. */
  member: (member: CacheBytes): CacheGeoCenter => ({ Member: member }),
  /** Search around an explicit point. */
  point: (lon: number, lat: number): CacheGeoCenter => ({ Point: { lon, lat } }),
  /** A circle of `radiusM` metres. */
  radius: (radiusM: number): CacheGeoShape => ({ Radius: { radius_m: radiusM } }),
  /** An axis-aligned box `widthM` by `heightM` metres, centred on the search point. */
  box: (widthM: number, heightM: number): CacheGeoShape => ({
    Box: { width_m: widthM, height_m: heightM },
  }),
};

/** What `cacheSetIf` and `cacheGetEx` do with a key's expiry. */
export const CacheExpiry = {
  /** Leave the deadline as it is (`KEEPTTL`). */
  keep: (): CacheExpiryValue => 'Keep',
  /** Remove the deadline, as a plain `SET` and `PERSIST` do. */
  clear: (): CacheExpiryValue => 'Clear',
  /** Expire this many milliseconds from now. */
  set: (ttlMs: number): CacheExpiryValue => ({ Set: { ttl_ms: ttlMs } }),
};

/**
 * Builders for the items of `documentBulkWrite`. The items apply in order as
 * one atomic batch, and a later item sees the effect of an earlier one.
 */
export const DocBulk = {
  /** Insert a document; the id is generated when omitted. */
  insert: (document: JsonObject, opts: { id?: string | null } = {}): BulkOpValue => ({
    Insert: { id: opts.id ?? null, document },
  }),
  /** Apply `{ set, inc }` to one document. `expectedVersion` needs a versioned collection. */
  updateOne: (
    id: string,
    update: DocumentUpdateSpec,
    opts: { upsert?: boolean; expectedVersion?: number | null } = {},
  ): BulkOpValue => ({
    UpdateOne: {
      id,
      update: { set: (update || {}).set ?? {}, inc: (update || {}).inc ?? {} },
      upsert: !!opts.upsert,
      expected_version: opts.expectedVersion ?? null,
    },
  }),
  /** Swap a document's whole body. */
  replace: (
    id: string,
    document: JsonObject,
    opts: { upsert?: boolean; expectedVersion?: number | null } = {},
  ): BulkOpValue => ({
    Replace: { id, document, upsert: !!opts.upsert, expected_version: opts.expectedVersion ?? null },
  }),
  delete: (id: string, opts: { expectedVersion?: number | null } = {}): BulkOpValue => ({
    Delete: { id, expected_version: opts.expectedVersion ?? null },
  }),
};

/** Builders for aggregation stages, group keys and accumulators. Stages apply in order. */
export const DocStage = {
  match: (filter: DocumentFilterValue): AggregateStageValue => ({ Match: filter }),
  group: (by: GroupKeyValue, accumulators: AccumulatorValue[] = []): AggregateStageValue => ({
    Group: { by, accumulators },
  }),
  sort: (keys: { field: string; descending?: boolean }[]): AggregateStageValue => ({
    Sort: keys.map((k) => ({ field: k.field, descending: !!k.descending })),
  }),
  skip: (n: number): AggregateStageValue => ({ Skip: n }),
  limit: (n: number): AggregateStageValue => ({ Limit: n }),
  project: (fields: string[], include = true): AggregateStageValue => ({ Project: { fields, include } }),
  count: (field: string): AggregateStageValue => ({ Count: { field } }),
  /** Set or compute top-level fields; an expression reads the document as it entered the stage. */
  set: (fields: JsonObject): AggregateStageValue => ({ Set: fields }),
  /** Emit one document per element of the array at `field`. */
  unwind: (field: string): AggregateStageValue => ({ Unwind: field }),
  /** Drop the named top-level fields. */
  unset: (fields: string[]): AggregateStageValue => ({ Unset: fields }),
  /** Promote the sub-document at `field` to be the whole document. */
  replaceRoot: (field: string): AggregateStageValue => ({ ReplaceRoot: field }),
  /** Group documents into ranges of `groupBy` by `boundaries`; `output` defaults to a count. */
  bucket: (
    groupBy: string,
    boundaries: Json[],
    opts: { default?: Json; output?: AccumulatorValue[] } = {},
  ): AggregateStageValue => ({
    Bucket: {
      group_by: groupBy,
      boundaries,
      default: opts.default ?? null,
      output: opts.output ?? [],
    },
  }),
  /** Left-join `from`, adding each document an array `as` of the matching documents. */
  lookup: (spec: {
    from: string;
    localField: string;
    foreignField: string;
    as: string;
  }): AggregateStageValue => ({
    Lookup: {
      from: spec.from,
      local_field: spec.localField,
      foreign_field: spec.foreignField,
      as: spec.as,
    },
  }),
  /** Run several sub-pipelines over the same input, each named branch an array in the output. */
  facet: (branches: Record<string, AggregateStageValue[]>): AggregateStageValue => ({ Facet: branches }),
  /** Recursive join: follow `connectFromField`→`connectToField` from `startWith`, into array `as`. */
  graphLookup: (spec: {
    from: string;
    startWith: string;
    connectFromField: string;
    connectToField: string;
    as: string;
    maxDepth?: number | null;
    depthField?: string | null;
    restrictSearchWithMatch?: DocumentFilterValue | null;
  }): AggregateStageValue => ({
    GraphLookup: {
      from: spec.from,
      start_with: spec.startWith,
      connect_from_field: spec.connectFromField,
      connect_to_field: spec.connectToField,
      as: spec.as,
      max_depth: spec.maxDepth ?? null,
      depth_field: spec.depthField ?? null,
      restrict_search_with_match: spec.restrictSearchWithMatch ?? null,
    },
  }),

  byField: (field: string): GroupKeyValue => ({ Field: field }),
  byConstant: (value: Json): GroupKeyValue => ({ Constant: value }),

  sum: (output: string, field: string): AccumulatorValue => ({ output, op: { Sum: field } }),
  avg: (output: string, field: string): AccumulatorValue => ({ output, op: { Avg: field } }),
  min: (output: string, field: string): AccumulatorValue => ({ output, op: { Min: field } }),
  max: (output: string, field: string): AccumulatorValue => ({ output, op: { Max: field } }),
  /** Counts documents, so it takes no field. */
  countDocs: (output: string): AccumulatorValue => ({ output, op: 'Count' }),
};

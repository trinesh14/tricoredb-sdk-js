'use strict';

// Cache geospatial and stream consumer-group operations, and the document
// filter / aggregate-stage builders added for them: for each typed method the
// exact `op` it puts on the wire and what it makes of the server's answer. The
// answers are the shapes the live server returns (see
// crates/tricore_cache/src/commands/{geo,stream_groups}.rs).

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { TriCore, TriCoreError, CacheGeo, DocFilter, DocStage } = require('tricoredb');
const { scriptedPeer, okEnvelope } = require('../helpers/peer.js');

const B = (s) => Array.from(Buffer.from(s, 'utf8'));
const buf = (s) => Buffer.from(s, 'utf8');

// [name, call, op the method must send, reply data (default {Json:{}}), expected result (optional)]
const ROWS = [
  ['cacheGeoAdd', (db) => db.cacheGeoAdd('n', 'g', [{ member: 'a', lon: 13.361, lat: 38.115 }, { member: Buffer.from([9]), lon: 15.087, lat: 37.502 }]),
    { Cache: { GeoAdd: { namespace: 'n', key: 'g', members: [{ member: B('a'), lon: 13.361, lat: 38.115 }, { member: [9], lon: 15.087, lat: 37.502 }] } } },
    { Json: { added: 2, updated: 0 } }, { added: 2, updated: 0 }],
  ['cacheGeoPos', (db) => db.cacheGeoPos('n', 'g', ['a', 'zz']),
    { Cache: { GeoPos: { namespace: 'n', key: 'g', members: [B('a'), B('zz')] } } },
    { Json: { positions: [{ lon: 13.361, lat: 38.115 }, null] } }, [{ lon: 13.361, lat: 38.115 }, null]],
  ['cacheGeoDist', (db) => db.cacheGeoDist('n', 'g', 'a', 'b'),
    { Cache: { GeoDist: { namespace: 'n', key: 'g', from: B('a'), to: B('b') } } },
    { Json: { distance_m: 166274.15 } }, 166274.15],
  ['cacheGeoDist with an absent member', (db) => db.cacheGeoDist('n', 'g', 'a', 'gone'),
    { Cache: { GeoDist: { namespace: 'n', key: 'g', from: B('a'), to: B('gone') } } },
    { Json: { distance_m: null } }, null],
  ['cacheGeoSearch around a member, by radius', (db) => db.cacheGeoSearch('n', 'g', CacheGeo.member('a'), CacheGeo.radius(200000)),
    { Cache: { GeoSearch: { namespace: 'n', key: 'g', from: { Member: B('a') }, within: { Radius: { radius_m: 200000 } }, farthest_first: false, limit: null } } },
    { Json: { count: 1, members: [{ member: [98], distance_m: 166274.15, lon: 15.087, lat: 37.502 }] } },
    { count: 1, members: [{ member: buf('b'), distanceM: 166274.15, lon: 15.087, lat: 37.502 }] }],
  ['cacheGeoSearch around a point, by box, farthest-first and capped', (db) => db.cacheGeoSearch('n', 'g', CacheGeo.point(15, 37), CacheGeo.box(400000, 400000), { farthestFirst: true, limit: 10 }),
    { Cache: { GeoSearch: { namespace: 'n', key: 'g', from: { Point: { lon: 15, lat: 37 } }, within: { Box: { width_m: 400000, height_m: 400000 } }, farthest_first: true, limit: 10 } } },
    { Json: { count: 0, members: [] } }, { count: 0, members: [] }],
  ['cacheXGroupCreate', (db) => db.cacheXGroupCreate('n', 's', 'grp', '0'),
    { Cache: { XGroupCreate: { namespace: 'n', key: 's', group: 'grp', start: '0' } } },
    { Json: { created: true, group: 'grp', last: '0-0' } }, { created: true, group: 'grp', last: '0-0' }],
  ['cacheXGroupCreate defaults to the stream tail', (db) => db.cacheXGroupCreate('n', 's', 'grp'),
    { Cache: { XGroupCreate: { namespace: 'n', key: 's', group: 'grp', start: '$' } } },
    { Json: { created: true, group: 'grp', last: '5-0' } }, { created: true, group: 'grp', last: '5-0' }],
  ['cacheXReadGroup', (db) => db.cacheXReadGroup('n', 's', 'grp', 'c1', 2),
    { Cache: { XReadGroup: { namespace: 'n', key: 's', group: 'grp', consumer: 'c1', count: 2 } } },
    { Json: { entries: [{ id: '1-0', fields: [[B('k'), B('v')]] }], count: 1 } },
    { entries: [{ id: '1-0', fields: [[buf('k'), buf('v')]], text: { k: 'v' } }], count: 1 }],
  ['cacheXReadGroup without a count', (db) => db.cacheXReadGroup('n', 's', 'grp', 'c1'),
    { Cache: { XReadGroup: { namespace: 'n', key: 's', group: 'grp', consumer: 'c1', count: null } } },
    { Json: { entries: [], count: 0 } }, { entries: [], count: 0 }],
  ['cacheXAck', (db) => db.cacheXAck('n', 's', 'grp', ['1-0', '2-0']),
    { Cache: { XAck: { namespace: 'n', key: 's', group: 'grp', ids: ['1-0', '2-0'] } } },
    { Json: { acknowledged: 2 } }, 2],
  ['cacheXPending', (db) => db.cacheXPending('n', 's', 'grp'),
    { Cache: { XPending: { namespace: 'n', key: 's', group: 'grp' } } },
    { Json: { group: 'grp', pending: [{ id: '1-0', consumer: 'c1', deliveries: 1 }], count: 1 } },
    { group: 'grp', pending: [{ id: '1-0', consumer: 'c1', deliveries: 1 }], count: 1 }],
];

describe('cache geo and stream-group requests', () => {
  let peer;
  let db;
  let reply;

  before(async () => {
    peer = await scriptedPeer((rid) => ({ request_id: rid, status: 'ok', data: reply, diagnostics: {} }));
    db = await TriCore.connect({ host: '127.0.0.1', port: peer.port });
  });

  after(async () => {
    await db.close();
    await peer.close();
  });

  for (const [what, call, op, data, expected] of ROWS) {
    it(what, async () => {
      reply = data === undefined ? { Json: {} } : data;
      const result = await call(db);
      const sent = peer.state.frames[peer.state.frames.length - 1].body;
      assert.deepEqual(sent.op, op);
      assert.equal(sent.database, 'main');
      assert.equal(sent.options, undefined, 'no options are sent outside a transaction');
      if (data !== undefined) assert.deepEqual(result, expected);
    });
  }
});

describe('geo and group arguments refused before anything is sent', () => {
  it('names the argument', async () => {
    const peer = await scriptedPeer((rid) => okEnvelope(rid, {}));
    const db = await TriCore.connect({ host: '127.0.0.1', port: peer.port });
    try {
      await assert.rejects(() => db.cacheGeoAdd('n', 'g', []), /members must be a non-empty array/);
      await assert.rejects(() => db.cacheGeoPos('n', 'g', []), /members must be a non-empty array/);
      assert.equal(peer.state.requests, 0);
    } finally {
      await db.close();
      await peer.close();
    }
  });
});

describe('document filter builders (new predicates)', () => {
  it('build the exact wire shapes', () => {
    assert.deepEqual(DocFilter.nin('tag', ['x', 'y']), { Nin: { field: 'tag', values: ['x', 'y'] } });
    assert.deepEqual(DocFilter.containsAll('tags', ['a', 'b']), { ContainsAll: { field: 'tags', values: ['a', 'b'] } });
    assert.deepEqual(DocFilter.exists('name'), { Exists: { field: 'name', exists: true } });
    assert.deepEqual(DocFilter.exists('name', false), { Exists: { field: 'name', exists: false } });
    assert.deepEqual(DocFilter.regex('name', '^a', true), { Regex: { field: 'name', pattern: '^a', case_insensitive: true } });
    assert.deepEqual(DocFilter.prefix('name', 'Jo'), { Prefix: { field: 'name', prefix: 'Jo', case_insensitive: false } });
    assert.deepEqual(DocFilter.text('bio', 'red blue', true), { Text: { field: 'bio', query: 'red blue', match_all: true } });
    assert.deepEqual(DocFilter.elemMatch('items', DocFilter.gt('qty', 2)), { ElemMatch: { field: 'items', filter: { Gt: { field: 'qty', value: 2 } } } });
    assert.deepEqual(DocFilter.size('items', 3), { Size: { field: 'items', size: 3 } });
    assert.deepEqual(DocFilter.type('v', ['Number', 'Null']), { Type: { field: 'v', types: ['Number', 'Null'] } });
    assert.deepEqual(DocFilter.geoBox('loc', [1, 2], [3, 4]), { GeoBox: { field: 'loc', min: [1, 2], max: [3, 4] } });
    assert.deepEqual(DocFilter.geoNear('loc', [1, 2], 500), { GeoNear: { field: 'loc', center: [1, 2], radius_m: 500 } });
    assert.deepEqual(DocFilter.collated({ case_insensitive: true }, DocFilter.eq('n', 'a')), { Collated: { collation: { case_insensitive: true }, filter: { Eq: { field: 'n', value: 'a' } } } });
    assert.deepEqual(DocFilter.or(DocFilter.eq('a', 1), DocFilter.eq('b', 2)), { Or: [{ Eq: { field: 'a', value: 1 } }, { Eq: { field: 'b', value: 2 } }] });
    assert.deepEqual(DocFilter.not(DocFilter.eq('a', 1)), { Not: { Eq: { field: 'a', value: 1 } } });
  });
});

describe('aggregate stage builders (new stages)', () => {
  it('build the exact wire shapes', () => {
    assert.deepEqual(DocStage.set({ total: 1 }), { Set: { total: 1 } });
    assert.deepEqual(DocStage.unwind('items'), { Unwind: 'items' });
    assert.deepEqual(DocStage.unset(['a', 'b']), { Unset: ['a', 'b'] });
    assert.deepEqual(DocStage.replaceRoot('inner'), { ReplaceRoot: 'inner' });
    assert.deepEqual(DocStage.bucket('age', [0, 18, 65]), { Bucket: { group_by: 'age', boundaries: [0, 18, 65], default: null, output: [] } });
    assert.deepEqual(
      DocStage.bucket('age', [0, 18], { default: 'other', output: [DocStage.countDocs('n')] }),
      { Bucket: { group_by: 'age', boundaries: [0, 18], default: 'other', output: [{ output: 'n', op: 'Count' }] } },
    );
    assert.deepEqual(
      DocStage.lookup({ from: 'orders', localField: '_id', foreignField: 'userId', as: 'orders' }),
      { Lookup: { from: 'orders', local_field: '_id', foreign_field: 'userId', as: 'orders' } },
    );
    assert.deepEqual(
      DocStage.facet({ byTag: [DocStage.count('n')] }),
      { Facet: { byTag: [{ Count: { field: 'n' } }] } },
    );
    assert.deepEqual(
      DocStage.graphLookup({ from: 'people', startWith: 'managerId', connectFromField: 'managerId', connectToField: '_id', as: 'chain' }),
      { GraphLookup: { from: 'people', start_with: 'managerId', connect_from_field: 'managerId', connect_to_field: '_id', as: 'chain', max_depth: null, depth_field: null, restrict_search_with_match: null } },
    );
    assert.deepEqual(
      DocStage.graphLookup({ from: 'people', startWith: 'm', connectFromField: 'm', connectToField: '_id', as: 'chain', maxDepth: 3, depthField: 'depth', restrictSearchWithMatch: DocFilter.eq('active', true) }),
      { GraphLookup: { from: 'people', start_with: 'm', connect_from_field: 'm', connect_to_field: '_id', as: 'chain', max_depth: 3, depth_field: 'depth', restrict_search_with_match: { Eq: { field: 'active', value: true } } } },
    );
  });
});

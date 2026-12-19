'use strict';

// queryCached: cache-aside over query(). A hit returns rows without running the
// SQL; a miss runs it once and stores the result. Covers the plain path, force,
// a custom namespace/key, ttl validation, the stampede (stale-while-revalidate)
// path, and invalidation. The peer below keeps a tiny key/value store and
// counts how many times the SQL engine was actually asked.

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const { TriCore, TriCoreError, FEATURE_SERVER_PARAMS } = require('tricoredb');
const { scriptedPeer } = require('../helpers/peer.js');

const ROWS = { columns: ['n'], rows: [['1']] };

function env(rid, data) {
  return { request_id: rid, status: 'ok', data, diagnostics: {} };
}

// A stateful peer: a store for cache entries and a query counter. `freshRead`
// lets a test script what cacheGetFresh returns.
function makeState() {
  return { store: Object.create(null), queries: 0, setFresh: 0, deleted: null, freshRead: null };
}

function reply(state) {
  return (rid, _n, body) => {
    const op = body.op || {};
    const sql = op.Sql;
    const cache = op.Cache;
    if (sql && sql.Query) {
      state.queries += 1;
      return env(rid, { Rows: ROWS });
    }
    if (cache && cache.Get) {
      const k = `${cache.Get.namespace}|${cache.Get.key}`;
      const v = state.store[k];
      return env(rid, { CacheValue: v === undefined ? null : v });
    }
    if (cache && cache.Set) {
      state.store[`${cache.Set.namespace}|${cache.Set.key}`] = cache.Set.value;
      return env(rid, { Json: {} });
    }
    if (cache && cache.GetFresh) {
      return env(rid, state.freshRead || { Json: { state: 'missing', lease: true } });
    }
    if (cache && cache.SetFresh) {
      state.store[`${cache.SetFresh.namespace}|${cache.SetFresh.key}`] = cache.SetFresh.value;
      state.setFresh += 1;
      return env(rid, { Json: { set: true, freshUntilMs: 1 } });
    }
    if (cache && cache.Delete) {
      state.deleted = cache.Delete;
      const k = `${cache.Delete.namespace}|${cache.Delete.key}`;
      const existed = k in state.store;
      delete state.store[k];
      return env(rid, { Json: { deleted: existed } });
    }
    return env(rid, { Json: {} });
  };
}

describe('queryCached', () => {
  let peer;
  let db;
  let state;

  before(async () => {
    state = makeState();
    peer = await scriptedPeer((rid, n, body) => reply(state)(rid, n, body), { features: FEATURE_SERVER_PARAMS });
    db = await TriCore.connect({ host: '127.0.0.1', port: peer.port });
  });

  after(async () => {
    await db.close();
    await peer.close();
  });

  beforeEach(() => {
    state.store = Object.create(null);
    state.queries = 0;
    state.setFresh = 0;
    state.deleted = null;
    state.freshRead = null;
  });

  it('misses once, then serves the cached rows without running the query again', async () => {
    const first = await db.queryCached('SELECT 1 AS n', null, { ttlMs: 60_000 });
    const second = await db.queryCached('SELECT 1 AS n', null, { ttlMs: 60_000 });
    assert.deepEqual(first.columns, ['n']);
    assert.deepEqual(first.rows, [['1']]);
    assert.deepEqual(second.rows, first.rows);
    assert.equal(state.queries, 1, 'the SQL engine is asked exactly once');
  });

  it('identical sql and args share one entry; different args do not', async () => {
    await db.queryCached('SELECT ?', [1], { ttlMs: 60_000 });
    await db.queryCached('SELECT ?', [1], { ttlMs: 60_000 });
    await db.queryCached('SELECT ?', [2], { ttlMs: 60_000 });
    assert.equal(state.queries, 2, 'args [1] shared a hit; args [2] missed');
  });

  it('scope isolates entries: one scope never serves another', async () => {
    await db.queryCached('SELECT * FROM me', null, { ttlMs: 60_000, scope: 'user:1' });
    await db.queryCached('SELECT * FROM me', null, { ttlMs: 60_000, scope: 'user:1' }); // hit
    await db.queryCached('SELECT * FROM me', null, { ttlMs: 60_000, scope: 'user:2' }); // miss
    assert.equal(state.queries, 2, 'user:1 shared a hit; user:2 got its own entry');
    assert.equal(Object.keys(state.store).length, 2, 'the two scopes are stored under different keys');
  });

  it('scope and no-scope are distinct keys', async () => {
    await db.queryCached('SELECT 1 AS n', null, { ttlMs: 60_000 });
    await db.queryCached('SELECT 1 AS n', null, { ttlMs: 60_000, scope: 'user:1' });
    assert.equal(state.queries, 2);
    assert.equal(Object.keys(state.store).length, 2);
  });

  it('queryCacheInvalidate with a scope targets that scope only', async () => {
    await db.queryCached('SELECT * FROM me', null, { ttlMs: 60_000, scope: 'user:1' });
    await db.queryCached('SELECT * FROM me', null, { ttlMs: 60_000, scope: 'user:2' });
    assert.equal(Object.keys(state.store).length, 2);
    const ok = await db.queryCacheInvalidate('SELECT * FROM me', null, { scope: 'user:1' });
    assert.equal(ok, true);
    assert.equal(Object.keys(state.store).length, 1, "only user:1's entry was removed; user:2 remains");
  });

  it('force recomputes and overwrites even when a value is cached', async () => {
    await db.queryCached('SELECT 1 AS n', null, { ttlMs: 60_000 });
    assert.equal(state.queries, 1);
    await db.queryCached('SELECT 1 AS n', null, { ttlMs: 60_000, force: true });
    assert.equal(state.queries, 2, 'force skips the read and runs the query');
  });

  it('uses the given namespace and key', async () => {
    await db.queryCached('SELECT 1 AS n', null, { ttlMs: 60_000, namespace: 'reports', key: 'daily' });
    assert.ok('reports|daily' in state.store, 'the entry is stored under the explicit namespace and key');
  });

  it('refuses a non-positive ttl before any request', async () => {
    const before = state.queries;
    await assert.rejects(() => db.queryCached('SELECT 1', null, { ttlMs: 0 }), TriCoreError);
    await assert.rejects(() => db.queryCached('SELECT 1', null, { ttlMs: -5 }), /positive number/);
    assert.equal(state.queries, before, 'nothing was sent');
  });

  it('stampede: a fresh entry is served without running the query', async () => {
    state.freshRead = { Json: { state: 'fresh', value: JSON.stringify(ROWS) } };
    const rows = await db.queryCached('SELECT 1 AS n', null, { ttlMs: 60_000, stampede: true });
    assert.deepEqual(rows.rows, [['1']]);
    assert.equal(state.queries, 0, 'a fresh hit does not touch the SQL engine');
  });

  it('stampede: the lease holder on a miss runs the query and writes it fresh', async () => {
    state.freshRead = { Json: { state: 'missing', lease: true } };
    const rows = await db.queryCached('SELECT 1 AS n', null, { ttlMs: 60_000, stampede: true });
    assert.deepEqual(rows.rows, [['1']]);
    assert.equal(state.queries, 1);
    assert.equal(state.setFresh, 1, 'the result is stored with cacheSetFresh');
  });

  it('stampede: a miss we do not own runs the query but does not write', async () => {
    state.freshRead = { Json: { state: 'missing', lease: false, retryAfterMs: 50 } };
    const rows = await db.queryCached('SELECT 1 AS n', null, { ttlMs: 60_000, stampede: true });
    assert.deepEqual(rows.rows, [['1']]);
    assert.equal(state.queries, 1);
    assert.equal(state.setFresh, 0, 'another caller holds the lease, so we leave the entry alone');
  });

  it('rejects a cached entry that is not a rows payload (poisoned/garbage)', async () => {
    // Seed under the real key by caching once, then overwrite with bytes the
    // SDK did not write, as a namespace writer could.
    await db.queryCached('SELECT 1 AS n', null, { ttlMs: 60_000 });
    const k = Object.keys(state.store)[0];
    state.store[k] = Array.from(Buffer.from('"not a rows object"', 'utf8'));
    await assert.rejects(
      () => db.queryCached('SELECT 1 AS n', null, { ttlMs: 60_000 }),
      /not a rows payload/,
    );
  });

  it('queryCacheInvalidate deletes the entry for the same sql and args', async () => {
    await db.queryCached('SELECT 1 AS n', null, { ttlMs: 60_000 });
    const [stored] = Object.keys(state.store);
    const deleted = await db.queryCacheInvalidate('SELECT 1 AS n', null);
    assert.equal(deleted, true);
    assert.equal(`${state.deleted.namespace}|${state.deleted.key}`, stored, 'it targets the entry queryCached wrote');
  });
});

import {cms} from '#test/cms.js'
import {createTestConnection} from '#test/CreateConnection.js'
import type {LocalConnection} from '#/core/Connection.js'
import {LocalDB} from '#/database/LocalDB.js'
import {EntryConflictError} from '#/core/db/EntryConflictError.js'
import {IndexEvent} from '#/core/db/IndexEvent.js'
import type {Mutation} from '#/core/db/Mutation.js'
import {Entry} from '#/core/Entry.js'
import {createId} from '#/core/Id.js'
import {OutdatedDashboardError} from '#/core/OutdatedDashboardError.js'
import {FSSource} from '#/core/source/FSSource.js'
import {IndexedDBSource} from '#/core/source/IndexedDBSource.js'
import {MemorySource} from '#/core/source/MemorySource.js'
import {syncWith} from '#/core/source/Source.js'
import {expect, test} from 'bun:test'
import {indexedDB} from 'fake-indexeddb'
import {rebaseValue} from '../atoms/ReactiveNode.js'
import {ActivityEvent} from './ActivityEvent.js'
import {DashboardWorker} from './DashboardWorker.js'
import {SyncEvent} from './SyncEvent.js'
import {VersionEvent} from './VersionEvent.js'

test('loads local state without starting a remote sync', async () => {
  const fixture = new FSSource('test/fixtures/demo')
  const remoteDB = new LocalDB(cms.config, fixture)
  await remoteDB.sync()
  const baseClient = createTestConnection(remoteDB)
  let remoteSyncs = 0
  const client: LocalConnection = {
    ...baseClient,
    getTreeIfDifferent(sha) {
      remoteSyncs += 1
      return baseClient.getTreeIfDifferent(sha)
    }
  }
  const worker = new DashboardWorker(new MemorySource())

  await worker.load('deferred-remote', cms.config, client)

  expect(remoteSyncs).toBe(0)
  expect(worker.activities()).toEqual([])

  await worker.sync()

  expect(remoteSyncs).toBe(1)
  // Fetching remote updates is not recorded as activity
  expect(worker.activities()).toEqual([])
  expect(
    await (
      await worker.db
    ).get({
      type: cms.schema.DemoRecipe,
      path: 'chocolate-chip'
    })
  ).toMatchObject({title: 'Chocolate chip'})
})

test('reports the progress of a remote sync', async () => {
  const remoteDB = new LocalDB(cms.config, new FSSource('test/fixtures/demo'))
  await remoteDB.sync()
  const worker = new DashboardWorker(new MemorySource())
  await worker.load('sync-progress', cms.config, createTestConnection(remoteDB))
  const events = Array<SyncEvent['progress']>()
  worker.addEventListener(SyncEvent.type, event => {
    if (event instanceof SyncEvent) events.push(event.progress)
  })

  await worker.sync()

  const total = events[0]?.total ?? 0
  expect(total).toBeGreaterThan(0)
  expect(events[0]).toEqual({loaded: 0, total})
  expect(events.at(-2)).toEqual({loaded: total, total})
  expect(events.at(-1)).toBeUndefined()

  events.length = 0
  await worker.sync()

  // Nothing changed upstream, so there is nothing to report
  expect(events).toEqual([])
})

test('serializes concurrent sync requests and waits for each result', async () => {
  const fixture = new FSSource('test/fixtures/demo')
  const remoteDB = new LocalDB(cms.config, fixture)
  await remoteDB.sync()
  const baseClient = createTestConnection(remoteDB)
  let remoteSyncs = 0
  let releaseSync: (() => void) | undefined
  let markSyncStarted: (() => void) | undefined
  const syncStarted = new Promise<void>(resolve => {
    markSyncStarted = resolve
  })
  const holdSync = new Promise<void>(resolve => {
    releaseSync = resolve
  })
  const client: LocalConnection = {
    ...baseClient,
    async getTreeIfDifferent(sha) {
      remoteSyncs += 1
      markSyncStarted?.()
      await holdSync
      return baseClient.getTreeIfDifferent(sha)
    }
  }
  const worker = new DashboardWorker(new MemorySource())
  await worker.load('coalesced-sync', cms.config, client)

  const first = worker.sync()
  const second = worker.sync()

  await syncStarted
  expect(remoteSyncs).toBe(1)

  let settled = false
  void second.then(() => {
    settled = true
  })
  await Promise.resolve()
  expect(settled).toBe(false)

  releaseSync?.()
  await Promise.all([first, second])

  expect(settled).toBe(true)
  expect(remoteSyncs).toBe(2)
})

test('queues a separate sync when the revision changes', async () => {
  const fixture = new FSSource('test/fixtures/demo')
  const remoteDB = new LocalDB(cms.config, fixture)
  await remoteDB.sync()
  const baseClient = createTestConnection(remoteDB)
  let firstRemoteSyncs = 0
  let secondRemoteSyncs = 0
  let releaseFirstSync: (() => void) | undefined
  let markFirstSyncStarted: (() => void) | undefined
  const firstSyncStarted = new Promise<void>(resolve => {
    markFirstSyncStarted = resolve
  })
  const holdFirstSync = new Promise<void>(resolve => {
    releaseFirstSync = resolve
  })
  const firstClient: LocalConnection = {
    ...baseClient,
    async getTreeIfDifferent(sha) {
      firstRemoteSyncs += 1
      markFirstSyncStarted?.()
      await holdFirstSync
      return baseClient.getTreeIfDifferent(sha)
    }
  }
  const secondClient: LocalConnection = {
    ...baseClient,
    getTreeIfDifferent(sha) {
      secondRemoteSyncs += 1
      return baseClient.getTreeIfDifferent(sha)
    }
  }
  const worker = new DashboardWorker(new MemorySource())
  await worker.load('first-revision', cms.config, firstClient)
  const first = worker.sync()
  await firstSyncStarted

  await worker.load('second-revision', cms.config, secondClient)
  // The replacement had no cached content, so the load synced it before it
  // took over, outside the slot the held first sync still occupies.
  expect(secondRemoteSyncs).toBe(1)
  const second = worker.sync()

  expect(secondRemoteSyncs).toBe(1)

  releaseFirstSync?.()
  await Promise.all([first, second])

  expect(firstRemoteSyncs).toBe(1)
  // The first sync found its store superseded once released and synced the
  // replacement instead, on top of the load's sync and the queued one.
  expect(secondRemoteSyncs).toBe(3)
})

test('waits for a new revision to finish loading before syncing it', async () => {
  const source = new MemorySource()
  const getTree = source.getTree.bind(source)
  let holdNextTreeRead = false
  let releaseTreeRead: (() => void) | undefined
  let markTreeReadStarted: (() => void) | undefined
  const treeReadStarted = new Promise<void>(resolve => {
    markTreeReadStarted = resolve
  })
  const holdTreeRead = new Promise<void>(resolve => {
    releaseTreeRead = resolve
  })
  source.getTree = async () => {
    if (holdNextTreeRead) {
      markTreeReadStarted?.()
      await holdTreeRead
    }
    return getTree()
  }
  const fixture = new FSSource('test/fixtures/demo')
  const remoteDB = new LocalDB(cms.config, fixture)
  await remoteDB.sync()
  const baseClient = createTestConnection(remoteDB)
  let firstRemoteSyncs = 0
  let secondRemoteSyncs = 0
  const firstClient: LocalConnection = {
    ...baseClient,
    getTreeIfDifferent(sha) {
      firstRemoteSyncs += 1
      return baseClient.getTreeIfDifferent(sha)
    }
  }
  const secondClient: LocalConnection = {
    ...baseClient,
    getTreeIfDifferent(sha) {
      secondRemoteSyncs += 1
      return baseClient.getTreeIfDifferent(sha)
    }
  }
  const worker = new DashboardWorker(source)
  await worker.load('first-loaded-revision', cms.config, firstClient)

  holdNextTreeRead = true
  const load = worker.load('loading-revision', cms.config, secondClient)
  await treeReadStarted
  const sync = worker.sync()
  await Promise.resolve()

  expect(firstRemoteSyncs).toBe(0)
  expect(secondRemoteSyncs).toBe(0)

  holdNextTreeRead = false
  releaseTreeRead?.()
  await load
  await sync

  expect(firstRemoteSyncs).toBe(0)
  // One sync prepared the empty replacement during the load, one answered
  // the request queued behind it.
  expect(secondRemoteSyncs).toBe(2)
})

test('keeps syncs bound to their load across a failed revision', async () => {
  const source = new MemorySource()
  const getTree = source.getTree.bind(source)
  let failNextTreeRead = false
  source.getTree = async () => {
    if (failNextTreeRead) {
      failNextTreeRead = false
      throw new Error('Invalid local cache')
    }
    return getTree()
  }
  const fixture = new FSSource('test/fixtures/demo')
  const remoteDB = new LocalDB(cms.config, fixture)
  await remoteDB.sync()
  const baseClient = createTestConnection(remoteDB)
  let releaseFirstSync: (() => void) | undefined
  let markFirstSyncStarted: (() => void) | undefined
  const firstSyncStarted = new Promise<void>(resolve => {
    markFirstSyncStarted = resolve
  })
  const holdFirstSync = new Promise<void>(resolve => {
    releaseFirstSync = resolve
  })
  const firstClient: LocalConnection = {
    ...baseClient,
    async getTreeIfDifferent(sha) {
      markFirstSyncStarted?.()
      await holdFirstSync
      return baseClient.getTreeIfDifferent(sha)
    }
  }
  let recoveredRemoteSyncs = 0
  const recoveredClient: LocalConnection = {
    ...baseClient,
    getTreeIfDifferent(sha) {
      recoveredRemoteSyncs += 1
      return baseClient.getTreeIfDifferent(sha)
    }
  }
  const worker = new DashboardWorker(source)
  await worker.load('loaded-before-failure', cms.config, firstClient)
  const firstSync = worker.sync()
  await firstSyncStarted

  failNextTreeRead = true
  const failedLoad = worker.load(
    'failed-loading-revision',
    cms.config,
    baseClient
  )
  const queuedSync = worker.sync()
  const queuedSyncError = queuedSync.catch(error => error)

  await expect(failedLoad).rejects.toThrow('Invalid local cache')
  expect(await queuedSyncError).toEqual(
    expect.objectContaining({message: 'Failed to load database'})
  )

  await worker.load('loaded-before-failure', cms.config, recoveredClient)
  const recoveredSync = worker.sync()

  releaseFirstSync?.()
  await Promise.all([firstSync, recoveredSync])

  expect(recoveredRemoteSyncs).toBe(1)
})

test('keeps successful content actions in activity history', async () => {
  const fixture = new FSSource('test/fixtures/demo')
  const remoteSource = new MemorySource()
  await syncWith(remoteSource, fixture)
  const remoteDB = new LocalDB(cms.config, remoteSource)
  await remoteDB.sync()

  const worker = new DashboardWorker(new MemorySource())
  await worker.load(
    'content-activity-history',
    cms.config,
    createTestConnection(remoteDB)
  )
  await worker.sync()
  const db = await worker.db
  const original = await db.get({
    type: cms.schema.DemoRecipe,
    path: 'chocolate-chip'
  })
  const completed = new Promise<void>(resolve => {
    worker.addEventListener(ActivityEvent.type, event => {
      if (
        event instanceof ActivityEvent &&
        event.activities.some(
          activity =>
            activity.id === 'successful-mutation' &&
            activity.status === 'succeeded'
        )
      )
        resolve()
    })
  })

  await worker.queue('successful-mutation', [
    {
      op: 'create',
      id: original._id,
      type: original._type,
      locale: null,
      status: 'draft',
      overwrite: true,
      data: {title: 'Updated title'}
    }
  ])
  await completed

  expect(worker.activities()).toContainEqual(
    expect.objectContaining({
      id: 'successful-mutation',
      type: 'mutation',
      status: 'succeeded',
      target: {
        workspace: original._workspace,
        root: original._root,
        entry: original._id,
        locale: null
      },
      finishedAt: expect.any(Number)
    })
  )
})

test('recovers from an incompatible IndexedDB cache using the remote source', async () => {
  const staleSource = new MemorySource()
  const contents = new TextEncoder().encode(
    JSON.stringify({
      _id: 'stale-entry',
      _type: 'DemoHome',
      _index: 'a0',
      _root: 'removed-root',
      title: 'Stale entry'
    })
  )
  const sha = await staleSource.addBlob(contents)
  await staleSource.applyChanges({
    fromSha: (await staleSource.getTree()).sha,
    changes: [
      {
        op: 'add',
        path: 'removed-root/index.json',
        sha,
        contents
      }
    ]
  })
  const localSource = new IndexedDBSource(
    indexedDB,
    'dashboard-worker-incompatible-cache'
  )
  await syncWith(localSource, staleSource)
  await expect(new LocalDB(cms.config, localSource).sync()).rejects.toThrow(
    'Invalid root: removed-root'
  )

  const fixture = new FSSource('test/fixtures/demo')
  const remoteDB = new LocalDB(cms.config, fixture)
  await remoteDB.sync()
  const baseClient = createTestConnection(remoteDB)
  let remoteSyncs = 0
  let remoteUnavailable = true
  const client: LocalConnection = {
    ...baseClient,
    getTreeIfDifferent(sha) {
      remoteSyncs++
      if (remoteUnavailable) throw new Error('Remote unavailable')
      return baseClient.getTreeIfDifferent(sha)
    }
  }
  const worker = new DashboardWorker(localSource)
  worker.dispatchEvent = () => true

  await worker.load('incompatible-cache', cms.config, client)
  await expect(worker.sync()).rejects.toThrow(
    'Failed to load cached content and fetch remote updates\n' +
      'Cached content: Invalid root: removed-root for workspace demo\n' +
      'Remote updates: Remote unavailable'
  )

  remoteUnavailable = false
  await worker.sync()

  expect(remoteSyncs).toBe(2)
  expect(
    await (
      await worker.db
    ).get({
      type: cms.schema.DemoRecipe,
      path: 'chocolate-chip'
    })
  ).toMatchObject({title: 'Chocolate chip'})

  remoteUnavailable = true
  await expect(worker.sync()).rejects.toThrow('Remote unavailable')
  expect(remoteSyncs).toBe(3)
})

test('retries a failed initial sync', async () => {
  const fixture = new FSSource('test/fixtures/demo')
  const remoteDB = new LocalDB(cms.config, fixture)
  await remoteDB.sync()
  const baseClient = createTestConnection(remoteDB)
  let unavailable = true
  const client: LocalConnection = {
    ...baseClient,
    getTreeIfDifferent(sha) {
      if (unavailable) throw new Error('Remote unavailable')
      return baseClient.getTreeIfDifferent(sha)
    }
  }
  const worker = new DashboardWorker(new MemorySource())
  await worker.load('retry-initial-sync', cms.config, client)

  await expect(worker.sync()).rejects.toThrow('Remote unavailable')

  unavailable = false
  await worker.sync()

  expect(
    await (
      await worker.db
    ).get({
      type: cms.schema.DemoRecipe,
      path: 'chocolate-chip'
    })
  ).toMatchObject({title: 'Chocolate chip'})
})

test('retrying failed mutations succeeds', async () => {
  const {db, original, setUnavailable, worker} =
    await createFailedMutationFixture()

  setUnavailable(false)
  await worker.retryActivity()

  expect(
    await db.get({type: cms.schema.DemoRecipe, id: original._id})
  ).toMatchObject({title: 'Optimistic title'})
  expect(
    worker.activities().find(activity => activity.id === 'test-mutation')
  ).toMatchObject({status: 'succeeded'})
})

test('performing another mutation discards a previous failure', async () => {
  const {db, original, setUnavailable, worker} =
    await createFailedMutationFixture()

  setUnavailable(false)
  await worker.queue('next-mutation', [
    {
      op: 'update',
      id: original._id,
      locale: null,
      status: 'published',
      set: {title: 'Next title'}
    }
  ])

  expect(
    await db.get({type: cms.schema.DemoRecipe, id: original._id})
  ).toMatchObject({title: 'Next title'})
  expect(
    worker.activities().find(activity => activity.id === 'test-mutation')
  ).toMatchObject({status: 'discarded', error: undefined})
})

test('discarding failed mutations restores the remote state', async () => {
  const {db, original, setUnavailable, worker} =
    await createFailedMutationFixture()

  setUnavailable(false)
  await worker.discardActivity()

  expect(
    await db.get({type: cms.schema.DemoRecipe, id: original._id})
  ).toMatchObject({title: original.title})
  expect(worker.activities()).toContainEqual(
    expect.objectContaining({
      id: 'test-mutation',
      type: 'mutation',
      status: 'discarded'
    })
  )
})

async function createFailedMutationFixture() {
  const fixture = new FSSource('test/fixtures/demo')
  const remoteSource = new MemorySource()
  await syncWith(remoteSource, fixture)
  const remoteDB = new LocalDB(cms.config, remoteSource)
  await remoteDB.sync()

  const localSource = new MemorySource()
  await syncWith(localSource, fixture)

  const baseClient = createTestConnection(remoteDB)
  let unavailable = false
  let initialSync: (() => void) | undefined
  let failedRecovery: (() => void) | undefined
  const initialSyncStarted = new Promise<void>(resolve => {
    initialSync = resolve
  })
  const recoveryFailed = new Promise<void>(resolve => {
    failedRecovery = resolve
  })
  const client: LocalConnection = {
    ...baseClient,
    mutate(mutations) {
      if (unavailable) return Promise.reject(new Error('Remote unavailable'))
      return baseClient.mutate(mutations)
    },
    async getTreeIfDifferent(sha) {
      if (unavailable) {
        failedRecovery?.()
        throw new Error('Remote unavailable')
      }
      initialSync?.()
      return baseClient.getTreeIfDifferent(sha)
    },
    async *getBlobs(shas) {
      if (unavailable) throw new Error('Remote unavailable')
      yield* baseClient.getBlobs(shas)
    }
  }

  const worker = new DashboardWorker(localSource)
  await worker.load('test', cms.config, client)
  const sync = worker.sync()
  await initialSyncStarted
  await sync
  const db = await worker.db
  const original = await db.get({
    type: cms.schema.DemoRecipe,
    path: 'chocolate-chip'
  })
  const mutation: Mutation = {
    op: 'update',
    id: original._id,
    locale: null,
    status: 'published',
    set: {title: 'Optimistic title'}
  }
  unavailable = true
  const mutationFailed = new Promise<void>(resolve => {
    worker.addEventListener(ActivityEvent.type, event => {
      if (
        event instanceof ActivityEvent &&
        event.activities.some(
          activity =>
            activity.id === 'test-mutation' && activity.status === 'failed'
        )
      )
        resolve()
    })
  })
  await worker.queue('test-mutation', [mutation])
  await recoveryFailed
  await mutationFailed
  expect(
    await db.get({type: cms.schema.DemoRecipe, id: original._id})
  ).toMatchObject({title: 'Optimistic title'})
  expect(worker.activities()).toContainEqual(
    expect.objectContaining({
      id: 'test-mutation',
      type: 'mutation',
      status: 'failed',
      error: 'Remote unavailable'
    })
  )
  return {
    db,
    original,
    setUnavailable(value: boolean) {
      unavailable = value
    },
    worker
  }
}

test('settles a commit that landed when its response was lost', async () => {
  const fixture = new FSSource('test/fixtures/demo')
  const remoteSource = new MemorySource()
  await syncWith(remoteSource, fixture)
  const remoteDB = new LocalDB(cms.config, remoteSource)
  await remoteDB.sync()
  const baseClient = createTestConnection(remoteDB)
  let commits = 0
  const client: LocalConnection = {
    ...baseClient,
    async mutate(mutations) {
      commits += 1
      await baseClient.mutate(mutations)
      throw new Error('Connection lost')
    }
  }
  const worker = new DashboardWorker(new MemorySource())
  await worker.load('landed-commit', cms.config, client)
  await worker.sync()
  const settled = new Promise<void>(resolve => {
    worker.addEventListener(ActivityEvent.type, event => {
      if (
        event instanceof ActivityEvent &&
        event.activities.some(
          activity =>
            activity.id === 'landed' &&
            (activity.status === 'succeeded' || activity.status === 'failed')
        )
      )
        resolve()
    })
  })

  await worker.queue('landed', [
    {
      op: 'create',
      id: 'landed-recipe',
      type: 'DemoRecipe',
      parentId: '2cGLQZvsCCxnguLrwCfPDL8uFkm',
      locale: null,
      status: 'published',
      data: {title: 'Landed recipe', path: 'landed-recipe'}
    }
  ])
  await settled
  await worker.retryActivity()

  expect(commits).toBe(1)
  expect(
    worker.activities().find(activity => activity.id === 'landed')
  ).toMatchObject({status: 'succeeded'})
  expect(await worker.sha()).toBe(await remoteDB.sha)
})

test('a sync queued on a superseded browser store syncs the replacement', async () => {
  const fixture = new FSSource('test/fixtures/demo')
  const remoteDB = new LocalDB(cms.config, fixture)
  await remoteDB.sync()
  const baseClient = createTestConnection(remoteDB)
  let releaseFirstSync: (() => void) | undefined
  let markFirstSyncStarted: (() => void) | undefined
  const firstSyncStarted = new Promise<void>(resolve => {
    markFirstSyncStarted = resolve
  })
  const holdFirstSync = new Promise<void>(resolve => {
    releaseFirstSync = resolve
  })
  let secondRemoteSyncs = 0
  const firstClient: LocalConnection = {
    ...baseClient,
    async getTreeIfDifferent(sha) {
      markFirstSyncStarted?.()
      await holdFirstSync
      return baseClient.getTreeIfDifferent(sha)
    }
  }
  const secondClient: LocalConnection = {
    ...baseClient,
    getTreeIfDifferent(sha) {
      secondRemoteSyncs += 1
      return baseClient.getTreeIfDifferent(sha)
    }
  }
  const worker = new DashboardWorker()
  await worker.load('superseded-first', cms.config, firstClient)
  const first = worker.sync()
  await firstSyncStarted
  // Queued behind the held sync, this reaches the first store only after
  // the replacement below has abandoned it.
  const queued = worker.sync()
  await worker.load('superseded-second', cms.config, secondClient)

  releaseFirstSync?.()
  await first
  const sha = await queued
  expect(sha).toBe(await worker.sha())
  expect(secondRemoteSyncs).toBeGreaterThanOrEqual(1)
})

test('a new dashboard build syncs before replacing a store without content', async () => {
  const fixture = new FSSource('test/fixtures/demo')
  const remoteDB = new LocalDB(cms.config, fixture)
  await remoteDB.sync()
  const baseClient = createTestConnection(remoteDB)
  let remoteSyncs = 0
  const client: LocalConnection = {
    ...baseClient,
    getTreeIfDifferent(sha) {
      remoteSyncs += 1
      return baseClient.getTreeIfDifferent(sha)
    }
  }
  const worker = new DashboardWorker()
  // Replaced before it ever synced, the store hands over no content.
  await worker.load('build-1', cms.config, client)
  expect(remoteSyncs).toBe(0)
  await worker.load('build-2', cms.config, client)
  expect(remoteSyncs).toBe(1)
  expect(
    await (
      await worker.db
    ).get({
      type: cms.schema.DemoRecipe,
      path: 'chocolate-chip'
    })
  ).toMatchObject({title: 'Chocolate chip'})
})

test('shows stored content before catching up with the remote', async () => {
  const {release, syncs, worker} = await createStoredFixture()

  await worker.ready()

  expect(worker.activities()).toMatchObject([
    {type: 'sync', status: 'running', operations: [{op: 'sync'}]}
  ])
  const succeeded = syncActivity(worker, 'succeeded')
  release()
  await succeeded
  expect(syncs()).toBe(1)
})

test('retries a failed catch-up', async () => {
  const {release, setUnavailable, worker} = await createStoredFixture()
  setUnavailable(true)
  release()
  const failed = syncActivity(worker, 'failed')

  await worker.ready()
  await failed

  expect(worker.activities()).toMatchObject([
    {type: 'sync', status: 'failed', error: 'Remote unavailable'}
  ])
  setUnavailable(false)
  await worker.retryActivity()
  expect(worker.activities()).toMatchObject([
    {type: 'sync', status: 'succeeded', error: undefined}
  ])
})

test('a later sync settles a failed catch-up', async () => {
  const {release, setUnavailable, worker} = await createStoredFixture()
  setUnavailable(true)
  release()
  const failed = syncActivity(worker, 'failed')
  await worker.ready()
  await failed

  setUnavailable(false)
  await worker.sync()
  expect(worker.activities()).toMatchObject([
    {type: 'sync', status: 'succeeded', error: undefined}
  ])
})

test('waits for the first sync of an empty store', async () => {
  const {release, worker} = await createStoredFixture(new MemorySource())
  let settled = false

  const ready = worker.ready().then(() => {
    settled = true
  })
  await new Promise(resolve => setTimeout(resolve, 10))
  expect(settled).toBe(false)

  release()
  await ready
  expect(worker.activities()).toEqual([])
})

test('catches up once per loaded store', async () => {
  const {release, worker} = await createStoredFixture()

  await Promise.all([worker.ready(), worker.ready()])
  await worker.ready()

  expect(worker.activities()).toHaveLength(1)
  const succeeded = syncActivity(worker, 'succeeded')
  release()
  await succeeded
})

test('syncs a replaced graph of a caught up store', async () => {
  const fixture = new FSSource('test/fixtures/demo')
  const stored = new MemorySource()
  await syncWith(stored, fixture)
  const remoteSource = new MemorySource()
  await syncWith(remoteSource, fixture)
  const remoteDB = new LocalDB(cms.config, remoteSource)
  await remoteDB.sync()
  const worker = new DashboardWorker(stored)
  await worker.load('replaced', cms.config, createTestConnection(remoteDB))
  const caughtUp = syncActivity(worker, 'succeeded')
  await worker.ready()
  await caughtUp
  const recipe = await remoteDB.get({
    type: cms.schema.DemoRecipe,
    path: 'chocolate-chip'
  })
  await remoteDB.update({
    type: cms.schema.DemoRecipe,
    id: recipe._id,
    set: {title: 'Remote title'}
  })
  const indexed = new Promise(resolve =>
    worker.addEventListener(IndexEvent.type, resolve, {once: true})
  )

  // The dev server's refetch renders the dashboard with a new graph
  await worker.ready()
  await indexed

  const db = await worker.db
  const title = await db.get({
    type: cms.schema.DemoRecipe,
    id: recipe._id,
    select: Entry.title
  })
  expect(title).toBe('Remote title')
})

// Stored content shows before it caught up with the remote, so a form can be
// built from an entry the remote changed meanwhile. The save waits for the
// catch-up and fails on its base, the editor merges and saves again.
test('keeps remote edits to an entry saved from stored content', async () => {
  const fixture = new FSSource('test/fixtures/demo')
  const stored = new MemorySource()
  await syncWith(stored, fixture)
  const remoteSource = new MemorySource()
  await syncWith(remoteSource, fixture)
  const remoteDB = new LocalDB(cms.config, remoteSource)
  await remoteDB.sync()
  const recipe = await remoteDB.get({
    type: cms.schema.DemoRecipe,
    path: 'chocolate-chip'
  })
  await remoteDB.update({
    type: cms.schema.DemoRecipe,
    id: recipe._id,
    set: {title: 'Remote title'}
  })
  const baseClient = createTestConnection(remoteDB)
  let release = () => {}
  const hold = new Promise<void>(resolve => {
    release = resolve
  })
  const client: LocalConnection = {
    ...baseClient,
    async getTreeIfDifferent(sha) {
      await hold
      return baseClient.getTreeIfDifferent(sha)
    }
  }
  const worker = new DashboardWorker(stored)
  await worker.load('stale-edit', cms.config, client)
  await worker.ready()
  const db = await worker.db
  const select = {data: Entry.data, fileHash: Entry.fileHash}
  const loaded = await db.get({id: recipe._id, select})
  expect(loaded.data.title).toBe('Chocolate chip')
  const save = (data: Record<string, unknown>, base: string) =>
    worker.queue(createId(), [
      {
        op: 'create',
        id: recipe._id,
        type: 'DemoRecipe',
        locale: null,
        status: 'published',
        overwrite: true,
        base,
        data
      }
    ])

  // The form saves the stored entry with another field edited
  const mine = {...loaded.data, intro: []}
  const queued = save(mine, loaded.fileHash)
  release()
  await expect(queued).rejects.toBeInstanceOf(EntryConflictError)
  const current = await db.get({id: recipe._id, select})
  const conflicts = Array<Array<string>>()
  const merged = rebaseValue(loaded.data, mine, current.data, conflicts)
  expect(conflicts).toEqual([])
  await save(merged as Record<string, unknown>, current.fileHash)

  const result = await remoteDB.get({
    type: cms.schema.DemoRecipe,
    id: recipe._id
  })
  expect(result.intro).toEqual([])
  expect(result.title).toBe('Remote title')
})

test('cancels a save the remote rejects for its base', async () => {
  const {db: remoteDB, worker, recipe} = await createSyncedFixture()
  const db = await worker.db
  const base = await db.get({id: recipe._id, select: Entry.fileHash})
  // Another editor saves before this store syncs it
  await remoteDB.update({
    type: cms.schema.DemoRecipe,
    id: recipe._id,
    set: {title: 'Remote title'}
  })

  const saved = worker.queue('remote-conflict', [
    {
      op: 'update',
      id: recipe._id,
      locale: null,
      status: 'published',
      base,
      set: {title: 'Local title'}
    }
  ])

  await expect(saved).rejects.toBeInstanceOf(EntryConflictError)
  expect(
    worker.activities().find(activity => activity.id === 'remote-conflict')
  ).toMatchObject({status: 'cancelled'})
  const title = await db.get({id: recipe._id, select: Entry.title})
  expect(title).toBe('Remote title')
})

test('keeps a save the remote did not take to retry', async () => {
  const {
    db: remoteDB,
    worker,
    recipe
  } = await createSyncedFixture({
    mutate: () => Promise.reject(new Error('Remote unavailable'))
  })
  const db = await worker.db
  const base = await db.get({id: recipe._id, select: Entry.fileHash})

  const saved = worker.queue('unsaved', [
    {
      op: 'update',
      id: recipe._id,
      locale: null,
      status: 'published',
      base,
      set: {title: 'Local title'}
    }
  ])

  await expect(saved).rejects.toMatchObject({name: 'PendingMutationError'})
  expect(
    worker.activities().find(activity => activity.id === 'unsaved')
  ).toMatchObject({status: 'failed', error: 'Remote unavailable'})
  const title = await remoteDB.get({id: recipe._id, select: Entry.title})
  expect(title).toBe(recipe.title)
})

test('an edit saved again while offline stays with the editor', async () => {
  let offline = false
  const fail = () => Promise.reject(new Error('Offline'))
  const {db: remoteDB, worker, recipe} = await createSyncedFixture()
  const online = createTestConnection(remoteDB)
  await worker.load('offline', cms.config, {
    ...online,
    mutate: mutations => (offline ? fail() : online.mutate(mutations)),
    getTreeIfDifferent: sha =>
      offline ? fail() : online.getTreeIfDifferent(sha)
  })
  await worker.sync()
  const db = await worker.db
  const base = await db.get({id: recipe._id, select: Entry.fileHash})
  const save = () =>
    worker.queue(createId(), [
      {
        op: 'update',
        id: recipe._id,
        locale: null,
        status: 'published',
        base,
        set: {title: 'Local title'}
      }
    ])
  offline = true
  await expect(save()).rejects.toMatchObject({name: 'PendingMutationError'})
  await expect(save()).rejects.toMatchObject({name: 'PendingMutationError'})
  offline = false
  await save()
  const title = await remoteDB.get({id: recipe._id, select: Entry.title})
  expect(title).toBe('Local title')
})

async function createSyncedFixture(client?: Partial<LocalConnection>) {
  const fixture = new FSSource('test/fixtures/demo')
  const remoteSource = new MemorySource()
  await syncWith(remoteSource, fixture)
  const db = new LocalDB(cms.config, remoteSource)
  await db.sync()
  const worker = new DashboardWorker(new MemorySource())
  await worker.load('synced', cms.config, {
    ...createTestConnection(db),
    ...client
  })
  await worker.sync()
  const recipe = await db.get({
    type: cms.schema.DemoRecipe,
    path: 'chocolate-chip'
  })
  return {db, worker, recipe}
}

async function createStoredFixture(local?: MemorySource) {
  const fixture = new FSSource('test/fixtures/demo')
  const remoteDB = new LocalDB(cms.config, fixture)
  await remoteDB.sync()
  const stored = local ?? new MemorySource()
  if (!local) await syncWith(stored, fixture)
  const baseClient = createTestConnection(remoteDB)
  let unavailable = false
  let syncs = 0
  let release = () => {}
  const hold = new Promise<void>(resolve => {
    release = resolve
  })
  const client: LocalConnection = {
    ...baseClient,
    async getTreeIfDifferent(sha) {
      syncs += 1
      await hold
      if (unavailable) throw new Error('Remote unavailable')
      return baseClient.getTreeIfDifferent(sha)
    }
  }
  const worker = new DashboardWorker(stored)
  await worker.load('stored', cms.config, client)
  return {
    release,
    setUnavailable(value: boolean) {
      unavailable = value
    },
    syncs: () => syncs,
    worker
  }
}

function syncActivity(worker: DashboardWorker, status: string) {
  return new Promise<void>(resolve => {
    worker.addEventListener(ActivityEvent.type, event => {
      if (
        event instanceof ActivityEvent &&
        event.activities.some(
          activity => activity.type === 'sync' && activity.status === status
        )
      )
        resolve()
    })
  })
}

function mutationActivity(worker: DashboardWorker, id: string, status: string) {
  return new Promise<void>(resolve => {
    const settled = () =>
      worker
        .activities()
        .some(activity => activity.id === id && activity.status === status)
    if (settled()) return resolve()
    worker.addEventListener(ActivityEvent.type, () => {
      if (settled()) resolve()
    })
  })
}

test('an outdated dashboard stops sending changes and tells its tabs', async () => {
  const fixture = new FSSource('test/fixtures/demo')
  const remoteDB = new LocalDB(cms.config, fixture)
  await remoteDB.sync()
  const local = new MemorySource()
  await syncWith(local, fixture)
  const baseClient = createTestConnection(remoteDB)
  const listeners = new Set<() => void>()
  let commits = 0
  const client: LocalConnection = {
    ...baseClient,
    onOutdated(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async mutate() {
      // The handler of a newer deploy answers
      commits += 1
      for (const listener of listeners) listener()
      throw new OutdatedDashboardError()
    }
  }
  const worker = new DashboardWorker(local)
  await worker.load('test', cms.config, client)
  await worker.sync()
  const versions = Array<boolean>()
  worker.addEventListener(VersionEvent.type, event => {
    if (event instanceof VersionEvent) versions.push(event.outdated)
  })
  const db = await worker.db
  const recipe = await db.get({
    type: cms.schema.DemoRecipe,
    path: 'chocolate-chip'
  })
  const update = (title: string): Mutation => ({
    op: 'update',
    id: recipe._id,
    locale: null,
    status: 'published',
    set: {title}
  })

  const failed = mutationActivity(worker, 'refused', 'failed')
  await worker.queue('refused', [update('Refused title')])
  await failed
  expect(worker.outdated()).toBe(true)
  expect(versions).toEqual([true])
  expect(worker.activities()).toContainEqual(
    expect.objectContaining({
      id: 'refused',
      error: new OutdatedDashboardError().message
    })
  )
  // Trying again would be refused the same way, also on request
  await new Promise(resolve => setTimeout(resolve, 10))
  await worker.retryActivity()
  await new Promise(resolve => setTimeout(resolve, 10))
  expect(commits).toBe(1)

  // Later changes are refused before they change anything here
  let error: unknown
  try {
    await worker.queue('later', [update('Later title')])
  } catch (caught) {
    error = caught
  }
  expect(error).toBeInstanceOf(OutdatedDashboardError)
  expect(
    await db.get({type: cms.schema.DemoRecipe, id: recipe._id})
  ).toMatchObject({title: 'Refused title'})
  expect(commits).toBe(1)
})

test('shows background syncs that keep failing until one succeeds', async () => {
  const {release, setUnavailable, worker} = await createStoredFixture()
  release()
  await worker.ready()
  await syncActivity(worker, 'succeeded')

  setUnavailable(true)
  // A graph replaced on a caught up store syncs in the background
  await worker.ready()
  await new Promise(resolve => setTimeout(resolve, 10))
  // Once can be a blip of the network
  expect(
    worker.activities().filter(activity => activity.status === 'failed')
  ).toEqual([])

  const failed = syncActivity(worker, 'failed')
  await worker.ready()
  await failed
  await worker.ready()
  await new Promise(resolve => setTimeout(resolve, 10))
  expect(
    worker.activities().filter(activity => activity.status === 'failed')
  ).toMatchObject([{type: 'sync', error: 'Remote unavailable'}])

  setUnavailable(false)
  await worker.sync()
  expect(
    worker.activities().filter(activity => activity.status === 'failed')
  ).toEqual([])
})

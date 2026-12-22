import {dueSchedules} from '#/backend/Schedule.js'
import {createCMS, Entry} from '#/core.js'
import {MemorySource} from '#/core/source/MemorySource.js'
import {Config, Field} from '#/index.js'
import {suite} from '@alinea/suite'
import {setSystemTime} from 'bun:test'
import {EntryStore} from './EntryStore.js'

const test = suite(import.meta)

const Page = Config.type('Page', {
  fields: {
    title: Field.text('Title'),
    path: Field.path('Path')
  }
})

const cms = createCMS({
  schema: {Page},
  enableDrafts: true,
  enableScheduling: true,
  workspaces: {
    main: Config.workspace('Main', {
      source: 'content',
      roots: {
        pages: Config.root('Pages', {contains: ['Page']})
      }
    })
  }
})

const hour = 60 * 60 * 1000
const ann = {sub: 'ann', name: 'Ann', email: 'ann@example.com'}

async function createDb(source = new MemorySource()) {
  const db = await EntryStore.memory(cms.config, source)
  await db.sync()
  const {_id: id} = await db.create({type: Page, set: {title: 'Page'}})
  await db.create({
    type: Page,
    id,
    status: 'draft',
    overwrite: true,
    set: {title: 'Page edited'}
  })
  return {db, id}
}

function schedules(db: EntryStore, id: string) {
  return db.find({
    id,
    status: 'all',
    select: {
      versionStatus: Entry.versionStatus,
      title: Entry.title,
      publishAt: Entry.publishAt,
      unpublishAt: Entry.unpublishAt
    }
  })
}

test('a schedule is kept when the version is saved again', async () => {
  const {db, id} = await createDb()
  const at = new Date(Date.now() + hour)
  await db.schedule({id, action: 'publish', at, user: ann})
  await db.create({
    type: Page,
    id,
    status: 'draft',
    overwrite: true,
    set: {title: 'Page edited again', _publishAt: null} as {title: string}
  })
  const draft = (await schedules(db, id)).find(
    row => row.versionStatus === 'draft'
  )
  test.equal(draft?.title, 'Page edited again')
  test.equal(draft?.publishAt, {
    at: at.toISOString(),
    by: {name: 'Ann', email: 'ann@example.com'}
  })
})

test('a schedule must be in the future and in order', async () => {
  const {db, id} = await createDb()
  await test.throws(
    () => db.schedule({id, action: 'publish', at: new Date(Date.now() - hour)}),
    'in the future'
  )
  await db.schedule({
    id,
    action: 'unpublish',
    at: new Date(Date.now() + hour)
  })
  await test.throws(
    () =>
      db.schedule({id, action: 'publish', at: new Date(Date.now() + 2 * hour)}),
    'before unpublishing'
  )
  await db.schedule({id, action: 'publish', at: new Date(Date.now() + 1000)})
})

test('due schedules publish and unpublish', async () => {
  const {db, id} = await createDb()
  const publishAt = new Date(Date.now() + hour)
  const unpublishAt = new Date(Date.now() + 2 * hour)
  await db.schedule({id, action: 'publish', at: publishAt, user: ann})
  await db.schedule({id, action: 'unpublish', at: unpublishAt})
  await db.schedule({id, action: 'unpublish', at: null})
  await db.schedule({id, action: 'unpublish', at: unpublishAt})
  test.equal(await dueSchedules(db), [])

  setSystemTime(publishAt)
  const [publish] = await dueSchedules(db)
  test.equal(publish.user.email, 'ann@example.com')
  test.equal(publish.change.action, 'publish')
  const request = await db.request([publish.mutation])
  test.equal(request.description, '(scheduled publish) Page edited')
  await db.mutate([publish.mutation])
  const published = await schedules(db, id)
  test.equal(published.length, 1)
  test.equal(published[0].title, 'Page edited')
  test.equal(published[0].publishAt, undefined)
  test.equal(published[0].unpublishAt, {at: unpublishAt.toISOString()})

  setSystemTime(unpublishAt)
  const [unpublish] = await dueSchedules(db)
  test.equal(unpublish.user.name, 'Scheduled publishing')
  await db.mutate([unpublish.mutation])
  const [draft] = await schedules(db, id)
  test.equal(draft.versionStatus, 'draft')
  test.equal(draft.unpublishAt, undefined)
  test.equal(await dueSchedules(db), [])

  // Running it again, as an overlapping run would, changes nothing
  const again = await db.request([unpublish.mutation])
  test.equal(again.changes, [])
  setSystemTime()
})

test('a schedule cancelled or moved after it was found due is left alone', async () => {
  const {db, id} = await createDb()
  const at = new Date(Date.now() + hour)
  await db.schedule({id, action: 'publish', at})
  setSystemTime(at)
  const [due] = await dueSchedules(db)
  setSystemTime()
  // Moved to later before the scheduled run commits
  await db.schedule({
    id,
    action: 'publish',
    at: new Date(Date.now() + 3 * hour)
  })
  setSystemTime(at)
  test.equal((await db.request([due.mutation])).changes, [])
  setSystemTime()
  // And cancelled
  await db.schedule({id, action: 'publish', at: null})
  setSystemTime(at)
  test.equal((await db.request([due.mutation])).changes, [])
  setSystemTime()
})

test('publishing by hand drops the publish schedule', async () => {
  const {db, id} = await createDb()
  await db.schedule({id, action: 'publish', at: new Date(Date.now() + hour)})
  await db.publish({id, status: 'draft'})
  const [published] = await schedules(db, id)
  test.equal(published.publishAt, undefined)
  test.equal(await dueSchedules(db, Date.now() + 2 * hour), [])
})

test('a schedule can be cleared with scheduling turned off', async () => {
  const source = new MemorySource()
  const {db, id} = await createDb(source)
  await db.schedule({id, action: 'publish', at: new Date(Date.now() + hour)})
  const off = await EntryStore.memory(
    {...cms.config, enableScheduling: false},
    source
  )
  await off.sync()
  const draft = async () =>
    (await schedules(off, id)).find(row => row.versionStatus === 'draft')
  test.ok((await draft())?.publishAt)
  await test.throws(
    () =>
      off.schedule({id, action: 'publish', at: new Date(Date.now() + hour)}),
    'not enabled'
  )
  await off.schedule({id, action: 'publish', at: null})
  const cleared = await draft()
  test.ok(cleared)
  test.equal(cleared?.publishAt, undefined)
})

test('a scheduled unpublish keeps a draft, without its publish', async () => {
  const {db, id} = await createDb()
  const unpublishAt = new Date(Date.now() + hour)
  await db.schedule({id, action: 'unpublish', at: unpublishAt})
  setSystemTime(unpublishAt)
  const [unpublish] = await dueSchedules(db)
  await db.mutate([unpublish.mutation])
  const versions = await schedules(db, id)
  test.equal(versions.length, 1)
  test.equal(versions[0].versionStatus, 'draft')
  test.equal(versions[0].title, 'Page edited')
  test.equal(versions[0].unpublishAt, undefined)
  setSystemTime()
})

test('why a schedule failed is recorded once, on the schedule', async () => {
  const {db, id} = await createDb()
  const at = new Date(Date.now() + hour).toISOString()
  await db.schedule({id, action: 'publish', at})
  const failed = {
    op: 'schedule',
    id,
    locale: null,
    action: 'publish',
    at,
    error: 'Parent is not published'
  } as const
  const request = await db.request([failed])
  test.equal(request.description, '(scheduled publish failed) Page edited')
  await db.mutate([failed])
  const draft = async () =>
    (await schedules(db, id)).find(row => row.versionStatus === 'draft')
  test.equal((await draft())?.publishAt, {at, error: 'Parent is not published'})
  // The same error again, or one for another time, changes nothing
  test.equal((await db.request([failed])).changes, [])
  test.equal(
    (await db.request([{...failed, at: new Date(0).toISOString()}])).changes,
    []
  )
  // Setting a new time clears it
  const later = new Date(Date.now() + 2 * hour).toISOString()
  await db.schedule({id, action: 'publish', at: later})
  test.equal((await draft())?.publishAt, {at: later})
})

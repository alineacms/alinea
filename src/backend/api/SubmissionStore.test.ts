import type {StoredSubmission} from '#/core/Connection.js'
import type {FormDefinition} from '#/field/form/FormDefinition.js'
import {Database as BunSqlite} from 'bun:sqlite'
import {expect, test} from 'bun:test'
import * as driver from 'rado/driver'
import {SubmissionStore} from './SubmissionStore.js'

function createStore() {
  return new SubmissionStore({
    db: driver['bun:sqlite'](new BunSqlite(':memory:'))
  })
}

// Only what the store keeps of a form, not a full definition
const definition = [{id: 'name', label: 'Name'}] as unknown as FormDefinition

function submission(
  id: string,
  createdAt: number,
  extra: Partial<StoredSubmission> = {}
): StoredSubmission {
  return {
    id,
    entryId: 'form',
    locale: null,
    field: 'inputs',
    values: {name: id},
    definition,
    createdAt,
    status: 'new',
    notified: null,
    page: null,
    search: id.toLowerCase(),
    choices: '',
    visitor: null,
    expiresAt: null,
    ...extra
  }
}

test('submissions are listed a page at a time, the latest first', async () => {
  const store = createStore()
  for (let index = 0; index < 5; index++)
    await store.storeSubmission(submission(`s${index}`, index))
  const first = await store.listSubmissions('form', {limit: 2})
  expect(first.total).toBe(5)
  expect(first.submissions.map(s => s.id)).toEqual(['s4', 's3'])
  const last = await store.listSubmissions('form', {limit: 2, offset: 4})
  expect(last.submissions.map(s => s.id)).toEqual(['s0'])
  // The form they were sent with is stored once and comes with each
  expect(last.submissions[0].definition).toEqual(definition)
})

test('submissions are found by status, time, choice and text', async () => {
  const store = createStore()
  await store.storeSubmission(
    submission('Ann', 100, {search: 'ann\nrepair', choices: '|service=repair|'})
  )
  await store.storeSubmission(
    submission('Bo', 200, {status: 'archived', choices: '|service=install|'})
  )
  const ids = async (query: object) =>
    (await store.listSubmissions('form', query)).submissions.map(s => s.id)
  expect(await ids({id: 'Bo'})).toEqual(['Bo'])
  expect(await ids({status: 'open'})).toEqual(['Ann'])
  expect(await ids({status: 'archived'})).toEqual(['Bo'])
  expect(await ids({from: 150})).toEqual(['Bo'])
  expect(await ids({until: 150})).toEqual(['Ann'])
  expect(await ids({choice: {key: 'service', value: 'install'}})).toEqual([
    'Bo'
  ])
  expect(await ids({search: 'REPAIR'})).toEqual(['Ann'])
  expect(await ids({search: '%'})).toEqual([])
})

test('wildcards in a search are matched as they are', async () => {
  const store = createStore()
  await store.storeSubmission(submission('a', 1, {search: 'john_doe@x.com'}))
  await store.storeSubmission(submission('b', 2, {search: 'johnxdoe@x.com'}))
  await store.storeSubmission(
    submission('c', 3, {choices: '|size=100%|', search: '50!'})
  )
  const ids = async (query: object) =>
    (await store.listSubmissions('form', query)).submissions.map(s => s.id)
  expect(await ids({search: 'john_doe'})).toEqual(['a'])
  expect(await ids({search: '50!'})).toEqual(['c'])
  expect(await ids({choice: {key: 'size', value: '100%'}})).toEqual(['c'])
  expect(await ids({choice: {key: 'size', value: '1%'}})).toEqual([])
})

test('a unique answer is stored once', async () => {
  const store = createStore()
  const email = {unique: {email: 'john_doe@x.com'}}
  expect(await store.storeSubmission(submission('a', 1, email))).toEqual([])
  expect(await store.storeSubmission(submission('b', 2, email))).toEqual([
    'email'
  ])
  expect(
    await store.storeSubmission(
      submission('c', 3, {unique: {email: 'johnxdoe@x.com'}})
    )
  ).toEqual([])
  expect((await store.listSubmissions('form')).total).toBe(2)
  // Deleting the submission frees its answer
  await store.deleteSubmission('form', 'a')
  expect(await store.storeSubmission(submission('d', 4, email))).toEqual([])
})

test('a file is attached to one submission', async () => {
  const store = createStore()
  await store.storeFormFile({
    id: 'file',
    entryId: 'form',
    submissionId: null,
    input: 'cv',
    name: 'cv.pdf',
    type: 'application/pdf',
    size: 1,
    content: null,
    visitor: null,
    createdAt: 1
  })
  expect(await store.attachFormFiles('form', 'a', ['file'])).toEqual(['file'])
  expect(await store.attachFormFiles('form', 'b', ['file'])).toEqual([])
})

test('expired submissions are not listed before they are purged', async () => {
  const store = createStore()
  await store.storeSubmission(submission('old', 1, {expiresAt: 10}))
  await store.storeSubmission(submission('kept', 2))
  expect((await store.listSubmissions('form')).total).toBe(1)
})

test('expired submissions and their files are purged', async () => {
  const store = createStore()
  await store.storeSubmission(submission('old', 1, {expiresAt: 10}))
  await store.storeSubmission(submission('kept', 2))
  await store.storeFormFile({
    id: 'file',
    entryId: 'form',
    submissionId: 'old',
    input: 'cv',
    name: 'cv.pdf',
    type: 'application/pdf',
    size: 1,
    content: null,
    visitor: null,
    createdAt: 1
  })
  expect(await store.purgeSubmissions(20)).toEqual([
    {entryId: 'form', id: 'file'}
  ])
  const {submissions} = await store.listSubmissions('form')
  expect(submissions.map(s => s.id)).toEqual(['kept'])
})

test('all submissions of a form are deleted with it', async () => {
  const store = createStore()
  await store.storeSubmission(submission('one', 1))
  await store.storeSubmission(submission('two', 2, {entryId: 'other'}))
  await store.deleteSubmission('form')
  expect((await store.listSubmissions('form')).total).toBe(0)
  expect((await store.listSubmissions('other')).total).toBe(1)
})

test('what a form or one visitor sent within a time is counted', async () => {
  const store = createStore()
  await store.storeSubmission(submission('a', 100, {visitor: 'v'}))
  await store.storeSubmission(submission('b', 200, {visitor: 'v'}))
  await store.storeSubmission(submission('c', 200, {visitor: 'w'}))
  expect(await store.recentActivity('form', 150, 'submissions', 'v')).toEqual({
    form: 2,
    visitor: 1
  })
  expect(await store.recentActivity('form', 150, 'files', 'v')).toEqual({
    form: 0,
    visitor: 0
  })
  expect(await store.recentActivity('form', 150, 'submissions')).toEqual({
    form: 2,
    visitor: 0
  })
})

test('a retention set later applies to submissions sent before', async () => {
  const store = createStore()
  const now = Math.floor(Date.now() / 1000)
  await store.storeSubmission(submission('old', now - 1000))
  await store.storeSubmission(submission('new', now))
  await store.retainSubmissions('form', 500)
  await store.purgeSubmissions(now)
  const {submissions} = await store.listSubmissions('form')
  expect(submissions.map(s => s.id)).toEqual(['new'])
  // Keeping them until deleted again clears when they expire
  await store.retainSubmissions('form', null)
  await store.purgeSubmissions(now + 10_000)
  expect((await store.listSubmissions('form')).total).toBe(1)
})

test('the mails that went out are noted on a submission', async () => {
  const store = createStore()
  await store.storeSubmission(submission('one', 1))
  await store.notifiedSubmission('form', 'one', ['Helpdesk'])
  const [stored] = (await store.listSubmissions('form')).submissions
  expect(stored.notified).toEqual(['Helpdesk'])
})

test('the store migrates on first use', async () => {
  let migrated = 0
  const db = driver['bun:sqlite'](new BunSqlite(':memory:'))
  const migrate = db.migrate.bind(db)
  db.migrate = (...tables) => (migrated++, migrate(...tables))
  const store = new SubmissionStore({db})
  await Promise.resolve()
  expect(migrated).toBe(0)
  await store.listSubmissions('form', {})
  expect(migrated).toBe(1)
})

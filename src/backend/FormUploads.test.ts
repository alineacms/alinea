import {SubmissionStore} from '#/backend/api/SubmissionStore.js'
import {composeBackend} from '#/backend/api/CreateBackend.js'
import {createHandler} from '#/backend/Handler.js'
import {fileName} from '#/backend/FormUploads.js'
import {createCMS} from '#/core.js'
import type {
  AuthedContext,
  FormFileRef,
  PrepareUploadResult,
  RequestContext
} from '#/core/Connection.js'
import {Entry} from '#/core/Entry.js'
import type {FormFileStorage, FormsOptions} from '#/core/Forms.js'
import {LocalDB} from '#/database/LocalDB.js'
import {Config, Field, Form} from '#/index.js'
import {Database as BunSqlite} from 'bun:sqlite'
import {expect, setSystemTime, test} from 'bun:test'
import * as driver from 'rado/driver'

const Contact = Config.document('Contact', {
  fields: {inputs: Field.form('Inputs', {inputs: Form.defaults})}
})

const main = Config.workspace('Main', {
  source: 'content',
  roots: {forms: Config.root('Forms')}
})

const rows = [
  {_id: 'name', _index: 'a0', _type: 'text', label: 'Name'},
  {
    _id: 'shot',
    _index: 'a1',
    _type: 'file',
    label: 'Screenshot',
    required: true,
    accept: '.png',
    maxSize: 1
  }
]

const context: RequestContext = {
  apiKey: 'test',
  handlerUrl: new URL('http://localhost/api'),
  isDev: false
}

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1])

async function setup(forms?: FormsOptions) {
  const cms = createCMS({schema: {Contact}, workspaces: {main}})
  const db = new LocalDB(cms.config)
  await db.create({type: Contact, set: {title: 'Contact', inputs: rows}})
  const entryId = (await db.first({select: Entry.id, type: Contact}))!
  const store = new SubmissionStore({
    db: driver['bun:sqlite'](new BunSqlite(':memory:'))
  })
  const handle = createHandler({
    cms,
    db,
    forms,
    remote(context) {
      return composeBackend(db, store, {
        // Requests without the api key are of an editor
        async verify(): Promise<AuthedContext> {
          return {...context, token: 'test', user: {roles: ['admin'], sub: 'a'}}
        }
      })
    }
  })
  const json = {
    accept: 'application/json',
    'content-type': 'application/json',
    authorization: 'Bearer test'
  }
  async function prepare(name: string, size: number) {
    const response = await handle(
      new Request('http://localhost/api?action=formUpload', {
        method: 'POST',
        headers: json,
        body: JSON.stringify({entryId, input: 'screenshot', name, size})
      }),
      context
    )
    return (await response.json()) as PrepareUploadResult
  }
  // The browser of the visitor sends the file, without the api key
  async function upload(
    url: string,
    content: Uint8Array<ArrayBuffer>,
    chunked = false
  ) {
    // A stream is sent in chunks, without a content-length
    const body = chunked ? new Blob([content]).stream() : content
    const request = new Request(url, {method: 'POST', body})
    if (chunked) expect(request.headers.get('content-length')).toBeNull()
    const response = await handle(request, context)
    const text = await response.text()
    return {status: response.status, error: text && JSON.parse(text).error}
  }
  async function submit(data: Array<[string, string]>) {
    const response = await handle(
      new Request('http://localhost/api?action=submit', {
        method: 'POST',
        headers: json,
        body: JSON.stringify({entryId, data})
      }),
      context
    )
    return response.json()
  }
  return {entryId, store, prepare, upload, submit, handle}
}

test('an uploaded file is stored with the submission', async () => {
  const {entryId, store, prepare, upload, submit} = await setup()
  const ticket = await prepare('error.png', png.length)
  if (!ticket.ok) throw new Error(ticket.message)
  expect(await upload(ticket.url, png)).toEqual({status: 204, error: ''})
  const result = await submit([
    ['name', 'Ann'],
    ['screenshot', ticket.token]
  ])
  expect(result).toEqual({ok: true})
  const [stored] = await store
    .listSubmissions(entryId)
    .then(page => page.submissions)
  const [file] = stored.values.screenshot as Array<FormFileRef>
  expect(file).toEqual({
    id: file.id,
    name: 'error.png',
    size: png.length,
    type: 'image/png'
  })
  const saved = await store.readFormFile(entryId, file.id)
  expect(saved?.submissionId).toBe(stored.id)
  expect(Array.from(saved!.content!)).toEqual(Array.from(png))
  // A ticket is used once
  expect(
    await submit([
      ['name', 'Bo'],
      ['screenshot', ticket.token]
    ])
  ).toEqual({
    ok: false,
    errors: {screenshot: 'Upload the file again'},
    codes: {screenshot: 'uploadAgain'}
  })
})

test('a file uploaded early is kept when the form is sent after its ticket expired', async () => {
  const {prepare, upload, submit} = await setup()
  const ticket = await prepare('error.png', png.length)
  if (!ticket.ok) throw new Error(ticket.message)
  expect(await upload(ticket.url, png)).toEqual({status: 204, error: ''})
  // The visitor fills in the rest of a long form
  setSystemTime(new Date(Date.now() + 20 * 60 * 1000))
  try {
    expect(
      await submit([
        ['name', 'Ann'],
        ['screenshot', ticket.token]
      ])
    ).toEqual({ok: true})
  } finally {
    setSystemTime()
  }
})

test('files are checked before and while they are uploaded', async () => {
  const {prepare, upload, submit} = await setup()
  expect(await prepare('invoice.pdf', 10)).toEqual({
    ok: false,
    message: 'Choose a file of type .png'
  })
  expect(await prepare('huge.png', 2 * 1024 * 1024)).toEqual({
    ok: false,
    message: 'Choose a file of at most 1 MB'
  })
  const script = new TextEncoder().encode('#!/bin/sh\n')
  const ticket = await prepare('error.png', script.length)
  if (!ticket.ok) throw new Error(ticket.message)
  expect(await upload(ticket.url, script)).toEqual({
    status: 415,
    error: 'The content of error.png does not match its file type'
  })
  expect(await upload(`${ticket.url}x`, png)).toEqual({
    status: 401,
    error: 'Upload the file again'
  })
  expect(await submit([['name', 'Ann']])).toEqual({
    ok: false,
    errors: {screenshot: 'Add a file'},
    codes: {screenshot: 'requiredFile'}
  })
})

test('files that were never submitted or whose submission went are removed', async () => {
  const {entryId, store, prepare, upload, submit} = await setup()
  const now = Math.floor(Date.now() / 1000)
  const file = (id: string, createdAt: number) => ({
    id,
    entryId,
    input: 'screenshot',
    name: `${id}.png`,
    size: png.length,
    type: 'image/png',
    submissionId: null,
    content: png,
    visitor: null,
    createdAt
  })
  await store.storeFormFile(file('old', now - 2 * 24 * 60 * 60))
  await store.storeFormFile(file('recent', now))
  await store.purgeSubmissions(now)
  expect(await store.readFormFile(entryId, 'old')).toBeUndefined()
  expect(await store.readFormFile(entryId, 'recent')).toBeDefined()
  const ticket = await prepare('error.png', png.length)
  if (!ticket.ok) throw new Error(ticket.message)
  await upload(ticket.url, png)
  await submit([['screenshot', ticket.token]])
  const [submission] = await store
    .listSubmissions(entryId)
    .then(page => page.submissions)
  const [sent] = submission.values.screenshot as Array<FormFileRef>
  await store.deleteSubmission(entryId, submission.id)
  expect(await store.readFormFile(entryId, sent.id)).toBeUndefined()
})

test('files go to forms.files when it is set', async () => {
  const kept = new Map<string, Uint8Array>()
  const {entryId, store, prepare, upload, submit} = await setup({
    files: {
      async write(key, content) {
        kept.set(key, content)
      },
      async read(key) {
        return kept.get(key)
      },
      async remove(keys) {
        for (const key of keys) kept.delete(key)
      }
    }
  })
  const ticket = await prepare('error.png', png.length)
  if (!ticket.ok) throw new Error(ticket.message)
  await upload(ticket.url, png)
  await submit([['screenshot', ticket.token]])
  const [submission] = (await store.listSubmissions(entryId)).submissions
  const [sent] = submission.values.screenshot as Array<FormFileRef>
  expect((await store.readFormFile(entryId, sent.id))?.content).toBeNull()
  expect(Array.from(kept.get(`${entryId}/${sent.id}`)!)).toEqual(
    Array.from(png)
  )
})

test('a ticket uploads one file', async () => {
  const kept = new Map<string, Uint8Array>()
  const {prepare, upload} = await setup({
    files: {
      async write(key, content) {
        kept.set(key, content)
      },
      async read(key) {
        return kept.get(key)
      },
      async remove(keys) {
        for (const key of keys) kept.delete(key)
      }
    }
  })
  const ticket = await prepare('error.png', png.length)
  if (!ticket.ok) throw new Error(ticket.message)
  expect((await upload(ticket.url, png)).status).toBe(204)
  const other = png.slice()
  other[8] = 2
  expect(await upload(ticket.url, other)).toEqual({
    status: 409,
    error: 'Upload the file again'
  })
  expect([...kept.values()].map(content => content[8])).toEqual([1])
})

test('tickets collected beforehand are limited as they are uploaded', async () => {
  const {prepare, upload} = await setup({rateLimit: {uploads: 2}})
  const tickets = Array<PrepareUploadResult>()
  for (let index = 0; index < 3; index++)
    tickets.push(await prepare(`shot${index}.png`, png.length))
  const urls = tickets.map(ticket => (ticket.ok ? ticket.url : ''))
  expect(urls.every(Boolean)).toBe(true)
  expect((await upload(urls[0], png)).status).toBe(204)
  expect((await upload(urls[1], png)).status).toBe(204)
  expect(await upload(urls[2], png)).toEqual({
    status: 429,
    error: 'This form takes no more answers right now, try again later'
  })
})

test('an upload sent with two submissions at once goes to one', async () => {
  const {entryId, store, prepare, upload, submit} = await setup()
  const ticket = await prepare('error.png', png.length)
  if (!ticket.ok) throw new Error(ticket.message)
  await upload(ticket.url, png)
  const answers: Array<[string, string]> = [
    ['name', 'Ann'],
    ['screenshot', ticket.token]
  ]
  const results = await Promise.all([submit(answers), submit(answers)])
  expect(results.filter(result => result.ok)).toHaveLength(1)
  expect((await store.listSubmissions(entryId)).total).toBe(1)
})

test('a body without a length stops once it is larger than said', async () => {
  const {prepare, upload} = await setup()
  const ticket = await prepare('error.png', png.length)
  if (!ticket.ok) throw new Error(ticket.message)
  const big = new Uint8Array(png.length + 1)
  big.set(png)
  expect(await upload(ticket.url, big, true)).toEqual({
    status: 413,
    error: 'The file could not be uploaded'
  })
})

test('uploads are refused in the texts of the form', async () => {
  const {prepare, upload} = await setup({
    messages: {en: {fileMismatch: ({name}) => `${name} is no image`}}
  })
  const script = new TextEncoder().encode('#!/bin/sh\n')
  const ticket = await prepare('error.png', script.length)
  if (!ticket.ok) throw new Error(ticket.message)
  expect(await upload(ticket.url, script)).toEqual({
    status: 415,
    error: 'error.png is no image'
  })
})

test('a browser on another origin may upload', async () => {
  const {prepare, handle} = await setup()
  const ticket = await prepare('error.png', png.length)
  if (!ticket.ok) throw new Error(ticket.message)
  // A POST of text, which browsers send to another origin without asking
  // first, so the route of the site needs no OPTIONS
  expect(ticket.method).toBe('POST')
  const upload = new Request(ticket.url, {
    method: 'POST',
    headers: {origin: 'https://www.example.com', 'content-type': 'text/plain'},
    body: png
  })
  const response = await handle(upload, context)
  expect(response.status).toBe(204)
  expect(response.headers.get('access-control-allow-origin')).toBe('*')
})

function bucket() {
  const kept = new Map<string, Uint8Array>()
  const files: FormFileStorage = {
    async write(key, content) {
      kept.set(key, content)
    },
    async read(key) {
      return kept.get(key)
    },
    async remove(keys) {
      for (const key of keys) kept.delete(key)
    },
    async uploadUrl(key, size) {
      return {
        url: `https://bucket.example.com/${key}?size=${size}`,
        headers: {'if-none-match': '*'}
      }
    },
    async downloadUrl(key, name) {
      return `https://bucket.example.com/${key}?name=${name}`
    }
  }
  // The browser of the visitor puts the file in the bucket
  const put = (url: string, content: Uint8Array) =>
    kept.set(new URL(url).pathname.slice(1), content)
  return {kept, files, put}
}

test('files are uploaded to a bucket that signs urls', async () => {
  const {kept, files, put} = bucket()
  const {entryId, store, prepare, submit, handle} = await setup({files})
  const ticket = await prepare('error.png', png.length)
  if (!ticket.ok) throw new Error(ticket.message)
  const key = new URL(ticket.url).pathname.slice(1)
  expect(ticket.url).toBe(
    `https://bucket.example.com/${key}?size=${png.length}`
  )
  expect(ticket.headers).toEqual({'if-none-match': '*'})
  const [, id] = key.split('/')
  const row = await store.readFormFile(entryId, id)
  expect(row?.content).toBeNull()
  expect(row?.submissionId).toBeNull()
  put(ticket.url, png)
  expect(await submit([['screenshot', ticket.token]])).toEqual({ok: true})
  expect(kept.has(key)).toBe(true)
  const response = await handle(
    new Request(
      `http://localhost/api?action=submissionFile&entryId=${entryId}&id=${id}`,
      {headers: {accept: 'application/json'}}
    ),
    context
  )
  expect(await response.json()).toEqual({
    url: `https://bucket.example.com/${key}?name=error.png`
  })
})

test('files uploaded to a bucket are checked as they are submitted', async () => {
  const {kept, files, put} = bucket()
  const {prepare, submit} = await setup({files})
  async function send(content?: Uint8Array) {
    const ticket = await prepare('error.png', png.length)
    if (!ticket.ok) throw new Error(ticket.message)
    if (content) put(ticket.url, content)
    const result = await submit([['screenshot', ticket.token]])
    return result.codes?.screenshot
  }
  expect(await send()).toBe('uploadAgain')
  expect(await send(png.slice(1))).toBe('uploadFailed')
  const script = new TextEncoder().encode('#!/bin/sh\nexit 0')
  expect(await send(script.slice(0, png.length))).toBe('fileMismatch')
  expect(kept.size).toBe(0)
  expect(await send(png)).toBeUndefined()
  expect(kept.size).toBe(1)
})

test('the names of uploaded files are cleaned up', () => {
  expect(fileName('C:\\Users\\ann\\cv.pdf')).toBe('cv.pdf')
  expect(fileName('../../etc/passwd')).toBe('passwd')
  expect(fileName('report\u0000\n.pdf')).toBe('report.pdf')
  const long = fileName(`${'a'.repeat(300)}.pdf`)
  expect(long).toHaveLength(200)
  expect(long.endsWith('.pdf')).toBe(true)
  expect(() => fileName(' / ')).toThrow()
})

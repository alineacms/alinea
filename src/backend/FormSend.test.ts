import {SubmissionStore} from '#/backend/api/SubmissionStore.js'
import {composeBackend} from '#/backend/api/CreateBackend.js'
import {createHandler} from '#/backend/Handler.js'
import {createCMS} from '#/core.js'
import type {AuthedContext, RequestContext} from '#/core/Connection.js'
import {
  type FormsOptions,
  requestUpload,
  sendAnswers,
  uploadFile
} from '#/core/Forms.js'
import {LocalDB} from '#/database/LocalDB.js'
import type {QueriedForm} from '#/field/form/FormDefinition.js'
import {Config, Field, Form} from '#/index.js'
import {Database as BunSqlite} from 'bun:sqlite'
import {afterEach, expect, test} from 'bun:test'
import * as driver from 'rado/driver'

const Contact = Config.document('Contact', {
  fields: {inputs: Field.form('Inputs', {inputs: Form.defaults})}
})

const main = Config.workspace('Main', {
  source: 'content',
  roots: {forms: Config.root('Forms')}
})

const rows = [
  {_id: 'name', _index: 'a0', _type: 'text', label: 'Name', required: true},
  {
    _id: 'shot',
    _index: 'a1',
    _type: 'file',
    label: 'Screenshot',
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

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

async function setup(forms?: FormsOptions) {
  const cms = createCMS({
    schema: {Contact},
    workspaces: {main},
    handlerUrl: 'http://localhost/api'
  })
  const db = new LocalDB(cms.config)
  await db.create({type: Contact, set: {title: 'Contact', inputs: rows}})
  const form: QueriedForm = (await db.first({
    type: Contact,
    select: Contact.inputs
  }))!
  const store = new SubmissionStore({
    db: driver['bun:sqlite'](new BunSqlite(':memory:'))
  })
  const handle = createHandler({
    cms,
    db,
    forms,
    remote(context) {
      return composeBackend(db, store, {
        // Visitors have no credentials at all
        async verify(): Promise<AuthedContext> {
          throw new Error('Expected no credentials')
        }
      })
    }
  })
  // The browser of the visitor reaches the handler
  const requests = Array<Request>()
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    requests.push(request.clone())
    return handle(request, context)
  }) as typeof fetch
  function send(answers: Record<string, string>) {
    const data = new FormData()
    for (const [key, value] of Object.entries(answers)) data.set(key, value)
    return sendAnswers(form, data)
  }
  async function stored() {
    const {submissions} = await store.listSubmissions(form.entryId)
    return submissions.map(submission => submission.values)
  }
  return {form, store, handle, requests, send, stored}
}

test('a queried form says where its answers go', async () => {
  const {form} = await setup()
  expect(form.entryId).toBeString()
  expect(form.locale).toBeNull()
  expect(form.url).toBe('http://localhost/api')
  expect(form.definition.map(item => item.label)).toEqual([
    'Name',
    'Screenshot'
  ])
})

test('a form read with drafts is a preview', async () => {
  const {form} = await setup()
  expect(form.preview).toBeUndefined()
  const cms = createCMS({schema: {Contact}, workspaces: {main}})
  const db = new LocalDB(cms.config)
  await db.create({type: Contact, set: {title: 'Contact', inputs: rows}})
  const previewed = await db.first({
    type: Contact,
    select: Contact.inputs,
    status: 'preview'
  })
  expect(previewed?.preview).toBeTrue()
})

test('a browser sends answers and files without credentials', async () => {
  const {form, send, stored, requests} = await setup()
  const ticket = await requestUpload(form, {
    input: 'screenshot',
    name: 'error.png',
    size: png.length,
    type: 'image/png'
  })
  if (!ticket.ok) throw new Error(ticket.message)
  expect(await uploadFile(ticket, new Blob([png]))).toBeUndefined()
  expect(await send({name: 'Ann', screenshot: ticket.token})).toEqual({
    ok: true
  })
  const [values] = await stored()
  expect(values.name).toBe('Ann')
  // Sent as a plain form, which a browser sends to another origin without
  // asking first
  for (const request of requests) {
    expect(request.headers.get('authorization')).toBeNull()
    const type = request.headers.get('content-type') ?? ''
    expect(
      type.startsWith('application/x-www-form-urlencoded') ||
        type.startsWith('text/plain')
    ).toBeTrue()
  }
})

test('answers are checked as they are sent', async () => {
  const {send, stored} = await setup()
  expect(await send({name: ''})).toEqual({
    ok: false,
    errors: {name: 'Fill in this field'},
    codes: {name: 'required'}
  })
  expect(await stored()).toEqual([])
})

test('visitors are limited by forms.visitor, not by what they send', async () => {
  const {form, handle, send} = await setup({
    visitor: request => request.headers.get('x-real-ip'),
    rateLimit: {perVisitor: {submissions: 1}}
  })
  const from = (ip: string) => {
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit
    ) => {
      const request = new Request(input, init)
      request.headers.set('x-real-ip', ip)
      return handle(request, context)
    }) as typeof fetch
  }
  from('1.1.1.1')
  expect(await send({name: 'Ann', visitor: 'someone else'})).toEqual({
    ok: true
  })
  expect(await send({name: 'Ann'})).toEqual({
    ok: false,
    message: 'You sent this form too often, try again later'
  })
  from('2.2.2.2')
  expect(await send({name: 'Bo'})).toEqual({ok: true})
  expect(form.entryId).toBeString()
})

test('forms.verify and forms.prepare see the answers first', async () => {
  const seen = Array<string>()
  const {send, stored} = await setup({
    verify({data, request}) {
      seen.push(new URL(request.url).searchParams.get('action')!)
      return data.get('captcha') === 'right'
    },
    prepare({data}) {
      data.set('name', `${data.get('name')} (checked)`)
      data.delete('captcha')
    }
  })
  expect(await send({name: 'Ann', captcha: 'wrong'})).toEqual({
    ok: false,
    message: 'Your answers could not be verified'
  })
  expect(await send({name: 'Ann', captcha: 'right'})).toEqual({ok: true})
  expect(seen).toEqual(['formSend', 'formSend'])
  const [values] = await stored()
  expect(values.name).toBe('Ann (checked)')
})

test('a form the handler does not take tells the visitor', async () => {
  const {form} = await setup()
  const missing = {...form, entryId: 'missing'}
  const error = console.error
  console.error = () => {}
  try {
    expect(await sendAnswers(missing, new FormData())).toEqual({
      ok: false,
      message: 'Your answers could not be sent, try again'
    })
  } finally {
    console.error = error
  }
})

test('answers are not taken as json', async () => {
  const {form, handle} = await setup()
  const response = await handle(
    new Request(
      `http://localhost/api?action=formSend&entryId=${form.entryId}`,
      {
        method: 'POST',
        headers: {'content-type': 'application/json'},
        body: JSON.stringify({name: 'Ann'})
      }
    ),
    context
  )
  expect(response.status).toBe(415)
})

function post(
  form: QueriedForm,
  body: BodyInit,
  headers: Record<string, string> = {}
) {
  return new Request(
    `http://localhost/api?action=formSend&entryId=${form.entryId}`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        ...headers
      },
      body
    }
  )
}

test('answers longer than a form sends are not read', async () => {
  const {form, handle, stored} = await setup()
  const long = `name=${'a'.repeat(300 * 1024)}`
  expect((await handle(post(form, long), context)).status).toBe(413)
  // Without saying how long, it stops reading once it is too long
  const stream = new Blob([long]).stream()
  const chunked = post(form, stream)
  expect((await handle(chunked, context)).status).toBe(413)
  // Files are not posted with the answers, they are uploaded on their own
  const data = new FormData()
  data.set('name', 'Ann')
  data.set('shot', new Blob([png]), 'error.png')
  const multipart = new Request(post(form, '').url, {
    method: 'POST',
    body: data
  })
  expect((await handle(multipart, context)).status).toBe(415)
  expect(await stored()).toEqual([])
})

test('answers are taken from pages of the site', async () => {
  const {form, handle, stored} = await setup({
    origins: ['https://partner.example']
  })
  const from = async (origin: string) =>
    (await handle(post(form, 'name=Ann', {origin}), context)).status
  expect(await from('https://elsewhere.example')).toBe(403)
  // The site can read why
  const refused = await handle(
    post(form, 'name=Ann', {origin: 'https://elsewhere.example'}),
    context
  )
  expect(refused.headers.get('access-control-allow-origin')).toBe('*')
  expect(await from('null')).toBe(403)
  expect(await from('http://localhost')).toBe(200)
  expect(await from('https://partner.example')).toBe(200)
  expect(await stored()).toHaveLength(2)
})

test('the address a host passes limits each visitor', async () => {
  const {form, handle} = await setup({
    rateLimit: {perVisitor: {submissions: 1}}
  })
  const send = async (address: string) =>
    (await (
      await handle(
        post(form, 'name=Ann', {'cf-connecting-ip': address}),
        context
      )
    ).json()) as {ok: boolean}
  expect((await send('1.1.1.1')).ok).toBeTrue()
  expect((await send('1.1.1.1')).ok).toBeFalse()
  expect((await send('2.2.2.2')).ok).toBeTrue()
})

test('a form takes everyone unless it is limited', async () => {
  const {send, stored} = await setup({visitor: () => null})
  for (let index = 0; index < 30; index++)
    expect(await send({name: `Visitor ${index}`})).toEqual({ok: true})
  expect(await stored()).toHaveLength(30)
})

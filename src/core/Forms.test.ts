import {expect, spyOn, test} from 'bun:test'
import {type FormsClient, formsOf, uploadFile} from './Forms.js'

const file = new Blob(['%PDF-1.4'], {type: 'application/pdf'})
const ticket = {
  url: 'https://example.com/api?action=formUpload&token=x',
  method: 'POST'
} as const

async function answer(
  response: Response | Error,
  locale?: string,
  to: {url: string; method: 'POST' | 'PUT'} = ticket
) {
  const respond = async () => {
    if (response instanceof Error) throw response
    return response
  }
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(respond, {preconnect: globalThis.fetch.preconnect})
  )
  const error = spyOn(console, 'error').mockImplementation(() => {})
  try {
    const message = await uploadFile(to, file, locale)
    return {message, logged: error.mock.calls.length}
  } finally {
    fetch.mockRestore()
    error.mockRestore()
  }
}

test('an upload that passes has no message', async () => {
  expect(await answer(new Response(null, {status: 204}))).toEqual({
    message: undefined,
    logged: 0
  })
})

test('an upload the handler refused shows its reason', async () => {
  const refused = Response.json(
    {error: 'Upload het bestand opnieuw'},
    {status: 409}
  )
  expect(await answer(refused)).toEqual({
    message: 'Upload het bestand opnieuw',
    logged: 0
  })
})

test('the error of a bucket is not shown to visitors', async () => {
  const bucket = {
    url: 'https://bucket.example.com/a?X-Amz-Signature=x',
    method: 'PUT'
  } as const
  const refused = Response.json({error: 'PreconditionFailed'}, {status: 412})
  expect(await answer(refused, undefined, bucket)).toEqual({
    message: 'The file could not be uploaded',
    logged: 1
  })
})

test('an upload to the handler is text, which browsers send without asking first', async () => {
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(async () => new Response(null, {status: 204}), {
      preconnect: globalThis.fetch.preconnect
    })
  )
  try {
    expect(await uploadFile(ticket, file)).toBeUndefined()
    const [, init] = fetch.mock.calls[0]
    expect(init?.method).toBe('POST')
    expect(init?.headers).toEqual({'content-type': 'text/plain'})
  } finally {
    fetch.mockRestore()
  }
})

test('an error page of the host is not shown to visitors', async () => {
  const host = new Response('Request Entity Too Large', {status: 413})
  expect(await answer(host, 'nl')).toEqual({
    message: 'Het bestand kon niet worden geüpload',
    logged: 1
  })
})

test('an upload the browser could not send shows an error', async () => {
  // Eg. a handler on another origin that can not be reached
  const blocked = new TypeError('Failed to fetch')
  expect(await answer(blocked, 'nl')).toEqual({
    message: 'Het bestand kon niet worden geüpload',
    logged: 1
  })
})

test('submit makes its own messages in the texts it is given', async () => {
  const forms = formsOf(async () => ({}) as FormsClient)
  const result = await forms.submit('form', new FormData(), {
    locale: 'nl',
    verify: () => false,
    messages: {nl: {notVerified: 'Probeer het opnieuw'}}
  })
  expect(result).toEqual({ok: false, message: 'Probeer het opnieuw'})
})

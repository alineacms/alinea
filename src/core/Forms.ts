import type {DatabaseDeclaration} from '#/backend/api/CreateBackend.js'
import type {QueriedForm} from '#/field/form/FormDefinition.js'
import {type FormLocaleMessages, translate} from '#/field/form/FormMessages.js'
import {isRecord} from './util/Objects.js'
import type {
  FormStatus,
  FormStatusRequest,
  PrepareUploadRequest,
  PrepareUploadResult,
  Submission,
  SubmitRequest,
  SubmitResult
} from './Connection.js'

/** A notification mail of a form, for the mailer of the site */
export interface FormMail {
  to: Array<string>
  cc?: Array<string>
  /** The address of the visitor, when the mail sets an input for it */
  replyTo?: string
  subject: string
  /** The body as plain text */
  text: string
  /**
   * The body as an html fragment with inline styles, to put in a layout of
   * your own, eg. `html: layout(mail.content)`
   */
  content: string
  /** The body as a complete html mail, `content` in a plain layout */
  html: string
  /** The files of the submission, for mails set to attach them */
  attachments?: Array<FormMailAttachment>
}

/**
 * A file attached to a mail. Its content is base64, which Resend, Nodemailer
 * and SendGrid take as it is.
 */
export interface FormMailAttachment {
  filename: string
  /** The bytes of the file as base64 */
  content: string
  encoding: 'base64'
  contentType?: string
}

/** Sends a mail, eg. `mail => resend.emails.send({from, ...mail})` */
export type FormMailer = (mail: FormMail) => unknown | Promise<unknown>

/** A submission that was just stored, for `forms.onSubmit` */
export interface FormSubmitEvent {
  submission: Submission
  /** The title of the form entry */
  title: string
}

/** Answers a visitor sent to the handler, for the hooks of `forms` */
export interface FormSendEvent {
  /**
   * The request of the visitor's browser. Its body is read already, the
   * answers are in `data`
   */
  request: Request
  /** The id of the form entry */
  entryId: string
  locale: string | null
  /** The answers, a file as the token of its upload */
  data: FormData
}

/**
 * Keeps the files visitors upload outside the database, eg. in a private
 * bucket made with `formFiles.s3` from `alinea/backend`
 */
export interface FormFileStorage {
  write(key: string, content: Uint8Array, type: string): Promise<void>
  read(key: string): Promise<Uint8Array | undefined>
  remove(keys: Array<string>): Promise<void>
  /**
   * A signed url the browser of a visitor uploads a file of this size to,
   * so it does not pass through the handler. It may only create the file,
   * not replace it, and is valid for 15 minutes.
   */
  uploadUrl?(key: string, size: number): Promise<FormUploadUrl>
  /** A short-lived signed url that downloads a file as `name` */
  downloadUrl?(key: string, name: string): Promise<string>
}

/** Where the browser uploads a file to, with the headers it sends along */
export interface FormUploadUrl {
  url: string
  headers?: Record<string, string>
}

/** How often a visitor may send to one form, per hour */
export interface FormRateLimit {
  /**
   * Submissions one form takes per hour. Not limited by default: a busy
   * form, such as a sign-up that just opened, takes everyone.
   */
  submissions?: number
  /** Files one form takes per hour, not limited by default */
  uploads?: number
  /**
   * What one visitor may send to a form per hour, once it is known who they
   * are, see `forms.visitor`: 20 submissions and 50 files by default
   */
  perVisitor?: {submissions?: number; uploads?: number}
}

export interface FormsOptions {
  /** Sends the notification mails of forms, see the Notifications tab */
  mailer?: FormMailer
  /**
   * Where submissions are stored when the backend has no database of its
   * own, eg. when content is hosted on alinea.cloud
   */
  database?: DatabaseDeclaration
  /**
   * Keeps uploaded files outside the database. Without it they are stored
   * in the database, which suits small files only.
   */
  files?: FormFileStorage
  /**
   * Called once a submission is stored, eg. to send it on to a CRM. It is
   * awaited, a failure is logged and the visitor is not told.
   */
  onSubmit?(event: FormSubmitEvent): unknown | Promise<unknown>
  /**
   * Limits how often a form and one visitor send, see `visitor`. Set to
   * false to not limit.
   */
  rateLimit?: FormRateLimit | false
  /**
   * Who sends answers or files from their browser, to limit how often one
   * visitor does: anything that identifies them, eg. their address as the
   * host passes it, `request => request.headers.get('x-real-ip')`. The
   * handler keeps a hash of it. Without it the address is read from the
   * header Cloudflare, Vercel, Netlify or Fly set, a host that sets none
   * limits no one. Return null to not limit visitors.
   */
  visitor?(
    request: Request
  ): string | null | undefined | Promise<string | null | undefined>
  /**
   * Checks the visitor before their answers are taken, eg. the token of a
   * captcha the form sends along. Answers that fail are refused.
   */
  verify?(event: FormSendEvent): boolean | Promise<boolean>
  /**
   * The sites whose pages may send answers from the browser, besides that of
   * the handler and `baseUrl` of the config, eg. `['https://example.com']`
   */
  origins?: Array<string>
  /**
   * Changes the answers before they are checked and stored, eg. replaces the
   * id of an entry the form sends with its name: `event.data.set(...)`
   */
  prepare?(event: FormSendEvent): void | Promise<void>
  /**
   * Texts for the messages visitors see, by locale and code, which replace
   * those of alinea (en, nl, fr and de) or add a language, eg.
   * `{nl: {tooLong: ({max}) => \`Maximaal ${max} tekens\`}}`
   */
  messages?: FormLocaleMessages
}

export interface FormSubmitOptions {
  /** The locale of the form, when its root is translated */
  locale?: string | null
  /**
   * Checks the visitor before the answers are sent, eg. a captcha. The
   * honeypot and the time it took to fill in the form are checked anyway.
   */
  verify?(): boolean | Promise<boolean>
  /**
   * Who sends it, to limit how often one visitor sends, see
   * `forms.visitor`: anything that identifies them on your site, eg. the id
   * of their session. The handler only keeps a hash of it.
   */
  visitor?: string
  /**
   * Texts for the messages `submit` makes itself, before the answers reach
   * the handler, eg. when `verify` fails or a file could not be uploaded.
   * Pass the `forms.messages` of `createHandler`, which make the others.
   */
  messages?: FormLocaleMessages
}

/** A file a visitor is about to upload to a file input of a form */
export interface FormUploadFile {
  /** The key of the file input */
  input: string
  name: string
  size: number
  type: string
}

export interface Forms {
  /**
   * Sends the answers of a visitor to the form in an entry, from an `action`
   * of `<Form>` of your own, eg. to do more once they are sent. It uses the
   * api key, so call it on the server. Files posted with the answers are
   * uploaded first; `<Form>` uploads them from the browser itself.
   */
  submit(
    entryId: string,
    data: FormData,
    options?: FormSubmitOptions
  ): Promise<SubmitResult>
  /**
   * A ticket for the browser to upload a file to a file input, checked for
   * its size and type, for an `upload` of `<Form>` of your own. It uses the
   * api key, so call it on the server.
   */
  prepareUpload(
    entryId: string,
    file: FormUploadFile,
    options?: Omit<FormSubmitOptions, 'verify' | 'messages'>
  ): Promise<PrepareUploadResult>
  /**
   * Whether a form still takes answers, eg. not once it took its most
   * submissions, with the message to show instead of it
   */
  status(
    entryId: string,
    options?: Pick<FormSubmitOptions, 'locale'>
  ): Promise<FormStatus>
}

export interface FormsClient {
  submit(request: SubmitRequest): Promise<SubmitResult>
  formStatus(request: FormStatusRequest): Promise<FormStatus>
  prepareFormUpload(request: PrepareUploadRequest): Promise<PrepareUploadResult>
}

export function formsOf(client: () => Promise<FormsClient>): Forms {
  async function prepareUpload(
    entryId: string,
    file: FormUploadFile,
    options: Omit<FormSubmitOptions, 'verify' | 'messages'> = {}
  ) {
    return (await client()).prepareFormUpload({
      entryId,
      locale: options.locale,
      visitor: options.visitor,
      ...file
    })
  }
  return {
    prepareUpload,
    async status(entryId, options = {}) {
      return (await client()).formStatus({entryId, locale: options.locale})
    },
    async submit(entryId, data, options = {}) {
      const text = translate(options.locale, options.messages)
      if (options.verify && !(await options.verify()))
        return {ok: false, message: text({code: 'notVerified'})}
      const entries = Array<[string, string]>()
      const errors: Record<string, string> = {}
      for (const [key, value] of data) {
        if (typeof value === 'string') {
          entries.push([key, value])
          continue
        }
        // An input without a file sends an empty one
        if (value.size === 0) continue
        const ticket = await prepareUpload(
          entryId,
          {input: key, name: value.name, size: value.size, type: value.type},
          options
        )
        if (!ticket.ok) {
          errors[key] = ticket.message
          continue
        }
        const error = await uploadFile(
          ticket,
          value,
          options.locale,
          options.messages
        )
        if (error) errors[key] = error
        else entries.push([key, ticket.token])
      }
      if (Object.keys(errors).length > 0) return {ok: false, errors}
      return (await client()).submit({
        entryId,
        locale: options.locale,
        visitor: options.visitor,
        data: entries
      })
    }
  }
}

/**
 * Uploads a file with its ticket, or tells what a visitor sees when that
 * failed: the reason the handler refused it, or that it could not be
 * uploaded. What went wrong beyond that is for the console.
 */
export async function uploadFile(
  ticket: {
    url: string
    method: 'POST' | 'PUT'
    headers?: Record<string, string>
  },
  file: Blob,
  locale?: string | null,
  messages?: FormLocaleMessages
): Promise<string | undefined> {
  const failed = (problem: string, ...details: Array<unknown>) => {
    console.error(`Alinea could not upload a file: ${problem}`, ...details)
    return translate(locale, messages)({code: 'uploadFailed'})
  }
  const url = URL.parse(ticket.url)
  // Otherwise it goes straight to the bucket of forms.files
  const handled = url?.searchParams.get('action') === 'formUpload'
  let response: Response
  try {
    response = await fetch(ticket.url, {
      method: ticket.method,
      headers: handled
        ? // Sent as text the browser asks nothing first, the handler takes
          // the type from the ticket
          {'content-type': 'text/plain'}
        : {
            'content-type': file.type || 'application/octet-stream',
            ...ticket.headers
          },
      body: file
    })
  } catch (cause) {
    // A browser asks the bucket first, which it must allow (CORS)
    const hint = handled
      ? 'is the handler reachable from the site?'
      : 'the bucket must allow PUT from the site (CORS)'
    return failed(`${url?.origin} could not be reached, ${hint}`, cause)
  }
  if (response.ok) return undefined
  const text = await response.text()
  if (!handled) return failed(`the bucket answered ${response.status}`, text)
  const refused = parseRefusal(text)
  if (refused) return refused
  if (response.status === 413)
    return failed(
      'the host refused a request this large, keep the maximum size of ' +
        'file inputs below its limit'
    )
  return failed(`the handler answered ${response.status}`, text)
}

/** The reason the handler refused a file, see `receiveUpload` */
function parseRefusal(text: string): string | undefined {
  try {
    const body: unknown = JSON.parse(text)
    if (isRecord(body) && typeof body.error === 'string') return body.error
  } catch {}
  return undefined
}

/**
 * Sends a visitor's answers to the handler from their browser, what `<Form>`
 * does by default
 */
export async function sendAnswers(
  form: QueriedForm,
  data: FormData,
  messages?: FormLocaleMessages
): Promise<SubmitResult> {
  const body = new URLSearchParams()
  for (const [key, value] of data)
    if (typeof value === 'string') body.append(key, value)
  const answer = await postForm(form, 'formSend', body)
  if (answer.ok) return answer.body as SubmitResult
  console.error(`Alinea could not send the answers: ${answer.problem}`)
  return {
    ok: false,
    message: translate(form.locale, messages)({code: 'notSent'})
  }
}

/**
 * Asks the handler for a ticket to upload a file from the visitor's browser,
 * what `<Form>` does by default
 */
export async function requestUpload(
  form: QueriedForm,
  file: FormUploadFile,
  messages?: FormLocaleMessages
): Promise<PrepareUploadResult> {
  const body = new URLSearchParams({
    input: file.input,
    name: file.name,
    size: String(file.size),
    type: file.type
  })
  const answer = await postForm(form, 'formTicket', body)
  if (answer.ok) return answer.body as PrepareUploadResult
  console.error(`Alinea could not upload a file: ${answer.problem}`)
  return {
    ok: false,
    message: translate(form.locale, messages)({code: 'uploadFailed'})
  }
}

/**
 * Posts to the handler as a plain form would, so a browser asks nothing
 * first when it is on another origin
 */
async function postForm(
  form: QueriedForm,
  action: string,
  body: URLSearchParams
): Promise<{ok: true; body: unknown} | {ok: false; problem: string}> {
  if (!form.url || !form.entryId)
    return {ok: false, problem: 'the form was not queried from an entry'}
  const url = new URL(form.url, globalThis.location?.href)
  url.searchParams.set('action', action)
  url.searchParams.set('entryId', form.entryId)
  if (form.locale) url.searchParams.set('locale', form.locale)
  let response: Response
  try {
    response = await fetch(url, {method: 'POST', body})
  } catch (cause) {
    return {ok: false, problem: `${url.origin} could not be reached, ${cause}`}
  }
  if (!response.ok)
    return {
      ok: false,
      problem: `the handler answered ${response.status} ${await response.text()}`
    }
  try {
    return {ok: true, body: await response.json()}
  } catch {
    return {ok: false, problem: 'the handler did not answer with JSON'}
  }
}

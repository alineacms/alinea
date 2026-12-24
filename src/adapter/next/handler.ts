import {
  databaseStore,
  handleFormRequest,
  isFormRequest,
  isVisitorRequest
} from '#/backend/FormRequests.js'
import type {FormsOptions} from '#/core/Forms.js'
import {
  backendFromOptions,
  type BackendFactory,
  type BackendOptions
} from '#/backend/api/CreateBackend.js'
import {
  createHandler as createCoreHandler,
  type HandlerHooks
} from '#/backend/Handler.js'
import {committedEntries, removedEntries} from '#/backend/CommitEntries.js'
import {HandleAction} from '#/backend/HandleAction.js'
import {JWTPreviews} from '#/backend/util/JWTPreviews.js'
import {CloudRemote} from '#/cloud/CloudRemote.js'
import {Client} from '#/core/Client.js'
import {Config} from '#/core/Config.js'
import {
  developmentKeyHeader,
  forwardedMutationHeader,
  type RequestContext
} from '#/core/Connection.js'
import {EntryConflictError} from '#/core/db/EntryConflictError.js'
import {HttpError} from '#/core/HttpError.js'
import type {DashboardEntry} from '#/core/DashboardEntry.js'
import type {LocalStore} from '#/core/db/LocalStore.js'
import type {Mutation} from '#/core/db/Mutation.js'
import type {User} from '#/core/User.js'
import {outcome} from '#/core/Outcome.js'
import {trace} from '#/core/Trace.js'
import PLazy from 'p-lazy'
import {shareCookieName} from '#/core/Share.js'
import {createClient, NextCMS} from './cms.js'
import {requestContext} from './context.js'
import {
  editorCookieName,
  editorCookieOptions,
  isEditorSession,
  signEditorSession
} from './editorSession.js'
import {revalidateContentSha} from './syncCheck.js'

type Handler = (request: Request) => Promise<Response>

export interface NextHandlerOptions extends HandlerHooks {
  cms: NextCMS
  backend?: BackendFactory | BackendOptions
  /** How submissions of forms are handled, eg. the mailer of their mails */
  forms?: FormsOptions
}

export type OpenGeneratedDatabase = (config: Config) => Promise<LocalStore>

export function createHandlerWithDatabase(
  input: NextCMS | NextHandlerOptions,
  openGeneratedDatabase?: OpenGeneratedDatabase
): Handler {
  const options = input instanceof NextCMS ? {cms: input} : input
  const config = options.cms.config
  const backend: BackendFactory =
    typeof options.backend === 'function'
      ? options.backend
      : options.backend
        ? backendFromOptions(options.backend)
        : (context: RequestContext) => new CloudRemote(context, config)
  const remote = (context: RequestContext) => backend(context, config)
  const span = trace(config, 'alinea.next.handler.db')
  const db = PLazy.from(() =>
    span(async () => {
      if (process.env.NEXT_RUNTIME === 'edge')
        throw new Error(
          'The Alinea handler is not supported in Edge runtime environments.'
        )
      if (!openGeneratedDatabase)
        throw new Error(
          "A generated database loader is required. Import createHandler from 'alinea/next'."
        )
      return openGeneratedDatabase(config)
    })
  )
  // Mark the shared content sha stale before the user-provided hook. Static
  // pages carrying its tag rebuild in the background with the fresh sha;
  // dynamic renders, including ones revalidated in the hook, can answer once
  // from the previous sha while it refreshes. Invalidation never throws
  // (failures are swallowed inside revalidateContentSha).
  const afterCommit: NonNullable<
    HandlerHooks['afterCommit']
  > = async context => {
    await revalidateContentSha()
    await options.afterCommit?.(context)
  }
  const handleBackend = createCoreHandler({
    ...options,
    remote,
    db,
    logSyncs: process.env.NODE_ENV === 'production',
    afterCommit
  })

  const formsStore = databaseStore(options.forms)

  /**
   * Forms are answered here during development as they are once deployed,
   * with the options and storage of this app. The site sends answers here,
   * the dev server forwards the requests of editors it checked.
   */
  async function handleFormsInDevelopment(
    request: Request,
    context: RequestContext
  ): Promise<Response> {
    const developmentKey = request.headers.get(developmentKeyHeader)
    const trusted = Boolean(context.apiKey) && developmentKey === context.apiKey
    if (!trusted && !isVisitorRequest(request))
      return failure(401, 'Invalid development credentials')
    const url = new URL(request.url)
    try {
      const response = await handleFormRequest(request, {
        config,
        graph: options.cms,
        api: formsStore ?? remote(context),
        forms: options.forms ?? {},
        secret: context.apiKey,
        handlerUrl: new URL(handlerPathname(config, url), url.origin),
        dev: true,
        // The dev server checked the editor may work with every language
        // of the form before it forwarded
        async authorize() {
          return 'all'
        }
      })
      return response ?? failure(404, 'Not found')
    } catch (error) {
      if (error instanceof HttpError) return httpFailure(error)
      throw error
    }
  }

  /**
   * During development the dev server owns the database and answers the
   * dashboard. It forwards mutations here only to run this app's commit
   * hooks around them, and commits them itself.
   */
  async function handleDevelopment(
    request: Request,
    context: RequestContext
  ): Promise<Response> {
    if (isFormRequest(request))
      return handleFormsInDevelopment(request, context)
    const action = new URL(request.url).searchParams.get('action')
    if (action !== HandleAction.Mutate || request.method !== 'POST')
      return failure(404, 'Answered by the Alinea dev server')
    const developmentKey = request.headers.get(developmentKeyHeader)
    if (!context.apiKey || developmentKey !== context.apiKey)
      return failure(401, 'Invalid development credentials')
    let mutations: Array<Mutation>
    try {
      mutations = await request.json()
    } catch {
      return failure(400, 'Expected JSON')
    }
    if (!Array.isArray(mutations)) return failure(400, 'Expected mutations')
    const devServer = new Client({
      config,
      url: context.handlerUrl.href,
      applyAuth(init) {
        const authorized = context.applyAuth?.(init) ?? init ?? {}
        const headers = new Headers(authorized.headers)
        // The dev server commits these itself instead of forwarding them.
        headers.set(forwardedMutationHeader, 'true')
        return {...authorized, headers}
      }
    })
    let sha: string
    let user: User | undefined
    let before: Array<DashboardEntry> = []
    try {
      user = await devServer.user()
      if (!user) return failure(401, 'Unauthorized')
      const adjusted = await options.beforeCommit?.({mutations, user})
      if (adjusted) mutations = [...adjusted]
      if (options.afterCommit)
        before = await committedEntries(devServer, mutations).catch(() => [])
      ;({sha} = await devServer.mutate(mutations))
    } catch (error) {
      // Report what the dev server rejected, such as a missing permission.
      if (error instanceof HttpError) return httpFailure(error)
      throw error
    }
    try {
      const entries = options.afterCommit
        ? await committedEntries(devServer, mutations)
        : []
      await afterCommit({
        mutations,
        sha,
        user,
        entries,
        removed: removedEntries(before, entries)
      })
    } catch (error) {
      console.error('Alinea afterCommit hook failed', error)
    }
    return Response.json({sha})
  }
  const handle: Handler = async request => {
    const url = new URL(request.url)
    const context = await requestContext(config, request)
    const handlerPath = handlerPathname(config, url)
    const rewrittenFile = rewrittenFilePath(config, request)
    try {
      if (rewrittenFile !== undefined) {
        const backendUrl = new URL(url)
        backendUrl.pathname = handlerPath
        backendUrl.searchParams.set('file', rewrittenFile)
        backendUrl.searchParams.set('delivery', 'proxy')
        if (context.isDev) {
          // The dev server serves media from the database it owns.
          const devUrl = new URL(context.handlerUrl)
          devUrl.search = backendUrl.search
          return Response.redirect(devUrl, 307)
        }
        return await handleBackend(new Request(backendUrl, request), context)
      }
      if (url.pathname !== handlerPath)
        return new Response(`Expected handler to be served on ${handlerPath}`, {
          status: 400
        })
      const {searchParams} = url
      const previews = new JWTPreviews(context.apiKey)
      const shareId = searchParams.get('share')
      if (shareId) return await openShare(shareId, request, context)
      const previewToken = searchParams.get('preview')
      if (previewToken) {
        const origin = requestOrigin(request)
        const returnTo = searchParams.get('returnTo') ?? '/'
        if (!returnTo.startsWith('/') || returnTo.startsWith('//'))
          throw new Error('Invalid preview return URL')
        const location = new URL(returnTo, origin)
        if (location.origin !== origin)
          throw new Error('Invalid preview return origin')
        const {cookies, draftMode} = await import('next/headers')
        const cookieStore = await cookies()
        // The token starts an editor session. Once its cookie is present, a
        // reload of the preview no longer depends on the short-lived token.
        const [, invalid] = await outcome(previews.verify(previewToken))
        if (invalid) {
          const session = cookieStore.get(editorCookieName)?.value
          if (!(await isEditorSession(session, context.apiKey))) throw invalid
        } else {
          const session = await signEditorSession(context.apiKey)
          cookieStore.set(editorCookieName, session, editorCookieOptions)
        }
        // Previewing from the dashboard shows all drafts again
        cookieStore.delete(shareCookieName)
        ;(await draftMode()).enable()
        return new Response('Redirecting...', {
          status: 302,
          headers: {location: String(location)}
        })
      }
      if (context.isDev) return await handleDevelopment(request, context)
      return await handleBackend(request, context)
    } catch (error) {
      console.error(error)
      return new Response('Internal server error', {status: 500})
    }
  }
  /**
   * A share link turns on draft mode for the visitor and remembers the link
   * in a cookie, then opens the shared entry. Renders look the link up again,
   * see `NextCMS`, so it stops working once it is removed.
   */
  async function openShare(
    shareId: string,
    request: Request,
    context: RequestContext
  ): Promise<Response> {
    const shared = await createClient(config, context)
      .sharedEntry(shareId)
      .catch(() => undefined)
    const {cookies, draftMode} = await import('next/headers')
    const cookieStore = await cookies()
    if (!shared) {
      // A stale link is no longer sent with the next renders
      cookieStore.delete(shareCookieName)
      return new Response('This link no longer works', {
        status: 404,
        headers: {'cache-control': 'no-store', 'x-robots-tag': 'noindex'}
      })
    }
    ;(await draftMode()).enable()
    // An editor opening the link sees what its visitors see
    cookieStore.delete(editorCookieName)
    cookieStore.set(shareCookieName, shared.share.id, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/'
    })
    const location = new URL(shared.entry.url || '/', requestOrigin(request))
    return new Response('Redirecting...', {
      status: 302,
      headers: {
        location: String(location),
        'cache-control': 'no-store',
        'x-robots-tag': 'noindex'
      }
    })
  }

  return handle
}

function requestOrigin(request: Request): string {
  const url = new URL(request.url)
  // Next.js incorrectly reports 0.0.0.0 as the hostname if the server is
  // listening on all interfaces
  if (url.hostname === '0.0.0.0') url.hostname = 'localhost'
  return url.origin
}

/** An error response in the shape the core handler answers with. */
function failure(status: number, error: string): Response {
  return Response.json({success: false, error}, {status})
}

/** Passes a conflict on, the editor merges it */
function httpFailure(error: HttpError): Response {
  const conflict = error instanceof EntryConflictError ? error.info : undefined
  return Response.json(
    {success: false, error: error.message, conflict},
    {status: error.code}
  )
}

export function handlerPathname(config: Config, requestUrl: URL): string {
  return new URL(Config.handlerUrl(config), requestUrl).pathname
}

function rewrittenFilePath(
  config: Config,
  request: Request
): string | undefined {
  if (request.method !== 'GET' && request.method !== 'HEAD') return
  const url = new URL(request.url)
  const fileRoot = new URL(Config.filePathname(config, ''), url).pathname
  const prefix = `${fileRoot}/`
  if (!url.pathname.startsWith(prefix)) return
  try {
    return decodeURIComponent(url.pathname.slice(prefix.length))
  } catch {
    return
  }
}

/** A handler without a generated database, as used in the Edge runtime. */
export function createHandler(input: NextCMS | NextHandlerOptions): Handler {
  return createHandlerWithDatabase(input)
}

import {composeBackend} from '#/backend/api/CreateBackend.js'
import {createHandler} from '#/backend/Handler.js'
import {gitUser} from '#/backend/util/ExecGit.js'
import {CloudRemote} from '#/cloud/CloudRemote.js'
import type {CMS} from '#/core/CMS.js'
import {Config} from '#/core/Config.js'
import type {RemoteConnection, RequestContext} from '#/core/Connection.js'
import {
  developmentKeyHeader,
  forwardedMutationHeader
} from '#/core/Connection.js'
import {createId} from '#/core/Id.js'
import {fetch, Headers, Request, Response} from '@alinea/iso'
import type {BuildOptions} from 'esbuild'
import path from 'node:path'
import {generate} from '../Generate.js'
import {dirname} from '../util/Dirname.js'
import {findConfigFile} from '../util/FindConfigFile.js'
import {reportError, reportFatal, reportWarning} from '../util/Report.js'
import {createLocalServer} from './CreateLocalServer.js'
import {GitHistory} from './GitHistory.js'
import {LiveReload} from './LiveReload.js'
import {LocalAuth} from './LocalAuth.js'
import {MemoryDrafts} from './MemoryDrafts.js'
import {MemoryShares} from './MemoryShares.js'
import type {ServeContext} from './ServeContext.js'

const __dirname = dirname(import.meta.url)

interface LocalServer {
  close(): void
  handle(input: Request): Promise<Response>
}

export interface CreateDevServerOptions {
  cmd: 'dev' | 'build'
  staticDir?: string
  configFile?: string
  buildOptions?: BuildOptions
  alineaDev?: boolean
  production?: boolean
  /** Roles of the local user, instead of admin */
  roles?: Array<string>
  apiKey?: string
  dashboardUrl: Promise<string>
  onAfterGenerate?: (
    message: string,
    config: Config,
    databasePath: string
  ) => void
}

export interface DevServer {
  close(): void
  handle(input: Request): Promise<Response>
}

export async function createDevServer(
  dir: string,
  options: CreateDevServerOptions
): Promise<DevServer> {
  const {
    cmd,
    configFile,
    staticDir = path.join(__dirname, '..', 'static'),
    alineaDev = false,
    production = false,
    dashboardUrl,
    onAfterGenerate
  } = options

  const rootDir = path.resolve(dir)
  const configLocation = configFile
    ? path.resolve(rootDir, configFile)
    : findConfigFile(rootDir)

  if (!configLocation) {
    throw new Error(`No Alinea config file found @ ${rootDir}`)
  }

  const context: ServeContext = {
    cmd,
    configLocation,
    rootDir,
    staticDir,
    alineaDev,
    buildOptions: options.buildOptions || {},
    production,
    liveReload: new LiveReload(),
    buildId: createId(),
    apiKey: options.apiKey ?? process.env.ALINEA_API_KEY ?? 'dev'
  }

  const drafts = new MemoryDrafts()
  const shares = new MemoryShares()
  const user = gitUser(rootDir).then(user =>
    options.roles ? {...user, roles: options.roles} : user
  )
  const generateFiles = generate({
    cmd,
    cwd: rootDir,
    configFile: path.relative(rootDir, configLocation),
    staticDir,
    dashboardUrl,
    watch: cmd === 'dev',
    onAfterGenerate
  })
  let currentCMS: CMS | undefined
  let currentServer: LocalServer | undefined
  let failed: unknown
  let resolveInitialServer!: (server: LocalServer) => void
  let rejectInitialServer!: (reason?: unknown) => void
  let initialServerResolved = false
  const initialServer = new Promise<LocalServer>((resolve, reject) => {
    resolveInitialServer = resolve
    rejectInitialServer = reject
  })

  function settleInitialServer(server: LocalServer) {
    if (initialServerResolved) return
    initialServerResolved = true
    resolveInitialServer(server)
  }

  function failInitialServer(error: unknown) {
    if (initialServerResolved) return
    initialServerResolved = true
    rejectInitialServer(error)
  }

  async function reloadServer() {
    try {
      for await (const {cms, db, configFingerprint} of generateFiles) {
        if (currentCMS === cms) {
          context.liveReload.reload('refetch')
          continue
        }
        const unknown = options.roles?.filter(role => !cms.config.roles?.[role])
        if (unknown?.length) {
          const message = `Role not found in config: ${unknown.join(', ')}`
          if (!currentCMS) {
            reportFatal(message)
            process.exit(1)
          }
          // Keep serving the previous config until the role is back
          reportWarning(message)
          continue
        }

        const history = new GitHistory(cms.config, rootDir)
        const handleApi = createHandler({
          cms,
          remote: backend,
          db,
          forwardMutations(request) {
            return forwardMutation(request, cms, context.apiKey)
          },
          // The app answers forms with its own options and storage, so its
          // whole flow runs during development
          async forwardForms(request) {
            return (
              (await forwardToApp(request, cms, context.apiKey)) ??
              new Response(
                'Open the dashboard through your app to work with forms',
                {status: 501}
              )
            )
          }
        })
        const nextServer = createLocalServer(
          context,
          cms,
          configFingerprint,
          handleApi,
          await user,
          db
        )

        currentServer?.close()
        currentServer = nextServer
        currentCMS = cms
        settleInitialServer(nextServer)

        function backend(context: RequestContext): RemoteConnection {
          if (process.env.ALINEA_CLOUD_URL)
            return new CloudRemote(context, cms.config)
          const auth = new LocalAuth(context, user)
          return composeBackend(auth, db, drafts, shares, history)
        }
      }

      failInitialServer(
        new Error('Alinea dev server stopped before the initial build finished')
      )
    } catch (error) {
      failed = error
      failInitialServer(error)
      if (error instanceof Error) reportError(error)
    }
  }

  void reloadServer()

  if (cmd === 'build') await initialServer

  return {
    close() {
      currentServer?.close()
      void generateFiles.return(undefined)
    },
    async handle(request: Request) {
      if (failed) throw failed
      const server = currentServer ?? (await initialServer)
      return server.handle(request)
    }
  }
}

export async function forwardMutation(
  request: Request,
  cms: CMS,
  apiKey: string
): Promise<Response | undefined> {
  // The app ran its hooks and sent the mutation back to commit here.
  if (request.headers.has(forwardedMutationHeader)) return
  return forwardToApp(request, cms, apiKey)
}

/**
 * Sends a request on to the handler of the app, which the dashboard reaches
 * through the app. Undefined when the request did not come through it.
 */
async function forwardToApp(
  request: Request,
  cms: CMS,
  apiKey: string
): Promise<Response | undefined> {
  const origin = appOrigin(request, cms)
  if (!origin) return
  const source = new URL(request.url)
  const target = forwardedHandlerUrl(
    Config.handlerUrl(cms.config),
    origin,
    source.search
  )
  const headers = new Headers(request.headers)
  for (const name of hopByHopHeaders) headers.delete(name)
  headers.set(developmentKeyHeader, apiKey)
  const init: RequestInit & {duplex: 'half'} = {
    method: request.method,
    headers,
    body: request.body,
    signal: request.signal,
    duplex: 'half'
  }
  const response = await fetch(new Request(target, init))
  // fetch decoded the body, but kept the headers of the encoded one, which
  // browsers fail to decode again
  const answer = new Headers(response.headers)
  answer.delete('content-encoding')
  answer.delete('content-length')
  return new Response(response.body ?? undefined, {
    status: response.status,
    statusText: response.statusText,
    headers: answer
  })
}

function forwardedHandlerUrl(
  handlerUrl: string,
  origin: string,
  search: string
): URL {
  const pathname = new URL(handlerUrl, origin).pathname
  const target = new URL(pathname, origin)
  target.search = search
  return target
}

const hopByHopHeaders = [
  'connection',
  'content-length',
  'expect',
  'host',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade'
]

function firstHeaderValue(value: string | null): string | undefined {
  return value?.split(',')[0]?.trim() || undefined
}

/**
 * Where the app is that a request came through. The forwarded host is not
 * trusted: requests are sent on with the api key, also those of visitors
 * that upload a file to a form.
 */
function appOrigin(request: Request, cms: CMS): string | undefined {
  const forwarded = forwardedRequestOrigin(request)
  if (!forwarded) return
  const configured =
    URL.parse(Config.handlerUrl(cms.config))?.origin ??
    URL.parse(Config.baseUrl(cms.config, 'development') ?? '')?.origin
  if (configured) return configured
  // Without a baseUrl the app is taken to run on this machine
  const {hostname} = new URL(forwarded)
  return loopback.has(hostname) || hostname.endsWith('.localhost')
    ? forwarded
    : undefined
}

const loopback = new Set(['localhost', '127.0.0.1', '[::1]'])

function forwardedRequestOrigin(request: Request): string | undefined {
  const host = firstHeaderValue(request.headers.get('x-forwarded-host'))
  if (!host) return
  const protocol =
    firstHeaderValue(request.headers.get('x-forwarded-proto')) ?? 'http'
  const normalizedProtocol = protocol.endsWith(':') ? protocol : `${protocol}:`
  return `${normalizedProtocol}//${host}`
}

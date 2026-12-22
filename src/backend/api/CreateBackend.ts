import {SubmissionStore} from './SubmissionStore.js'
import type {Config} from '#/core/Config.js'
import type {RemoteConnection, RequestContext} from '#/core/Connection.js'
import {assert} from '#/core/util/Assert.js'
import type {DatabaseSync} from 'node:sqlite'
import * as driver from 'rado/driver'
import {BasicAuth} from './BasicAuth.js'
import {isBlobStore, storedBlobs, storedWrites} from './BlobStore.js'
import {DatabaseApi} from './DatabaseApi.js'
import {GithubApi, type GithubOptions} from './GithubApi.js'
import {OAuth2, type OAuth2Options} from './OAuth2.js'
import {S3Uploads, type S3UploadsOptions} from './S3Uploads.js'

export type BackendPart =
  | Partial<RemoteConnection>
  | ((
      context: RequestContext,
      config: Config
    ) => Partial<RemoteConnection> | Array<Partial<RemoteConnection>>)

export interface BackendFactory {
  (context: RequestContext, config: Config): RemoteConnection
}

export type AvailableDrivers =
  | 'd1'
  | 'mysql2'
  | '@neondatabase/serverless'
  | '@vercel/postgres'
  | 'pg'
  | '@electric-sql/pglite'
  | 'sql.js'
  | '@libsql/client'
  | 'node:sqlite'

type DatabaseClient<Driver extends AvailableDrivers> = Parameters<
  (typeof driver)[Driver]
>[0]
type DatabaseOption<Driver extends AvailableDrivers> = {
  driver: Driver
  client: DatabaseClient<Driver>
}

export type DatabaseDeclaration =
  | DatabaseOption<'d1'>
  | DatabaseOption<'mysql2'>
  | DatabaseOption<'@neondatabase/serverless'>
  | DatabaseOption<'@vercel/postgres'>
  | DatabaseOption<'pg'>
  | DatabaseOption<'@electric-sql/pglite'>
  | DatabaseOption<'sql.js'>
  | DatabaseOption<'@libsql/client'>
  // The client type rado declares lags behind the one of Node
  | {driver: 'node:sqlite'; client: DatabaseSync}

export interface BackendOptions {
  auth?(username: string, password: string): boolean | Promise<boolean>
  oauth2?: OAuth2Options
  database: DatabaseDeclaration
  github: GithubOptions
  uploads?: {
    s3: S3UploadsOptions
  }
}

export function backendFromOptions(options: BackendOptions): BackendFactory {
  const db = driver[options.database.driver](options.database.client)
  return (context, config) => {
    const ghApi = new GithubApi(options.github)
    const dbApi = new DatabaseApi(context, {db})
    const uploadsApi = options.uploads?.s3
      ? new S3Uploads(options.uploads.s3, config.maxUploadSize)
      : undefined
    assert(options.oauth2 ?? options.auth, 'No auth method provided')
    const auth = options.oauth2
      ? new OAuth2(context, config, options.oauth2)
      : new BasicAuth(context, options.auth!)
    const submissions = new SubmissionStore({db})
    return composeBackend(ghApi, dbApi, submissions, uploadsApi ?? {}, auth)
  }
}

export function createBackend(...parts: Array<BackendPart>): BackendFactory {
  return (context, config) => {
    return composeBackend(
      ...parts.flatMap(part =>
        typeof part === 'function' ? part(context, config) : [part]
      )
    )
  }
}

export function composeBackend(
  ...impl: Array<Partial<RemoteConnection>>
): RemoteConnection {
  const hasMethod = (name: keyof RemoteConnection): boolean => {
    return impl.some(i => typeof i[name] === 'function')
  }
  const fallback: Partial<RemoteConnection> = {
    async enrichUser(user) {
      return user
    },
    async capabilities() {
      return {
        users: hasMethod('listUsers'),
        shares: hasMethod('storeShare')
      }
    }
  }
  const reversed = [...impl].reverse().concat(fallback)
  const call = (name: keyof RemoteConnection): any => {
    const use = reversed.find(i => name in i)
    return use
      ? use[name]!.bind(use)
      : () => {
          throw new Error(`Backend does not implement ${name}`)
        }
  }
  // Left out when no part implements it, so the handler can tell
  const optional = (name: keyof RemoteConnection) =>
    hasMethod(name) ? call(name) : undefined
  // A part that stores blobs, such as the database, answers the blobs it
  // has before the remote is asked, and keeps what is fetched or committed.
  const blobStore = impl.find(isBlobStore)
  return {
    authenticate: call('authenticate'),
    verify: call('verify'),
    capabilities: call('capabilities'),
    getTreeIfDifferent: call('getTreeIfDifferent'),
    getBlobs: blobStore
      ? storedBlobs(blobStore, call('getBlobs'))
      : call('getBlobs'),
    write: blobStore ? storedWrites(blobStore, call('write')) : call('write'),
    revisions: call('revisions'),
    revisionData: call('revisionData'),
    getDraft: call('getDraft'),
    storeDraft: call('storeDraft'),
    prepareUpload: call('prepareUpload'),
    handleUpload: call('handleUpload'),
    previewUpload: call('previewUpload'),
    enrichUser: call('enrichUser'),
    listUsers: call('listUsers'),
    createUser: call('createUser'),
    updateUser: call('updateUser'),
    removeUser: call('removeUser'),
    storeSubmission: call('storeSubmission'),
    listSubmissions: call('listSubmissions'),
    updateSubmission: call('updateSubmission'),
    deleteSubmission: call('deleteSubmission'),
    notifiedSubmission: call('notifiedSubmission'),
    retainSubmissions: call('retainSubmissions'),
    purgeSubmissions: call('purgeSubmissions'),
    recentActivity: call('recentActivity'),
    storeFormFile: call('storeFormFile'),
    formFiles: call('formFiles'),
    attachFormFiles: call('attachFormFiles'),
    readFormFile: call('readFormFile'),
    logScheduleRun: optional('logScheduleRun'),
    lastScheduleRun: optional('lastScheduleRun'),
    getShare: optional('getShare'),
    findShare: optional('findShare'),
    storeShare: optional('storeShare'),
    removeShare: optional('removeShare')
  }
}

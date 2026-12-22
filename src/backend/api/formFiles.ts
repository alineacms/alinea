import type {FormFileStorage} from '#/core/Forms.js'
import {type S3UploadsOptions, presignS3Url, s3ObjectUrl} from './S3Uploads.js'

export type {FormFileStorage} from '#/core/Forms.js'

/** How long the handler takes to read, write or remove a file */
const requestLifetime = 60
/** As long as the ticket of the upload, see `prepareUpload` */
const uploadLifetime = 15 * 60

export interface S3FormFilesOptions extends Pick<
  S3UploadsOptions,
  | 'bucket'
  | 'region'
  | 'accessKeyId'
  | 'secretAccessKey'
  | 'sessionToken'
  | 'endpoint'
  | 'forcePathStyle'
> {
  /** Put before the key of each file, eg. `form-files/` */
  prefix?: string
}

/**
 * Keeps the files visitors upload to forms in an S3 bucket, or one that
 * speaks S3 such as R2. Use a private bucket: visitors upload to it and
 * editors download from it with urls the handler signs. Its CORS rules must
 * allow PUT from the site with the headers content-type and if-none-match.
 */
export function s3(options: S3FormFilesOptions): FormFileStorage {
  const objectUrl = (key: string) =>
    s3ObjectUrl(options, `${options.prefix ?? ''}${key}`)
  async function request(
    method: 'GET' | 'PUT' | 'DELETE',
    key: string,
    init?: RequestInit
  ): Promise<Response> {
    const url = await presignS3Url({
      ...options,
      method,
      url: objectUrl(key),
      expiresIn: requestLifetime
    })
    return fetch(url, {...init, method})
  }
  return {
    async uploadUrl(key, size) {
      // The url can be used until it expires, as a conditional write it can
      // not replace the file once it was checked
      const headers = {'if-none-match': '*'}
      const url = await presignS3Url({
        ...options,
        method: 'PUT',
        url: objectUrl(key),
        expiresIn: uploadLifetime,
        headers: {...headers, 'content-length': String(size)}
      })
      return {url, headers}
    },
    async downloadUrl(key, name) {
      const url = objectUrl(key)
      url.searchParams.set(
        'response-content-disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent(name)}`
      )
      return presignS3Url({
        ...options,
        method: 'GET',
        url,
        expiresIn: requestLifetime
      })
    },
    async write(key, content, type) {
      const response = await request('PUT', key, {
        body: new Uint8Array(content),
        headers: {'content-type': type || 'application/octet-stream'}
      })
      if (!response.ok)
        throw new Error(`Could not store ${key}: ${response.status}`)
    },
    async read(key) {
      const response = await request('GET', key)
      if (response.status === 404) return undefined
      if (!response.ok)
        throw new Error(`Could not read ${key}: ${response.status}`)
      return new Uint8Array(await response.arrayBuffer())
    },
    async remove(keys) {
      await Promise.all(
        keys.map(async key => {
          const response = await request('DELETE', key)
          if (!response.ok)
            throw new Error(`Could not remove ${key}: ${response.status}`)
        })
      )
    }
  }
}

interface SupabaseResult<T> {
  data: T | null
  error: unknown
}

/** A bucket of the Supabase client, `supabase.storage.from('form-files')` */
export interface SupabaseFormFilesBucket {
  upload(
    path: string,
    body: Uint8Array,
    options?: {contentType?: string}
  ): PromiseLike<SupabaseResult<unknown>>
  download(path: string): PromiseLike<SupabaseResult<Blob>>
  remove(paths: Array<string>): PromiseLike<SupabaseResult<unknown>>
  createSignedUploadUrl(
    path: string
  ): PromiseLike<SupabaseResult<{signedUrl: string}>>
  createSignedUrl(
    path: string,
    expiresIn: number,
    options: {download: string}
  ): PromiseLike<SupabaseResult<{signedUrl: string}>>
}

/**
 * Keeps the files visitors upload to forms in a private Supabase Storage
 * bucket, eg. `formFiles.supabase(supabase.storage.from('form-files'))`
 */
export function supabase(bucket: SupabaseFormFilesBucket): FormFileStorage {
  return {
    // A signed upload url does not replace a file that exists
    async uploadUrl(key) {
      const {data, error} = await bucket.createSignedUploadUrl(key)
      if (!data) throw error
      return {url: data.signedUrl}
    },
    async downloadUrl(key, name) {
      const {data, error} = await bucket.createSignedUrl(key, requestLifetime, {
        download: name
      })
      if (!data) throw error
      return data.signedUrl
    },
    async write(key, content, type) {
      const {error} = await bucket.upload(key, content, {contentType: type})
      if (error) throw error
    },
    async read(key) {
      const {data} = await bucket.download(key)
      return data ? new Uint8Array(await data.arrayBuffer()) : undefined
    },
    async remove(keys) {
      const {error} = await bucket.remove(keys)
      if (error) throw error
    }
  }
}

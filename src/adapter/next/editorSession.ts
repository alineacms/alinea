import {sign, verify} from '#/core/util/JWT.js'
import {isRecord} from '#/core/util/Objects.js'

/**
 * Draft mode is turned on by a preview from the dashboard and by a share
 * link alike. This cookie, set once a preview token checks out, tells the
 * editor apart: only their renders show all drafts.
 */
export const editorCookieName = '@a/e'

const editorSessionLifetime = 24 * 60 * 60

/** Mirrors the draft mode cookie of Next, which previews in iframes need */
export const editorCookieOptions = {
  httpOnly: true,
  path: '/',
  sameSite: process.env.NODE_ENV === 'development' ? 'lax' : 'none',
  secure: process.env.NODE_ENV !== 'development'
} as const

export function signEditorSession(secret: string): Promise<string> {
  const issuedAt = Math.floor(Date.now() / 1000)
  return sign(
    {purpose: 'editor', iat: issuedAt, exp: issuedAt + editorSessionLifetime},
    secret
  )
}

export async function isEditorSession(
  token: string | undefined,
  secret: string
): Promise<boolean> {
  if (!token) return false
  const payload = await verify(token, secret).catch(() => undefined)
  return isRecord(payload) && payload.purpose === 'editor'
}

import {cms} from '@/cms'
import {createHandler} from 'alinea/next'
import {DatabaseSync} from 'node:sqlite'

const handler = createHandler({
  cms,
  beforeCommit: hook('beforeCommit'),
  afterCommit: hook('afterCommit'),
  forms: {
    // Submissions of forms are kept in a SQLite file next to this app
    database: {
      driver: 'node:sqlite',
      client: new DatabaseSync('.forms.sqlite')
    },
    // Who sends answers, to limit how often one visitor does. Use a header
    // your host sets: a visitor can send x-forwarded-for themselves when
    // nothing in front of the site replaces it.
    visitor: request => request.headers.get('x-real-ip'),
    mailer: hook('forms.mailer'),
    onSubmit: hook('forms.onSubmit')
  }
})

export const GET = handler
export const POST = handler

function hook(name: string) {
  return (input: unknown) => console.log(`Hook triggered: ${name}`, input)
}

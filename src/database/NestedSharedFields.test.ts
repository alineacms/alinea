import {createCMS} from '#/core.js'
import {WriteablePolicy} from '#/core/Role.js'
import {getScope} from '#/core/Scope.js'
import {MemorySource} from '#/core/source/MemorySource.js'
import {Config, Field} from '#/index.js'
import {suite} from '@alinea/suite'
import {EntryStore} from './EntryStore.js'

const test = suite(import.meta)

const Page = Config.type('Page', {
  fields: {
    title: Field.text('Title'),
    path: Field.path('Path'),
    settings: Field.object('Settings', {
      fields: {
        keep: Field.text('Keep', {shared: true}),
        message: Field.text('Message')
      }
    })
  }
})

const cms = createCMS({
  schema: {Page},
  workspaces: {
    main: Config.workspace('Main', {
      source: 'content',
      roots: {
        pages: Config.root('Pages', {
          contains: ['Page'],
          i18n: {locales: ['en', 'nl']}
        })
      }
    })
  }
})

async function createDb() {
  const db = await EntryStore.memory(cms.config, new MemorySource())
  await db.sync()
  await db.mutate([
    {
      op: 'create',
      id: 'page',
      type: 'Page',
      locale: 'en',
      workspace: 'main',
      root: 'pages',
      data: {title: 'Page', settings: {keep: '30', message: 'Thanks'}}
    }
  ])
  return db
}

function settings(db: EntryStore, locale: string) {
  return db.first({id: 'page', locale, select: Page.settings})
}

test('a translation takes the shared fields of an object it leaves out', async () => {
  const db = await createDb()
  await db.mutate([
    {
      op: 'create',
      id: 'page',
      type: 'Page',
      locale: 'nl',
      data: {title: 'Pagina', settings: {message: 'Bedankt'}}
    }
  ])
  test.equal(await settings(db, 'nl'), {keep: '30', message: 'Bedankt'})
})

test('a shared field in an object is written into every language', async () => {
  const db = await createDb()
  await db.mutate([
    {
      op: 'create',
      id: 'page',
      type: 'Page',
      locale: 'nl',
      data: {title: 'Pagina', settings: {keep: '30', message: 'Bedankt'}}
    }
  ])
  await db.mutate([
    {
      op: 'update',
      id: 'page',
      locale: 'en',
      status: 'published',
      set: {settings: {keep: '90', message: 'Thank you'}}
    }
  ])
  // Each language keeps its own message
  test.equal(await settings(db, 'en'), {keep: '90', message: 'Thank you'})
  test.equal(await settings(db, 'nl'), {keep: '90', message: 'Bedankt'})
})

test('a translator cannot change a shared field in an object of other languages', async () => {
  const db = await createDb()
  const policy = new WriteablePolicy(getScope(cms.config))
  policy.set(
    {allow: {read: true}},
    {locale: 'nl', allow: {create: true, update: true, publish: true}}
  )
  const translate = (keep: string) =>
    db.request(
      [
        {
          op: 'create',
          id: 'page',
          type: 'Page',
          locale: 'nl',
          data: {title: 'Pagina', settings: {keep, message: 'Bedankt'}}
        }
      ],
      policy
    )
  // The same value leaves the english version alone
  await translate('30')
  let error: Error | undefined
  try {
    await translate('90')
  } catch (cause) {
    error = cause as Error
  }
  test.is(error?.message, 'Permission denied')
})

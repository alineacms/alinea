import {createCMS, Entry} from '#/core.js'
import {EntryConflictError} from '#/core/db/EntryConflictError.js'
import {ListRow} from '#/core/ListRow.js'
import {MediaFile} from '#/core/media/MediaTypes.js'
import {MemorySource} from '#/core/source/MemorySource.js'
import {isRecord} from '#/core/util/Objects.js'
import type {MetadataAlias} from '#/field/metadata/MetadataAliases.js'
import {Config, Edit, Field} from '#/index.js'
import {createEntrySource} from '#test/EntryFixture.js'
import {suite} from '@alinea/suite'
import {EntryStore} from './EntryStore.js'

const test = suite(import.meta)

const Page = Config.type('Page', {
  fields: {
    title: Field.text('Title'),
    path: Field.path('Path')
  }
})

const DocumentPage = Config.document('Document page', {
  contains: ['DocumentPage'],
  fields: {}
})

const cms = createCMS({
  schema: {Page},
  workspaces: {
    main: Config.workspace('Main', {
      source: 'content',
      roots: {
        pages: Config.root('Pages', {
          contains: ['Page']
        }),
        docs: Config.root('Docs', {
          contains: ['Page']
        }),
        media: Config.media({
          contains: ['MediaFile']
        })
      }
    })
  }
})

const documentCms = createCMS({
  schema: {DocumentPage},
  workspaces: {
    main: Config.workspace('Main', {
      source: 'content',
      roots: {
        pages: Config.root('Pages', {
          contains: ['DocumentPage']
        }),
        docs: Config.root('Docs', {
          contains: ['DocumentPage']
        })
      }
    })
  }
})

function alias(url: string): MetadataAlias {
  return {
    [ListRow.id]: `alias-${url}`,
    [ListRow.index]: 'a0',
    [ListRow.type]: 'alias',
    url
  }
}

function metadata(urls: Array<string>) {
  return {
    title: '',
    description: '',
    aliases: urls.map(alias),
    openGraph: {
      image: null,
      title: '',
      description: ''
    },
    createdAt: null,
    createdBy: {name: '', email: ''},
    updatedAt: null,
    updatedBy: {name: '', email: ''}
  }
}

function pageData(title: string, path: string, urls: Array<string>) {
  return {title, path, metadata: metadata(urls)}
}

function mediaFileData(title: string, path: string, aliases: Array<string>) {
  return {
    title,
    path,
    metadata: {
      aliases: aliases.map(alias)
    },
    location: `/${path}.jpg`,
    extension: '.jpg',
    size: 1024,
    hash: `${path}-hash`
  }
}

test('create fills document metadata defaults around explicit values', async () => {
  const db = await createDocumentDb()
  const aliases = Edit.list(DocumentPage.metadata.aliases)
    .add('alias', {url: '/previous'})
    .value()
  const entry = await db.create({
    type: DocumentPage,
    set: {
      title: 'Document',
      metadata: {aliases}
    }
  })

  const {createdAt} = entry.metadata
  test.ok(typeof createdAt === 'number')
  test.equal(entry.metadata, {
    title: '',
    description: '',
    aliases,
    openGraph: {
      image: null,
      title: '',
      description: ''
    },
    createdAt,
    createdBy: {name: '', email: ''},
    updatedAt: createdAt,
    updatedBy: {name: '', email: ''}
  })
})

async function createDb() {
  const source = await createEntrySource(cms.config, [
    {
      id: 'one',
      type: 'Page',
      index: 'a1',
      root: 'pages',
      path: 'one',
      data: {
        title: 'One',
        metadata: metadata(['/old-one'])
      }
    }
  ])
  const db = await EntryStore.memory(cms.config, source)
  await db.sync()
  return db
}

async function createEmptyDb() {
  const db = await EntryStore.memory(cms.config, new MemorySource())
  await db.sync()
  return db
}

async function createDocumentDb() {
  const db = await EntryStore.memory(documentCms.config, new MemorySource())
  await db.sync()
  return db
}

test('saving an existing entry records an update', async () => {
  const db = await createDb()
  const save = (id: string, title: string) =>
    db.request([
      {
        op: 'create',
        id,
        type: 'Page',
        locale: null,
        workspace: 'main',
        root: 'pages',
        status: 'draft',
        overwrite: true,
        data: {title, path: title.toLowerCase()}
      }
    ])
  test.equal((await save('one', 'One')).description, '(update) One')
  test.equal((await save('two', 'Two')).description, '(create) Two')
})

test('assigns distinct order indexes to entries created in one batch', async () => {
  const db = await createEmptyDb()

  await db.mutate([
    {
      op: 'create',
      id: 'batch-entry-0',
      type: 'Page',
      locale: null,
      root: 'pages',
      data: {title: 'Entry 0'}
    },
    {
      op: 'create',
      id: 'batch-entry-1',
      type: 'Page',
      locale: null,
      root: 'pages',
      data: {title: 'Entry 1'}
    }
  ])

  const first = await db.first({
    id: 'batch-entry-0',
    status: 'all',
    select: {index: Entry.index}
  })
  const second = await db.first({
    id: 'batch-entry-1',
    status: 'all',
    select: {index: Entry.index}
  })
  if (!first || !second) throw new Error('Expected both batch entries')
  test.ok(first.index !== second.index)
  test.ok(first.index < second.index)
})

test('create places entries first or last among their siblings', async () => {
  const db = await createEmptyDb()
  const create = (title: string, insertOrder?: 'first' | 'last') => ({
    op: 'create' as const,
    id: `order-${title}`,
    type: 'Page',
    locale: null,
    root: 'pages',
    insertOrder,
    data: {title}
  })
  await db.mutate([create('b'), create('c')])
  await db.mutate([create('a', 'first'), create('d', 'last')])
  await db.mutate([create('0', 'first')])

  const titles = await db.find({
    root: 'pages',
    status: 'all',
    select: Entry.title
  })
  test.equal(titles, ['0', 'a', 'b', 'c', 'd'])
})

test('create suffixes a path taken by siblings at the same location', async () => {
  const db = await createEmptyDb()
  const create = (id: string, root: string, path: string) => ({
    op: 'create' as const,
    id,
    type: 'Page',
    locale: null,
    root,
    data: {title: id, path}
  })
  await db.mutate([
    create('taken', 'pages', 'same'),
    create('taken-1', 'pages', 'same-1'),
    create('taken-2', 'pages', 'same-2'),
    create('longer', 'pages', 'samesame'),
    create('elsewhere', 'docs', 'same-3')
  ])
  await db.mutate([create('new', 'pages', 'same')])

  const created = await db.first({
    id: 'new',
    status: 'all',
    select: Entry.path
  })
  test.is(created, 'same-3')
})

test('resolves path collisions sequentially within one batch', async () => {
  const db = await createEmptyDb()
  await db.mutate([
    {
      op: 'create',
      id: 'batch-path-0',
      type: 'Page',
      locale: null,
      root: 'pages',
      data: {title: 'Entry 0', path: 'first'}
    },
    {
      op: 'create',
      id: 'batch-path-1',
      type: 'Page',
      locale: null,
      root: 'pages',
      data: {title: 'Entry 1', path: 'second'}
    }
  ])

  await db.mutate([
    {
      op: 'update',
      id: 'batch-path-0',
      locale: null,
      status: 'published',
      set: {path: 'same'}
    },
    {
      op: 'update',
      id: 'batch-path-1',
      locale: null,
      status: 'published',
      set: {path: 'same'}
    }
  ])

  const first = await db.first({
    id: 'batch-path-0',
    status: 'all',
    select: {path: Entry.path}
  })
  const second = await db.first({
    id: 'batch-path-1',
    status: 'all',
    select: {path: Entry.path}
  })
  test.is(first?.path, 'same')
  test.is(second?.path, 'same-1')
})

function aliasUrls(value: unknown): Array<string> {
  if (!Array.isArray(value)) return []
  return value.flatMap(alias => {
    if (!isRecord(alias)) return []
    const url = alias.url
    return typeof url === 'string' ? [url] : []
  })
}

test('url aliases are not checked for uniqueness across entries', async () => {
  const db = await createDb()
  const page = (
    root: string,
    status: 'draft' | 'published',
    urls: Array<string>
  ) => db.create({type: Page, root, status, set: pageData('Two', 'two', urls)})
  const file = (path: string) =>
    db.create({
      type: MediaFile,
      root: 'media',
      status: 'published',
      set: mediaFileData(path, path, ['/old-file'])
    })
  // Aliases of another entry, of its url, repeated and in another root
  const draft = await page('pages', 'draft', ['/old-one', '/one', '/x', '/x'])
  await db.publish({id: draft._id, status: 'draft'})
  const docs = await page('docs', 'published', ['/old-one'])
  const first = await file('one')
  await file('two')
  test.is(await db.first({url: '/one', select: Entry.id}), 'one')
  const owner = (root: string, alias: string) =>
    db.first({root, alias, select: Entry.id})
  test.is(await owner('pages', '/old-one'), 'one')
  test.is(await owner('docs', '/old-one'), docs._id)
  test.is(await owner('media', '/old-file'), first._id)
})

test('blocks duplicate MediaFile URLs across media roots', async () => {
  const mediaCms = createCMS({
    schema: {},
    workspaces: {
      main: Config.workspace('Main', {
        source: 'content',
        roots: {
          first: Config.media(),
          second: Config.media()
        }
      })
    }
  })
  const db = await EntryStore.memory(mediaCms.config, new MemorySource())
  await db.sync()
  await db.create({
    type: MediaFile,
    root: 'first',
    set: mediaFileData('Image', 'image', [])
  })

  await test.throws(
    () =>
      db.create({
        type: MediaFile,
        root: 'second',
        set: mediaFileData('Image', 'image', [])
      }),
    'URL "/admin/file/image.jpg" is already defined'
  )
})

test('mediaUrl prefixes disambiguate duplicate MediaFile URLs', async () => {
  const mediaCms = createCMS({
    schema: {},
    workspaces: {
      main: Config.workspace('Main', {
        source: 'content/main',
        mediaUrl: 'company-a',
        roots: {
          media: Config.media()
        }
      }),
      secondary: Config.workspace('Secondary', {
        source: 'content/secondary',
        mediaUrl: 'company-b',
        roots: {
          media: Config.media()
        }
      })
    }
  })
  const db = await EntryStore.memory(mediaCms.config, new MemorySource())
  await db.sync()
  await db.create({
    type: MediaFile,
    workspace: 'main',
    set: mediaFileData('Image', 'image', [])
  })

  const secondary = await db.create({
    type: MediaFile,
    workspace: 'secondary',
    set: mediaFileData('Image', 'image', [])
  })

  test.is(secondary._url, '/admin/file/company-b/image.jpg')
})

const renamed = [
  {
    open: createDocumentDb,
    type: 'DocumentPage',
    root: 'pages',
    data: (path: string) => ({title: 'One', path}),
    url: (path: string) => `/${path}`
  },
  {
    open: createEmptyDb,
    type: 'MediaFile',
    root: 'media',
    data: (path: string) => mediaFileData('One', path, []),
    url: (path: string) => `/admin/file/${path}.jpg`
  }
]

test('update and publish keep the previous url as an alias', async () => {
  for (const {open, type, root, data, url} of renamed)
    for (const via of ['update', 'publish'] as const) {
      const db = await open()
      const create = (path: string, status: 'draft' | 'published') =>
        db.mutate([
          {
            op: 'create',
            id: 'entry',
            type,
            locale: null,
            root,
            status,
            overwrite: true,
            data: data(path)
          }
        ])
      await create('one', 'published')
      if (via === 'update')
        await db.mutate([
          {
            op: 'update',
            id: 'entry',
            locale: null,
            status: 'published',
            set: {path: 'two'}
          }
        ])
      else {
        await create('two', 'draft')
        await db.mutate([
          {op: 'publish', id: 'entry', locale: null, status: 'draft'}
        ])
      }
      const result = await db.get({
        id: 'entry',
        select: {url: Entry.url, aliases: Entry.aliases}
      })
      test.equal(
        {type, via, url: result.url, aliases: aliasUrls(result.aliases)},
        {type, via, url: url('two'), aliases: [url('one')]}
      )
    }
})

test('update does not add a MediaFile alias when its public URL is unchanged', async () => {
  const db = await createEmptyDb()
  const entry = await db.create({
    type: MediaFile,
    root: 'media',
    status: 'published',
    set: mediaFileData('One', 'one', [])
  })

  await db.update({
    type: MediaFile,
    id: entry._id,
    status: 'published',
    set: {location: '/replacement.jpg'}
  })

  // Files leave empty aliases out
  const aliases = await db.first({
    id: entry._id,
    select: Entry.aliases
  })
  test.equal(aliasUrls(aliases), [])
})

test('update preserves a MediaFile URL with an empty alias row', async () => {
  const db = await createEmptyDb()
  const emptyAlias = {
    ...alias(''),
    [ListRow.index]: ''
  }
  const data = mediaFileData('One', 'one', [])
  const entry = await db.create({
    type: MediaFile,
    root: 'media',
    status: 'published',
    set: {
      ...data,
      metadata: {
        ...data.metadata,
        aliases: [emptyAlias]
      }
    }
  })

  await db.update({
    type: MediaFile,
    id: entry._id,
    status: 'published',
    set: {path: 'two'}
  })

  const aliases = await db.get({
    id: entry._id,
    select: Entry.aliases
  })
  test.equal(aliasUrls(aliases), ['', '/admin/file/one.jpg'])
})

test('update removes a current MediaFile URL from legacy aliases', async () => {
  const source = await createEntrySource(cms.config, [
    {
      id: 'media-one',
      type: 'MediaFile',
      index: 'a1',
      root: 'media',
      path: 'one',
      data: {
        ...mediaFileData('One', 'one', []),
        aliases: [alias('/admin/file/two.jpg')]
      }
    }
  ])
  const db = await EntryStore.memory(cms.config, source)
  await db.sync()

  await db.update({
    type: MediaFile,
    id: 'media-one',
    status: 'published',
    set: {path: 'two'}
  })

  const aliases = await db.get({
    id: 'media-one',
    select: Entry.aliases
  })
  test.equal(aliasUrls(aliases), ['/admin/file/one.jpg'])
})

test('move preserves previous URLs for moved entries and children', async () => {
  const db = await createDocumentDb()
  const parent = await db.create({
    type: DocumentPage,
    root: 'pages',
    status: 'published',
    set: {title: 'Parent', path: 'parent'}
  })
  const target = await db.create({
    type: DocumentPage,
    root: 'pages',
    status: 'published',
    set: {title: 'Target', path: 'target'}
  })
  const child = await db.create({
    type: DocumentPage,
    root: 'pages',
    parentId: parent._id,
    status: 'published',
    set: {title: 'Child', path: 'child'}
  })

  await db.move({
    id: parent._id,
    target: target._id,
    dropPosition: 'on'
  })

  const movedParent = await db.get({
    id: parent._id,
    select: {
      url: Entry.url,
      aliases: Entry.aliases
    }
  })
  const movedChild = await db.get({
    id: child._id,
    select: {
      url: Entry.url,
      aliases: Entry.aliases
    }
  })
  test.is(movedParent.url, '/target/parent')
  test.equal(aliasUrls(movedParent.aliases), ['/parent'])
  test.is(movedChild.url, '/target/parent/child')
  test.equal(aliasUrls(movedChild.aliases), ['/parent/child'])
})

test('does not add URL aliases for types without metadata aliases', async () => {
  const db = await createEmptyDb()
  const entry = await db.create({
    type: Page,
    root: 'pages',
    status: 'published',
    set: {title: 'One', path: 'one'}
  })

  await db.update({
    type: Page,
    id: entry._id,
    status: 'published',
    set: {path: 'two'}
  })

  const aliases = await db.first({
    id: entry._id,
    select: Entry.aliases
  })
  test.is(aliases, undefined)
})

const localizedCms = createCMS({
  schema: {Page},
  workspaces: {
    main: Config.workspace('Main', {
      source: 'content/main',
      roots: {
        pages: Config.root('Pages', {contains: ['Page']})
      }
    }),
    international: Config.workspace('International', {
      source: 'content/international',
      roots: {
        articles: Config.root('Articles', {
          contains: ['Page'],
          i18n: {locales: ['en', 'nl']}
        })
      }
    })
  }
})

test('creates a translation in the root of its other locales', async () => {
  const db = await EntryStore.memory(localizedCms.config, new MemorySource())
  await db.sync()
  await db.mutate([
    {
      op: 'create',
      id: 'article',
      type: 'Page',
      locale: 'en',
      workspace: 'international',
      root: 'articles',
      data: {title: 'Article'}
    }
  ])
  // Saving a translation from the dashboard only passes id and locale
  await db.mutate([
    {
      op: 'create',
      id: 'article',
      type: 'Page',
      locale: 'nl',
      data: {title: 'Artikel'}
    }
  ])
  const translation = await db.first({
    id: 'article',
    locale: 'nl',
    status: 'all',
    select: {workspace: Entry.workspace, root: Entry.root}
  })
  test.equal(translation, {workspace: 'international', root: 'articles'})
})

test('publishing a translation under a new path leaves no draft behind', async () => {
  const db = await EntryStore.memory(localizedCms.config, new MemorySource())
  await db.sync()
  const create = (
    id: string,
    locale: string,
    status: 'draft' | 'published',
    title: string,
    parentId?: string
  ) =>
    db.mutate([
      {
        op: 'create',
        id,
        type: 'Page',
        locale,
        workspace: 'international',
        root: 'articles',
        parentId,
        status,
        overwrite: true,
        data: {title, path: title.toLowerCase()}
      }
    ])
  const nl = () =>
    db.find({
      id: 'article',
      locale: 'nl',
      status: 'all',
      select: {status: Entry.status, title: Entry.title, path: Entry.path}
    })
  await create('article', 'en', 'published', 'Article')
  // The translation starts as a copy of the source language, under its path
  await create('article', 'nl', 'draft', 'Article')
  await create('article', 'nl', 'published', 'Artikel')
  test.equal(await nl(), [
    {status: 'published', title: 'Artikel', path: 'artikel'}
  ])
  // A draft next to a published version with children
  await create('child', 'nl', 'published', 'Child', 'article')
  await create('article', 'nl', 'draft', 'Artikel')
  await create('article', 'nl', 'published', 'Nieuw')
  test.equal(await nl(), [{status: 'published', title: 'Nieuw', path: 'nieuw'}])
  const child = await db.first({
    id: 'child',
    locale: 'nl',
    status: 'all',
    select: {filePath: Entry.filePath, parentId: Entry.parentId}
  })
  test.equal(child, {
    filePath: 'international/articles/nl/nieuw/child.json',
    parentId: 'article'
  })
})

const localizedDocumentCms = createCMS({
  schema: {DocumentPage},
  workspaces: {
    main: Config.workspace('Main', {
      source: 'content',
      roots: {
        articles: Config.root('Articles', {
          contains: ['DocumentPage'],
          i18n: {locales: ['en', 'nl']}
        })
      }
    })
  }
})

async function createTranslatedDb(nlAliases: Array<string>) {
  const db = await EntryStore.memory(
    localizedDocumentCms.config,
    new MemorySource()
  )
  await db.sync()
  await db.mutate([
    {
      op: 'create',
      id: 'article',
      type: 'DocumentPage',
      locale: 'nl',
      root: 'articles',
      status: 'published',
      data: pageData('Artikel', 'artikel', nlAliases)
    }
  ])
  const translate = (enAliases: Array<string>, path = 'article') =>
    db.mutate([
      {
        op: 'create',
        id: 'article',
        type: 'DocumentPage',
        locale: 'en',
        status: 'published',
        data: pageData('Article', path, enAliases)
      }
    ])
  return {db, translate}
}

test('blocks a URL alias that another language of the entry also has', async () => {
  const {translate} = await createTranslatedDb(['/nl/oud-artikel'])
  await test.throws(
    () => translate(['/nl/oud-artikel']),
    'URL "/nl/oud-artikel" is already defined by the nl translation of this entry. Remove the URL alias "/nl/oud-artikel" from this translation.'
  )
})

test('blocks a URL alias that is the url of another language of the entry', async () => {
  const {translate} = await createTranslatedDb([])
  await test.throws(
    () => translate(['/nl/artikel']),
    'Remove the URL alias "/nl/artikel" from this translation.'
  )
})

test('blocks a url that is an alias of another language of the entry', async () => {
  const {translate} = await createTranslatedDb(['/en/article'])
  await test.throws(
    () => translate([]),
    'URL "/en/article" is already defined by the nl translation of this entry. Remove the URL alias "/en/article" from the nl translation of this entry.'
  )
})

test('translations keep URL aliases of their own', async () => {
  const {db, translate} = await createTranslatedDb(['/nl/oud-artikel'])
  await translate(['/en/old-article'])
  const aliases = await db.get({
    id: 'article',
    locale: 'en',
    select: Entry.aliases
  })
  test.equal(aliasUrls(aliases), ['/en/old-article'])
})

test('translations with URL aliases of their own publish again', async () => {
  const {db, translate} = await createTranslatedDb(['/nl/oud-artikel'])
  await translate(['/en/old-article'])
  for (const [locale, data] of [
    ['nl', pageData('Artikel', 'artikel', ['/nl/oud-artikel'])],
    ['en', pageData('Article', 'article', ['/en/old-article'])]
  ] as const)
    await db.mutate([
      {op: 'update', id: 'article', locale, status: 'published', set: data}
    ])
})

test('names the language an alias was copied into when publishing the one it belongs to', async () => {
  // Content from before translations stopped copying aliases: the nl alias
  // is in the en translation too
  const {db, translate} = await createTranslatedDb([])
  await translate(['/nl/oud-artikel'])
  await test.throws(
    () =>
      db.mutate([
        {
          op: 'update',
          id: 'article',
          locale: 'nl',
          status: 'published',
          set: pageData('Artikel', 'artikel', ['/nl/oud-artikel'])
        }
      ]),
    'Remove the URL alias "/nl/oud-artikel" from the en translation of this entry.'
  )
})

const DomainPage = Config.document('Domain page', {
  // Every language is served from its own domain
  entryUrl: ({parentPaths, path}) =>
    `/${parentPaths
      .concat(path)
      .filter(segment => segment !== 'index')
      .join('/')}`,
  fields: {}
})

test('translations share urls and aliases when the url has no locale', async () => {
  const domainCms = createCMS({
    schema: {DomainPage},
    workspaces: {
      main: Config.workspace('Main', {
        source: 'content',
        roots: {
          pages: Config.root('Pages', {
            contains: ['DomainPage'],
            i18n: {locales: ['en', 'nl']}
          })
        }
      })
    }
  })
  const db = await EntryStore.memory(domainCms.config, new MemorySource())
  await db.sync()
  for (const locale of ['nl', 'en'])
    await db.mutate([
      {
        op: 'create',
        id: 'home',
        type: 'DomainPage',
        locale,
        root: 'pages',
        status: 'published',
        data: pageData('Home', 'index', ['/welcome'])
      }
    ])
  const urls = await db.find({
    id: 'home',
    select: Entry.url,
    orderBy: {asc: Entry.locale}
  })
  test.equal(urls, ['/', '/'])
})

async function createRedirectDb(targetRoot = 'pages') {
  const db = await createDocumentDb()
  for (const [id, title, root] of [
    ['one', 'One', 'pages'],
    ['two', 'Two', targetRoot]
  ])
    await db.create({
      type: DocumentPage,
      id,
      root,
      status: 'published',
      set: {title, path: id}
    })
  const metadata = await db.get({id: 'two', select: Entry.data})
  const redirect = (url: string, removed?: string) => ({
    op: 'update' as const,
    id: 'two',
    locale: null,
    status: 'published' as const,
    set: {
      metadata: {
        ...metadata.metadata,
        aliases: Edit.list(DocumentPage.metadata.aliases)
          .add('alias', removed ? {url, removed} : {url})
          .value()
      }
    }
  })
  return {db, redirect}
}

test('an alias takes the url of an entry archived in the same commit', async () => {
  const {db, redirect} = await createRedirectDb()
  await db.mutate([{op: 'archive', id: 'one', locale: null}, redirect('/one')])
  test.is(await db.first({alias: '/one', select: Entry.id}), 'two')
  test.is(await db.first({url: '/one', select: Entry.id}), null)
  // The archived entry still gets its url back when it is published again
  await db.publish({id: 'one', locale: null, status: 'archived'})
  const restored = await db.first({url: '/one', select: Entry.id})
  test.is(restored, 'one')
  test.is(await db.first({alias: '/one', select: Entry.id}), 'two')
})

test('publishing an archived entry removes the redirect its archive left', async () => {
  for (const root of ['pages', 'docs']) {
    const {db, redirect} = await createRedirectDb(root)
    await db.mutate([
      {op: 'archive', id: 'one', locale: null},
      redirect('/one', 'one')
    ])
    await db.publish({id: 'one', locale: null, status: 'archived'})
    test.is(await db.first({url: '/one', select: Entry.id}), 'one')
    test.is(await db.first({alias: '/one', select: Entry.id}), null)
  }
})

test('another page at the url keeps the redirect', async () => {
  const {db, redirect} = await createRedirectDb()
  await db.mutate([
    {op: 'remove', id: 'one', locale: null},
    redirect('/one', 'one')
  ])
  await db.create({
    type: DocumentPage,
    id: 'three',
    root: 'pages',
    status: 'published',
    set: {title: 'Three', path: 'one'}
  })
  test.is(await db.first({url: '/one', select: Entry.id}), 'three')
  test.is(await db.first({alias: '/one', select: Entry.id}), 'two')
})

test('a new page can take the url a renamed page left', async () => {
  const db = await createDocumentDb()
  const news = await db.create({
    type: DocumentPage,
    root: 'pages',
    status: 'published',
    set: {title: 'News', path: 'news'}
  })
  await db.update({id: news._id, status: 'published', set: {path: 'blog'}})
  await db.create({
    type: DocumentPage,
    root: 'pages',
    status: 'published',
    set: {title: 'Latest', path: 'news'}
  })
  test.is(await db.first({alias: '/news', select: Entry.id}), news._id)
  test.is(await db.first({url: '/news', select: Entry.title}), 'Latest')
})

test('an alias takes the url of an entry deleted in the same commit', async () => {
  const {db, redirect} = await createRedirectDb()
  await db.mutate([{op: 'remove', id: 'one', locale: null}, redirect('/one')])
  test.is(await db.first({id: 'one', status: 'all'}), null)
  test.is(await db.first({alias: '/one', select: Entry.id}), 'two')
})

test('a redirect that fails leaves the archived entry in place', async () => {
  const {db, redirect} = await createRedirectDb()
  let error: unknown
  try {
    await db.mutate([
      {op: 'archive', id: 'one', locale: null},
      {...redirect('/one'), id: 'missing'}
    ])
  } catch (cause) {
    error = cause
  }
  test.is((error as Error)?.message, 'Entry not found: missing')
  const status = await db.first({
    id: 'one',
    status: 'all',
    select: Entry.status
  })
  test.is(status, 'published')
})

test('saves over the base version it started from', async () => {
  const db = await createDb()
  const base = await db.get({id: 'one', select: Entry.fileHash})
  await db.mutate([
    {
      op: 'create',
      id: 'one',
      type: 'Page',
      locale: null,
      status: 'draft',
      overwrite: true,
      base,
      data: {title: 'Draft'}
    }
  ])
  const draft = await db.get({
    id: 'one',
    status: 'draft',
    select: Entry.fileHash
  })
  await db.mutate([
    {
      op: 'update',
      id: 'one',
      locale: null,
      status: 'draft',
      base: draft,
      set: {title: 'Updated draft'}
    }
  ])
  const updated = await db.get({
    id: 'one',
    status: 'draft',
    select: Entry.fileHash
  })
  await db.mutate([
    {op: 'publish', id: 'one', locale: null, status: 'draft', base: updated}
  ])
  const title = await db.first({id: 'one', select: Entry.title})
  test.is(title, 'Updated draft')
})

test('rejects saves over a version saved meanwhile', async () => {
  const db = await createDb()
  const base = await db.get({id: 'one', select: Entry.fileHash})
  await db.update({type: Page, id: 'one', set: {title: 'Saved meanwhile'}})
  const current = await db.get({id: 'one', select: Entry.fileHash})
  const stale = [
    {
      op: 'create',
      id: 'one',
      type: 'Page',
      locale: null,
      overwrite: true,
      base,
      data: {title: 'Stale'}
    },
    {
      op: 'update',
      id: 'one',
      locale: null,
      status: 'published',
      base,
      set: {title: 'Stale'}
    }
  ] as const
  for (const mutation of stale) {
    const error = await db.mutate([mutation]).catch(error => error)
    test.ok(error instanceof EntryConflictError)
    test.equal(error.info, {entryId: 'one', locale: null, fileHash: current})
  }
  const title = await db.first({id: 'one', select: Entry.title})
  test.is(title, 'Saved meanwhile')
})

test('saves without a base over any version', async () => {
  const db = await createDb()
  await db.update({type: Page, id: 'one', set: {title: 'Saved meanwhile'}})
  await db.mutate([
    {
      op: 'create',
      id: 'one',
      type: 'Page',
      locale: null,
      overwrite: true,
      data: {title: 'Overwritten'}
    }
  ])
  const title = await db.first({id: 'one', select: Entry.title})
  test.is(title, 'Overwritten')
})

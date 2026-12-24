import type {LocalConnection} from '#/core/Connection.js'
import {IndexEvent} from '#/core/db/IndexEvent.js'
import {Entry} from '#/core/Entry.js'
import {createId} from '#/core/Id.js'
import {LocalDB} from '#/database/LocalDB.js'
import {MediaFile} from '#/core/media/MediaTypes.js'
import type {Type} from '#/core/Type.js'
import {Config, Edit, Field} from '#/index.js'
import {
  createDashboardAtomFixture,
  createDashboardStore,
  TestEvents
} from '#test/DashboardFixture.js'
import {expect, spyOn, test} from 'bun:test'
import {atom} from 'jotai'
import {type Activity, ActivityEvent} from '../boot/ActivityEvent.js'
import {PendingMutationError} from '../boot/PendingMutationError.js'
import {activityAtom} from './activity.js'
import {clientAtom, configAtom, eventsAtom} from './core.js'
import {EntryAtoms, entryAtoms, entryTranslations} from './entry.js'
import {userPolicyReadyAtom} from './user.js'
import {keptEditsAtom} from './version.js'

test('entry atoms only reload for matching index event ids', async () => {
  const {db, parent, child, store} = await createDashboardAtomFixture()
  const events = new TestEvents()
  store.set(eventsAtom, events)
  await store.get(userPolicyReadyAtom)
  const resolve = spyOn(db, 'resolve')
  const parentAtom = entryAtoms(parent._id)
  const childAtom = entryAtoms(child._id)
  const unsubscribeParent = store.sub(parentAtom, () => {})
  const unsubscribeChild = store.sub(childAtom, () => {})
  await Promise.all([store.get(parentAtom), store.get(childAtom)])
  resolve.mockClear()

  events.emit(
    new IndexEvent({op: 'index', sha: 'unrelated-sha', ids: ['unrelated']})
  )
  await Promise.resolve()
  expect(resolve).not.toHaveBeenCalled()

  events.emit(
    new IndexEvent({op: 'index', sha: 'parent-sha', ids: [parent._id]})
  )
  await store.get(parentAtom)
  await Promise.resolve()

  expect(resolve).toHaveBeenCalledTimes(3)
  expect(resolve.mock.calls[0][0]).toMatchObject({id: {in: [parent._id]}})
  expect(resolve.mock.calls[1][0]).toMatchObject({id: {in: [parent._id]}})
  expect(resolve.mock.calls[2][0]).toMatchObject({
    parentId: {in: [parent._id]}
  })

  unsubscribeParent()
  unsubscribeChild()
  resolve.mockRestore()
})

test('changes kept over a reload apply to what is saved now', async () => {
  const {parent, store} = await createDashboardAtomFixture()
  await store.get(userPolicyReadyAtom)
  const entry = await store.get(entryAtoms(parent._id))
  const locale = entry.locales(null)
  const saved = await store.get(locale.selectedEntry)
  // The title was edited when the path was another, saved since
  const checkpoint = {...saved.data, path: 'before'}
  store.set(keptEditsAtom, {
    entryId: parent._id,
    locale: null,
    checkpoint,
    edited: {...checkpoint, title: 'Kept title'}
  })
  const node = await store.get(locale.selectedNode)
  expect(store.get(node.value)).toMatchObject({
    title: 'Kept title',
    path: saved.path
  })
  expect(store.get(node.isDirty)).toBe(true)
})

test('changes kept over a reload of another entry are not applied', async () => {
  const {parent, store} = await createDashboardAtomFixture()
  await store.get(userPolicyReadyAtom)
  const entry = await store.get(entryAtoms(parent._id))
  const locale = entry.locales(null)
  const saved = await store.get(locale.selectedEntry)
  store.set(keptEditsAtom, {
    entryId: 'other',
    locale: null,
    checkpoint: saved.data,
    edited: {...saved.data, title: 'Kept title'}
  })
  const node = await store.get(locale.selectedNode)
  expect(store.get(node.isDirty)).toBe(false)
})

test('edit nodes preserve arbitrary JSON values', async () => {
  const Page = Config.document('Page', {
    fields: {
      title: Field.text('Title'),
      payload: Field.json<Record<string, boolean>>('Payload')
    }
  })
  const config = Config.create({
    schema: {Page},
    workspaces: {}
  })
  const payload = {__alinea_undefined_editor_value__: true}
  const selectedEntry: Entry = {
    active: true,
    childrenDir: '',
    data: {title: 'Entry', payload},
    fileHash: '',
    filePath: '',
    id: 'entry-id',
    index: 'a0',
    level: 0,
    locale: null,
    main: true,
    parentDir: '',
    parentId: null,
    parents: [],
    path: 'entry',
    root: 'pages',
    rowHash: '',
    searchableText: '',
    seeded: null,
    status: 'published',
    title: 'Entry',
    type: 'Page',
    url: '/entry',
    workspace: 'main'
  }
  const entryData = {
    id: selectedEntry.id,
    type: selectedEntry.type,
    parentId: selectedEntry.parentId,
    workspace: selectedEntry.workspace,
    root: selectedEntry.root,
    hasChildren: false,
    parents: [],
    entries: [selectedEntry]
  }
  const entryDataAtom = atom(entryData)
  const entry = new EntryAtoms(selectedEntry.id, entryDataAtom)
  const {store} = await createDashboardAtomFixture()
  store.set(configAtom, config)
  await store.get(userPolicyReadyAtom)

  const selectedNode = entry.locales(null).selectedNode
  const first = await store.get(selectedNode)
  const second = await store.get(selectedNode)
  const value = store.get(first.value) as Record<string, unknown>

  expect(second).toBe(first)
  expect(value.payload).toEqual(payload)

  store.set(entryDataAtom, {
    ...entryData,
    entries: [
      {
        ...selectedEntry,
        data: {...selectedEntry.data, payload: {updated: true}},
        fileHash: 'updated',
        rowHash: 'updated'
      }
    ]
  })
  // The edits are kept over a reload of the entry, saving rebases them
  const retained = await store.get(selectedNode)
  expect(retained).toBe(first)
})

test('untranslated entries can start with empty fields instead of copied content', async () => {
  const Page = Config.document('Page', {
    fields: {title: Field.text('Title'), body: Field.text('Body')}
  })
  const config = Config.create({
    schema: {Page},
    workspaces: {
      main: Config.workspace('Main', {
        source: '.',
        roots: {
          pages: Config.root('Pages', {
            contains: ['Page'],
            i18n: {locales: ['en', 'fr']}
          })
        }
      })
    }
  })
  const db = new LocalDB(config)
  await db.create({
    id: 'empty-translation-source',
    locale: 'en',
    root: 'pages',
    type: Page,
    set: {title: 'English title', body: 'English body'}
  })
  const store = createDashboardStore(config, db)
  await store.get(userPolicyReadyAtom)
  const entry = await store.get(entryAtoms('empty-translation-source'))
  const locale = entry.locales('fr')

  const copied = await store.get(locale.selectedNode)
  expect(store.get(copied.value)).toMatchObject({
    title: 'English title',
    body: 'English body'
  })

  store.set(locale.copyTranslationSource, false)
  const empty = await store.get(locale.selectedNode)
  expect(empty).not.toBe(copied)
  expect(store.get(empty.value)).not.toMatchObject({
    title: 'English title',
    body: 'English body'
  })

  store.set(locale.copyTranslationSource, true)
  const copiedAgain = await store.get(locale.selectedNode)
  expect(store.get(copiedAgain.value)).toMatchObject({
    title: 'English title',
    body: 'English body'
  })
})

test('untranslated entries started without copied content keep shared fields', async () => {
  const Page = Config.document('Page', {
    fields: {
      title: Field.text('Title'),
      body: Field.text('Body'),
      code: Field.text('Code', {shared: true})
    }
  })
  const config = translatedPathConfig(Page)
  const db = new LocalDB(config)
  await db.create({
    id: 'shared-translation-source',
    locale: 'en',
    root: 'pages',
    type: Page,
    set: {title: 'English title', body: 'English body', code: 'ABC'}
  })
  const store = createDashboardStore(config, db)
  await store.get(userPolicyReadyAtom)
  const entry = await store.get(entryAtoms('shared-translation-source'))
  const locale = entry.locales('fr')

  store.set(locale.copyTranslationSource, false)
  const node = await store.get(locale.selectedNode)
  expect(store.get(node.value)).toMatchObject({body: '', code: 'ABC'})

  store.set(node.field('title'), 'Titre français')
  await store.set(locale.saveTranslation, node)
  const saved = await db.find({
    select: {locale: Entry.locale, code: Page.code, body: Page.body},
    id: 'shared-translation-source',
    status: 'preferDraft'
  })
  expect(saved).toEqual(
    expect.arrayContaining([
      {locale: 'en', code: 'ABC', body: 'English body'},
      {locale: 'fr', code: 'ABC', body: ''}
    ])
  )
})

test('translations do not copy the URL aliases of their source', async () => {
  const Page = Config.document('Page', {fields: {}})
  const config = translatedPathConfig(Page)
  const db = new LocalDB(config)
  const source = await db.create({
    id: 'aliased-translation-source',
    locale: 'en',
    root: 'pages',
    type: Page,
    set: {title: 'English title'}
  })
  await db.update({
    id: source._id,
    locale: 'en',
    set: {
      metadata: {
        ...source.metadata,
        aliases: Edit.list(Page.metadata.aliases)
          .add('alias', {url: '/en/old'})
          .value()
      }
    }
  })
  const store = createDashboardStore(config, db)
  await store.get(userPolicyReadyAtom)
  const entry = await store.get(entryAtoms(source._id))
  const locale = entry.locales('fr')
  const node = await store.get(locale.selectedNode)
  expect(store.get(node.value)).toMatchObject({
    title: 'English title',
    metadata: {aliases: []}
  })
  store.set(node.field('title'), 'Titre français')
  await store.set(locale.saveTranslation, node)
  const aliases = await db.find({
    select: {locale: Entry.locale, aliases: Entry.aliases},
    id: source._id,
    status: 'preferDraft'
  })
  expect(aliases).toEqual(
    expect.arrayContaining([
      {locale: 'en', aliases: [expect.objectContaining({url: '/en/old'})]},
      {locale: 'fr', aliases: []}
    ])
  )
})

function translatedPathConfig(Page: Type) {
  return Config.create({
    schema: {Page},
    workspaces: {
      main: Config.workspace('Main', {
        source: '.',
        roots: {
          pages: Config.root('Pages', {
            contains: ['Page'],
            i18n: {locales: ['en', 'fr']}
          })
        }
      })
    }
  })
}

test('untranslated entries save the path of their translated title', async () => {
  const Page = Config.document('Page', {fields: {}})
  const config = translatedPathConfig(Page)
  const db = new LocalDB(config)
  await db.create({
    id: 'translated-path',
    locale: 'en',
    root: 'pages',
    type: Page,
    set: {title: 'English title', path: 'custom-english-path'}
  })
  const store = createDashboardStore(config, db)
  await store.get(userPolicyReadyAtom)
  const entry = await store.get(entryAtoms('translated-path'))
  const locale = entry.locales('fr')

  const node = await store.get(locale.selectedNode)
  expect(store.get(node.value)).toMatchObject({path: undefined})
  expect(store.get(locale.errors(node))).toEqual([])
  expect(store.get(node.isDirty)).toBe(false)

  // No path field view is mounted to follow the title
  store.set(node.field('title'), 'Titre français')
  await store.set(locale.saveTranslation, node)
  const path = await db.first({
    select: Entry.path,
    id: 'translated-path',
    locale: 'fr',
    status: 'preferDraft'
  })
  expect(path).toBe('titre-francais')
})

test('saves after a translation start from the saved translation', async () => {
  const Page = Config.document('Page', {
    fields: {summary: Field.text('Summary')}
  })
  const config = translatedPathConfig(Page)
  const db = new LocalDB(config)
  await db.create({
    id: 'translated',
    locale: 'en',
    root: 'pages',
    type: Page,
    set: {title: 'English title'}
  })
  const store = createDashboardStore(config, db)
  const events = new TestEvents()
  store.set(eventsAtom, events)
  await store.get(userPolicyReadyAtom)
  const entry = await store.get(entryAtoms('translated'))
  const unsubscribe = store.sub(entry.data, () => {})
  const locale = entry.locales('fr')
  const node = await store.get(locale.selectedNode)
  store.set(node.field('title'), 'Titre')
  await store.set(locale.saveTranslation, node)
  events.emit(new IndexEvent({op: 'index', sha: 'fr', ids: ['translated']}))
  while (store.get(locale.untranslated))
    await new Promise(resolve => setTimeout(resolve))
  // Another editor changes the translation
  await db.update({
    type: Page,
    id: 'translated',
    locale: 'fr',
    set: {summary: 'Their summary'}
  })

  store.set(node.field('title'), 'Mon titre')
  expect(await store.set(locale.publishEdits, node)).toBeTrue()
  const saved = await db.first({
    id: 'translated',
    locale: 'fr',
    select: {title: Page.title, summary: Page.summary}
  })
  expect(saved).toEqual({title: 'Mon titre', summary: 'Their summary'})
  unsubscribe()
})

test('untranslated entries follow the path source until the path is edited', async () => {
  const Page = Config.type('Page', {
    fields: {
      title: Field.text('Title'),
      name: Field.text('Name'),
      path: Field.path('Path', {from: 'name', required: true, hidden: true})
    }
  })
  const config = translatedPathConfig(Page)
  const db = new LocalDB(config)
  await db.create({
    id: 'named-path',
    locale: 'en',
    root: 'pages',
    type: Page,
    set: {title: 'English title', name: 'English name'}
  })
  const store = createDashboardStore(config, db)
  await store.get(userPolicyReadyAtom)
  const entry = await store.get(entryAtoms('named-path'))
  const locale = entry.locales('fr')
  const node = await store.get(locale.selectedNode)
  store.set(node.field('name'), 'Nom français')
  expect(await store.get(locale.previewEntryReady)).toMatchObject({
    path: 'nom-francais'
  })
  store.set(node.field('path'), 'eigen-pad')
  store.set(node.field('name'), 'Autre nom')
  await store.set(locale.saveTranslation, node)
  const path = await db.first({
    select: Entry.path,
    id: 'named-path',
    locale: 'fr',
    status: 'preferDraft'
  })
  expect(path).toBe('eigen-pad')
})

function linkedSourceData() {
  return {
    title: 'Nieuws',
    single: {
      _type: 'entry' as const,
      _id: 'single',
      _entry: 'news',
      _locale: 'nl'
    },
    many: [
      {
        _type: 'entry' as const,
        _id: 'row-1',
        _index: 'a0',
        _entry: 'news',
        _locale: 'nl'
      },
      {
        _type: 'entry' as const,
        _id: 'row-2',
        _index: 'a1',
        _entry: 'about',
        _locale: 'nl'
      }
    ],
    body: [
      {
        _type: 'paragraph' as const,
        content: [
          {
            _type: 'text' as const,
            text: 'Nieuws & events',
            marks: [
              {
                _type: 'link' as const,
                _id: 'mark-1',
                _link: 'entry' as const,
                _entry: 'news',
                _locale: 'nl'
              }
            ]
          }
        ]
      },
      {
        _type: 'image' as const,
        _id: 'image-1',
        _entry: 'media-1',
        _link: 'image' as const
      }
    ]
  }
}

test('copied translations link to translated entries', async () => {
  const Page = Config.document('Page', {
    fields: {
      title: Field.text('Title'),
      single: Field.entry('Single'),
      many: Field.entry.multiple('Many'),
      body: Field.richText('Body')
    }
  })
  const config = Config.create({
    schema: {Page},
    workspaces: {
      main: Config.workspace('Main', {
        source: '.',
        roots: {
          pages: Config.root('Pages', {
            contains: ['Page'],
            i18n: {locales: ['nl', 'fr']}
          })
        }
      })
    }
  })
  const db = new LocalDB(config)
  await db.create({
    id: 'news',
    locale: 'nl',
    root: 'pages',
    type: Page,
    set: {title: 'Nieuws & events'}
  })
  await db.create({
    id: 'news',
    locale: 'fr',
    root: 'pages',
    type: Page,
    set: {title: 'Actualités et événements'}
  })
  await db.create({
    id: 'about',
    locale: 'nl',
    root: 'pages',
    type: Page,
    set: {title: 'Over ons'}
  })
  const {title: _, ...set} = linkedSourceData()
  await db.create({
    id: 'home',
    locale: 'nl',
    root: 'pages',
    type: Page,
    set: {title: 'Home', ...set}
  })
  const store = createDashboardStore(config, db)
  await store.get(userPolicyReadyAtom)
  const entry = await store.get(entryAtoms('home'))
  const node = await store.get(entry.locales('fr').selectedNode)
  const value = store.get(node.value) as ReturnType<typeof linkedSourceData>

  expect(value.single).toMatchObject({_entry: 'news', _locale: 'fr'})
  expect(value.many).toMatchObject([
    {_entry: 'news', _locale: 'fr'},
    {_entry: 'about', _locale: 'nl'}
  ])
  expect(value.body[0].content![0].marks![0]).toMatchObject({
    _entry: 'news',
    _locale: 'fr'
  })
  const source = store.get(entry.data).entries.find(e => e.locale === 'nl')!
  expect(source.data.single).toMatchObject({_locale: 'nl'})
})

test('preloads linked rich text images without changing stored data', async () => {
  const Page = Config.document('Page', {
    fields: {body: Field.richText('Body')}
  })
  const config = Config.create({
    schema: {Page},
    baseUrl: 'http://localhost',
    workspaces: {
      main: Config.workspace('Main', {
        source: 'content',
        roots: {
          pages: Config.root('Pages', {contains: [Page]}),
          media: Config.media()
        }
      })
    }
  })
  const db = new LocalDB(config)
  await db.sync()
  await db.create({
    id: 'media-1',
    type: MediaFile,
    root: 'media',
    set: {
      title: 'Image',
      path: 'image',
      location: 'image.jpg',
      extension: '.jpg',
      hash: 'image-hash',
      alt: {en: 'Resolved alt text'}
    }
  })
  const created = await db.create({
    id: 'page-1',
    type: Page,
    root: 'pages',
    set: {
      title: 'Page',
      body: [
        {
          _type: 'image',
          _id: 'image-1',
          _entry: 'media-1',
          _link: 'image'
        }
      ]
    }
  })
  const selectedEntry = await db.get({id: created._id, select: Entry})
  const entryDataAtom = atom({
    id: selectedEntry.id,
    type: selectedEntry.type,
    parentId: selectedEntry.parentId,
    workspace: selectedEntry.workspace,
    root: selectedEntry.root,
    hasChildren: false,
    parents: [],
    entries: [selectedEntry]
  })
  const entry = new EntryAtoms(selectedEntry.id, entryDataAtom)
  const store = createDashboardStore(config, db)

  const images = await store.get(entry.locales(null).richTextImages)

  expect(images.get('media-1')).toEqual({
    src: 'http://localhost/admin/file/image.jpg?v=image-hash',
    alt: 'Resolved alt text'
  })
  expect(selectedEntry.data.body).toEqual([
    {
      _type: 'image',
      _id: 'image-1',
      _entry: 'media-1',
      _link: 'image'
    }
  ])
})

test('publishing reconciles transaction-generated media aliases immediately', async () => {
  const config = Config.create({
    schema: {},
    workspaces: {
      main: Config.workspace('Main', {
        source: 'content',
        roots: {
          media: Config.media({contains: ['MediaFile']})
        }
      })
    }
  })
  const db = new LocalDB(config)
  await db.sync()
  const created = await db.create({
    type: MediaFile,
    root: 'media',
    set: {
      title: 'File',
      path: 'original',
      metadata: {aliases: []},
      location: '/stored.jpg',
      extension: '.jpg',
      size: 1024,
      hash: 'file-hash'
    }
  })
  const store = createDashboardStore(config, db)
  await store.get(userPolicyReadyAtom)
  const entry = await store.get(entryAtoms(created._id))
  const locale = entry.locales(null)
  const node = await store.get(locale.selectedNode)
  store.set(node.field('path'), 'updated')

  const mutate = db.mutate.bind(db)
  let notifyStarted: () => void
  let releaseSave!: () => void
  const started = new Promise<void>(resolve => {
    notifyStarted = resolve
  })
  const blocked = new Promise<void>(resolve => {
    releaseSave = resolve
  })
  const mutateSpy = spyOn(db, 'mutate').mockImplementation(async mutations => {
    notifyStarted()
    await blocked
    return mutate(mutations)
  })

  const saving = store.set(locale.publishEdits, node)
  await started
  store.set(node.field('title'), 'Typed while saving')
  releaseSave()
  await saving
  mutateSpy.mockRestore()

  expect(store.get(node.value)).toMatchObject({
    title: 'Typed while saving',
    metadata: {aliases: [{url: '/admin/file/original.jpg'}]}
  })
  expect(store.get(node.isDirty)).toBeTrue()

  store.set(node.reset)
  expect(store.get(node.value)).toMatchObject({
    title: 'File',
    path: 'updated',
    metadata: {aliases: [{url: '/admin/file/original.jpg'}]}
  })
  expect(store.get(node.isDirty)).toBeFalse()
})

test('invalid fields are reported but do not block publishing', async () => {
  const Article = Config.document('Article', {
    fields: {
      summary: Field.text('Summary', {required: true}),
      notes: Field.text('Notes', {required: true, hidden: true})
    }
  })
  const config = Config.create({
    schema: {Article},
    enableDrafts: true,
    workspaces: {
      main: Config.workspace('Main', {
        source: 'content',
        roots: {pages: Config.root('Pages', {contains: ['Article']})}
      })
    }
  })
  const db = new LocalDB(config)
  await db.sync()
  const created = await db.create({
    type: Article,
    root: 'pages',
    set: {title: 'Article', summary: 'Summary'}
  })
  const store = createDashboardStore(config, db)
  await store.get(userPolicyReadyAtom)
  const entry = await store.get(entryAtoms(created._id))
  const locale = entry.locales(null)
  const node = await store.get(locale.selectedNode)
  expect(store.get(locale.errors(node))).toEqual([])

  store.set(node.field('summary'), '')
  expect(store.get(locale.errors(node))).toEqual([
    {path: ['summary'], labels: ['Summary'], message: 'Field is required'}
  ])
  // The editor chose to publish anyway
  await store.set(locale.publishEdits, node)
  const published = await db.first({
    id: created._id,
    status: 'published',
    select: Article.summary
  })
  expect(published).toBe('')
})

async function createConflictFixture() {
  const Article = Config.document('Article', {
    fields: {
      summary: Field.text('Summary'),
      body: Field.text('Body')
    }
  })
  const config = Config.create({
    schema: {Article},
    enableDrafts: true,
    workspaces: {
      main: Config.workspace('Main', {
        source: 'content',
        roots: {pages: Config.root('Pages', {contains: ['Article']})}
      })
    }
  })
  const db = new LocalDB(config)
  await db.sync()
  const created = await db.create({
    type: Article,
    root: 'pages',
    set: {title: 'Article', summary: 'Summary', body: 'Body'}
  })
  const store = createDashboardStore(config, db)
  await store.get(userPolicyReadyAtom)
  const entry = await store.get(entryAtoms(created._id))
  const locale = entry.locales(null)
  const node = await store.get(locale.selectedNode)
  const events = new TestEvents()
  store.set(eventsAtom, events)
  store.sub(activityAtom, () => {})
  store.sub(entry.data, () => {})
  /** Loads the entry again, as after a sync */
  async function reload() {
    const {fileHash} = store.get(locale.preferredEntry)
    events.emit(
      new IndexEvent({op: 'index', sha: createId(), ids: [created._id]})
    )
    while (store.get(locale.preferredEntry).fileHash === fileHash)
      await new Promise(resolve => setTimeout(resolve))
    await store.set(locale.refreshEditing)
  }
  // Another editor saves after this one loaded the entry
  await db.update({
    type: Article,
    id: created._id,
    set: {summary: 'Their summary'}
  })
  const draft = () =>
    db.first({
      type: Article,
      id: created._id,
      status: 'draft',
      select: {title: Article.title, summary: Article.summary}
    })
  return {
    id: created._id,
    db,
    store,
    locale,
    node,
    draft,
    events,
    reload,
    Article
  }
}

test('merges and saves edits to other fields than saved meanwhile', async () => {
  const {store, locale, node, draft} = await createConflictFixture()
  store.set(node.field('title'), 'My title')

  expect(await store.set(locale.saveDraft, node)).toBeTrue()
  expect(await draft()).toEqual({title: 'My title', summary: 'Their summary'})
  expect(store.get(locale.mergeNotice)).toBe(
    'Merged with changes saved meanwhile'
  )
  expect(store.get(node.isDirty)).toBeFalse()
})

test('leaves fields both editors changed to the merge dialog', async () => {
  const {store, locale, node, draft} = await createConflictFixture()
  store.set(node.field('title'), 'My title')
  store.set(node.field('summary'), 'My summary')

  expect(await store.set(locale.saveDraft, node)).toBeFalse()
  expect(await draft()).toBeNull()
  const conflict = store.get(locale.conflict)
  expect(conflict?.merge.conflicts).toMatchObject([
    {path: ['summary'], labels: ['Summary']}
  ])
  // In milliseconds, entries keep it in seconds
  expect(conflict?.merge.date).toBeWithin(Date.now() - 60_000, Date.now() + 1)
  // Stamping who saved the entry is not a change to merge
  expect(conflict?.merge.merged).toEqual([])

  expect(
    await store.set(locale.resolveConflict, {summary: 'theirs'})
  ).toBeTrue()
  expect(await draft()).toEqual({title: 'My title', summary: 'Their summary'})
  expect(store.get(locale.conflict)).toBeUndefined()
})

test('a sync does not hide that both editors changed a field', async () => {
  const {store, locale, node, reload, draft} = await createConflictFixture()
  store.set(node.field('summary'), 'My summary')
  await reload()
  expect(store.get(node.value)).toMatchObject({summary: 'My summary'})

  expect(await store.set(locale.saveDraft, node)).toBeFalse()
  expect(await draft()).toBeNull()
  expect(store.get(locale.conflict)?.merge.conflicts).toMatchObject([
    {base: 'Summary', mine: 'My summary', theirs: 'Their summary'}
  ])
})

test('edits stay unsaved until the change that saves them is committed', async () => {
  const fixture = await createConflictFixture()
  const {db, store, locale, node, events, reload, Article} = fixture
  await reload()
  store.set(node.field('title'), 'My title')
  const activity: Activity = {
    id: 'save',
    type: 'mutation',
    status: 'failed',
    operations: [],
    startedAt: 0
  }
  // The dashboard shows the change before the remote takes it
  events.emit(new ActivityEvent([activity]))
  await db.update({
    type: Article,
    id: fixture.id,
    set: {title: 'My title'}
  })
  await reload()
  expect(store.get(node.isDirty)).toBeTrue()

  events.emit(new ActivityEvent([{...activity, status: 'succeeded'}]))
  await store.set(locale.refreshEditing)
  expect(store.get(node.isDirty)).toBeFalse()
})

test('edits typed during a save are part of the merge', async () => {
  const {store, locale, node, draft} = await createConflictFixture()
  store.set(node.field('title'), 'My title')
  const saving = store.set(locale.saveDraft, node)
  store.set(node.field('summary'), 'Typed')

  expect(await saving).toBeFalse()
  expect(await draft()).toBeNull()
  store.set(node.field('summary'), 'Typed on')
  expect(await store.set(locale.resolveConflict, {summary: 'mine'})).toBeTrue()
  expect(await draft()).toEqual({title: 'My title', summary: 'Typed on'})
})

test('a save retried later is not a conflict with the edits since', async () => {
  const fixture = await createConflictFixture()
  const {db, store, locale, node, reload, Article} = fixture
  await reload()
  store.set(node.field('title'), 'A')
  const mutate = spyOn(db, 'mutate').mockRejectedValue(
    new PendingMutationError('Offline')
  )
  expect(await store.set(locale.saveDraft, node)).toBeFalse()
  mutate.mockRestore()
  store.set(node.field('title'), 'AB')
  await db.update({type: Article, id: fixture.id, set: {title: 'A'}})
  await reload()

  expect(store.get(node.value)).toMatchObject({title: 'AB'})
  expect(await store.set(locale.saveDraft, node)).toBeTrue()
  expect(store.get(locale.mergeNotice)).toBeUndefined()
})

test('a draft changed meanwhile is not published unseen', async () => {
  const fixture = await createConflictFixture()
  const {db, store, locale, node, reload, Article} = fixture
  await reload()
  store.set(node.field('title'), 'My draft')
  await store.set(locale.saveDraft, node)
  await reload()
  await db.update({
    type: Article,
    id: fixture.id,
    status: 'draft',
    set: {summary: 'Unfinished'}
  })

  const drafts = () => db.count({id: fixture.id, status: 'draft'})
  await store.set(locale.publishDraft)
  expect(await drafts()).toBe(1)
  expect(store.get(locale.mergeNotice)).toContain('before you publish')
  await reload()
  await store.set(locale.publishDraft)
  expect(await drafts()).toBe(0)
})

test('a translation saved meanwhile is not overwritten by one started', async () => {
  const Page = Config.document('Page', {fields: {body: Field.text('Body')}})
  const config = Config.create({
    schema: {Page},
    workspaces: {
      main: Config.workspace('Main', {
        source: 'content',
        roots: {
          pages: Config.root('Pages', {
            contains: ['Page'],
            i18n: {locales: ['en', 'fr']}
          })
        }
      })
    }
  })
  const db = new LocalDB(config)
  await db.sync()
  const page = {id: 'page', root: 'pages', type: Page}
  await db.create({
    ...page,
    locale: 'en',
    set: {title: 'English', body: 'Body'}
  })
  const store = createDashboardStore(config, db)
  const events = new TestEvents()
  store.set(eventsAtom, events)
  await store.get(userPolicyReadyAtom)
  const entry = await store.get(entryAtoms('page'))
  store.sub(entry.data, () => {})
  const locale = entry.locales('fr')
  const node = await store.get(locale.selectedNode)
  store.set(node.field('title'), 'Mon titre')
  await db.create({...page, locale: 'fr', set: {title: 'Titre', body: 'Corps'}})
  events.emit(new IndexEvent({op: 'index', sha: 'fr', ids: ['page']}))
  while (store.get(locale.untranslated))
    await new Promise(resolve => setTimeout(resolve))

  expect(await store.set(locale.publishEdits, node)).toBeFalse()
  expect(store.get(locale.conflict)?.merge.conflicts).toMatchObject([
    {path: ['title'], mine: 'Mon titre', theirs: 'Titre'}
  ])
})

test('publishing stops at a draft saved meanwhile', async () => {
  const fixture = await createConflictFixture()
  const {db, store, locale, node, Article} = fixture
  await db.create({
    type: Article,
    id: fixture.id,
    status: 'draft',
    overwrite: true,
    set: {title: 'Article', summary: 'Unfinished', body: 'Body'}
  })
  store.set(node.field('title'), 'My title')

  const published = () =>
    db.first({id: fixture.id, status: 'published', select: Entry.title})
  expect(await store.set(locale.publishEdits, node)).toBeFalse()
  expect(await published()).toBe('Article')
  expect(store.get(locale.mergeNotice)).toContain('before you publish')
  expect(store.get(node.value)).toMatchObject({
    title: 'My title',
    summary: 'Unfinished'
  })
  expect(await store.set(locale.publishEdits, node)).toBeTrue()
  expect(await published()).toBe('My title')
})

test('changes kept over a reload do not hide a conflict', async () => {
  const {store, locale, node, reload} = await createConflictFixture()
  const checkpoint = store.get(node.checkpoint)
  await reload()
  const {id} = locale.entry
  store.set(keptEditsAtom, {
    entryId: id,
    locale: null,
    checkpoint,
    edited: {...checkpoint, summary: 'My summary'}
  })
  const reopened = new EntryAtoms(id, locale.entry.data).locales(null)
  const edited = await store.get(reopened.editNode)
  expect(store.get(edited.value)).toMatchObject({summary: 'My summary'})
  expect(await store.set(reopened.saveDraft, edited)).toBeFalse()
  expect(store.get(reopened.conflict)?.merge.conflicts).toMatchObject([
    {base: 'Summary', mine: 'My summary', theirs: 'Their summary'}
  ])
})

test('changes kept over a reload for another config are merged', async () => {
  const Page = Config.document('Page', {
    fields: {
      // Was a text field
      body: Field.richText('Body'),
      // Was named summary
      intro: Field.text('Intro'),
      price: Field.number('Price', {initialValue: 1})
    }
  })
  const config = Config.create({
    schema: {Page},
    workspaces: {
      main: Config.workspace('Main', {
        source: '.',
        roots: {pages: Config.root('Pages')}
      })
    }
  })
  const db = new LocalDB(config)
  await db.sync()
  const body = [{_type: 'paragraph', content: [{_type: 'text', text: 'Body'}]}]
  await db.create({
    type: Page,
    id: 'migrated',
    root: 'pages',
    set: {title: 'Page', path: 'page', body, intro: 'Summary'} as object
  })
  const store = createDashboardStore(config, db)
  await store.get(userPolicyReadyAtom)
  const checkpoint = {
    title: 'Page',
    path: 'page',
    body: 'Body',
    summary: 'Summary'
  }
  store.set(keptEditsAtom, {
    entryId: 'migrated',
    locale: null,
    checkpoint,
    edited: {
      ...checkpoint,
      title: 'My title',
      body: 'My body',
      summary: 'My summary'
    }
  })
  const locale = (await store.get(entryAtoms('migrated'))).locales(null)
  const node = await store.get(locale.editNode)
  // Nothing is lost without a question
  expect(await store.set(locale.saveDraft, node)).toBeFalse()
  expect(store.get(locale.conflict)?.merge.conflicts).toMatchObject([
    {path: ['summary'], mine: 'My summary', theirs: undefined},
    {path: ['body'], mine: 'My body', theirs: body}
  ])
  expect(
    await store.set(locale.resolveConflict, {body: 'theirs', summary: 'theirs'})
  ).toBeTrue()
  const saved = await db.first({
    id: 'migrated',
    status: 'preferDraft',
    select: Entry.data
  })
  expect(saved).toMatchObject({title: 'My title', body, intro: 'Summary'})
  expect(saved).not.toHaveProperty('summary')
})

test('a node being edited follows changes saved from elsewhere', async () => {
  const Page = Config.document('Page', {
    fields: {title: Field.text('Title'), tag: Field.text('Tag')}
  })
  const config = Config.create({schema: {Page}, workspaces: {}})
  const selectedEntry: Entry = {
    active: true,
    childrenDir: '',
    data: {title: 'Entry', tag: 'old'},
    fileHash: '',
    filePath: '',
    id: 'entry-id',
    index: 'a0',
    level: 0,
    locale: null,
    main: true,
    parentDir: '',
    parentId: null,
    parents: [],
    path: 'entry',
    root: 'pages',
    rowHash: '',
    searchableText: '',
    seeded: null,
    status: 'published',
    title: 'Entry',
    type: 'Page',
    url: '/entry',
    workspace: 'main'
  }
  const entryData = {
    id: selectedEntry.id,
    type: selectedEntry.type,
    parentId: selectedEntry.parentId,
    workspace: selectedEntry.workspace,
    root: selectedEntry.root,
    hasChildren: false,
    parents: [],
    entries: [selectedEntry]
  }
  const entryDataAtom = atom(entryData)
  const entry = new EntryAtoms(selectedEntry.id, entryDataAtom)
  const {store} = await createDashboardAtomFixture()
  store.set(configAtom, config)
  await store.get(userPolicyReadyAtom)
  const locale = entry.locales(null)
  const node = await store.get(locale.selectedNode)
  // An edit of the editor, then a save of another field from elsewhere
  store.set(node.field('title'), 'Edited')
  store.set(entryDataAtom, {
    ...entryData,
    entries: [{...selectedEntry, data: {title: 'Entry', tag: 'new'}}]
  })
  await store.set(locale.refreshEditing)
  expect(await store.get(locale.selectedNode)).toBe(node)
  expect(store.get(node.value)).toMatchObject({title: 'Edited', tag: 'new'})
})

test('a draft lists the published version under it', async () => {
  const {parent, store} = await createDashboardAtomFixture()
  await store.get(userPolicyReadyAtom)
  const entry = await store.get(entryAtoms(parent._id))
  const locale = entry.locales(null)
  expect(store.get(locale.availableStatuses)).toEqual(['draft', 'published'])
  const editing = await store.get(locale.selectedEntry)
  expect(editing.title).toBe('Parent draft')
  store.set(locale.selectedVersion, {type: 'status', status: 'published'})
  const published = await store.get(locale.selectedEntry)
  expect(published.title).toBe('Parent')
})

test('edits are kept while another version is shown', async () => {
  const {parent, store} = await createDashboardAtomFixture()
  await store.get(userPolicyReadyAtom)
  const entry = await store.get(entryAtoms(parent._id))
  const locale = entry.locales(null)
  const draft = await store.get(locale.selectedNode)
  store.set(draft.field('title'), 'Edited draft')
  store.set(locale.selectedVersion, {type: 'status', status: 'published'})
  const published = await store.get(locale.selectedNode)
  expect(published.readOnly).toBe(true)
  expect(store.get(published.value)).toMatchObject({title: 'Parent'})
  expect(await store.get(locale.editNode)).toBe(draft)
  store.set(locale.selectedVersion, {type: 'status', status: 'draft'})
  const edited = await store.get(locale.selectedNode)
  expect(edited).toBe(draft)
  expect(store.get(edited.value)).toMatchObject({title: 'Edited draft'})
})

test('removing the draft shows the published version in the editor', async () => {
  const {parent, store} = await createDashboardAtomFixture()
  await store.get(userPolicyReadyAtom)
  const entry = await store.get(entryAtoms(parent._id))
  const locale = entry.locales(null)
  const draft = await store.get(locale.selectedNode)
  store.set(locale.selectedVersion, {type: 'status', status: 'published'})
  await store.get(locale.selectedNode)
  await store.set(locale.discardDraft)
  expect(store.get(draft.value)).toMatchObject({title: 'Parent'})
  expect(store.get(draft.isDirty)).toBe(false)
})

test('history leaves out the current content, not the latest revision', async () => {
  const {parent, store} = await createDashboardAtomFixture()
  await store.get(userPolicyReadyAtom)
  let requested = ''
  const client = {
    async revisions(file: string) {
      requested = file
      const revision = (ref: string, revisionFile: string) => ({
        ref,
        file: revisionFile,
        createdAt: 0,
        description: ref
      })
      // A version that is gone since, such as a discarded draft, was saved
      // after the current content
      return [
        revision('discarded', `${file}.other.json`),
        revision('current', file),
        revision('earlier', file)
      ]
    }
  }
  store.set(clientAtom, client as unknown as LocalConnection)
  const entry = await store.get(entryAtoms(parent._id))
  const history = await store.get(entry.locales(null).historyReady)
  expect(requested).not.toBe('')
  expect(history.map(revision => revision.ref)).toEqual([
    'discarded',
    'earlier'
  ])
})

test('translations show the status of the version an editor works on', () => {
  const translations = entryTranslations(
    ['en', 'nl', 'fr', 'es', 'de'],
    [
      {locale: 'en', status: 'published', active: false, main: true},
      {locale: 'en', status: 'draft', active: true, main: false},
      {locale: 'nl', status: 'published', active: true, main: true},
      {locale: 'fr', status: 'archived', active: true, main: true},
      {locale: 'es', status: 'draft', active: true, main: true},
      {locale: null, status: 'published', active: true, main: true}
    ]
  )
  expect(translations).toEqual([
    {locale: 'en', status: 'draft'},
    {locale: 'nl', status: 'published'},
    {locale: 'fr', status: 'archived'},
    {locale: 'es', status: 'unpublished'},
    {locale: 'de', status: undefined}
  ])
})

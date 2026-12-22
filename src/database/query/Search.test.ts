import {expect, test} from 'bun:test'
import {Database} from 'bun:sqlite'
import {connect} from 'rado/driver/bun-sqlite'
import type {Config} from '#/core/Config.js'
import {Entry} from '#/core/Entry.js'
import {MemorySource} from '#/core/source/MemorySource.js'
import {
  transaction,
  type Source,
  type SourceTransaction
} from '#/core/source/Source.js'
import {Config as ConfigBuilder, Field, Query} from '#/index.js'
import {openWasmDatabase, wasmDatabase} from '../driver/WasmDatabase.js'
import {EntryDatabase} from '../EntryDatabase.js'
import {snippet} from '#/core/pages/Snippet.js'
import {Type} from '#/core/Type.js'

const Page = ConfigBuilder.document('Page', {
  fields: {
    title: Field.text('Title'),
    body: Field.text('Body', {searchable: true})
  }
})
const config: Config = {
  schema: {Page},
  workspaces: {
    main: ConfigBuilder.workspace('Main', {
      source: 'content',
      roots: {pages: ConfigBuilder.root('Pages', {contains: ['Page']})}
    })
  }
}

function entry(id: string, title: string, body = ''): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({_id: id, _type: 'Page', _index: id, title, body})
  )
}

async function applySourceChange(
  source: Source,
  change: Awaited<ReturnType<SourceTransaction['compile']>>
): Promise<void> {
  await source.applyChanges({fromSha: change.from.sha, changes: change.changes})
}

for (const driver of ['native', 'wasm'] as const)
  test(`${driver} FTS queries rank titles, combine prefixes and update transactionally`, async () => {
    const db =
      driver === 'native'
        ? connect(new Database(':memory:'))
        : await wasmDatabase()
    try {
      const source = new MemorySource()
      await EntryDatabase.createSchema(db, config, (await source.getTree()).sha)
      const runtime = new EntryDatabase(config, db)
      const initial = await transaction(source)
      await applySourceChange(
        source,
        await initial
          .add('pages/a.json', entry('a', 'Other', 'baking chocolate cookies'))
          .add(
            'pages/b.json',
            entry('b', 'Chocolate cookies', 'baking recipes')
          )
          .add('pages/c.json', entry('c', 'Café crème', 'délicieux'))
          .add('pages/d.json', entry('d', 'Ordinary', 'nothing matching'))
          .add('pages/e.json', entry('e', 'Unlocking semiconductor systems'))
          .add('pages/f.json', entry('f', 'Systems unlocked by unlocking'))
          .add('pages/g.json', entry('g', 'Background', 'unlocking systems'))
          .compile()
      )
      await runtime.syncWith(source)
      expect(
        await runtime.resolve({search: ['choco', 'cook'], select: Entry.id})
      ).toEqual(['b', 'a'])
      expect(
        await runtime.resolve({search: 'cafe cre', select: Entry.id})
      ).toEqual(['c'])
      expect(
        await runtime.resolve({search: 'unlocking', select: Entry.id})
      ).toEqual(['e', 'f', 'g'])
      expect(
        await runtime.resolve({
          id: 'a',
          search: 'choco',
          select: snippet('[', ']', '...', 4)
        })
      ).toEqual(['baking [chocolate] cookies'])
      await expect(
        runtime.resolve({search: 'choco', select: snippet('[', ']', '...', 0)})
      ).rejects.toThrow('integer from 1 to 64')
      await expect(runtime.resolve({select: snippet()})).rejects.toThrow(
        'requires search terms'
      )
      expect(
        await runtime.resolve({search: '" OR * :', select: Entry.id})
      ).toEqual(['d'])
      expect(
        await runtime.resolve({search: '  !!!  ', select: Entry.id})
      ).toEqual([])
      expect(
        await runtime.resolve({search: 'choco', count: true, skip: 1})
      ).toBe(1)
      expect(
        await runtime.resolve({
          search: 'choco',
          groupBy: Entry.type,
          select: Entry.id
        })
      ).toEqual(['b'])
      expect(
        await runtime.resolve({
          search: 'choco',
          orderBy: {asc: Entry.id},
          select: Entry.id
        })
      ).toEqual(['a', 'b'])
      const update = await transaction(source)
      await applySourceChange(
        source,
        await update
          .add('pages/a.json', entry('a', 'Vanilla', 'new body'))
          .remove('pages/b.json')
          .compile()
      )
      await runtime.syncWith(source)
      expect(
        await runtime.resolve({search: 'choco', select: Entry.id})
      ).toEqual([])
      expect(await runtime.resolve({search: 'van', select: Entry.id})).toEqual([
        'a'
      ])
      const duplicate = await transaction(source)
      await applySourceChange(
        source,
        await duplicate
          .add('pages/a.json', entry('a', 'Changed'))
          .add('pages/a-copy.json', entry('a', 'Duplicate'))
          .compile()
      )
      await expect(runtime.syncWith(source)).rejects.toThrow('UNIQUE')
      expect(await runtime.resolve({search: 'van', select: Entry.id})).toEqual([
        'a'
      ])
    } finally {
      await db.close()
    }
  })

test('search updates complete entry rows transactionally', async () => {
  using sqlite = new Database(':memory:')
  const db = connect(sqlite)
  const source = new MemorySource()
  await EntryDatabase.createSchema(db, config, (await source.getTree()).sha)
  const runtime = new EntryDatabase(config, db)
  const initial = await transaction(source)
  await applySourceChange(
    source,
    await initial
      .add('pages/a.json', entry('a', 'First', 'hidden chocolate'))
      .add('pages/b.json', entry('b', 'Second', 'hidden chocolate'))
      .compile()
  )
  await runtime.syncWith(source)
  expect(await runtime.resolve({select: Entry.id})).toEqual(['a', 'b'])
  expect(
    await runtime.resolve({search: 'choco', take: 1, select: Entry.id})
  ).toHaveLength(1)
  const retitle = await transaction(source)
  await applySourceChange(
    source,
    await retitle.add('pages/a.json', entry('a', 'Retitled')).compile()
  )
  await runtime.syncWith(source)
  expect(await runtime.resolve({search: 'retit', select: Entry.id})).toEqual([
    'a'
  ])
  const clearBody = await transaction(source)
  await applySourceChange(
    source,
    await clearBody.add('pages/b.json', entry('b', 'Second')).compile()
  )
  await runtime.syncWith(source)
  expect(await runtime.resolve({search: 'choco', select: Entry.id})).toEqual([])
  expect(
    sqlite.query('select count(*) as count from alinea_entry_search').get()
  ).toEqual({count: 2})
})

for (const driver of ['native', 'wasm'] as const)
  test(`${driver} search expands tokens to close spellings of indexed terms`, async () => {
    const db =
      driver === 'native'
        ? connect(new Database(':memory:'))
        : await wasmDatabase()
    try {
      const source = new MemorySource()
      await EntryDatabase.createSchema(db, config, (await source.getTree()).sha)
      const runtime = new EntryDatabase(config, db)
      const initial = await transaction(source)
      await applySourceChange(
        source,
        await initial
          .add('pages/a.json', entry('a', 'Photonics', 'research in leuven'))
          .add('pages/b.json', entry('b', 'Semiconductors', 'research'))
          .add('pages/c.json', entry('c', 'Campus', 'leuven'))
          .compile()
      )
      await runtime.syncWith(source)
      // One edit for terms of five characters and up, as MiniSearch allowed.
      expect(
        await runtime.resolve({search: 'photonocs', select: Entry.id})
      ).toEqual(['a'])
      expect(
        (await runtime.resolve({search: 'leuvn', select: Entry.id})).sort()
      ).toEqual(['a', 'c'])
      expect(
        await runtime.resolve({search: 'reserch leuvn', select: Entry.id})
      ).toEqual(['a'])
      // Short tokens only match as prefixes.
      expect(await runtime.resolve({search: 'lex', select: Entry.id})).toEqual(
        []
      )
      expect(
        await runtime.resolve({search: 'nothing', select: Entry.id})
      ).toEqual([])
      // The vocabulary follows the index after a change.
      const update = await transaction(source)
      await applySourceChange(
        source,
        await update
          .add('pages/d.json', entry('d', 'Quantum', 'photonics lab'))
          .compile()
      )
      await runtime.syncWith(source)
      expect(
        await runtime.resolve({search: 'quantom', select: Entry.id})
      ).toEqual(['d'])
      await runtime.close()
    } finally {
      await db.close()
    }
  })

test('numbers match indexed numbers with leading zeros or letters in front', async () => {
  const db = connect(new Database(':memory:'))
  try {
    const source = new MemorySource()
    await EntryDatabase.createSchema(db, config, (await source.getTree()).sha)
    const runtime = new EntryDatabase(config, db)
    const change = await transaction(source)
    await applySourceChange(
      source,
      await change
        .add('pages/a.json', entry('a', 'Brochure 098'))
        .add('pages/b.json', entry('b', 'IMG0098'))
        .add('pages/c.json', entry('c', 'Report 980'))
        .add('pages/d.json', entry('d', 'Invoice 198'))
        .add('pages/e.json', entry('e', 'Scan 2098'))
        .compile()
    )
    await runtime.syncWith(source)
    const search = async (term: string) =>
      (await runtime.resolve({search: term, select: Entry.id})).sort()
    expect(await search('98')).toEqual(['a', 'b', 'c'])
    expect(await search('098')).toEqual(['a', 'b', 'c'])
    expect(await search('brochure 98')).toEqual(['a'])
    await runtime.close()
  } finally {
    await db.close()
  }
})

test('hyphenated, spaced and joined spellings find each other', async () => {
  const db = connect(new Database(':memory:'))
  try {
    const source = new MemorySource()
    await EntryDatabase.createSchema(db, config, (await source.getTree()).sha)
    const runtime = new EntryDatabase(config, db)
    const change = await transaction(source)
    await applySourceChange(
      source,
      await change
        .add('pages/a.json', entry('a', 'A multi-modal hub'))
        .add('pages/b.json', entry('b', 'Multimodal systems'))
        .add('pages/c.json', entry('c', 'Other', 'a multi modal body'))
        .add('pages/d.json', entry('d', 'Modal dialogs'))
        .compile()
    )
    await runtime.syncWith(source)
    const search = async (term: string) =>
      (await runtime.resolve({search: term, select: Entry.id})).sort()
    expect(await search('multi-modal')).toEqual(['a', 'b', 'c'])
    expect(await search('multi modal')).toEqual(['a', 'b', 'c'])
    // Joining adjacent words keeps the other words required
    expect(await search('multi modal systems')).toEqual(['b'])
    expect(await search('a multi modal')).toEqual(['a', 'c'])
    expect(await search('multimodal')).toEqual(['a', 'b', 'c'])
    expect(await search('multi-mod')).toEqual(['a', 'b', 'c'])
    expect(await search('moda')).toEqual(['a', 'c', 'd'])
    await runtime.close()
  } finally {
    await db.close()
  }
})

async function sourceWith(
  entries: Record<string, [title: string, body?: string]>
): Promise<MemorySource> {
  const source = new MemorySource()
  const change = await transaction(source)
  for (const [id, [title, body]] of Object.entries(entries))
    change.add(`pages/${id}.json`, entry(id, title, body))
  await applySourceChange(source, await change.compile())
  return source
}

test('exact title matches rank first, then phrases, words and body', async () => {
  const db = connect(new Database(':memory:'))
  try {
    await EntryDatabase.createSchema(
      db,
      config,
      (await new MemorySource().getTree()).sha
    )
    const runtime = new EntryDatabase(config, db)
    await runtime.syncWith(
      await sourceWith({
        a: ['Lorem ipsum', 'Pump 13 S'],
        b: ['Acme Pump 2-4-13 S'],
        f: ['Pump 2-4-13 S'],
        g: ['13 Pump'],
        h: ['Varia', '13 mm, pump'],
        c: ['Filter', 'Also fits the Pump 13'],
        d: ['Acme Pump 13 S'],
        e: ['Pump 13'],
        i: ['Pump 13 S'],
        j: ['Notes', 'A multi modal hub'],
        k: ['Travelling by multimodal transport']
      })
    )
    const search = (search: string) => runtime.find({search, select: Entry.id})
    const order = ['e', 'i', 'd', 'g', 'f', 'b', 'a', 'c', 'h']
    expect(await search('Pump 13')).toEqual(order)
    expect(await search(' pump 13 ')).toEqual(order)
    // A title that spells the words another way is still a title match
    expect(await search('multi modal')).toEqual(['k', 'j'])
    await runtime.close()
  } finally {
    await db.close()
  }
})

test('an overlay searches its own changes, not later ones of its parent', async () => {
  const {database: db, fork} = await openWasmDatabase()
  await EntryDatabase.createSchema(
    db,
    config,
    (await new MemorySource().getTree()).sha
  )
  const base = new EntryDatabase(config, db, {fork})
  await base.syncWith(await sourceWith({a: ['Alpha'], b: ['Beta']}))
  const overlay = await base.overlay(
    await sourceWith({a: ['Gamma'], b: ['Beta'], c: ['Delta']})
  )
  await base.syncWith(await sourceWith({a: ['Alpha'], b: ['Epsilon']}))
  const search = (database: EntryDatabase, search: string) =>
    database.find({search, select: Entry.id})
  expect(await search(overlay, 'Gamma')).toEqual(['a'])
  expect(await search(overlay, 'Alpha')).toEqual([])
  expect(await search(overlay, 'Beta')).toEqual(['b'])
  expect(await search(overlay, 'Delta')).toEqual(['c'])
  expect(await search(overlay, 'Epsilon')).toEqual([])
  // Close spellings come from the vocabulary of the index the overlay reads.
  expect(await search(overlay, 'gammx')).toEqual(['a'])
  expect(await search(overlay, 'epsilom')).toEqual([])
  expect(await search(base, 'Epsilon')).toEqual(['b'])
  expect(await search(base, 'epsilom')).toEqual(['b'])
  expect(await search(base, 'Gamma')).toEqual([])
  await overlay.close()
  await base.close()
})

test('Entry.searchableText selects the indexed text of an entry', async () => {
  using sqlite = new Database(':memory:')
  const db = connect(sqlite)
  await EntryDatabase.createSchema(
    db,
    config,
    (await new MemorySource().getTree()).sha
  )
  const runtime = new EntryDatabase(config, db)
  await runtime.syncWith(
    await sourceWith({a: ['First', 'hidden chocolate'], b: ['Second']})
  )
  const expected = [
    Type.searchableText(Page, {title: 'First', body: 'hidden chocolate'}),
    Type.searchableText(Page, {title: 'Second', body: ''})
  ]
  expect(expected[0]).toBe('hidden chocolate')
  expect(await runtime.find({select: Entry.searchableText})).toEqual(expected)
  const rows = await runtime.find({select: Entry})
  expect(rows.map(row => row.searchableText)).toEqual(expected)
  // Relations read it from their aliased entry rows too.
  expect(
    await runtime.first({
      id: 'a',
      select: Query.translations({
        includeSelf: true,
        search: 'hidden',
        select: Entry.searchableText
      })
    })
  ).toEqual([expected[0]])
  await runtime.close()
})

test('reindexing indexes the searchable text of the new config', async () => {
  const Plain = ConfigBuilder.document('Page', {
    fields: {
      title: Field.text('Title'),
      body: Field.text('Body')
    }
  })
  using sqlite = new Database(':memory:')
  const db = connect(sqlite)
  const plain = {...config, schema: {Page: Plain}}
  await EntryDatabase.createSchema(
    db,
    plain,
    (await new MemorySource().getTree()).sha
  )
  const runtime = new EntryDatabase(plain, db)
  await runtime.syncWith(
    await sourceWith({a: ['First', 'chocolate'], b: ['Second', 'vanilla']})
  )
  expect(await runtime.find({search: 'chocolate', select: Entry.id})).toEqual(
    []
  )
  await runtime.reindex(config)
  expect(await runtime.find({search: 'chocolate', select: Entry.id})).toEqual([
    'a'
  ])
  expect(await runtime.find({search: 'vanila', select: Entry.id})).toEqual([
    'b'
  ])
  expect(
    sqlite.query('select count(*) as count from alinea_entry_search').get()
  ).toEqual({count: 2})
  await runtime.close()
})

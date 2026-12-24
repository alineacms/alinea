import {Type} from '#/core/Type.js'
import {entries, isRecord, keys} from '#/core/util/Objects.js'
import {Config, Field} from '#/index.js'
import {expect, test} from 'bun:test'
import {renderToStaticMarkup} from 'react-dom/server'
import {type EntryMerge, entryMerge} from '../atoms/entryMerge.js'
import {
  equal,
  type MergeChoice,
  pathKey,
  rebaseValue
} from '../atoms/ReactiveNode.js'
import {EntryMergeDiff} from './EntryMergeDiff.js'

// Set FUZZ_ROUNDS to try more edits, a failure names its seed
const rounds = Number(process.env.FUZZ_ROUNDS ?? 200)

const Step = Config.type('Step', {
  fields: {title: Field.text('Title'), done: Field.check('Done')}
})
const Question = Config.type('Question', {
  fields: {
    question: Field.text('Question'),
    link: Field.link('Link'),
    answer: Field.richText('Answer'),
    steps: Field.list('Steps', {schema: {Step}})
  }
})
const localise = Field.localiser({locales: ['en', 'nl']})
const options = {a: 'Option a', b: 'Option b', c: 'Option c'}
const Page = Config.document('Page', {
  fields: {
    text: Field.text('Text'),
    code: Field.code('Code'),
    number: Field.number('Number'),
    check: Field.check('Check'),
    date: Field.date('Date'),
    time: Field.time('Time'),
    select: Field.select('Select', {options}),
    tags: Field.select.multiple('Tags', {options}),
    json: Field.json('Json'),
    link: Field.link('Link'),
    links: Field.link.multiple('Links'),
    url: Field.url('Url', {fields: {note: Field.text('Note')}}),
    entry: Field.entry('Entry'),
    image: Field.image('Image'),
    images: Field.image.multiple('Images'),
    file: Field.file('File'),
    object: Field.object('Object', {
      fields: {street: Field.text('Street'), city: Field.text('City')}
    }),
    list: Field.list('List', {schema: {Question, Step}}),
    localised: localise(Field.text('Localised')),
    localisedText: localise(Field.richText('Localised text')),
    richText: Field.richText('Rich text', {schema: {Step}})
  }
})

type Values = Record<string, unknown>

/** Makes the same values for the same seed, so a failure can be repeated */
class Random {
  #state: number
  #id = 0

  constructor(seed: number) {
    this.#state = seed + 1
  }

  int(max: number): number {
    this.#state = (this.#state * 48271) % 2147483647
    return this.#state % max
  }

  pick<Item>(items: Array<Item>): Item {
    return items[this.int(items.length)]
  }

  chance(percent: number): boolean {
    return this.int(100) < percent
  }

  id(): string {
    return `id${this.#id++}`
  }

  many<Item>(max: number, make: () => Item): Array<Item> {
    return Array.from({length: this.int(max + 1)}, make)
  }

  words(): string {
    return this.many(5, () =>
      this.pick(['one', 'two', 'three', 'é', '\n'])
    ).join(' ')
  }

  rows(max: number, make: () => object): Array<object> {
    return this.many(max, make).map((row, index) => ({
      _id: this.id(),
      _index: `a${index}`,
      ...row
    }))
  }

  link(kinds = ['entry', 'url', 'file', 'image']): object {
    const kind = this.pick(kinds)
    if (kind !== 'url')
      return {_type: kind, _entry: this.pick(['known', 'other', 'missing'])}
    return {
      _type: 'url',
      _url: this.pick(['https://a.com', 'https://b.com', '']),
      _title: this.words(),
      _target: this.pick(['_self', '_blank'])
    }
  }

  step = (): object => ({
    _type: 'Step',
    title: this.words(),
    done: this.chance(50)
  })

  question = (): object => ({
    _type: 'Question',
    question: this.words(),
    link: this.value('link'),
    answer: this.doc(false),
    steps: this.rows(3, this.step)
  })

  textNodes(): Array<object> {
    return this.many(3, () => ({
      _type: 'text',
      text: this.words(),
      ...(this.chance(30) && {marks: [{_type: 'bold'}]}),
      ...(this.chance(20) && {
        marks: [
          {_type: 'link', _id: this.id(), _link: 'entry', _entry: 'known'}
        ]
      })
    }))
  }

  doc(blocks = true): Array<object> {
    return this.many(4, () => {
      const kind = this.int(blocks ? 7 : 6)
      if (kind === 6) return {_id: this.id(), ...this.step()}
      if (kind === 5) return {_type: 'horizontalRule'}
      if (kind === 4)
        return {
          _type: 'image',
          _link: 'image',
          _entry: this.pick(['known', 'x'])
        }
      if (kind === 3) return {_type: 'image', src: 'data:image/png;base64,a'}
      if (kind === 2)
        return {
          _type: 'bulletList',
          content: this.many(3, () => ({
            _type: 'listItem',
            content: [{_type: 'paragraph', content: this.textNodes()}]
          }))
        }
      if (kind === 1)
        return {_type: 'heading', level: 2, content: this.textNodes()}
      return {_type: 'paragraph', content: this.textNodes()}
    })
  }

  value(key: string): unknown {
    // Fields can be emptied, and miss before their first save
    if (this.chance(10)) return this.pick([null, undefined])
    const single = (kind?: Array<string>) => ({
      _id: this.id(),
      ...this.link(kind)
    })
    const values: Record<string, () => unknown> = {
      text: () => this.words(),
      code: () => this.words(),
      number: () => this.int(5),
      check: () => this.chance(50),
      date: () => this.pick(['2026-12-01', '2026-12-24', '']),
      time: () => this.pick(['09:00', '10:30']),
      select: () => this.pick(['a', 'b', 'removed']),
      tags: () => ['a', 'b', 'c', 'removed'].filter(() => this.chance(50)),
      json: () => this.pick<unknown>([{a: 1}, [1, {b: 2}], 'text', 3, true]),
      link: () => single(),
      links: () => this.rows(4, () => this.link()),
      url: () => ({...single(['url']), note: this.words()}),
      entry: () => single(['entry']),
      image: () => single(['image']),
      images: () => this.rows(4, () => this.link(['image'])),
      file: () => single(['file']),
      object: () => ({street: this.words(), city: this.words()}),
      list: () => this.rows(4, this.chance(50) ? this.question : this.step),
      localised: () => ({en: this.words(), nl: this.words()}),
      localisedText: () => ({en: this.doc(false), nl: this.doc(false)}),
      richText: () => this.doc()
    }
    return values[key]()
  }

  page(): Values {
    return Object.fromEntries(
      keys(Type.fields(Page)).flatMap(key =>
        key in Type.fields(Page) && !['title', 'path', 'metadata'].includes(key)
          ? [[key, this.value(key)]]
          : []
      )
    )
  }

  /** Changes some of the value, down to the rows and fields within */
  edit(value: unknown, key?: string): unknown {
    if (key && this.chance(15)) return this.value(key)
    if (Array.isArray(value)) {
      const items = value
        .filter(() => !this.chance(15))
        .map(item => (this.chance(40) ? this.edit(item) : item))
      if (!items.every(item => isRecord(item) && item._index)) return items
      const [row] = items as Array<Values>
      if (row && this.chance(30))
        items.push({...row, _id: this.id(), _index: `b${this.#id++}`})
      // Moves some of the rows
      return items
        .map(item =>
          this.chance(15)
            ? {...item, _index: `a${this.int(9)}V${this.#id++}`}
            : item
        )
        .sort((a, b) => (a._index < b._index ? -1 : 1))
    }
    if (isRecord(value))
      return Object.fromEntries(
        entries(value).map(([key, part]) => [
          key,
          key.startsWith('_') || !this.chance(50) ? part : this.edit(part)
        ])
      )
    if (typeof value === 'string') return `${value} ${this.words()}`
    if (typeof value === 'number') return value + this.int(3)
    if (typeof value === 'boolean') return this.chance(50)
    return value
  }

  edits(page: Values): Values {
    return Object.fromEntries(
      entries(page).map(([key, value]) => [
        key,
        this.chance(50) ? this.edit(value, key) : value
      ])
    )
  }
}

const links = new Map([
  ['known', {title: 'Known', type: Page, preview: 'data:image/png;base64,a'}],
  ['other', {title: 'Other'}]
])

function merge(loaded: Values, mine: Values, theirs: Values): EntryMerge {
  const conflicts = Array<Array<string>>()
  rebaseValue(loaded, mine, theirs, conflicts)
  return entryMerge({
    type: Page,
    loaded,
    mine,
    theirs,
    conflicts,
    locale: null,
    links
  })
}

function render({conflicts, merged, locale, links}: EntryMerge) {
  const context = {locale, links}
  return renderToStaticMarkup(
    <>
      {conflicts.map(part =>
        [part.mine, part.theirs].map((value, index) => (
          <EntryMergeDiff
            key={`${pathKey(part.path)}/${index}`}
            part={part}
            base={part.base}
            value={value}
            context={context}
          />
        ))
      )}
      {merged.map(part => (
        <EntryMergeDiff
          key={pathKey(part.path)}
          part={part}
          base={part.base}
          value={part.value}
          context={context}
        />
      ))}
    </>
  )
}

/** Merges with a choice for every conflict */
function resolve(
  {conflicts}: EntryMerge,
  [loaded, mine, theirs]: Array<Values>,
  choose: (index: number) => MergeChoice
) {
  const left = Array<Array<string>>()
  const choices = Object.fromEntries(
    conflicts.map(({path}, index) => [pathKey(path), choose(index)])
  )
  const value = rebaseValue(loaded, mine, theirs, left, [], choices)
  return {left, value: value as Values}
}

/** Without the order keys of rows, a merge repairs the ones it cannot use */
function content(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(content)
  if (!isRecord(value)) return value
  return Object.fromEntries(
    entries(value).flatMap(([key, part]) =>
      key === '_index' ? [] : [[key, content(part)]]
    )
  )
}

function valueAt(value: unknown, path: Array<string>): unknown {
  return path.reduce<unknown>((value, id) => {
    if (Array.isArray(value)) return value.find(item => item?._id === id)
    return isRecord(value) ? value[id] : undefined
  }, value)
}

test('merges and shows random edits of every field', () => {
  for (let seed = 0; seed < rounds; seed++) {
    const random = new Random(seed)
    const loaded = random.page()
    const mine = random.edits(loaded)
    const theirs = random.edits(loaded)
    const result = merge(loaded, mine, theirs)
    try {
      render(result)
      for (const choice of ['mine', 'theirs'] as const) {
        const sides = [loaded, mine, theirs]
        const {left, value} = resolve(result, sides, () => choice)
        // The dialog asked about everything both changed
        expect(left).toEqual([])
        for (const conflict of result.conflicts)
          expect(
            equal(
              content(valueAt(value, conflict.path)),
              content(conflict[choice])
            )
          ).toBeTrue()
        // What only one of them changed is kept
        for (const key of keys(loaded)) {
          if (equal(loaded[key], theirs[key]))
            expect(equal(content(value[key]), content(mine[key]))).toBeTrue()
          if (equal(loaded[key], mine[key]))
            expect(equal(content(value[key]), content(theirs[key]))).toBeTrue()
        }
      }
    } catch (error) {
      throw new Error(`Failed for seed ${seed}`, {cause: error})
    }
  }
}, 300_000)

test('shows values another config left in a field', () => {
  const names = keys(new Random(0).page())
  for (let seed = 0; seed < rounds; seed++) {
    const random = new Random(seed)
    // The field was of another type for any of the versions
    const page = () =>
      Object.fromEntries(
        names.map(key => [
          key,
          random.value(random.chance(50) ? key : random.pick(names))
        ])
      )
    const sides = [page(), page(), page()]
    // A field that was removed from the type
    for (const side of sides) side.removed = random.value(random.pick(names))
    try {
      const result = merge(sides[0], sides[1], sides[2])
      render(result)
      const {left} = resolve(result, sides, () =>
        random.pick<MergeChoice>(['mine', 'theirs'])
      )
      expect(left).toEqual([])
    } catch (error) {
      throw new Error(`Failed for seed ${seed}`, {cause: error})
    }
  }
}, 300_000)

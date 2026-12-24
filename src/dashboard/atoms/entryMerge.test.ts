import {Config, Field} from '#/index.js'
import {expect, test} from 'bun:test'
import {changedParts, entryMerge} from './entryMerge.js'
import {rebaseValue} from './ReactiveNode.js'

const Step = Config.type('Step', {fields: {text: Field.text('Text')}})
const Question = Config.type('Question', {
  fields: {
    question: Field.text('Question'),
    link: Field.link('Link'),
    steps: Field.list('Steps', {schema: {Step}})
  }
})
const localise = Field.localiser({locales: ['en', 'nl']})
const Page = Config.document('Page', {
  fields: {
    body: Field.richText('Body'),
    questions: Field.list('Questions', {schema: {Question}}),
    related: Field.entry.multiple('Related'),
    slogan: localise(Field.text('Slogan')),
    address: Field.object('Address', {
      fields: {street: Field.text('Street'), city: Field.text('City')}
    })
  }
})

function paragraph(text: string) {
  return {_type: 'paragraph', content: [{_type: 'text', text}]}
}

function step(id: string, text: string) {
  return {_id: id, _index: 'a0', _type: 'Step', text}
}

function link(url: string, title: string) {
  return {_id: 'l', _type: 'url', _url: url, _title: title, _target: '_self'}
}

function question(id: string, text: string, rest: object = {}) {
  return {_id: id, _index: 'a0', _type: 'Question', question: text, ...rest}
}

type Values = Record<string, unknown>

function merge(loaded: Values, mine: Values, theirs: Values) {
  const conflicts = Array<Array<string>>()
  rebaseValue(loaded, mine, theirs, conflicts)
  return entryMerge({
    type: Page,
    loaded,
    mine,
    theirs,
    conflicts,
    locale: null,
    links: new Map()
  })
}

test('asks about the smallest part both changed', () => {
  const {conflicts, merged} = merge(
    {
      questions: [
        question('a', 'Delivery?', {steps: [step('s', 'Order')]}),
        question('b', 'Returns?')
      ],
      slogan: {en: 'Plants', nl: 'Planten'},
      address: {street: 'Base', city: 'Ghent'}
    },
    {
      questions: [question('a', 'Delivery?', {steps: [step('s', 'Mine')]})],
      slogan: {en: 'Plants', nl: 'Mijn'},
      address: {street: 'Mine', city: 'Ghent'}
    },
    {
      questions: [
        question('a', 'Delivery time?', {steps: [step('s', 'Theirs')]}),
        question('b', 'Returns by post?')
      ],
      slogan: {en: 'All plants', nl: 'Hun'},
      address: {street: 'Theirs', city: 'Bruges'}
    }
  )
  expect(conflicts.map(conflict => conflict.labels)).toEqual([
    ['Questions', 'Returns?'],
    ['Questions', 'Delivery?', 'Steps', 'Order', 'Text'],
    ['Slogan', 'nl'],
    ['Address', 'Street']
  ])
  expect(conflicts[0]).toMatchObject({
    path: ['questions', 'b'],
    row: Question,
    mine: undefined,
    theirs: {question: 'Returns by post?'}
  })
  // Everything else they changed is merged
  expect(merged.map(change => change.labels)).toEqual([
    ['Questions', 'Delivery?', 'Question'],
    ['Slogan', 'en'],
    ['Address', 'City']
  ])
})

test('links and rich text with paragraphs are chosen as a whole', () => {
  const {conflicts} = merge(
    {
      body: [paragraph('Base')],
      questions: [question('a', 'Q', {link: link('/base', 'Base')})]
    },
    {
      body: [paragraph('Mine')],
      questions: [question('a', 'Q', {link: link('/mine', 'Mine')})]
    },
    {
      body: [paragraph('Theirs')],
      questions: [question('a', 'Q', {link: link('/theirs', 'Theirs')})]
    }
  )
  expect(conflicts).toMatchObject([
    {path: ['body'], labels: ['Body']},
    {
      path: ['questions', 'a', 'link'],
      labels: ['Questions', 'Q', 'Link'],
      mine: {_url: '/mine', _title: 'Mine'}
    }
  ])
})

test('tells rows that moved, and rows added to an empty list', () => {
  const list = {field: Field.list('Questions', {schema: {Question}})}
  const [a, b] = [question('a', 'A'), question('b', 'B')]
  expect(changedParts(list, [a, b], [a, {...b, _index: 'Zz'}])).toMatchObject([
    {path: ['b'], row: Question}
  ])
  expect(changedParts(list, null, [a])).toMatchObject([
    {path: ['a'], labels: ['A'], base: undefined}
  ])
})

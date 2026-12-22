import {Config, Field} from '#/index.js'
import {expect, test} from 'bun:test'
import {type MergeChange, mergeChanges} from './mergeChanges.js'

const Item = Config.type('Item', {
  fields: {title: Field.text('Title'), body: Field.richText('Body')}
})
const list = Field.list('List', {schema: {Item}})
const body = Field.richText('Body', {schema: {Item}})

function paragraph(text: string) {
  return {_type: 'paragraph', content: [{_type: 'text', text}]}
}

function item(id: string, index: string, title: string, text = 'Text') {
  return {_id: id, _index: index, _type: 'Item', title, body: [paragraph(text)]}
}

const states = (changes: Array<MergeChange>) =>
  changes.map(change => change.state)

test('lines up the paragraphs that stayed the same', () => {
  const [a, b, c] = ['A', 'B', 'C'].map(paragraph)
  const inserted = mergeChanges(body, [a, b, c], [paragraph('New'), a, b, c])
  expect(states(inserted)).toEqual(['added', 'same', 'same', 'same'])
  const edited = mergeChanges(body, [a, b, c], [a, paragraph('My B')])
  expect(states(edited)).toEqual(['same', 'changed', 'removed'])
  // A paragraph is not a changed block
  const replaced = mergeChanges(body, [a, item('1', 'a1', 'Block')], [a, b])
  expect(states(replaced)).toEqual(['same', 'added', 'removed'])
})

test('tells what changed within a row, and rows that only moved', () => {
  const [first, second] = [item('1', 'a1', 'First'), item('2', 'a2', 'Second')]
  const changes = mergeChanges(
    list,
    [first, second],
    [{...second, _index: 'a0'}, item('1', 'a1', 'First', 'Edited')]
  )
  expect(states(changes)).toEqual(['moved', 'changed'])
  expect(changes[1].inner).toMatchObject([
    {label: 'Body', state: 'changed', inner: [{state: 'changed'}]}
  ])
})

test('compares localised values by language', () => {
  const slogan = Field.localiser({locales: ['en', 'nl']})(Field.text('Slogan'))
  const changes = mergeChanges(slogan, {en: 'A', nl: 'B'}, {en: 'A', nl: 'C'})
  expect(changes).toMatchObject([
    {label: 'en', state: 'same'},
    {label: 'nl', state: 'changed', value: 'C'}
  ])
})

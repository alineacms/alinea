import type {Node, TextDoc} from '#/core/TextDoc.js'
import {expect, test} from 'bun:test'
import {docDiff, inlineDiff} from './mergeDiff.js'

function text(value: string, mark?: string): Node {
  return {_type: 'text', text: value, ...(mark && {marks: [{_type: mark}]})}
}

function paragraph(value: string): Node {
  return {_type: 'paragraph', content: [text(value)]}
}

/** The text with [removed] and {added} words */
function marked(before: TextDoc, after: TextDoc) {
  const read = (nodes: Array<Node>) =>
    nodes.map(node => ('text' in node ? node.text : '')).join('')
  return inlineDiff(before, after)
    .map(({same, removed, added}) => {
      if (same) return read(same)
      const old = read(removed)
      const next = read(added)
      return `${old && `[${old}]`}${next && `{${next}}`}`
    })
    .join('')
}

test('marks the words that changed', () => {
  expect(
    marked([text('Fresh plants every week.')], [text('Fresh plants for you.')])
  ).toBe('Fresh plants [every week]{for you}.')
  expect(marked([text('Returns?')], [text('Returns by post?')])).toBe(
    'Returns{ by post}?'
  )
  expect(marked([], [text('New')])).toBe('{New}')
})

test('replaces texts with little in common as a whole', () => {
  const [before, after] = ['Sale of all plants', 'Now half off all our pots']
  expect(marked([text(before)], [text(after)])).toBe(`[${before}]{${after}}`)
})

test('text that is formatted differently changed', () => {
  expect(
    marked(
      [text('It starts next Monday')],
      [text('It starts next '), text('Monday', 'bold')]
    )
  ).toBe('It starts next [Monday]{Monday}')
})

test('counts paragraphs that stayed and pairs those that changed', () => {
  const [a, b, c] = ['A', 'B', 'C'].map(paragraph)
  const added = paragraph('New')
  expect(docDiff([a, b, c], [added, a, b, c])).toEqual([{after: added}, 3])
  const edited = paragraph('My B')
  expect(docDiff([a, b, c], [a, edited])).toEqual([
    1,
    {before: b, after: edited},
    {before: c}
  ])
  // A paragraph is not a changed block
  const block = {_id: '1', _type: 'Block'}
  expect(docDiff([a, block], [a, b])).toEqual([1, {after: b}, {before: block}])
})

import {Node, type TextDoc, TextNode} from '#/core/TextDoc.js'
import {isRecord} from '#/core/util/Objects.js'
import {equal} from './ReactiveNode.js'

/** Items in a row that stayed, or what was removed and added between them */
export interface DiffRun<Item> {
  same?: Array<Item>
  removed: Array<Item>
  added: Array<Item>
}

// Comparing takes the product of both lengths, longer values are replaced
const maxCompared = 1_000_000

/** Lines up the most items both have in common */
export function diff<Item>(
  before: Array<Item>,
  after: Array<Item>
): Array<DiffRun<Item>> {
  const shortest = Math.min(before.length, after.length)
  let start = 0
  while (start < shortest && equal(before[start], after[start])) start++
  let end = 0
  while (
    end < shortest - start &&
    equal(before[before.length - 1 - end], after[after.length - 1 - end])
  )
    end++
  const old = before.slice(start, before.length - end)
  const next = after.slice(start, after.length - end)
  return [
    ...sameRun(after.slice(0, start)),
    ...(old.length * next.length > maxCompared
      ? [{removed: old, added: next}]
      : compare(old, next)),
    ...sameRun(after.slice(after.length - end))
  ]
}

function sameRun<Item>(items: Array<Item>): Array<DiffRun<Item>> {
  return items.length > 0 ? [{same: items, removed: [], added: []}] : []
}

function compare<Item>(
  before: Array<Item>,
  after: Array<Item>
): Array<DiffRun<Item>> {
  // The most items that line up from each position
  const length = Array.from({length: before.length + 1}, () =>
    Array<number>(after.length + 1).fill(0)
  )
  for (let i = before.length - 1; i >= 0; i--)
    for (let j = after.length - 1; j >= 0; j--)
      length[i][j] = equal(before[i], after[j])
        ? length[i + 1][j + 1] + 1
        : Math.max(length[i + 1][j], length[i][j + 1])
  const runs = Array<DiffRun<Item>>()
  const current = (same: boolean) => {
    const last = runs.at(-1)
    if (last && Boolean(last.same) === same) return last
    const run: DiffRun<Item> = {removed: [], added: []}
    if (same) run.same = []
    runs.push(run)
    return run
  }
  let i = 0
  let j = 0
  while (i < before.length || j < after.length) {
    const aligned = i < before.length && j < after.length
    if (aligned && equal(before[i], after[j])) {
      current(true).same!.push(after[j++])
      i++
    } else if (
      j === after.length ||
      (aligned && length[i + 1][j] >= length[i][j + 1])
    )
      current(false).removed.push(before[i++])
    else current(false).added.push(after[j++])
  }
  return runs
}

/** Compares text by its words, which keep their formatting */
export function inlineDiff(before: TextDoc, after: TextDoc) {
  const [old, next] = [before, after].map(doc => doc.flatMap(words))
  const runs = Array<DiffRun<Node>>()
  for (const run of diff(old, next)) {
    const last = runs.at(-1)
    // Changed words in a row read as one change, not one per word
    const joins = !run.same || run.same.every(isSpace)
    if (last && !last.same && joins) {
      last.removed.push(...(run.same ?? run.removed))
      last.added.push(...(run.same ?? run.added))
    } else runs.push({...run})
  }
  const kept = size(runs.flatMap(run => run.same ?? []))
  // Texts with little in common are easier to read one after the other
  const replaced = kept < Math.min(size(old), size(next)) * 0.4
  return (replaced ? [{removed: old, added: next}] : runs).map(
    (run: DiffRun<Node>) => ({
      same: run.same && joinText(run.same),
      removed: joinText(run.removed),
      added: joinText(run.added)
    })
  )
}

function words(node: Node): Array<Node> {
  if (!Node.isText(node)) return [node]
  const parts = node[TextNode.text]?.match(
    /[\p{L}\p{N}]+|\s+|[^\p{L}\p{N}\s]/gu
  )
  return (parts ?? []).map(text => ({...node, [TextNode.text]: text}))
}

function isSpace(node: Node) {
  return Node.isText(node) && !node[TextNode.text]?.trim()
}

function size(nodes: Array<Node>) {
  return nodes.reduce(
    (total, node) =>
      total + (Node.isText(node) ? node[TextNode.text]!.trim().length : 1),
    0
  )
}

function joinText(nodes: Array<Node>): Array<Node> {
  const result = Array<Node>()
  for (const node of nodes) {
    const last = result.at(-1)
    if (
      last &&
      Node.isText(last) &&
      Node.isText(node) &&
      equal(last[TextNode.marks], node[TextNode.marks])
    )
      result[result.length - 1] = {
        ...last,
        [TextNode.text]: `${last[TextNode.text]}${node[TextNode.text]}`
      }
    else result.push(node)
  }
  return result
}

/** A paragraph or block before and after, a changed one has both */
export interface NodeChange {
  before?: Node
  after?: Node
}

/** Unchanged paragraphs are counted, changed ones pair by their type */
export function docDiff(
  before: TextDoc,
  after: TextDoc
): Array<number | NodeChange> {
  return diff(before, after).flatMap((run): Array<number | NodeChange> => {
    if (run.same) return [run.same.length]
    const changes = Array<NodeChange>()
    let old = run.removed
    for (const node of run.added) {
      const index = old.findIndex(candidate => pairs(candidate, node))
      if (index === -1) {
        changes.push({after: node})
        continue
      }
      changes.push(...old.slice(0, index).map(before => ({before})))
      changes.push({before: old[index], after: node})
      old = old.slice(index + 1)
    }
    return [...changes, ...old.map(before => ({before}))]
  })
}

function pairs(before: unknown, after: unknown) {
  if (!isRecord(before) || !isRecord(after)) return false
  return before._type === after._type && before._id === after._id
}

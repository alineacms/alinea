import {expect, test} from '@playwright/experimental-ct-react'
import type {Locator, Page} from 'playwright'
import {
  RichTextCustomToolbarStory,
  RichTextImageDisabledStory,
  RichTextImageStory,
  RichTextImportedListStory,
  RichTextInlineBlocksStory,
  RichTextLargeStory,
  RichTextLegacyEmptyStory,
  RichTextAdjacentLinksStory,
  RichTextLinkStory,
  RichTextPlainStory,
  RichTextReadOnlyStory,
  RichTextReadOnlyImageStory,
  RichTextReadOnlyTrailingBlockStory,
  RichTextStory,
  RichTextTrailingBlockStory
} from './RichTextField.story.js'

/** The header of a block of `type`, which drags the block */
function blockHeader(page: Page, type: string) {
  return page.locator('[data-richtext-drag-handle]').filter({
    has: page.locator('[data-slot="badge"]', {hasText: new RegExp(`^${type}$`)})
  })
}

const pageErrors = new WeakMap<Page, Array<string>>()

test.beforeEach(async ({page}) => {
  const errors: Array<string> = []
  pageErrors.set(page, errors)
  page.on('pageerror', error => errors.push(error.stack ?? error.message))
})

test.afterEach(async ({page}) => {
  // Let state updates scheduled by the final interaction reach React's commit
  // phase before deciding that the scenario completed without a DOM error.
  await page.waitForTimeout(50)
  expect(pageErrors.get(page)).toEqual([])
})

async function expectNoPageErrors(page: Page) {
  await page.waitForTimeout(50)
  expect(pageErrors.get(page)).toEqual([])
}

interface StoredRichTextNode {
  [key: string]: unknown
  _id?: string
  _type?: string
}

interface StoredRichTextBlock extends StoredRichTextNode {
  _id: string
  _type: string
}

async function storedValue(page: Page): Promise<Array<StoredRichTextNode>> {
  const value = await page.getByTestId('value').textContent()
  return JSON.parse(value ?? '[]')
}

async function serveFixtureImages(page: Page) {
  await page.route(/\/landscape(\.[^/]*)?\.jpg/, route =>
    route.fulfill({
      contentType: 'image/jpeg',
      path: 'apps/dev/public/landscape.2V4cZVLipKGYEYJTIK1GMBHJMY0.jpg'
    })
  )
  await page.route(/\/portrait(\.[^/]*)?\.jpg/, route =>
    route.fulfill({
      contentType: 'image/jpeg',
      path: 'apps/dev/public/portrait.2V4cZWf1Mb18DtEjGBsOUyhLRDU.jpg'
    })
  )
}

function isStoredBlock(node: StoredRichTextNode): node is StoredRichTextBlock {
  return typeof node._id === 'string' && typeof node._type === 'string'
}

async function placeCaret(target: Locator, position: 'start' | 'end') {
  await target.evaluate((element, position) => {
    const editor = element.closest('[contenteditable]')
    const selection = window.getSelection()
    if (!(editor instanceof HTMLElement) || !selection)
      throw new Error('Rich text selection target not found')
    editor.focus()
    const range = document.createRange()
    range.selectNodeContents(element)
    range.collapse(position === 'start')
    selection.removeAllRanges()
    selection.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
    return new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  }, position)
}

async function selectText(target: Locator) {
  await target.evaluate(element => {
    const selection = window.getSelection()
    if (!selection) throw new Error('Rich text selection target not found')
    const range = document.createRange()
    range.selectNodeContents(element)
    selection.removeAllRanges()
    selection.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  })
}

async function createEmptyParagraphAfter(page: Page, target: Locator) {
  await placeCaret(target, 'end')
  await page.keyboard.press('Enter')
}

test('renders a rich text field without an embedded block schema', async ({
  mount,
  page
}) => {
  const errors: Array<string> = []
  page.on('pageerror', error => errors.push(error.message))
  await mount(<RichTextPlainStory />)

  await expect(page.locator('.ProseMirror').first()).toContainText(
    'Select this text'
  )
  expect(errors).toEqual([])
})

test('does not expose image insertion when images are disabled', async ({
  mount,
  page
}) => {
  await mount(<RichTextPlainStory />)
  await page.locator('.ProseMirror').first().locator('p').first().click()
  await expect(page.getByRole('button', {name: 'Image'})).toHaveCount(0)
})

test('preserves existing images when image insertion is disabled', async ({
  mount,
  page
}) => {
  await serveFixtureImages(page)
  await mount(<RichTextImageDisabledStory />)

  const editor = page.locator('.ProseMirror').first()
  const image = editor.locator('img')
  await expect(image).toHaveAttribute('alt', 'A mountain path through a valley')
  await expect(editor.locator('[data-resize-handle]')).toHaveCount(0)
  await placeCaret(editor.locator('p').first(), 'end')
  await page.keyboard.type(' Edited')

  await expect(page.getByRole('button', {name: 'Image'})).toHaveCount(0)
  await expect
    .poll(async () =>
      (await storedValue(page)).some(node => node._id === 'existing-image')
    )
    .toBe(true)
})

test('does not resize images in a read-only field', async ({mount, page}) => {
  await serveFixtureImages(page)
  await mount(<RichTextReadOnlyImageStory />)

  const editor = page.locator('.ProseMirror').first()
  await expect(editor).toHaveAttribute('contenteditable', 'false')
  await expect(editor.locator('img')).toHaveAttribute(
    'alt',
    'A mountain path through a valley'
  )
  await expect(editor.locator('[data-resize-handle]')).toHaveCount(0)
  await expect(page.getByTestId('value')).toContainText('existing-image')
})

test('picks and persists a referenced rich text image', async ({
  mount,
  page
}) => {
  await serveFixtureImages(page)
  await mount(<RichTextImageStory />)

  const editor = page.locator('.ProseMirror').first()
  await editor.locator('p').first().click()
  await page.getByRole('button', {name: 'Image'}).click()

  const picker = page.getByRole('dialog', {name: 'Pick image'})
  await expect(
    picker.getByRole('grid', {name: 'Explorer entries'})
  ).toBeVisible()
  await picker
    .getByRole('checkbox', {name: 'Select landscape'})
    .locator('xpath=ancestor::label')
    .click()
  await picker.getByRole('button', {name: 'Select'}).click()

  const image = editor.locator('[data-resize-container][data-node="image"] img')
  await expect(image).toHaveCount(1)
  await expect
    .poll(async () => {
      return image.evaluate(element => {
        const bounds = element.getBoundingClientRect()
        return bounds.width / bounds.height
      })
    })
    .toBeCloseTo(3970 / 2717, 1)
  const editorBounds = await editor.boundingBox()
  const imageBounds = await image.boundingBox()
  expect(editorBounds).not.toBeNull()
  expect(imageBounds).not.toBeNull()
  expect(imageBounds!.width).toBeLessThanOrEqual(editorBounds!.width)
  expect(imageBounds!.height).toBeLessThan(editorBounds!.width)
  await expect
    .poll(async () => {
      const node = (await storedValue(page)).find(
        item => item._type === 'image'
      )
      return node
    })
    .toMatchObject({
      _type: 'image',
      _link: 'image',
      _entry: '2V4cZVEDtL1vrIdrk3gqsR3Jc5t'
    })
  const storedImage = (await storedValue(page)).find(
    item => item._type === 'image'
  )
  expect(storedImage).not.toHaveProperty('src')
  expect(storedImage).not.toHaveProperty('alt')
  expect(storedImage).not.toHaveProperty('width')
  expect(storedImage).not.toHaveProperty('height')
  await expect(image).toHaveAttribute('src', /landscape/)
  await expect(image).toHaveAttribute('alt', 'A mountain path through a valley')
})

test('does not dirty or normalize an empty paragraph while mounting', async ({
  mount,
  page
}) => {
  await mount(<RichTextLegacyEmptyStory />)

  await expect(page.getByTestId('value')).toHaveText('[{"_type":"paragraph"}]')
  await expect(page.getByTestId('dirty')).toHaveText('false')
})

test('edits the end of a large document', async ({mount, page}) => {
  await mount(<RichTextLargeStory />)

  const editor = page.locator('.ProseMirror').first()
  const lastParagraph = editor.getByText('Large document paragraph 500', {
    exact: true
  })
  await expect(lastParagraph).toBeVisible()
  await lastParagraph.click()
  await page.keyboard.press('End')
  await page.keyboard.type(' Edited')

  await expect(editor.locator('p').last()).toHaveText(
    'Large document paragraph 500 Edited'
  )
  await expect(page.getByTestId('value')).toContainText(
    'Large document paragraph 500 Edited'
  )
})

test('inserts, splits and joins ordinary text', async ({mount, page}) => {
  await mount(<RichTextPlainStory />)

  const editor = page.locator('.ProseMirror').first()
  await placeCaret(editor.locator('p').first(), 'end')
  await page.keyboard.type(' Added')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Temporary paragraph')
  await placeCaret(editor.locator('p').nth(1), 'start')
  await page.keyboard.press('Backspace')

  await expect(editor).toContainText('AddedTemporary paragraph')
})

test('creates, edits and exits a list', async ({mount, page}) => {
  await mount(<RichTextPlainStory />)

  const editor = page.locator('.ProseMirror').first()
  await placeCaret(editor.getByText('Press Enter', {exact: false}), 'end')
  await page.getByRole('button', {name: 'Bullet list'}).click()
  await expect(editor.locator('li')).toHaveCount(1)
  await placeCaret(editor.locator('li').first().locator('p').last(), 'end')
  await page.keyboard.press('Enter')
  await expect(editor.locator('li')).toHaveCount(2)
  await page.keyboard.type('Second list item')
  await expect(editor.locator('li').last()).toContainText('Second list item')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.type('After the list')

  await expect(editor.locator('li')).toHaveCount(2)
  await expect(editor.locator('li').last()).toContainText('Second list item')
  await expect(editor).toContainText('After the list')
})

test('edits an imported list with inline list-item content', async ({
  mount,
  page
}) => {
  await mount(<RichTextImportedListStory />)

  const editor = page.locator('.ProseMirror').first()
  const listItem = editor.locator('li').filter({hasText: 'snapshot capability'})
  await expect(listItem).toBeVisible()
  await listItem.click()
  await page.keyboard.press('End')
  await page.keyboard.type(' Edited')

  await expect(listItem).toHaveText(/without scanning Edited$/)
  await expect(page.getByTestId('value')).toContainText(
    'without scanning Edited'
  )
})

test('moves text across an embedded block with cut and paste', async ({
  mount,
  page
}) => {
  await mount(<RichTextStory />)

  const editor = page.locator('.ProseMirror').first()
  await selectText(editor.getByText('Before the block.', {exact: true}))
  await page.keyboard.press('ControlOrMeta+x')
  await editor.getByText('After the block.', {exact: true}).click()
  await page.keyboard.press('End')
  await page.keyboard.type(' ')
  await page.keyboard.press('ControlOrMeta+v')

  await expect(editor).toContainText('After the block. Before the block.')
  await expect(
    page.getByRole('button', {name: 'Callout settings'})
  ).toHaveCount(1)
})

test('preserves rich formatting when copying and pasting', async ({
  mount,
  page
}) => {
  await mount(<RichTextPlainStory />)

  const editor = page.locator('.ProseMirror').first()
  await editor.evaluate(element => {
    const paragraph = element.querySelector('p')
    const text = paragraph?.firstChild
    if (!text) throw new Error('Paste target not found')
    const range = document.createRange()
    range.setStart(text, text.textContent?.length ?? 0)
    range.collapse(true)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    const clipboard = new DataTransfer()
    clipboard.setData('text/plain', ' Pasted bold')
    clipboard.setData('text/html', '<strong> Pasted bold</strong>')
    element.dispatchEvent(
      new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: clipboard
      })
    )
  })

  await expect(editor.locator('strong')).toHaveText('Pasted bold')
})

test('pastes embedded blocks with fresh ids and independent fields', async ({
  mount,
  page
}) => {
  await mount(<RichTextStory />)

  const editor = page.locator('.ProseMirror').first()
  const titles = page.getByRole('textbox', {name: 'Title'})
  await titles.fill('Clipboard source')
  await expect(page.getByTestId('value')).toContainText('Clipboard source')
  const sourceBlock = (await storedValue(page)).find(
    (node): node is StoredRichTextBlock =>
      isStoredBlock(node) && node._type === 'Callout'
  )
  if (!sourceBlock) throw new Error('Stored block snapshot not found')

  await createEmptyParagraphAfter(
    page,
    editor.getByText('After the block.', {exact: true})
  )
  await editor.evaluate((element, block) => {
    const serialized = JSON.stringify(block)
    const blockElement = document.createElement('div')
    blockElement.dataset.richtextBlockType = block._type
    blockElement.setAttribute('_id', block._id)
    blockElement.setAttribute('data-alinea-block', serialized)
    const clipboard = new DataTransfer()
    clipboard.setData('text/plain', '')
    clipboard.setData('text/html', blockElement.outerHTML)
    element.dispatchEvent(
      new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: clipboard
      })
    )
  }, sourceBlock)

  await expect(titles).toHaveCount(2)
  await expect(titles.first()).toHaveValue('Clipboard source')
  await expect(titles.last()).toHaveValue('Clipboard source')
  const calloutIds = (await storedValue(page))
    .filter(node => node._type === 'Callout')
    .map(node => node._id)
  expect(calloutIds).toHaveLength(2)
  expect(new Set(calloutIds).size).toBe(2)

  await titles.last().fill('Clipboard copy')
  await expect(titles.first()).toHaveValue('Clipboard source')
  await expect(page.getByTestId('value')).toContainText('Clipboard copy')
})

test('edits text around a React-owned block without page errors', async ({
  mount,
  page
}) => {
  const errors: Array<string> = []
  page.on('pageerror', error => errors.push(error.stack ?? error.message))
  await mount(<RichTextStory />)

  const segments = page.locator('.ProseMirror')
  await segments.first().getByText('Before the block.').click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('A new paragraph.')
  await page.waitForTimeout(100)

  expect(errors).toEqual([])
  await expect(segments.first()).toContainText('A new paragraph.')
  await expect(page.getByText('Important')).toBeVisible()
})

test('edits nested rich text inside an embedded block', async ({
  mount,
  page
}) => {
  await mount(<RichTextStory />)

  const block = page.locator('[data-richtext-block="true"]')
  await expect(block).toHaveCSS('border-radius', '8px')
  await expect(block).toHaveCSS('margin', '16px 0px')
  await expect(block.locator('[data-richtext-block-editor="true"]')).toHaveCSS(
    'padding',
    '12px 16px 16px'
  )
  await expect(page.getByText('Details', {exact: true})).toBeVisible()
  await expect(
    page.locator('.ProseMirror').getByText('Nested details.')
  ).toBeVisible()
})

test('collapses and expands an embedded block', async ({mount, page}) => {
  await mount(<RichTextStory />)

  const title = page.getByRole('textbox', {name: 'Title'})
  await expect(title).toBeVisible()
  await page.getByRole('button', {name: 'Collapse Callout'}).click()
  await expect(title).toHaveCount(0)
  await page.getByRole('button', {name: 'Expand Callout'}).click()
  await expect(title).toHaveValue('Important')
})

test('expands a collapsed block when its settings open', async ({
  mount,
  page
}) => {
  await mount(<RichTextStory />)

  const title = page.getByRole('textbox', {name: 'Title'})
  await page.getByRole('button', {name: 'Collapse Callout'}).click()
  await expect(title).toHaveCount(0)
  await page.getByRole('button', {name: 'Callout settings'}).click()
  await expect(title).toHaveValue('Important')
})

test('labels a block from its settings', async ({mount, page}) => {
  await mount(<RichTextStory />)

  await page.getByRole('button', {name: 'Callout settings'}).click()
  const sheet = page.getByRole('dialog', {name: 'Callout'})
  await sheet.getByRole('textbox', {name: 'Label'}).fill('Intro')
  await expect(page.getByRole('dialog', {name: 'Intro'})).toBeVisible()
  await expect(
    page.locator('[data-richtext-block-header="true"]').getByText('Intro')
  ).toBeVisible()
  await expect(page.getByText('"_label":"Intro"')).toBeVisible()

  // The anchor follows the label until it is set by hand
  const value = page.getByTestId('value')
  const dialog = page.getByRole('dialog', {name: 'Intro'})
  await expect(dialog.getByRole('textbox', {name: 'Anchor'})).toHaveValue(
    'intro'
  )
  await expect(value).toContainText('"_anchor":"intro"')
  await dialog.getByRole('textbox', {name: 'Anchor'}).fill('start-here')
  await dialog.getByRole('textbox', {name: 'Label'}).fill('Introduction')
  await expect(value).toContainText('"_anchor":"start-here"')
})

test('shows a text cursor over the editable text only', async ({
  mount,
  page
}) => {
  await mount(<RichTextStory />)

  await expect(page.locator('.ProseMirror').first()).toHaveCSS('cursor', 'text')
  const block = page.locator('[data-richtext-block="true"]')
  await expect(block).toHaveCSS('cursor', 'default')
  await expect(block.getByRole('textbox', {name: 'Title'})).toHaveCSS(
    'cursor',
    'text'
  )
  await expect(blockHeader(page, 'Callout').first()).not.toHaveCSS(
    'cursor',
    'text'
  )
})

test('selects text in block fields without dragging the block', async ({
  mount,
  page
}) => {
  await mount(<RichTextStory />)

  const host = page.locator('[data-richtext-block-host]').first()
  const handle = blockHeader(page, 'Callout').first()
  const title = page.getByRole('textbox', {name: 'Title'})
  await expect(host).not.toHaveAttribute('draggable', 'true')
  await expect(handle).toHaveAttribute('draggable', 'true')

  const bounds = await title.boundingBox()
  if (!bounds) throw new Error('Block title bounds not found')
  await page.mouse.move(bounds.x + 8, bounds.y + bounds.height / 2)
  await page.mouse.down()
  await page.mouse.move(
    bounds.x + bounds.width - 8,
    bounds.y + bounds.height / 2,
    {steps: 8}
  )
  await page.mouse.up()

  const selected = await title.evaluate(input => {
    const element = input as HTMLInputElement
    return Math.abs((element.selectionEnd ?? 0) - (element.selectionStart ?? 0))
  })
  expect(selected).toBeGreaterThan(0)
  await expect(title).toHaveValue('Important')
  const value = await page.getByTestId('value').textContent()
  expect(value?.indexOf('Before the block.')).toBeLessThan(
    value?.indexOf('callout-1') ?? -1
  )
})

test('keeps the owning rich text toolbar open while focus moves', async ({
  mount,
  page
}) => {
  await mount(<RichTextStory />)

  const fields = page.locator('[data-richtext-field]')
  const outerOwner = await fields.first().getAttribute('data-richtext-field')
  const nestedOwner = await fields.nth(1).getAttribute('data-richtext-field')
  if (!outerOwner || !nestedOwner) throw new Error('Rich text owners not found')
  await page
    .locator('.ProseMirror')
    .first()
    .getByText('Before the block.')
    .click()

  const toolbar = page.locator('[data-richtext-toolbar="true"]')
  await expect(toolbar).toBeVisible()
  await expect(toolbar).toHaveCSS('display', 'flex')
  await expect(toolbar).toHaveCSS('height', '40px')
  await expect(toolbar).toHaveCSS('padding', '4px 12px')
  const boldButton = page.getByRole('button', {name: 'Bold'})
  await expect(boldButton).toHaveCSS('border-radius', '8px')
  await expect(boldButton.locator('svg')).toHaveCSS('font-size', '18px')
  await expect(toolbar).toHaveAttribute(
    'data-richtext-toolbar-owner',
    outerOwner
  )

  await page.getByRole('textbox', {name: 'Title'}).fill('Inner field')
  await expect(fields.first()).not.toHaveAttribute('data-focused', 'true')

  await page.getByRole('textbox', {name: 'Title'}).fill('Still important')
  await expect(toolbar).toHaveAttribute(
    'data-richtext-toolbar-owner',
    outerOwner
  )

  await page.locator('.ProseMirror').getByText('Nested details.').click()
  await expect(fields.first()).not.toHaveAttribute('data-focused', 'true')
  await expect(toolbar).toHaveCount(1)
  await expect(toolbar).toHaveAttribute(
    'data-richtext-toolbar-owner',
    nestedOwner
  )
})

test('keeps toolbar popouts open', async ({mount, page}) => {
  await mount(<RichTextStory />)

  await page
    .locator('.ProseMirror')
    .first()
    .getByText('Before the block.')
    .click()
  await page.getByRole('button', {name: 'Normal text'}).click()

  await expect(
    page.getByRole('menuitemcheckbox', {name: 'Heading 1'})
  ).toBeVisible()
  await expect(page.locator('[data-richtext-toolbar="true"]')).toBeVisible()

  await page.getByRole('menuitemcheckbox', {name: 'Heading 1'}).click()
  await expect(
    page.getByRole('menuitemcheckbox', {name: 'Heading 1'})
  ).toBeHidden()
  await expect(page.locator('[data-richtext-toolbar="true"]')).toBeVisible()
})

test('toolbar follows the selection within the editor', async ({
  mount,
  page
}) => {
  await mount(<RichTextPlainStory />)
  const editor = page.locator('.ProseMirror').first()

  await editor.getByText('Select this text', {exact: false}).click()
  await page.getByRole('button', {name: 'Normal text'}).click()
  await page.getByRole('menuitemcheckbox', {name: 'Heading 1'}).click()
  await expect(page.getByRole('button', {name: 'Heading 1'})).toBeVisible()

  // Moving the caret without leaving the editor updates the toolbar
  await editor.getByText('Press Enter', {exact: false}).click()
  await expect(page.getByRole('button', {name: 'Normal text'})).toBeVisible()
  await editor.getByText('Select this text', {exact: false}).click()
  await expect(page.getByRole('button', {name: 'Heading 1'})).toBeVisible()
})

test('duplicates and deletes embedded blocks', async ({mount, page}) => {
  await mount(<RichTextStory />)

  const titles = page.getByRole('textbox', {name: 'Title'})
  const settings = page.getByRole('button', {name: 'Callout settings'})
  const sheet = page.getByRole('dialog', {name: 'Callout'})
  await settings.click()
  await expect(sheet).toBeVisible()
  await expect(settings).toHaveAttribute('aria-expanded', 'true')
  await expect(
    page.locator('[data-richtext-block="true"] [aria-current="true"]')
  ).toHaveCount(1)
  await sheet.getByRole('button', {name: 'Duplicate'}).click()
  await expect(titles).toHaveCount(2)
  await expect(sheet).toHaveCount(0)

  await settings.first().click()
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  await expect(settings.first()).toBeFocused()
  await expect(
    page.locator('[data-richtext-block="true"] [aria-current="true"]')
  ).toHaveCount(0)

  await settings.first().click()
  await sheet.getByRole('button', {name: 'Delete'}).click()
  await expect(titles).toHaveCount(1)
  await expect(sheet).toHaveCount(0)

  await settings.click()
  await page.getByRole('button', {name: 'Remove Callout'}).click()
  await expect(titles).toHaveCount(0)
  await expect(sheet).toHaveCount(0)
})

test('duplicates and independently edits a complex block', async ({
  mount,
  page
}) => {
  await mount(<RichTextStory />)

  const editor = page.locator('.ProseMirror').first()
  await createEmptyParagraphAfter(
    page,
    editor.getByText('Before the block.', {exact: true})
  )
  await page.getByRole('button', {name: 'Insert block'}).click()
  await page.getByRole('option', {name: 'Call to action'}).click()

  const titles = page.getByRole('textbox', {name: 'CTA title'})
  await titles.fill('Original CTA')
  await page.getByRole('button', {name: 'Call to action settings'}).click()
  await page.getByRole('button', {name: 'Duplicate'}).click()

  await expect(titles).toHaveCount(2)
  await expect(titles.first()).toHaveValue('Original CTA')
  await expect(titles.last()).toHaveValue('Original CTA')
  await titles.last().fill('Copied CTA')
  await expect(titles.first()).toHaveValue('Original CTA')

  const ctaBlocks = page
    .locator('[data-richtext-block="true"]')
    .filter({has: page.getByRole('textbox', {name: 'CTA title'})})
  const copiedDetails = ctaBlocks
    .last()
    .locator('[data-richtext-field] .ProseMirror')
  await copiedDetails.click()
  await page.keyboard.type('Copied nested details')
  await expect(copiedDetails).toContainText('Copied nested details')

  await expect(titles.first()).toHaveValue('Original CTA')
  await expect(titles.last()).toHaveValue('Copied CTA')
  await expect(
    ctaBlocks.last().locator('[data-richtext-field] .ProseMirror')
  ).toContainText('Copied nested details')
  const value = await page.getByTestId('value').textContent()
  expect(value?.indexOf('Original CTA')).toBeLessThan(
    value?.indexOf('Copied CTA') ?? -1
  )
})

test('keeps outer and inner block fields read only', async ({mount, page}) => {
  await mount(<RichTextReadOnlyStory />)

  const editors = page.locator('.ProseMirror')
  const fields = page.locator('[data-richtext-field]')
  await expect(editors.first()).toHaveAttribute('contenteditable', 'false')
  await expect(page.locator('[data-richtext-block="true"]')).toHaveAttribute(
    'data-read-only',
    'true'
  )
  await expect(fields.nth(1)).toHaveAttribute('data-read-only', 'true')
  await expect(editors.last()).toHaveAttribute('contenteditable', 'false')
  await expect(page.getByRole('button', {name: 'Insert block'})).toHaveCount(0)
  await expect(blockHeader(page, 'Callout')).toHaveCount(0)
  await expect(page.locator('[data-richtext-toolbar="true"]')).toHaveCount(0)
  await expect(page.getByRole('textbox', {name: 'Title'})).toBeDisabled()

  await page.getByRole('button', {name: 'Callout settings'}).click()
  const sheet = page.getByRole('dialog', {name: 'Callout'})
  await expect(sheet.getByRole('button', {name: 'Duplicate'})).toBeDisabled()
  await expect(sheet.getByRole('button', {name: 'Delete'})).toBeDisabled()
  await expect(
    page.getByRole('button', {name: 'Remove Callout'})
  ).toBeDisabled()
})

/**
 * Regression: a block form can look updated while the surrounding rich-text
 * value still contains its previous object. This must cross the real
 * NodeEditor -> ReactiveNode -> root field boundary; the unit-level atom test
 * alone cannot prove that dashboard field controls commit their values.
 */
test('persists embedded field and nested rich-text edits', async ({
  mount,
  page
}) => {
  await mount(<RichTextStory />)

  const title = page.getByRole('textbox', {name: 'Title'})
  await title.fill('Persisted title')
  await page
    .locator('.ProseMirror')
    .first()
    .getByText('After the block.')
    .click()
  await expect(page.getByTestId('value')).toContainText(
    '"title":"Persisted title"'
  )

  const nested = page
    .locator('[data-richtext-field]')
    .nth(1)
    .locator('.ProseMirror')
  await nested.getByText('Nested details.').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' Persisted details.')
  await page
    .locator('.ProseMirror')
    .first()
    .getByText('After the block.')
    .click()
  await expect(page.getByTestId('value')).toContainText('Persisted details.')
})

/**
 * ProseMirror history restores the deleted atom node after Jotai has removed
 * its live ReactiveNode. The node therefore carries a recovery snapshot. The
 * snapshot is not the rendering source; it is only used when no live block
 * with that id exists.
 */
test('undoes block deletion without losing edited field values', async ({
  mount,
  page
}) => {
  await mount(<RichTextStory />)

  const title = page.getByRole('textbox', {name: 'Title'})
  await title.fill('Keep this value')
  await page
    .locator('.ProseMirror')
    .first()
    .getByText('After the block.')
    .click()
  await expect(page.getByTestId('value')).toContainText('Keep this value')

  await page.getByRole('button', {name: 'Remove Callout'}).click()
  await expect(title).toHaveCount(0)

  const editor = page.locator('.ProseMirror').first()
  await editor.click()
  await page.keyboard.press('ControlOrMeta+z')

  await expect(page.getByRole('textbox', {name: 'Title'})).toHaveValue(
    'Keep this value'
  )
  await expect(page.getByTestId('value')).toContainText('Keep this value')
})

/**
 * Tiptap is intentionally uncontrolled while the user types, but dashboard
 * reset/reload operations update the Jotai field from outside ProseMirror.
 * Structural external changes must replace the editor document without
 * treating nested block-field keystrokes as whole-document replacements.
 */
test('synchronizes external replacements and resets', async ({mount, page}) => {
  await mount(<RichTextStory />)

  const editor = page.locator('.ProseMirror').first()
  await editor.getByText('Before the block.').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' Changed')
  await expect(editor).toContainText('Changed')

  await page.getByRole('button', {name: 'Reset body'}).dispatchEvent('click')
  await expect(editor).not.toContainText('Changed')
  await expect(editor).toContainText('Before the block.')

  await page.getByRole('button', {name: 'Replace body'}).dispatchEvent('click')
  await expect(editor).toHaveText('Externally replaced.')
  await expect(
    page.getByRole('button', {name: 'Callout settings'})
  ).toHaveCount(0)
})

test('inserts a block at the active text position', async ({mount, page}) => {
  const errors: Array<string> = []
  page.on('pageerror', error => errors.push(error.message))
  await mount(<RichTextStory />)

  const editor = page.locator('.ProseMirror').first()
  await createEmptyParagraphAfter(page, editor.getByText('Before the block.'))
  await page.getByRole('button', {name: 'Insert block'}).click()
  await page.getByRole('option', {name: 'Callout'}).click()

  await expect(
    page.getByRole('button', {name: 'Callout settings'})
  ).toHaveCount(2)
  await expect(page.getByTestId('value')).not.toContainText(
    '{"_type":"paragraph"}'
  )
  expect(errors).toEqual([])
})

test('places the insert control beside the placeholder', async ({
  mount,
  page
}) => {
  await mount(<RichTextInlineBlocksStory />)

  const editor = page.locator('.ProseMirror').first()
  await editor.click()
  const insert = page.getByRole('button', {name: 'Insert block'})
  await expect(insert).toBeVisible()
  const placeholderEnd = await editor
    .locator('[data-placeholder]')
    .evaluate(element => {
      const context = document.createElement('canvas').getContext('2d')!
      context.font = getComputedStyle(element).font
      const text = element.getAttribute('data-placeholder')!
      return (
        element.getBoundingClientRect().left + context.measureText(text).width
      )
    })
  const box = await insert.boundingBox()
  expect(box!.x).toBeGreaterThan(placeholderEnd)
})

/**
 * Regression: inserting a field-heavy block used to throw twice with:
 *
 *   Cannot read properties of null (reading 'parentNode')
 *   at commitBeforeMutationEffects (react-dom-client)
 *
 * Reproduction before the fix:
 * 1. Put the caret in an empty paragraph of the outer ProseMirror editor.
 * 2. Open the floating insert menu. Focus moves from ProseMirror to its menu.
 * 3. Insert a CTA containing code, selects, nested rich text and a checkbox.
 * 4. `insertBlock` called `.focus()` before `insertContent()`, making the outer
 *    contenteditable active again while React mounted the CTA's portal tree.
 * 5. React's selection-preservation pass traversed the ProseMirror-owned DOM
 *    during that mount and followed a node which ProseMirror had detached.
 *
 * The insert menu does not destroy the ProseMirror selection when it receives
 * focus, so `insertBlock` can insert at that retained selection without calling
 * `.focus()`. Keeping focus on the menu until insertion finishes prevents the
 * overlapping selection traversal. This test deliberately uses the complex
 * field mix which exposed the timing issue and records every uncaught page
 * error; checking only that the block appears would miss the React exception.
 */
test('inserts a complex CTA block without a detached DOM error', async ({
  mount,
  page
}) => {
  const errors: Array<string> = []
  page.on('pageerror', error => errors.push(error.stack ?? error.message))
  await mount(<RichTextStory />)

  const editor = page.locator('.ProseMirror').first()
  await createEmptyParagraphAfter(page, editor.getByText('Before the block.'))
  await page.getByRole('button', {name: 'Insert block'}).click()
  await page.getByRole('option', {name: 'Call to action'}).click()

  await expect(page.getByRole('textbox', {name: 'CTA title'})).toBeVisible()
  await expect(page.getByText('Action code', {exact: true})).toBeVisible()
  await expect(page.getByText('CTA details', {exact: true})).toBeVisible()
  await expect(page.getByText('Featured', {exact: true})).toBeVisible()

  await page.waitForTimeout(100)
  expect(errors).toEqual([])
})

/**
 * Regression: moving from a nested editor back to its outer editor and typing
 * used to throw from React's `commitBeforeMutationEffects` selection walk.
 *
 * React treats an active `contenteditable="true"` element as React-managed rich
 * text and traverses its complete DOM before every commit so it can restore the
 * selection afterwards. That assumption is invalid here: ProseMirror owns the
 * outer document and nested ProseMirror editors mutate their DOM independently,
 * while React owns only the block forms mounted into stable node-view hosts.
 * After editing nested rich text, React could therefore follow a ProseMirror
 * node which had already been detached and read `parentNode` from null.
 *
 * The editor host is marked `contenteditable="plaintext-only"`. It remains a
 * browser editing host, but React no longer mistakes it for React-managed rich
 * text. ProseMirror continues to own selection restoration, commands, rich
 * clipboard parsing, lists and drag/drop. This scenario crosses both editor
 * boundaries after editing every common block-control shape, and the global
 * page-error guard makes the original exception fail this test directly.
 */
test('edits complex block controls and moves between nested editors', async ({
  mount,
  page
}) => {
  await mount(<RichTextStory />)

  const outerEditor = page.locator('.ProseMirror').first()
  await expect(outerEditor).toHaveAttribute('contenteditable', 'plaintext-only')
  await createEmptyParagraphAfter(
    page,
    outerEditor.getByText('Before the block.', {exact: true})
  )
  await page.getByRole('button', {name: 'Insert block'}).click()
  await page.getByRole('option', {name: 'Call to action'}).click()

  const title = page.getByRole('textbox', {name: 'CTA title'})
  await title.click()
  await page.keyboard.type('Ship it')
  await expect(title).toHaveValue('Ship it')
  await expectNoPageErrors(page)
  const text = page.getByRole('textbox', {name: 'CTA text'})
  await text.fill('Read the release')
  await expect(text).toHaveValue('Read the release')
  await expectNoPageErrors(page)
  const code = page.getByRole('textbox', {name: 'Action code'})
  await code.fill('console.log("cta")')
  await expect(code).toHaveValue('console.log("cta")')
  await expectNoPageErrors(page)
  await page.getByRole('checkbox', {name: 'Featured'}).check({force: true})
  await expectNoPageErrors(page)
  await page.getByRole('button', {name: 'Remove Header'}).click()
  await expectNoPageErrors(page)

  const nestedEditor = page.locator('[data-richtext-field]').last()
  await nestedEditor.locator('.ProseMirror').click()
  await page.keyboard.type('Nested CTA details')
  await expectNoPageErrors(page)
  await outerEditor.getByText('After the block.', {exact: true}).click()
  await page.keyboard.press('Home')
  await page.keyboard.type('Still editing. ')
  await expectNoPageErrors(page)

  await expect(outerEditor).toContainText('Still editing.')
})

test('survives a mixed editing session around several blocks', async ({
  mount,
  page
}) => {
  await mount(<RichTextStory />)

  const editor = page.locator('.ProseMirror').first()
  await editor.getByText('Before the block.', {exact: true}).click()
  await page.keyboard.press('End')
  await page.keyboard.type(' One')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Two')
  await page.getByRole('button', {name: 'Bullet list'}).click()
  await expect(editor.locator('li')).toHaveCount(1)
  await placeCaret(editor.locator('li').first().locator('p').last(), 'end')
  await page.keyboard.press('Enter')
  await expect(editor.locator('li')).toHaveCount(2)
  await page.keyboard.type('Three')
  await expect(editor.locator('li').last()).toContainText('Three')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.getByRole('button', {name: 'Insert block'}).click()
  await page.getByRole('option', {name: 'Callout'}).click()

  await page.getByRole('textbox', {name: 'Title'}).last().fill('Second block')
  await editor.getByText('After the block.', {exact: true}).click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.getByRole('button', {name: 'Italic'}).click()
  await page.getByRole('button', {name: 'Callout settings'}).first().click()
  await page.getByRole('button', {name: 'Duplicate'}).click()

  const blocks = page.locator('[data-richtext-block="true"]')
  await blocks.first().locator('[data-richtext-block-header="true"]').hover()
  await blockHeader(page, 'Callout').first().dragTo(blocks.last())

  await expect(page.getByRole('textbox', {name: 'Title'})).toHaveCount(3)
})

test('applies toolbar formatting to the active segment', async ({
  mount,
  page
}) => {
  await mount(<RichTextStory />)
  // The block renders after the text, clicking before it may miss the text
  // as it moves down
  await expect(page.locator('[data-richtext-block="true"]')).toBeVisible()

  await page
    .locator('.ProseMirror')
    .first()
    .getByText('Before the block.')
    .click()
  await expect(page.locator('[data-richtext-toolbar="true"]')).toBeVisible()
  await page.keyboard.press('ControlOrMeta+A')
  await page.getByRole('button', {name: 'Bold'}).click()

  const value = await page.getByTestId('value').textContent()
  expect(value?.match(/"_type":"bold"/g)).toHaveLength(2)
})

test('drags a single block to another text position', async ({mount, page}) => {
  await mount(<RichTextStory />)

  const block = page.locator('[data-richtext-block="true"]')
  await block.locator('[data-richtext-block-header="true"]').hover()
  await blockHeader(page, 'Callout').dragTo(
    page.getByText('After the block.', {exact: true})
  )

  const value = await page.getByTestId('value').textContent()
  expect(value?.indexOf('After the block.')).toBeLessThan(
    value?.indexOf('callout-1') ?? -1
  )
})

test('disallows embedded blocks inside list items', async ({mount, page}) => {
  await mount(<RichTextStory />)

  const editor = page.locator('.ProseMirror').first()
  await editor.getByText('After the block.', {exact: true}).click()
  await page.getByRole('button', {name: 'Bullet list'}).click()
  await editor.getByText('After the block.', {exact: true}).click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')

  await expect(page.getByRole('button', {name: 'Insert block'})).toHaveCount(0)

  const block = page.locator('[data-richtext-block="true"]')
  await block.locator('[data-richtext-block-header="true"]').hover()
  await blockHeader(page, 'Callout').dragTo(editor.locator('li').last())

  await expect(editor.locator('li [data-richtext-block-host]')).toHaveCount(0)
  await expect(
    editor.locator(':scope > [data-richtext-block-host]')
  ).toHaveCount(1)
})

test('disallows embedded blocks inside tables', async ({mount, page}) => {
  await mount(<RichTextStory />)

  const editor = page.locator('.ProseMirror').first()
  await editor.getByText('After the block.', {exact: true}).click()
  await page.getByRole('button', {name: 'Table'}).click()
  await page.getByRole('menuitem', {name: 'Insert table'}).click()

  const cell = editor.locator('td').first()
  await cell.click()
  await expect(page.getByRole('button', {name: 'Insert block'})).toHaveCount(0)

  const block = page.locator('[data-richtext-block="true"]')
  await block.locator('[data-richtext-block-header="true"]').hover()
  await blockHeader(page, 'Callout').dragTo(cell)

  await expect(cell.locator('[data-richtext-block-host]')).toHaveCount(0)
  await expect(
    editor.locator(':scope > [data-richtext-block-host]')
  ).toHaveCount(1)
})

test('renders inserted tables with an explicit tbody', async ({
  mount,
  page
}) => {
  await mount(<RichTextPlainStory />)

  const editor = page.locator('.ProseMirror').first()
  await editor.getByText('Press Enter', {exact: false}).click()
  await page.getByRole('button', {name: 'Table'}).click()
  await page.getByRole('menuitem', {name: 'Insert table'}).click()

  const table = editor.locator('table')
  await expect(table.locator(':scope > tbody')).toHaveCount(1)
  await expect(table.locator(':scope > tbody > tr')).toHaveCount(3)
  await expect(table.locator(':scope > thead')).toHaveCount(0)
})

test('deletes a table from the table menu', async ({mount, page}) => {
  await mount(<RichTextCustomToolbarStory />)

  const editor = page.locator('.ProseMirror').first()
  await editor.getByText('Custom toolbar content.', {exact: true}).click()
  await page.getByRole('button', {name: 'Table'}).click()
  await page.getByRole('menuitem', {name: 'Quick 2x4 table'}).click()
  await expect(editor.locator('table')).toHaveCount(1)

  await editor.locator('td').first().click()
  await page.getByRole('button', {name: 'Table'}).click()
  await page.getByRole('menuitem', {name: 'Delete table'}).click()

  await expect(editor.locator('table')).toHaveCount(0)
})

test('keeps focus in the selected table cell while typing', async ({
  mount,
  page
}) => {
  await mount(<RichTextCustomToolbarStory />)

  const editor = page.locator('.ProseMirror').first()
  await editor.getByText('Custom toolbar content.', {exact: true}).click()
  await page.getByRole('button', {name: 'Table'}).click()
  await page.getByRole('menuitem', {name: 'Quick 2x4 table'}).click()

  const cells = editor.locator('td')
  const firstCell = cells.first()
  const lastCell = cells.last()
  await lastCell.click()
  await page.keyboard.type('Last cell')
  await page.waitForTimeout(100)
  await firstCell.click()
  await page.keyboard.type('F')
  await page.waitForTimeout(100)
  await page.keyboard.type('irst cell')

  await expect(lastCell).toContainText('Last cell')
  await expect(firstCell).toContainText('First cell')
})

test('reorders embedded blocks by dragging', async ({mount, page}) => {
  await mount(<RichTextStory />)

  await page.getByRole('button', {name: 'Callout settings'}).click()
  await page.getByRole('button', {name: 'Duplicate'}).click()
  const titles = page.getByRole('textbox', {name: 'Title'})
  await titles.nth(1).fill('Second')

  const blocks = page.locator('[data-richtext-block="true"]')
  const handles = blockHeader(page, 'Callout')
  await blocks.first().locator('[data-richtext-block-header="true"]').hover()
  await expect(handles.first()).toBeVisible()
  const targetBounds = await blocks.last().boundingBox()
  if (!targetBounds) throw new Error('Drop target not found')
  await handles.first().dragTo(blocks.last(), {
    targetPosition: {x: targetBounds.width / 2, y: targetBounds.height - 4}
  })

  await expect(titles.first()).toHaveValue('Second')
  await expect(titles.last()).toHaveValue('Important')
})

test('undoes and redoes block duplication and movement', async ({
  mount,
  page
}) => {
  await mount(<RichTextStory />)

  const editor = page.locator('.ProseMirror').first()
  const titles = page.getByRole('textbox', {name: 'Title'})
  await page.getByRole('button', {name: 'Callout settings'}).click()
  await page.getByRole('button', {name: 'Duplicate'}).click()
  await expect(titles).toHaveCount(2)

  await editor.getByText('Before the block.', {exact: true}).click()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(titles).toHaveCount(1)
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(titles).toHaveCount(2)
  await expect(titles.last()).toHaveValue('Important')

  await titles.last().fill('Second')
  const blocks = page.locator('[data-richtext-block="true"]')
  await blocks.first().locator('[data-richtext-block-header="true"]').hover()
  const targetBounds = await blocks.last().boundingBox()
  if (!targetBounds) throw new Error('Drop target not found')
  await blockHeader(page, 'Callout')
    .first()
    .dragTo(blocks.last(), {
      targetPosition: {x: targetBounds.width / 2, y: targetBounds.height - 4}
    })
  await expect(titles.first()).toHaveValue('Second')
  await expect(titles.last()).toHaveValue('Important')

  await editor.getByText('Before the block.', {exact: true}).click()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(titles.first()).toHaveValue('Important')
  await expect(titles.last()).toHaveValue('Second')
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(titles.first()).toHaveValue('Second')
  await expect(titles.last()).toHaveValue('Important')
})

test('undoes and redoes text changes', async ({mount, page}) => {
  await mount(<RichTextStory />)

  const segment = page.locator('.ProseMirror').first()
  await segment.getByText('Before the block.').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' Changed')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(segment).not.toContainText('Changed')
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(segment).toContainText('Changed')
})

interface StoredTextNode extends StoredRichTextNode {
  text?: string
  marks?: Array<StoredRichTextNode>
}

/** The text nodes of the first paragraphs, with their link marks */
async function storedTexts(page: Page): Promise<Array<StoredTextNode>> {
  const value = await storedValue(page)
  return value.flatMap(
    node => (node.content as Array<StoredTextNode> | undefined) ?? []
  )
}

async function storedLinks(page: Page) {
  const texts = await storedTexts(page)
  return texts.flatMap(node =>
    (node.marks ?? [])
      .filter(mark => mark._type === 'link')
      .map(mark => ({text: node.text, ...mark}))
  )
}

test('keeps the title of a stored link while editing it', async ({
  mount,
  page
}) => {
  await mount(<RichTextLinkStory />)

  const editor = page.locator('.ProseMirror').first()
  await placeCaret(editor.locator('a'), 'end')
  await page.getByRole('button', {name: 'Link', exact: true}).click()

  const dialog = page.getByRole('dialog', {name: 'Pick text link'})
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('textbox', {name: /Tooltip/})).toHaveCount(0)
  await dialog.getByRole('button', {name: 'Confirm'}).click()
  await expect(dialog).toHaveCount(0)

  await expect(editor.locator('a')).toHaveAttribute('title', 'Opens the guide')
  await expect
    .poll(() => storedLinks(page))
    .toEqual([
      expect.objectContaining({
        text: 'the guide',
        href: 'https://example.com/guide',
        title: 'Opens the guide'
      })
    ])
})

/** Selects the first occurrence of `text` within `target` */
async function selectSubstring(target: Locator, text: string) {
  await target.evaluate((element, text) => {
    const editor = element.closest('[contenteditable]')
    const selection = window.getSelection()
    if (!(editor instanceof HTMLElement) || !selection)
      throw new Error('Rich text selection target not found')
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const index = node.textContent?.indexOf(text) ?? -1
      if (index < 0) continue
      editor.focus()
      const range = document.createRange()
      range.setStart(node, index)
      range.setEnd(node, index + text.length)
      selection.removeAllRanges()
      selection.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
      return new Promise<void>(resolve =>
        requestAnimationFrame(() => resolve())
      )
    }
    throw new Error(`Text not found: ${text}`)
  }, text)
}

test('links selected text to an external url without a label', async ({
  mount,
  page
}) => {
  await mount(<RichTextLinkStory />)

  const editor = page.locator('.ProseMirror').first()
  await selectSubstring(editor.locator('p').nth(1), 'some')
  await page.getByRole('button', {name: 'Link', exact: true}).click()

  const dialog = page.getByRole('dialog', {name: 'Pick text link'})
  await dialog.getByRole('button', {name: 'External link'}).click()
  const external = page.getByRole('dialog', {name: 'External link'})
  await expect(external.getByRole('textbox', {name: /URL/})).toBeVisible()
  await expect(external.getByRole('textbox', {name: /Label/})).toHaveCount(0)
  await external
    .getByRole('textbox', {name: /URL/})
    .fill('https://example.com/some')
  await external.getByRole('button', {name: 'Add link'}).click()
  await expect(external).toHaveCount(0)
  await dialog.getByRole('button', {name: 'Confirm'}).click()
  await expect(dialog).toHaveCount(0)

  await expect(editor.locator('p').nth(1)).toHaveText('Link some of this text.')
  await expect(editor.locator('p').nth(1).locator('a')).toHaveText('some')
  await expect
    .poll(async () => (await storedLinks(page)).map(link => link.text))
    .toEqual(['the guide', 'some'])
})

test('asks for the label of an external link without selected text', async ({
  mount,
  page
}) => {
  await mount(<RichTextLinkStory />)

  const editor = page.locator('.ProseMirror').first()
  await placeCaret(editor.locator('p').nth(1), 'end')
  await page.getByRole('button', {name: 'Link', exact: true}).click()

  const dialog = page.getByRole('dialog', {name: 'Pick text link'})
  await dialog.getByRole('button', {name: 'External link'}).click()
  const external = page.getByRole('dialog', {name: 'External link'})
  await expect(external.getByRole('textbox', {name: /Label/})).toBeVisible()
})

function selectedText(page: Page) {
  return page.evaluate(() => window.getSelection()?.toString() ?? '')
}

test('selects a whole link on click and removes it in one go', async ({
  mount,
  page
}) => {
  await mount(<RichTextLinkStory />)

  const editor = page.locator('.ProseMirror').first()
  const link = editor.locator('a')
  // Focus first, the toolbar that shows on focus moves the text down
  await editor.getByText('Link some of this text.').click()
  await link.click()
  await expect.poll(() => selectedText(page)).toBe('the guide')

  // A second click places the caret within the link
  await link.click()
  await expect.poll(() => selectedText(page)).toBe('')

  await page.getByRole('button', {name: 'Remove link'}).click()
  await expect(link).toHaveCount(0)
  await expect(editor.locator('p').first()).toHaveText(
    'Read the guide before you start.'
  )
  await expect.poll(() => storedLinks(page)).toEqual([])
  await expect
    .poll(async () => (await storedTexts(page))[0])
    .toEqual({_type: 'text', text: 'Read the guide before you start.'})
  await expect(page.getByRole('button', {name: 'Remove link'})).toHaveCount(0)
})

test('picks the clicked one of two links that touch', async ({mount, page}) => {
  await mount(<RichTextAdjacentLinksStory />)

  const editor = page.locator('.ProseMirror').first()
  await editor.getByText('tail').click()
  // The right edge of the last letter of the first link
  const alpha = editor.locator('a', {hasText: 'alpha'})
  const box = (await alpha.boundingBox())!
  await page.mouse.click(box.x + box.width * 0.9, box.y + box.height / 2)
  await expect.poll(() => selectedText(page)).toBe('alpha')

  // With the caret at the end of the first link, the first one is removed
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => selectedText(page)).toBe('')
  await page.getByRole('button', {name: 'Remove link'}).click()
  await expect(editor.locator('a')).toHaveCount(1)
  await expect(editor.locator('a')).toHaveText('beta')
})

async function clickBelowTrailingBlock(page: Page) {
  const editor = page.locator('.ProseMirror').first()
  const block = editor.locator('> [data-richtext-block-host]').last()
  const blockBox = await block.boundingBox()
  const editorBox = await editor.boundingBox()
  if (!blockBox || !editorBox) throw new Error('Editor not rendered')
  const below = editorBox.y + editorBox.height - (blockBox.y + blockBox.height)
  expect(below).toBeGreaterThanOrEqual(8)
  await page.mouse.click(
    blockBox.x + blockBox.width / 2,
    blockBox.y + blockBox.height + below / 2
  )
}

test('starts a new line below a trailing block', async ({mount, page}) => {
  await mount(<RichTextTrailingBlockStory />)
  await clickBelowTrailingBlock(page)
  await page.keyboard.type('After')

  await expect
    .poll(async () => (await storedValue(page)).map(node => node._type))
    .toEqual(['paragraph', 'Callout', 'paragraph'])
  const value = await storedValue(page)
  expect(value[2]).toEqual({
    _type: 'paragraph',
    content: [{_type: 'text', text: 'After'}]
  })
})

test('shows the caret below a trailing block where typing starts', async ({
  mount,
  page
}) => {
  await mount(<RichTextTrailingBlockStory />)
  const editor = page.locator('.ProseMirror').first()
  await clickBelowTrailingBlock(page)
  const caret = await editor.locator('.ProseMirror-gapcursor').boundingBox()
  const editorBox = await editor.boundingBox()
  if (!caret || !editorBox) throw new Error('No caret')
  // Inside the editor, not on its edge
  expect(caret.y + caret.height).toBeLessThanOrEqual(
    editorBox.y + editorBox.height - 4
  )
  await page.keyboard.type('After')
  const line = await editor.locator('> p').last().boundingBox()
  if (!line) throw new Error('No line')
  expect(Math.abs(line.y - caret.y)).toBeLessThanOrEqual(1)
  expect(Math.abs(line.x - caret.x)).toBeLessThanOrEqual(1)
})

test('leaves the value alone when clicking below a trailing block', async ({
  mount,
  page
}) => {
  await mount(<RichTextTrailingBlockStory />)
  const editor = page.locator('.ProseMirror').first()
  const before = await page.getByTestId('value').textContent()
  const height = (await editor.boundingBox())?.height
  await clickBelowTrailingBlock(page)

  await expect(editor.locator('.ProseMirror-gapcursor')).toHaveCount(1)
  // The new line only opens once clicked
  expect((await editor.boundingBox())?.height).toBeGreaterThan(height ?? 0)

  await expect(page.getByTestId('value')).toHaveText(before ?? '')
  await expect(page.getByTestId('dirty')).toHaveText('false')
})

test('leaves no room below a trailing block once blurred', async ({
  mount,
  page
}) => {
  await mount(<RichTextTrailingBlockStory />)
  const editor = page.locator('.ProseMirror').first()
  const height = (await editor.boundingBox())?.height
  await clickBelowTrailingBlock(page)
  await editor.evaluate(element => (element as HTMLElement).blur())
  await expect
    .poll(async () => (await editor.boundingBox())?.height)
    .toBe(height)
})

test('ignores clicks below a trailing block when read only', async ({
  mount,
  page
}) => {
  await mount(<RichTextReadOnlyTrailingBlockStory />)
  const editor = page.locator('.ProseMirror').first()
  const before = await page.getByTestId('value').textContent()
  const box = await editor.boundingBox()
  if (!box) throw new Error('Editor not rendered')
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 2)
  await page.keyboard.type('After')

  await expect(editor.locator('.ProseMirror-gapcursor')).toHaveCount(0)
  await expect(page.getByTestId('value')).toHaveText(before ?? '')
  await expect(page.getByTestId('dirty')).toHaveText('false')
})

test('reaches a new line with ArrowDown from a trailing block', async ({
  mount,
  page
}) => {
  await mount(<RichTextTrailingBlockStory />)
  await placeCaret(page.locator('.ProseMirror p').first(), 'end')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.type('After')

  await expect
    .poll(async () => (await storedValue(page)).map(node => node._type))
    .toEqual(['paragraph', 'Callout', 'paragraph'])
})

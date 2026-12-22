import {expect, test} from '@playwright/experimental-ct-react'
import {
  EveryField,
  LinksAndImages,
  ListsAndRichText,
  ManyFields,
  Publish
} from './EntryMergeModal.stories.js'

test('saves once every conflict has a choice', async ({mount, page}) => {
  await mount(<ListsAndRichText />)
  await expect(
    page.getByText('Sam saved this page while you were editing')
  ).toBeVisible()
  const apply = page.getByRole('button', {name: 'Apply and save draft'})
  // Neither change is dropped without a choice
  await expect(page.getByRole('radio', {checked: true})).toHaveCount(0)
  await expect(apply).toBeDisabled()
  await expect(page.getByText('3 left to choose')).toBeVisible()
  const title = page.getByRole('radiogroup', {name: 'Title', exact: true})
  await title.getByText("Sam's").click()
  await expect(title.getByRole('radio', {name: "Sam's"})).toBeChecked()
  await page
    .getByRole('radiogroup', {name: 'Body'})
    .getByText('Mine', {exact: true})
    .click()
  // Only the title of this section conflicts, the others are merged
  await page
    .getByRole('radiogroup', {name: 'Sections › Section 1 › Title'})
    .getByText('Mine', {exact: true})
    .click()
  await apply.click()
  await expect(page.locator('pre')).toHaveText(
    '{"title":"theirs","body":"mine","sections/section-1/title":"mine"}'
  )
})

test('keeps all changes of one editor at once', async ({mount, page}) => {
  await mount(<ManyFields />)
  await page.getByRole('button', {name: "Keep all Sam's"}).click()
  await expect(
    page.getByRole('radio', {name: 'Mine'}).first()
  ).not.toBeChecked()
  await page.getByRole('button', {name: 'Apply and save draft'}).click()
  await expect(page.locator('pre')).toContainText('"field10":"theirs"')
})

test('lists what was merged already', async ({mount, page}) => {
  await mount(<ListsAndRichText />)
  await expect(page.getByText('Already merged: 3 changes by Sam')).toBeVisible()
  const intro = page.getByRole('listitem').filter({hasText: 'Intro'})
  await expect(intro.getByRole('insertion')).toBeVisible()
  await expect(
    page.getByRole('listitem').filter({hasText: 'Section 2'})
  ).toContainText('Removed')
})

test('asks before discarding my changes', async ({mount, page}) => {
  await mount(<Publish />)
  await expect(
    page.getByRole('button', {name: 'Apply and publish'})
  ).toBeVisible()
  const discard = page.getByRole('button', {name: 'Discard my changes'})
  await discard.click()
  await page.getByRole('button', {name: 'Keep editing'}).click()
  await discard.click()
  await page.getByRole('button', {name: 'Discard', exact: true}).click()
  await expect(page.locator('pre')).toHaveText('Discarded')
})

test('keeps the header and footer in view with many fields', async ({
  mount,
  page
}) => {
  await page.setViewportSize({width: 390, height: 700})
  await mount(<ManyFields />)
  const apply = page.getByRole('button', {name: 'Apply and save draft'})
  await expect(apply).toBeInViewport()
  await page
    .getByRole('radiogroup', {name: 'Field 10', exact: true})
    .scrollIntoViewIfNeeded()
  await expect(apply).toBeInViewport()
  await expect(
    page.getByText('Sam saved this page while you were editing')
  ).toBeInViewport()
})

test('shows links by where they go', async ({mount, page}) => {
  await mount(<LinksAndImages />)
  const link = page.getByRole('radiogroup', {name: 'Link'})
  await expect(link.getByText('About us')).toBeVisible()
  await expect(link.getByText('Spring sale on example.com')).toBeVisible()
  // Links with the same title still tell apart
  const website = page.getByRole('radiogroup', {name: 'Website'})
  await expect(
    website.getByText('https://example.com/shop · Note Opens in May')
  ).toBeVisible()
  await expect(
    website.getByText('https://shop.example.com · Opens in a new tab')
  ).toBeVisible()
  const image = page.getByRole('radiogroup', {name: 'Image'})
  await expect(image.getByText('Ferns on a shelf')).toBeVisible()
  await expect(image.getByText('Removed')).toBeVisible()
})

test('marks what changed in rich text', async ({mount, page}) => {
  await mount(<EveryField />)
  const article = page.getByRole('radiogroup', {name: 'Article'})
  await expect(article.getByText('Monday', {exact: true}).last()).toHaveCSS(
    'font-weight',
    /[67]00/
  )
  await expect(article.getByText('(Shop)')).toBeVisible()
  await expect(article.getByText('Ferns on a shelf')).toBeVisible()
})

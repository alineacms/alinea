import {expect, test} from '@playwright/experimental-ct-react'
import {
  EveryField,
  LinksAndImages,
  ListsAndRichText,
  ManyFields,
  Publish
} from './EntryMergeModal.stories.js'

test('resolves fields both editors changed', async ({mount, page}) => {
  await mount(<ListsAndRichText />)
  await expect(
    page.getByText('Sam saved this page while you were editing')
  ).toBeVisible()
  await expect(page.getByText(/Merged automatically: Intro/)).toBeVisible()
  const title = page.getByRole('radiogroup', {name: 'Title'})
  // Both values show, yours is kept unless the editor picks theirs
  await expect(title.getByText('Spring sale starts Monday')).toBeVisible()
  await expect(title.getByText('Spring sale', {exact: true})).toBeVisible()
  await expect(title.getByRole('radio', {name: 'Yours'})).toBeChecked()
  await title.getByText("Sam's").click()
  await expect(title.getByRole('radio', {name: "Sam's"})).toBeChecked()
  // Rich text paragraphs have no ids to pair, so it is yours or theirs
  const body = page.getByRole('radiogroup', {name: 'Body'})
  await expect(body.getByRole('radio')).toHaveCount(2)
  await expect(body.getByRole('radio', {name: 'Yours'})).toBeChecked()
  const sections = page.getByRole('radiogroup', {name: 'Sections'})
  await expect(sections.getByText('1 added · 1 removed')).toBeVisible()
  await page.getByRole('button', {name: 'Apply and save draft'}).click()
  await expect(page.locator('pre')).toHaveText(
    '{"title":"theirs","body":"yours","sections":"merge"}'
  )
})

test('discards my changes or publishes', async ({mount, page}) => {
  await mount(<Publish />)
  await expect(
    page.getByRole('button', {name: 'Apply and publish'})
  ).toBeVisible()
  await page.getByRole('button', {name: 'Discard my changes'}).click()
  await expect(page.locator('pre')).toHaveText('Discarded')
})

test('reviews the changes to a list and goes back', async ({mount, page}) => {
  await mount(<ListsAndRichText />)
  await page
    .getByRole('listitem')
    .filter({hasText: 'Sections'})
    .getByRole('button', {name: 'Review changes'})
    .click()
  await expect(page.getByRole('heading', {name: 'Sections'})).toBeVisible()
  const yours = page.getByRole('region', {name: 'Yours'})
  await expect(
    yours.getByRole('listitem').filter({hasText: 'Opening hours'}).first()
  ).toContainText('Changed')
  const theirs = page.getByRole('region', {name: "Sam's"})
  await expect(
    theirs.getByRole('listitem').filter({hasText: 'Section 2'})
  ).toContainText('Removed')
  await expect(
    theirs.getByRole('listitem').filter({hasText: 'Section 4'})
  ).toContainText('Added')
  const choices = page.getByRole('radiogroup', {name: 'Sections'})
  await choices.getByText("Sam's").click()
  await page.getByRole('button', {name: 'All fields'}).click()
  await expect(choices.getByRole('radio', {name: "Sam's"})).toBeChecked()
  await page.getByRole('button', {name: 'Apply and save draft'}).click()
  await expect(page.locator('pre')).toHaveText(
    '{"title":"yours","body":"yours","sections":"theirs"}'
  )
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
    .getByRole('radiogroup', {name: 'Sections'})
    .scrollIntoViewIfNeeded()
  await expect(apply).toBeInViewport()
  await expect(
    page.getByText('Sam saved this page while you were editing')
  ).toBeInViewport()
})

test('renders values through their fields', async ({mount, page}) => {
  await mount(<LinksAndImages />)
  const featured = page.getByRole('radiogroup', {name: 'Featured'})
  await expect(featured.getByText('Yes', {exact: true})).toBeVisible()
  await expect(featured.getByText('No', {exact: true})).toBeVisible()
  const link = page.getByRole('radiogroup', {name: 'Link'})
  await expect(link.getByText('About us')).toBeVisible()
  await expect(link.getByText('Spring sale on example.com')).toBeVisible()
  // A single link or image is yours or theirs, a list of links combines
  await expect(link.getByRole('radio')).toHaveCount(2)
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
  await expect(image.getByText('Empty')).toBeVisible()
  const related = page.getByRole('radiogroup', {name: 'Related pages'})
  await expect(related.getByRole('radio')).toHaveCount(3)
  await expect(related.getByText('Contact')).toBeVisible()
})

test('reviews rich text and changes within rows', async ({mount, page}) => {
  await mount(<EveryField />)
  const review = (field: string) =>
    page
      .getByRole('listitem')
      .filter({has: page.getByRole('radiogroup', {name: field})})
      .getByRole('button', {name: 'Review changes'})
      .click()
  await review('Article')
  const yours = page.getByRole('region', {name: 'Yours'})
  const theirs = page.getByRole('region', {name: "Sam's"})
  await expect(yours.getByText('Monday', {exact: true})).toHaveCSS(
    'font-weight',
    /[67]00/
  )
  await expect(yours.getByText('(Shop)')).toBeVisible()
  await expect(theirs.getByText('Ferns on a shelf')).toBeVisible()
  await page.getByRole('button', {name: 'All fields'}).click()
  await review('Questions')
  await expect(yours.getByText('Longer in december.')).toBeVisible()
  await expect(theirs.getByText('Moved')).toBeVisible()
})

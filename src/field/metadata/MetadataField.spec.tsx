import {expect, test} from '@playwright/experimental-ct-react'
import {Example, WithPreview} from './MetadataField.stories.js'

test('shows the metadata of the preview as placeholders', async ({
  mount,
  page
}) => {
  await mount(<WithPreview />)
  const fields = page.getByRole('textbox')
  await expect(fields.nth(0)).toHaveAttribute('placeholder', 'Page title')
  await expect(fields.nth(1)).toHaveAttribute('placeholder', 'Page description')
  await expect(fields.nth(2)).toHaveAttribute('placeholder', 'Social title')
  await expect(fields.nth(3)).toHaveAttribute('placeholder', 'Page description')
})

test('has no placeholders without a preview', async ({mount, page}) => {
  await mount(<Example />)
  await expect(page.getByRole('textbox').first()).not.toHaveAttribute(
    'placeholder'
  )
})

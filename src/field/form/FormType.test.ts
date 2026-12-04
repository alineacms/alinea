import {createCMS} from '#/core.js'
import {Config, Field, Form} from '#/index.js'
import {isDocument} from '#/core/Document.js'
import type {Infer} from '#/core/Infer.js'
import {Type} from '#/core/Type.js'
import {expect, expectTypeOf, test} from 'bun:test'

test('form types take tabs of their own after Notifications', () => {
  const FormPage = Form.type('Form page', {
    inputs: Form.defaults,
    tabs: {
      page: Field.tab('Page', {fields: {intro: Field.richText('Intro')}})
    }
  })
  const fields = Object.keys(Type.fields(FormPage))
  expect(fields.indexOf('intro')).toBeGreaterThan(fields.indexOf('form'))
  expect(fields.indexOf('intro')).toBeGreaterThan(
    fields.indexOf('formSettings')
  )
})

test('a form with the seo tab of a document is a page', () => {
  const FormPage = Form.type('Form page', {
    inputs: Form.defaults,
    tabs: {
      seo: Config.document.seo(),
      details: Config.document.details({
        fields: {owner: Field.text('Owner')}
      })
    }
  })
  const fields = Object.keys(Type.fields(FormPage))
  expect(isDocument(FormPage)).toBe(true)
  expect(fields.indexOf('metadata')).toBeGreaterThan(
    fields.indexOf('formSettings')
  )
  expect(fields.indexOf('owner')).toBeGreaterThan(fields.indexOf('metadata'))
  expect(isDocument(Form.type('Form', {inputs: Form.defaults}))).toBe(false)
})

test('a form page infers its fields and those of its tabs', () => {
  const Contact = Form.type('Contact', {
    inputs: Form.defaults,
    fields: {intro: Field.text('Intro')},
    tabs: {seo: Config.document.seo(), details: Config.document.details()}
  })
  type Contact = Infer.Entry<typeof Contact>
  expectTypeOf<Contact['title']>().toEqualTypeOf<string>()
  expectTypeOf<Contact['intro']>().toEqualTypeOf<string>()
  expectTypeOf<Contact['metadata']['title']>().toEqualTypeOf<string>()
  expectTypeOf<Contact['formSettings']['keep']>().not.toBeAny()
  const Plain = Form.type('Contact', {inputs: Form.defaults})
  type Plain = Infer.Entry<typeof Plain>
  expectTypeOf<
    'metadata' extends keyof Plain ? true : false
  >().toEqualTypeOf<false>()
})

test('an entry holds one form', () => {
  const Survey = Config.document('Survey', {
    fields: {
      before: Field.form('Before', {inputs: Form.defaults}),
      after: Field.form('After', {inputs: Form.defaults})
    }
  })
  const pages = Config.root('Pages')
  expect(() =>
    createCMS({
      schema: {Survey},
      workspaces: {
        main: Config.workspace('Main', {source: 'content', roots: {pages}})
      }
    })
  ).toThrow(
    'Type "Survey" has more than one Field.form (before, after), an entry holds one form'
  )
})

test('a form is not found inside a list', () => {
  const Survey = Config.document('Survey', {
    fields: {
      steps: Field.list('Steps', {
        schema: {
          step: Config.type('Step', {
            fields: {form: Field.form('Form', {inputs: Form.defaults})}
          })
        }
      })
    }
  })
  const pages = Config.root('Pages')
  expect(() =>
    createCMS({
      schema: {Survey},
      workspaces: {
        main: Config.workspace('Main', {source: 'content', roots: {pages}})
      }
    })
  ).toThrow(
    'Type "Survey" has a Field.form inside "steps", place it in a tab or the fields of the type'
  )
})

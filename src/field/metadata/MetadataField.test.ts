import {document, isDocument} from '#/core/Document.js'
import {Type, type} from '#/core/Type.js'
import {Field} from '#/core/Field.js'
import {check} from '#/field/check.js'
import {path} from '#/field/path.js'
import {text} from '#/field/text.js'
import {suite} from '@alinea/suite'
import {
  MetadataTimestampField,
  MetadataUserField,
  auditMetadata,
  hasAuditMetadata,
  metadata
} from './MetadataField.js'

const test = suite(import.meta)

const user = {
  sub: 'user',
  roles: ['admin'],
  name: 'John Doe',
  email: 'info@codeurs.be'
}

const Article = type('Article', {
  fields: {
    metadata: metadata()
  }
})

test('metadata audit stamps created and updated fields on create', () => {
  const date = new Date('2021-11-09T13:33:19.948Z')
  const result = Type.beforeSave(
    Article,
    {metadata: {title: 'Title'}},
    {action: 'create', user, now: date}
  )

  test.equal(result.metadata, {
    title: 'Title',
    createdAt: 1636464799,
    createdBy: {name: 'John Doe', email: 'info@codeurs.be'},
    updatedAt: 1636464799,
    updatedBy: {name: 'John Doe', email: 'info@codeurs.be'}
  })
})

test('metadata audit preserves created fields when updating', () => {
  const date = new Date('2023-06-02T10:57:19.584Z')
  const result = Type.beforeSave(
    Article,
    {
      metadata: {
        createdAt: 1636464799,
        createdBy: {name: 'Jane Doe', email: 'jane@example.com'},
        updatedAt: 1663839000,
        updatedBy: {name: 'Jane Doe', email: 'jane@example.com'}
      }
    },
    {action: 'update', user, now: date}
  )

  test.equal(result.metadata, {
    createdAt: 1636464799,
    createdBy: {name: 'Jane Doe', email: 'jane@example.com'},
    updatedAt: 1685703439,
    updatedBy: {name: 'John Doe', email: 'info@codeurs.be'}
  })
})

test('metadata audit leaves unknown created fields empty when updating', () => {
  const date = new Date('2023-06-02T10:57:19.584Z')
  const result = Type.beforeSave(
    Article,
    {
      metadata: {
        createdAt: null,
        createdBy: {name: '', email: ''},
        updatedAt: null,
        updatedBy: {name: '', email: ''}
      }
    },
    {action: 'update', user, now: date}
  )

  test.equal(result.metadata, {
    createdAt: null,
    createdBy: {name: '', email: ''},
    updatedAt: 1685703439,
    updatedBy: {name: 'John Doe', email: 'info@codeurs.be'}
  })
})

test('audit metadata leaves unknown created fields and empty aliases out', () => {
  const File = type('File', {fields: {metadata: auditMetadata()}})
  const date = new Date('2023-06-02T10:57:19.584Z')
  const result = Type.beforeSave(
    File,
    {
      metadata: {
        createdAt: null,
        createdBy: {name: '', email: ''},
        updatedAt: null,
        updatedBy: {name: '', email: ''},
        aliases: []
      }
    },
    {action: 'update', user, now: date}
  )

  test.equal(result.metadata, {
    updatedAt: 1685703439,
    updatedBy: {name: 'John Doe', email: 'info@codeurs.be'}
  })
})

test('metadata audit converts existing ISO created dates to timestamps', () => {
  const date = new Date('2023-06-02T10:57:19.584Z')
  const result = Type.beforeSave(
    Article,
    {
      metadata: {
        createdAt: '2021-11-09T13:33:19.948Z',
        createdBy: {name: 'Jane Doe', email: 'jane@example.com'}
      }
    },
    {action: 'update', user, now: date}
  )

  test.equal(result.metadata, {
    createdAt: 1636464799,
    createdBy: {name: 'Jane Doe', email: 'jane@example.com'},
    updatedAt: 1685703439,
    updatedBy: {name: 'John Doe', email: 'info@codeurs.be'}
  })
})

test('metadata fields can be initialized deeply before editing', () => {
  const result = Type.withInitialValue(Article, {
    metadata: {title: 'Title'}
  })

  test.equal(result.metadata, {
    title: 'Title',
    description: '',
    aliases: [],
    openGraph: {
      image: null,
      title: '',
      description: ''
    },
    createdAt: null,
    createdBy: {name: '', email: ''},
    updatedAt: null,
    updatedBy: {name: '', email: ''}
  })
})

test('metadata audit fields use custom display fields', () => {
  const fields = Field.options(Article.metadata).fields

  test.is(Article.metadata.aliases, fields.aliases)
  test.ok(fields.createdAt instanceof MetadataTimestampField)
  test.ok(fields.updatedAt instanceof MetadataTimestampField)
  test.ok(fields.createdBy instanceof MetadataUserField)
  test.ok(fields.updatedBy instanceof MetadataUserField)
})

test('document metadata stays one record split over SEO and details', () => {
  const Page = document('Page', {fields: {}})
  const options = Field.options(Page.metadata)

  test.ok(options.sections)
  test.equal(Object.keys(Type.fields(Page)), ['title', 'path', 'metadata'])
  test.equal(Object.keys(Type.fields(options.seo)), [
    'title',
    'description',
    'openGraph'
  ])
  test.equal(Object.keys(Type.fields(options.details)), [
    'createdAt',
    'createdBy',
    'updatedAt',
    'updatedBy',
    'aliases'
  ])
  test.is(options.seo.title, options.fields.title)
  test.is(options.details.aliases, Page.metadata.aliases)
  test.equal(
    Object.keys(Type.initialValue(Page).metadata as object).sort(),
    Object.keys(Type.fields(options.fields)).sort()
  )
})

test('documents add fields to the SEO and details tabs', () => {
  const Page = document('Page', {
    fields: {body: text('Body')},
    seo: {brand: check('Brand the share image')},
    details: {reviewer: text('Reviewer')}
  })
  const {seo, details} = Type.tabs(Page)!
  test.equal(Object.keys(Type.fields(seo)), ['metadata', 'brand'])
  test.equal(Object.keys(Type.fields(details)), ['reviewer'])
  test.equal(Object.keys(Type.fields(Page)), [
    'title',
    'path',
    'body',
    'metadata',
    'brand',
    'reviewer'
  ])
})

test('documents let their fields replace the title', () => {
  const title = text('Headline')
  const Page = document('Page', {fields: {title}})
  test.is(Page.title, title)
})

test('documents refuse a field defined twice', () => {
  test.throws(
    () => document('Page', {fields: {}, details: {path: text('Path')}}),
    'Field "path" is defined twice'
  )
})

test('types with either metadata field store audit details', () => {
  const File = type('File', {fields: {metadata: auditMetadata()}})
  const Other = type('Other', {fields: {metadata: text('Metadata')}})
  test.ok(hasAuditMetadata(Article))
  test.ok(hasAuditMetadata(document('Page', {fields: {}})))
  test.ok(hasAuditMetadata(File))
  test.not.ok(hasAuditMetadata(Other))
  test.not.ok(hasAuditMetadata(type('Plain', {fields: {}})))
})

test('pages are told apart by their metadata field', () => {
  const Page = type('Page', {
    fields: {title: text('Title')},
    tabs: {seo: document.seo(), details: document.details()}
  })
  test.ok(isDocument(document('Page', {fields: {}})))
  test.ok(isDocument(Page))
  test.not.ok(isDocument(type('Block', {fields: {}})))
})

test('the seo tab passes options to the title and description', () => {
  const seo = document.seo({
    title: {
      validate: value =>
        /\|\s*brand/i.test(value) ? 'The site adds the brand' : undefined
    },
    description: {help: 'Shown in search results'}
  })
  const {validate} = Field.options(seo.metadata.title)
  test.is(validate?.('About | Brand'), 'The site adds the brand')
  test.is(validate?.('About'), undefined)
  const description = Field.options(seo.metadata.description)
  test.is(description.help, 'Shown in search results')
  test.ok(description.multiline)
})

test('a document is a type with the document tabs', () => {
  const fields = {body: text('Body')}
  const Shorthand = document('Page', {fields, seo: {brand: check('Brand')}})
  const Page = type('Page', {
    fields: {title: text('Title'), path: path('Path'), ...fields},
    tabs: {
      seo: document.seo({fields: {brand: check('Brand')}}),
      details: document.details()
    }
  })
  test.equal(
    Object.keys(Type.fields(Page)),
    Object.keys(Type.fields(Shorthand))
  )
  test.equal(Type.initialValue(Page), Type.initialValue(Shorthand))
})

test('documents ignore a metadata field of their own', () => {
  const Page = document('Page', {fields: {metadata: metadata()}})
  test.is(Page.metadata, Type.field(Type.tabs(Page)!.seo, 'metadata'))
})

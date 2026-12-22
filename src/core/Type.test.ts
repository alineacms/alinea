import {suite} from '@alinea/suite'
import {document} from '#/core/Document.js'
import {Section} from '#/core/Section.js'
import {Type, type} from '#/core/Type.js'
import type {TabsSection} from '#/field/tabs/Tabs.js'
import {
  entry,
  image,
  link,
  list,
  object,
  richText,
  tab,
  tabs,
  text
} from '#/field.js'
import {ElementNode, Mark, Node, type TextDoc, TextNode} from './TextDoc.js'
import {ListRow} from './ListRow.js'

const Test = type('Test', {
  fields: {
    a: text('A'),
    b: text('B', {searchable: true}),
    list: list('List', {
      schema: {
        Sub: type('Sub', {
          fields: {
            c: text('C'),
            d: text('D', {searchable: true}),
            body: richText('Body')
          }
        })
      }
    }),
    rich: richText('Rich', {searchable: true})
  }
})

const value = {
  a: 'A',
  b: 'B',
  list: [
    {
      [ListRow.type]: 'Sub',
      [ListRow.id]: '123',
      _anchor: 'block-anchor',
      _label: 'Block anchor',
      c: 'C',
      d: 'D',
      body: [
        {
          [Node.type]: 'heading',
          _anchor: 'nested-heading',
          [ElementNode.content]: [
            {[Node.type]: 'text', [TextNode.text]: 'Nested heading'}
          ]
        }
      ]
    }
  ],
  rich: [
    {
      [Node.type]: 'heading',
      _anchor: 'rich-heading',
      [ElementNode.content]: [
        {
          [Node.type]: 'text',
          [TextNode.text]: 'Rich text'
        }
      ]
    },
    {
      [Node.type]: 'paragraph',
      [ElementNode.content]: [
        {
          [Node.type]: 'text',
          [TextNode.text]: 'Lorem ipsum',
          [TextNode.marks]: [{[Mark.type]: 'anchor', id: 'inline-anchor'}]
        }
      ]
    }
  ]
}

const test = suite(import.meta)

test('Searchable text', () => {
  const text = Type.searchableText(Test, value)
  test.is(text, 'B D Rich text Lorem ipsum')
})

test('Anchors', () => {
  const anchors = Type.anchors(Test, value)
  test.equal(
    anchors.map(anchor => ({
      id: anchor.id,
      fieldPath: anchor.fieldPath,
      fieldLabel: anchor.fieldLabel
    })),
    [
      {
        id: 'block-anchor',
        fieldPath: 'list.123.block-anchor',
        fieldLabel: 'List'
      },
      {
        id: 'nested-heading',
        fieldPath: 'list.123.body.0.nested-heading',
        fieldLabel: 'Body'
      },
      {
        id: 'rich-heading',
        fieldPath: 'rich.0.rich-heading',
        fieldLabel: 'Rich'
      },
      {
        id: 'inline-anchor',
        fieldPath: 'rich.1.content.0.inline-anchor',
        fieldLabel: 'Rich'
      }
    ]
  )
})

test('derives list anchors from labels', () => {
  const Labeled = type('Labeled', {
    fields: {
      items: list('Items', {
        schema: {
          Item: type('Item', {fields: {title: text('Title')}})
        }
      })
    }
  })
  const value = {
    items: [
      {
        [ListRow.type]: 'Item',
        [ListRow.id]: 'item-1',
        _label: 'Learn more about our technology',
        title: 'Technology'
      }
    ]
  }

  const initialized = Type.withInitialValue(Labeled, value)
  test.equal(initialized, {
    items: [
      {
        [ListRow.type]: 'Item',
        [ListRow.id]: 'item-1',
        _label: 'Learn more about our technology',
        _anchor: 'learn-more-about-our-technology',
        title: 'Technology'
      }
    ]
  })
})

test('derives rich text block anchors from labels', () => {
  const Rich = type('Rich', {
    fields: {
      body: richText('Body', {
        schema: {
          Note: type('Note', {fields: {text: text('Text')}})
        }
      })
    }
  })
  const value = {
    body: [
      {_type: 'Note', _id: 'note-1', _label: 'Read this first'},
      {_type: 'Note', _id: 'note-2', _label: 'Read this first'}
    ]
  }

  const initialized = Type.withInitialValue(Rich, value) as typeof value
  test.equal(
    initialized.body.map(block => (block as {_anchor?: string})._anchor),
    ['read-this-first', 'read-this-first-2']
  )
  test.equal(
    Type.anchors(Rich, initialized).map(anchor => anchor.fieldPath),
    ['body.note-1.read-this-first', 'body.note-2.read-this-first-2']
  )
})

test('does not derive link anchors from labels', () => {
  const Linked = type('Linked', {
    fields: {
      links: link.multiple('Links')
    }
  })
  const value = {
    links: [
      {
        [ListRow.type]: 'entry',
        [ListRow.id]: 'link-1',
        _label: 'Learn more about our technology',
        _entry: 'entry-1'
      }
    ]
  }

  const initialized = Type.withInitialValue(Linked, value)
  const saved = Type.beforeSave(Linked, value, {
    action: 'update',
    now: new Date(0)
  })
  const anchoredValue = {
    links: [
      {
        ...value.links[0],
        _anchor: 'details'
      }
    ]
  }

  test.equal(initialized, value)
  test.equal(saved, value)
  test.equal(Type.anchors(Linked, anchoredValue), [])
  test.equal(
    Type.beforeSave(Linked, anchoredValue, {
      action: 'update',
      now: new Date(0)
    }),
    anchoredValue
  )
})

test('Normalizes anchors across every field in an entry', () => {
  const Anchored = type('Anchored', {
    fields: {
      intro: richText('Intro'),
      sections: list('Sections', {
        schema: {
          Section: type('Section', {fields: {title: text('Title')}})
        }
      }),
      outro: richText('Outro')
    }
  })
  const duplicateHeading = {
    [Node.type]: 'heading',
    _anchor: 'same',
    [ElementNode.content]: [
      {
        [Node.type]: 'text',
        [TextNode.text]: 'Same',
        [TextNode.marks]: [{[Mark.type]: 'anchor', id: 'same'}]
      }
    ]
  }
  const input = {
    intro: [
      duplicateHeading,
      {
        [Node.type]: 'paragraph',
        [ElementNode.content]: [
          {
            [Node.type]: 'text',
            [TextNode.text]: 'First inline',
            [TextNode.marks]: [{[Mark.type]: 'anchor', id: 'same'}]
          },
          {
            [Node.type]: 'text',
            [TextNode.text]: ' separator '
          },
          {
            [Node.type]: 'text',
            [TextNode.text]: 'Second inline',
            [TextNode.marks]: [{[Mark.type]: 'anchor', id: 'same'}]
          }
        ]
      }
    ],
    sections: [
      {
        [ListRow.type]: 'Section',
        [ListRow.id]: 'first',
        _label: 'Same'
      },
      {
        [ListRow.type]: 'Section',
        [ListRow.id]: 'second',
        _anchor: 'same'
      }
    ],
    outro: [duplicateHeading]
  }

  const initialized = Type.withInitialValue(Anchored, input)
  const initializedIntro = initialized.intro as TextDoc
  const initializedHeading = initializedIntro[0]
  const initializedHeadingText = Node.isElement(initializedHeading)
    ? initializedHeading.content?.[0]
    : undefined
  test.is(
    initializedHeadingText && Node.isText(initializedHeadingText)
      ? initializedHeadingText.marks
      : undefined,
    undefined
  )
  test.equal(
    Type.anchors(Anchored, initialized).map(anchor => anchor.id),
    ['same', 'same-2', 'same-3', 'same-4', 'same-5', 'same-6']
  )
  test.equal(
    Type.anchors(
      Anchored,
      Type.beforeSave(Anchored, input, {
        action: 'update',
        now: new Date(0)
      })
    ).map(anchor => anchor.id),
    ['same', 'same-2', 'same-3', 'same-4', 'same-5', 'same-6']
  )
})

test('Localizes entry links to translated targets', () => {
  const Row = type('Row', {fields: {link: link('Link')}})
  const Linked = type('Linked', {
    fields: {
      single: entry('Single'),
      many: link.multiple('Many', {fields: {related: entry('Related')}}),
      rows: list('Rows', {schema: {Row}}),
      picture: image('Picture'),
      body: richText('Body')
    }
  })
  const input = {
    single: {_type: 'entry', _id: 'single', _entry: 'news', _locale: 'nl'},
    many: [
      {
        _type: 'entry',
        _id: 'many-1',
        _index: 'a0',
        _entry: 'news',
        _locale: 'nl',
        related: {_type: 'entry', _id: 'related', _entry: 'news'}
      },
      {
        _type: 'entry',
        _id: 'many-2',
        _index: 'a1',
        _entry: 'about',
        _locale: 'nl'
      }
    ],
    rows: [
      {
        _type: 'Row',
        _id: 'row-1',
        _index: 'a0',
        link: {_type: 'entry', _id: 'link', _entry: 'news', _locale: 'nl'}
      }
    ],
    picture: {_type: 'image', _id: 'picture', _entry: 'media-1'},
    body: [
      {
        [Node.type]: 'paragraph',
        [ElementNode.content]: [
          {
            [Node.type]: 'text',
            [TextNode.text]: 'Nieuws & events',
            [TextNode.marks]: [
              {
                [Mark.type]: 'link',
                _id: 'mark-1',
                _link: 'entry',
                _entry: 'news',
                _locale: 'nl'
              },
              {
                [Mark.type]: 'link',
                _id: 'mark-2',
                _link: 'file',
                _entry: 'media-1'
              }
            ]
          }
        ]
      }
    ]
  }
  const snapshot = structuredClone(input)

  test.equal(
    Type.references(Linked, input)
      .filter(reference => reference.linkType === 'entry')
      .map(reference => reference.targetId)
      .sort(),
    ['about', 'news', 'news', 'news', 'news', 'news']
  )

  const localized = Type.localizeLinks(Linked, input, {
    locale: 'fr',
    entryIds: new Set(['news', 'media-1'])
  })
  test.equal(localized, {
    single: {...input.single, _locale: 'fr'},
    many: [
      {
        ...input.many[0],
        _locale: 'fr',
        related: {...input.many[0].related, _locale: 'fr'}
      },
      input.many[1]
    ],
    rows: [{...input.rows[0], link: {...input.rows[0].link, _locale: 'fr'}}],
    picture: input.picture,
    body: [
      {
        [Node.type]: 'paragraph',
        [ElementNode.content]: [
          {
            ...input.body[0].content[0],
            [TextNode.marks]: [
              {...input.body[0].content[0].marks[0], _locale: 'fr'},
              input.body[0].content[0].marks[1]
            ]
          }
        ]
      }
    ]
  })
  test.equal(input, snapshot)
  const many = localized.many as typeof input.many
  test.is(many[1], input.many[1])
  test.is(localized.picture, input.picture)
  test.is(
    Type.localizeLinks(Linked, input, {
      locale: 'fr',
      entryIds: new Set(['missing'])
    }),
    input
  )
})

test('localizeLinks leaves shared fields alone', () => {
  // A shared value is saved to every language
  const Linked = type('Linked', {
    fields: {
      own: entry('Own'),
      shared: entry('Shared', {shared: true})
    }
  })
  const input = {
    own: {_type: 'entry', _id: 'own', _entry: 'news'},
    shared: {_type: 'entry', _id: 'shared', _entry: 'news'}
  }
  const localized = Type.localizeLinks(Linked, input, {
    locale: 'nl',
    entryIds: new Set(['news'])
  })
  test.equal(localized, {...input, own: {...input.own, _locale: 'nl'}})
})

test('sharedData writes the shared fields of an object into its value', () => {
  const Page = type('Page', {
    fields: {
      title: text('Title'),
      settings: object('Settings', {
        fields: {
          keep: text('Keep', {shared: true}),
          message: text('Message')
        }
      }),
      other: object('Other', {fields: {note: text('Note')}})
    }
  })
  const source = {
    title: 'Page',
    settings: {keep: '90', message: 'Thanks'},
    other: {note: 'Own'}
  }
  // Into another language: its own message stays
  test.equal(
    Type.sharedData(Page, source, {
      title: 'Pagina',
      settings: {keep: '30', message: 'Bedankt'},
      other: {note: 'Eigen'}
    }),
    {settings: {keep: '90', message: 'Bedankt'}}
  )
  // Into a new translation: only what is shared
  test.equal(Type.sharedData(Page, source), {settings: {keep: '90'}})
  // Without shared fields there is nothing to write
  const Plain = type('Plain', {
    fields: {other: object('Other', {fields: {note: text('Note')}})}
  })
  test.is(Type.sharedData(Plain, {other: {note: 'Own'}}), undefined)
})

test('localizeLinks leaves shared fields in an object alone', () => {
  const Linked = type('Linked', {
    fields: {
      links: object('Links', {
        fields: {own: entry('Own'), shared: entry('Shared', {shared: true})}
      })
    }
  })
  const links = {
    own: {_type: 'entry', _id: 'own', _entry: 'news'},
    shared: {_type: 'entry', _id: 'shared', _entry: 'news'}
  }
  const localized = Type.localizeLinks(
    Linked,
    {links},
    {locale: 'nl', entryIds: new Set(['news'])}
  )
  test.equal(localized, {
    links: {...links, own: {...links.own, _locale: 'nl'}}
  })
})

test('references carry the labels of the fields leading to them', () => {
  const Documents = type('Documents', {
    fields: {links: link.multiple('Links')}
  })
  const Page = type('Page', {
    fields: {
      seo: object('Metadata', {
        fields: {
          openGraph: object('Open Graph', {fields: {image: image('Image')}})
        }
      }),
      blocks: list('Blocks', {schema: {Documents}}),
      body: richText('Body')
    }
  })
  const references = Type.references(Page, {
    seo: {openGraph: {image: {_type: 'image', _id: 'og', _entry: 'img'}}},
    blocks: [
      {
        _type: 'Documents',
        _id: 'row',
        _index: 'a0',
        links: [{_type: 'file', _id: 'l', _index: 'a0', _entry: 'pdf'}]
      }
    ],
    body: [
      {
        [Node.type]: 'paragraph',
        [ElementNode.content]: [
          {
            [Node.type]: 'text',
            [TextNode.text]: 'Download',
            [TextNode.marks]: [
              {[Mark.type]: 'link', _id: 'm', _link: 'file', _entry: 'doc'}
            ]
          }
        ]
      }
    ]
  })
  test.equal(
    references.map(reference => [reference.targetId, reference.fieldLabels]),
    [
      ['img', ['Metadata', 'Open Graph', 'Image']],
      ['pdf', ['Blocks', 'Documents', 'Links']],
      ['doc', ['Body']]
    ]
  )
})

test('container types can leave out their fields', () => {
  const Container = type('Container', {contains: ['Test']})
  test.equal(Type.fields(Container), {})
  test.equal(Type.contains(Container), ['Test'])
  // @ts-expect-error Types without children need fields
  const invalid = () => type('Invalid', {})
  test.ok(invalid)
})

test('tabs are stored as fields but left out of the form', () => {
  const Hero = type('Hero', {
    fields: {heading: text('Heading')},
    tabs: {style: tab('Style', {fields: {background: text('Background')}})}
  })
  const row: Type.Infer<typeof Hero> = {heading: 'Hello', background: 'blue'}
  test.is(row.background, 'blue')
  test.equal(Object.keys(Type.fields(Hero)), ['heading', 'background'])
  test.equal(Object.keys(Type.tabs(Hero)!), ['style'])
  test.equal(
    Type.sections(Hero).flatMap(section =>
      Object.keys(Section.fields(section))
    ),
    ['heading']
  )
  test.is(Type.initialValue(Hero).background, '')
  test.is(Type.tabs(type('Plain', {fields: {}})), undefined)
  test.throws(
    () =>
      type('Twice', {
        fields: {heading: text('Heading')},
        tabs: {style: tab('Style', {fields: {heading: text('Heading')}})}
      }),
    'defined twice'
  )
})

test('a type view is a path or a component', () => {
  const View = () => null
  const Page = type('Page', {fields: {}, view: View})
  test.is(Type.referencedViews(Page).length, 0)
  test.equal(Type.referencedViews(type('Post', {fields: {}, view: '@/Post'})), [
    '@/Post'
  ])
})

test('the views of tabs are referenced, to be bundled', () => {
  const Program = type('Program', {
    fields: {},
    tabs: {analytics: tab('Analytics', {view: '@/views/Analytics#Analytics'})}
  })
  test.ok(Type.referencedViews(Program).includes('@/views/Analytics#Analytics'))
})

test('a field name is used once over the fields, sections and tabs', () => {
  const settings = tab('Settings', {fields: {name: text('Name')}})
  test.throws(
    () => type('Page', {fields: {}, tabs: {settings, other: settings}}),
    'Field "name" is defined twice'
  )
  test.throws(
    () => type('Page', {fields: {...tabs(settings), name: text('Name')}}),
    'Field "name" is defined twice'
  )
})

import {Button} from '#/components.js'
import {
  type EntryMerge,
  type EntryMergeLink,
  entryMerge
} from '#/dashboard/atoms/entryMerge.js'
import type {Type} from '#/core/Type.js'
import {rebaseValue} from '#/dashboard/atoms/ReactiveNode.js'
import {StoryProvider} from '#/dashboard/StoryProvider.js'
import {Config, Field} from '#/index.js'
import {useState} from 'react'
import {views} from '../../field/views.js'
import {EntryMergeModal} from './EntryMergeModal.js'

const Section = Config.type('Section', {
  fields: {title: Field.text('Title')}
})

const Page = Config.document('Page', {
  fields: {
    intro: Field.text('Intro'),
    summary: Field.text('Summary', {multiline: true}),
    servings: Field.number('Servings'),
    featured: Field.check('Featured'),
    body: Field.richText('Body'),
    sections: Field.list('Sections', {schema: {Section}}),
    link: Field.link('Link'),
    website: Field.url('Website', {
      fields: {note: Field.text('Note')}
    }),
    related: Field.entry.multiple('Related pages'),
    image: Field.image('Image'),
    ...Object.fromEntries(
      Array.from({length: 10}, (_, index) => [
        `field${index + 1}`,
        Field.text(`Field ${index + 1}`)
      ])
    )
  }
})

// A tiny image as the preview of the linked images
const preview = (color: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="${color}"/></svg>`
  )}`

const links = new Map<string, EntryMergeLink>([
  ['home', {title: 'Home'}],
  ['about', {title: 'About us'}],
  ['contact', {title: 'Contact'}],
  ['shop', {title: 'Shop'}],
  ['tulips', {title: 'Tulips in the garden', preview: preview('#e0567a')}],
  ['ferns', {title: 'Ferns on a shelf', preview: preview('#3f8f5a')}]
])

function paragraphs(...lines: Array<string>) {
  return lines.map(text => ({
    _type: 'paragraph',
    content: [{_type: 'text', text}]
  }))
}

function section(id: number, title = `Section ${id}`) {
  return {_id: `section-${id}`, _index: `a${id}`, _type: 'Section', title}
}

function entry(id: string, target: string) {
  return {_id: id, _index: `a${id}`, _type: 'entry', _entry: target}
}

function website(url: string, target: string, note: string) {
  return {
    _id: 'website',
    _type: 'url',
    _url: url,
    _title: 'Our shop',
    _target: target,
    note
  }
}

function image(target: string) {
  return {_id: 'image', _type: 'image', _entry: target}
}

type Values = Record<string, unknown>

interface Scenario {
  loaded: Values
  mine: Values
  theirs: Values
  type?: Type
}

function scenario({loaded, type = Page, ...edits}: Scenario): EntryMerge {
  const mine = {...loaded, ...edits.mine}
  const theirs = {...loaded, ...edits.theirs}
  const conflicts = Array<Array<string>>()
  rebaseValue(loaded, mine, theirs, conflicts)
  return entryMerge({
    type,
    loaded,
    mine,
    theirs,
    conflicts,
    locale: null,
    links,
    name: 'Sam',
    date: Date.now() - 5 * 60_000
  })
}

const longText =
  'A very long description that goes on and on about the spring sale, the plants and pots on offer, the opening hours of the shop in town, the delivery options and the trees we plant for every order, so it never fits in a card.'

const simpleFields = scenario({
  loaded: {title: 'Spring sale', summary: 'Sale', servings: 4, featured: false},
  mine: {
    title: 'Spring sale starts Monday',
    summary: '',
    servings: 8,
    featured: true
  },
  theirs: {
    title: 'Our spring sale',
    summary: 'Twenty percent off all plants and pots, this weekend only.',
    servings: 6,
    featured: false
  }
})

const listsAndRichText = scenario({
  loaded: {
    title: 'Spring',
    intro: 'Hello',
    body: paragraphs(
      'Our spring sale starts Monday.',
      'Come early, the best ones go first.'
    ),
    sections: [section(1), section(2), section(3)]
  },
  mine: {
    title: 'Spring sale starts Monday',
    body: paragraphs(
      'Our spring sale starts Monday with twenty percent off all plants.',
      'Come early, the best ones go first.'
    ),
    sections: [section(1, 'Opening hours'), section(2), section(3)]
  },
  theirs: {
    title: 'Spring sale',
    intro: 'Welcome to the spring sale',
    body: paragraphs(
      'Our spring sale starts Monday.',
      'Come early, the best ones go first.',
      'Delivery is free for orders over fifty euros.'
    ),
    sections: [section(1, 'When we are open'), section(3), section(4)]
  }
})

const linksAndImages = scenario({
  loaded: {
    featured: false,
    link: entry('link', 'home'),
    website: website('https://example.com', '_self', ''),
    related: [entry('1', 'home')],
    image: image('tulips')
  },
  mine: {
    featured: true,
    link: entry('link', 'about'),
    website: website('https://example.com/shop', '_self', 'Opens in May'),
    related: [entry('1', 'home'), entry('2', 'about')],
    image: image('ferns')
  },
  theirs: {
    featured: false,
    link: {
      _id: 'link',
      _type: 'url',
      _url: 'https://example.com/spring',
      _title: 'Spring sale on example.com',
      _target: '_blank'
    },
    website: website('https://shop.example.com', '_blank', ''),
    related: [entry('3', 'contact'), entry('4', 'shop')],
    image: null
  }
})

const manyFields = scenario({
  loaded: Object.fromEntries(
    Array.from({length: 10}, (_, index) => [`field${index + 1}`, 'Value'])
  ),
  mine: {
    ...Object.fromEntries(
      Array.from({length: 10}, (_, index) => [
        `field${index + 1}`,
        `My value ${index + 1}`
      ])
    ),
    sections: [section(1, 'Opening hours')]
  },
  theirs: {
    ...Object.fromEntries(
      Array.from({length: 10}, (_, index) => [
        `field${index + 1}`,
        `Their value ${index + 1}`
      ])
    ),
    sections: [section(2)]
  }
})

const longValues = scenario({
  loaded: {summary: '', intro: '', body: paragraphs('First line')},
  mine: {
    summary: longText,
    intro:
      'https://example.com/shop/spring-sale/plants-and-pots/twenty-percent-off/this-weekend-only?utm_source=newsletter',
    body: paragraphs(longText, 'Second paragraph', 'Third paragraph')
  },
  theirs: {
    summary: `${longText} ${longText}`,
    intro:
      'Supercalifragilisticexpialidociousplantsandpotsforeverybodyinthewholetown',
    body: paragraphs('First line', longText)
  }
})

const Faq = Config.type('Question', {
  fields: {
    question: Field.text('Question'),
    category: Field.select('Category', {
      options: {shipping: 'Shipping', payment: 'Payment'}
    }),
    link: Field.link('Read more'),
    open: Field.check('Open by default'),
    answer: Field.richText('Answer'),
    steps: Field.list('Steps', {schema: {Section}})
  }
})

const localise = Field.localiser({locales: ['en', 'nl']})

const Everything = Config.document('Everything', {
  fields: {
    code: Field.code('Code'),
    date: Field.date('Date'),
    time: Field.time('Time'),
    size: Field.select('Size', {options: {s: 'Small', l: 'Large'}}),
    tags: Field.select.multiple('Tags', {
      options: {
        sale: 'Sale',
        spring: 'Spring',
        plants: 'Plants',
        pots: 'Pots',
        trees: 'Trees'
      }
    }),
    data: Field.json('Data'),
    address: Field.object('Address', {
      fields: {
        street: Field.text('Street'),
        city: Field.text('City'),
        country: Field.text('Country'),
        phone: Field.text('Phone')
      }
    }),
    slogan: localise(Field.text('Slogan')),
    gallery: Field.image.multiple('Gallery'),
    faq: Field.list('Questions', {schema: {Faq}}),
    article: Field.richText('Article', {schema: {Section}})
  }
})

const steps = [section(1, 'Order'), section(2, 'Pay')]
const question = {
  _id: 'q1',
  _index: 'a1',
  _type: 'Faq',
  question: 'How long does delivery take?',
  category: 'shipping',
  link: entry('more', 'shop'),
  open: false,
  answer: paragraphs('Two days.'),
  steps
}
const payment = {
  ...question,
  _id: 'q2',
  _index: 'a2',
  question: 'How can I pay?'
}
const heading = {
  _type: 'heading',
  level: 2,
  content: [{_type: 'text', text: 'Spring sale'}]
}
const [first, second] = paragraphs('It starts Monday.', 'Come early.')
const bold = {
  _type: 'paragraph',
  content: [
    {_type: 'text', text: 'It starts '},
    {_type: 'text', text: 'Monday', marks: [{_type: 'bold'}]},
    {_type: 'text', text: ', see '},
    {
      _type: 'text',
      text: 'the shop',
      marks: [{_type: 'link', _id: 'a', _link: 'entry', _entry: 'shop'}]
    },
    {_type: 'text', text: '.'}
  ]
}
const list = {
  _type: 'bulletList',
  content: ['Plants', 'Pots'].map(text => ({
    _type: 'listItem',
    content: paragraphs(text)
  }))
}
const picture = (id: string, target: string) => ({
  _id: id,
  _index: `a${id}`,
  _type: 'image',
  _entry: target
})

const everyField = scenario({
  type: Everything,
  loaded: {
    code: 'const a = 1',
    date: '2026-12-01',
    time: '09:00',
    size: 's',
    tags: ['sale'],
    data: {a: 1},
    address: {street: 'Main street 1', city: 'Ghent', phone: '09 123'},
    slogan: {en: 'Plants', nl: 'Planten'},
    gallery: [picture('1', 'tulips')],
    faq: [question, payment],
    article: [heading, first, section(1, 'A block'), second]
  },
  mine: {
    code: 'const a = 2\nconst b = 3',
    date: '2026-12-24',
    time: '10:30',
    size: 'l',
    tags: ['sale', 'spring', 'plants', 'pots', 'trees'],
    data: {a: 2},
    address: {street: 'Main street 1', city: 'Ghent', phone: '09 999'},
    slogan: {en: 'Plants', nl: 'Mijn planten'},
    gallery: [picture('1', 'tulips'), picture('2', 'ferns')],
    faq: [
      {
        ...question,
        open: true,
        answer: paragraphs('Two days.', 'Longer in december.'),
        steps: [...steps, section(3, 'Wait')]
      },
      payment
    ],
    article: [heading, bold, section(1, 'My block'), second]
  },
  theirs: {
    code: '',
    date: null,
    time: '11:00',
    size: null,
    tags: ['trees'],
    data: null,
    address: {street: 'Main street 1', city: 'Ghent', phone: ''},
    slogan: {en: 'Plants', nl: 'Onze planten'},
    gallery: [picture('2', 'ferns')],
    faq: [
      {...payment, _index: 'a0'},
      {...question, answer: paragraphs('Three days.')}
    ],
    article: [
      heading,
      list,
      first,
      {_type: 'image', _entry: 'ferns', _link: 'image'},
      second
    ]
  }
})

interface MergeStoryProps {
  merge: EntryMerge
  publish?: boolean
}

function MergeStory({merge, publish}: MergeStoryProps) {
  const [result, setResult] = useState<string>()
  return (
    <StoryProvider views={views}>
      <EntryMergeModal
        merge={result ? undefined : merge}
        publish={publish}
        onApply={choices => setResult(JSON.stringify(choices))}
        onDiscard={() => setResult('Discarded')}
        onClose={() => setResult('Closed')}
      />
      {result && (
        <>
          <pre>{result}</pre>
          <Button onClick={() => setResult(undefined)}>Show again</Button>
        </>
      )}
    </StoryProvider>
  )
}

export function SimpleFields() {
  return <MergeStory merge={simpleFields} />
}

export function ListsAndRichText() {
  return <MergeStory merge={listsAndRichText} />
}

export function LinksAndImages() {
  return <MergeStory merge={linksAndImages} />
}

/** The other kinds of fields, with changes within rows and rich text */
export function EveryField() {
  return <MergeStory merge={everyField} />
}

export function ManyFields() {
  return <MergeStory merge={manyFields} />
}

export function LongValues() {
  return <MergeStory merge={longValues} />
}

export function Publish() {
  return <MergeStory merge={listsAndRichText} publish />
}

export default {
  title: 'Dashboard / EntryMergeModal'
}

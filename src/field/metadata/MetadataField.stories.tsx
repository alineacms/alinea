import type {PreviewMetadata} from '#/core/Preview.js'
import {Type, type} from '#/core/Type.js'
import {NodeEditor} from '#/dashboard/app/NodeEditor.js'
import {cms} from '#/dashboard/fixture/cms.ts?alinea'
import {ReactiveNode} from '#/dashboard/atoms/ReactiveNode.js'
import {previewMetadataAtom} from '#/dashboard/atoms/preview.js'
import {StoryProvider} from '#/dashboard/StoryProvider.js'
import {metadata} from '#/field/metadata.js'
import '#/theme.css'
import {useHydrateAtoms} from 'jotai/utils'
import type {CSSProperties, ReactNode} from 'react'
import {useMemo} from 'react'
import {views} from '../views.js'

const storyStyle: CSSProperties = {padding: 20, maxWidth: 640}

const page: PreviewMetadata = {
  title: 'Page title',
  description: 'Page description',
  'og:title': 'Social title'
}

interface PreviewProps {
  metadata: PreviewMetadata
  children: ReactNode
}

function Preview({metadata, children}: PreviewProps) {
  useHydrateAtoms([[previewMetadataAtom, metadata]])
  return children
}

interface MetadataStoryProps {
  preview?: PreviewMetadata
}

function MetadataStory({preview}: MetadataStoryProps) {
  const pageType = useMemo(
    () => type('Page', {fields: {metadata: metadata()}}),
    []
  )
  const node = useMemo(
    () => new ReactiveNode(Type.initialValue(pageType) as object),
    [pageType]
  )
  const editor = (
    <div style={storyStyle}>
      <NodeEditor node={node} type={pageType} />
    </div>
  )
  return (
    <StoryProvider config={cms.config} views={views}>
      {preview ? <Preview metadata={preview}>{editor}</Preview> : editor}
    </StoryProvider>
  )
}

export function Example() {
  return <MetadataStory />
}

export function WithPreview() {
  return <MetadataStory preview={page} />
}

export default {
  title: 'Fields / MetadataField'
}

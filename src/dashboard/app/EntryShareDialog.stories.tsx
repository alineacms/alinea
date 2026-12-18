import {cms, db} from '#/dashboard/fixture/cms.ts?alinea'
import {StoryProvider} from '#/dashboard/StoryProvider.js'
import type {EntryShare} from '#/core/Share.js'
import {useState} from 'react'
import {type EntryShareRequest, EntryShareDialog} from './EntryShareDialog.js'

const target = {entryId: 'about', locale: null}
// The link is served by the handler of the site
const config = {
  ...cms.config,
  baseUrl: 'https://www.example.com',
  handlerUrl: '/api/cms'
}

interface EntryShareDialogStoryProps {
  share?: EntryShare
}

function EntryShareDialogStory({share}: EntryShareDialogStoryProps) {
  const open = (): EntryShareRequest => ({target, title: 'About us', share})
  const [request, setRequest] = useState<EntryShareRequest | undefined>(open)
  return (
    <StoryProvider client={db} config={config}>
      <button type="button" onClick={() => setRequest(open())}>
        Share draft
      </button>
      <EntryShareDialog
        request={request}
        onClose={() => setRequest(undefined)}
      />
    </StoryProvider>
  )
}

/** The entry is not shared yet, the switch makes its link */
export function NotShared() {
  return <EntryShareDialogStory />
}

/** A link made earlier, which the switch turns off */
export function Shared() {
  return (
    <EntryShareDialogStory
      share={{
        id: 'k3VxW9pQ2mZr7TfLb4Yc8NhD',
        entryId: target.entryId,
        locale: target.locale,
        createdAt: Date.now() - 3 * 24 * 60 * 60 * 1000,
        createdBy: 'Stijn Codeurs'
      }}
    />
  )
}

export default {
  title: 'Dashboard / EntryShareDialog'
}

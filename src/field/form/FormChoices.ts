import {isRecord} from '#/core/util/Objects.js'
import {slugify} from '#/core/util/Slugs.js'

export interface FormChoice {
  /** The id of the option row, which conditions point at */
  id: string
  label: string
  /** Sent by the browser and stored in submissions */
  value: string
}

/** The options as choices, leaving out the empty ones */
export function choices(value: unknown): Array<FormChoice> {
  if (!Array.isArray(value)) return []
  return value.filter(isRecord).flatMap(row => {
    const id = row._id
    const label = typeof row.label === 'string' ? row.label.trim() : ''
    // An empty line in the editor is not an option yet
    if (typeof id !== 'string' || !label) return []
    const own = typeof row.value === 'string' && row.value ? row.value : ''
    return [{id, label, value: own || slugify(label)}]
  })
}

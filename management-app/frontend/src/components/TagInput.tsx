import { useRef, type MouseEvent } from 'react'
import { addTag, MAX_TAG_LENGTH, MAX_TAGS, tagKey } from '@/services/tags'
import { Icon } from './Icon'
import ui from '@/styles/ui.module.css'
import styles from './TagInput.module.css'

const MAX_SUGGESTIONS = 8

interface TagInputProps {
  tags: string[]
  /** Tags in use, to suggest. */
  known: string[]
  /** Typed, but not added yet. */
  draft: string
  onChange: (tags: string[], draft: string) => void
}

export function TagInput({ tags, known, draft, onChange }: TagInputProps) {
  const input = useRef<HTMLInputElement>(null)
  /** For a button that disappears when it's used. Only for the keyboard: on a phone this would open the on-screen one. */
  const keepFocus = (event: MouseEvent) => {
    if (event.detail === 0) input.current?.focus()
  }
  const full = tags.length >= MAX_TAGS
  const suggestions = full ? [] : known
    .filter((tag) => tagKey(tag).includes(tagKey(draft.trim())) && !tags.some((other) => tagKey(other) === tagKey(tag)))
    .slice(0, MAX_SUGGESTIONS)

  return (
    <div className={ui.field}>
      <label className={ui.field}>
        Tags
        <input
          ref={input}
          className={ui.input}
          value={draft}
          readOnly={full}
          placeholder={full ? `At most ${MAX_TAGS} tags` : 'Type a tag and press Enter'}
          onChange={(event) => {
            // A comma ends a tag, typed or in a pasted list. Not on key press: phones don't report which key it was.
            const finished = event.target.value.split(',')
            const rest = finished.pop() ?? ''
            const next = finished.reduce((all, tag) => addTag(all, tag, known), tags)
            onChange(next, next.length >= MAX_TAGS ? '' : rest.trimStart().slice(0, MAX_TAG_LENGTH))
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || !draft.trim()) return
            // With nothing typed, Enter saves the form as in the other fields.
            event.preventDefault()
            onChange(addTag(tags, draft, known), '')
          }}
        />
      </label>
      {(tags.length > 0 || suggestions.length > 0) && (
        <div className={ui.quickPicks}>
          {tags.map((tag) => (
            <button
              key={tagKey(tag)}
              type="button"
              className={`${ui.quickPick} ${ui.quickPickActive} ${styles.tag}`}
              aria-label={`Remove tag ${tag}`}
              onClick={(event) => { keepFocus(event); onChange(tags.filter((other) => other !== tag), draft) }}
            >
              {tag}
              <Icon name="x" size={12} />
            </button>
          ))}
          {suggestions.map((tag) => (
            <button
              key={tagKey(tag)}
              type="button"
              className={`${ui.quickPick} ${styles.tag}`}
              aria-label={`Add tag ${tag}`}
              onClick={(event) => { keepFocus(event); onChange(addTag(tags, tag, known), '') }}
            >
              <Icon name="plus" size={12} />
              {tag}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

import type { User } from '@/types'

/** Same limits as the server. */
export const MAX_TAGS = 10
const MAX_TAG_LENGTH = 30

/** What a tag is compared by: "VIP" and "vip" are the same tag. */
export const tagKey = (tag: string) => tag.toLowerCase()

/** Shortens a tag that is too long. Never to half an emoji, which the server refuses. */
export const cutTag = (tag: string) => tag.slice(0, MAX_TAG_LENGTH).replace(/[\uD800-\uDBFF]$/, '')

/** Every tag in use, once, in alphabetical order. */
export function allTags(users: User[]): string[] {
  const byKey = new Map<string, string>()
  for (const tag of users.flatMap((user) => user.tags)) {
    if (!byKey.has(tagKey(tag))) byKey.set(tagKey(tag), tag)
  }
  return [...byKey.values()].sort((a, b) => a.localeCompare(b))
}

/** Adds what was typed, in the spelling that is already in use. */
export function addTag(tags: string[], typed: string, known: string[]): string[] {
  const tag = cutTag(typed.trim()).trimEnd()
  if (!tag || tags.length >= MAX_TAGS || tags.some((other) => tagKey(other) === tagKey(tag))) return tags
  return [...tags, known.find((other) => tagKey(other) === tagKey(tag)) ?? tag]
}

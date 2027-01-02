import { useCallback } from 'react'
import { usersApi } from '@/services/api'
import type { User } from '@/types'
import { useList } from './useList'

export function useUsers() {
  const { items: users, loading, loaded, error, load, change, retry, retrying, clearError } = useList(usersApi.list, 'Failed to load users')

  const create = useCallback((data: Omit<User, 'id'>) => change(() => usersApi.create(data)), [change])
  const update = useCallback((id: string, data: Partial<User>) => change(() => usersApi.update(id, data)), [change])
  const remove = useCallback((id: string) => change(() => usersApi.remove(id)), [change])
  const toggle = useCallback((user: User) => change(() => usersApi.update(user.id, { enabled: !user.enabled })), [change])

  return { users, loading, loaded, error, create, update, remove, toggle, reload: load, retry, retrying, clearError }
}

import { useState, useEffect, useCallback } from 'react'
import { usersApi } from '@/services/api'
import type { User } from '@/types'
import { useRefreshOnReconnect } from './useRefreshOnReconnect'

export function useUsers() {
  const [users, setUsers] = useState<User[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const data = await usersApi.list()
      setUsers(data)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load users')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])
  useRefreshOnReconnect(load)

  /** Reloads the list after every change. A failure is reported without waiting for that. */
  const change = useCallback(async (action: () => Promise<unknown>) => {
    setLoading(true)
    try {
      await action()
    } catch (e) {
      void load()
      throw e
    }
    await load()
  }, [load])

  const create = useCallback((data: Omit<User, 'id'>) => change(() => usersApi.create(data)), [change])
  const update = useCallback((id: string, data: Partial<User>) => change(() => usersApi.update(id, data)), [change])
  const remove = useCallback((id: string) => change(() => usersApi.remove(id)), [change])
  const toggle = useCallback((user: User) => change(() => usersApi.update(user.id, { enabled: !user.enabled })), [change])

  return { users, loading, error, create, update, remove, toggle, reload: load }
}

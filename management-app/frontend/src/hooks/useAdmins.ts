import { useCallback } from 'react'
import { adminsApi } from '@/services/api'
import { useList } from './useList'

export function useAdmins() {
  const { items: admins, loading, loaded, error, load, change, retry, retrying, clearError } = useList(adminsApi.list, 'Failed to load admins')

  const create = useCallback((username: string) => change(() => adminsApi.create(username)), [change])
  const remove = useCallback((username: string) => change(() => adminsApi.remove(username)), [change])

  return { admins, loading, loaded, error, create, remove, reload: load, retry, retrying, clearError }
}

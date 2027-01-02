import apiClient from './client'
import type { ColumnValues } from '@/utils/table'

/** What a list the backend cuts in pages understands, whatever it lists. */
export interface PageRequest {
  skip: number
  limit: number
  search?: string
  sort?: string
  /** the filters of the columns (`TableFilters`), as JSON */
  filters?: string
}

/** The values of a column of a list the backend cuts in pages, for its filter; `params` are those of the list. */
export async function getColumnValues(
  listUrl: string,
  params: { column: string; find?: string; filters?: string; search?: string } & Record<string, unknown>,
): Promise<ColumnValues> {
  const { data } = await apiClient.get<ColumnValues>(`${listUrl}/values`, { params })
  return data
}

import { ref, watch, type Ref } from 'vue'

function read<T>(key: string, fallback: T): T {
  const raw = localStorage.getItem(key)
  if (raw === null) return fallback
  try {
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

/** A value the browser keeps from one visit to the next, under `key`. Something unreadable there counts as nothing. */
export function useStoredRef<T>(key: string, fallback: T): Ref<T> {
  const value = ref(read(key, fallback)) as Ref<T>
  watch(value, (now) => localStorage.setItem(key, JSON.stringify(now)))
  return value
}

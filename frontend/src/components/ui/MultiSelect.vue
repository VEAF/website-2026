<script lang="ts">
export interface MultiSelectOption<T extends number | string = number> {
  id: T
  label: string
  // a second name, in small after the label; the search finds it too
  hint?: string
  section?: string
  group?: string
  colorClass?: string
}
</script>

<script setup lang="ts" generic="T extends number | string">
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount, useId } from 'vue'

const props = withDefaults(defineProps<{
  modelValue: T[]
  options: MultiSelectOption<T>[]
  placeholder?: string
  noResultsText?: string
  // the id of the field, for its label
  inputId?: string
  // the option a typed text offers when the list does not hold it, null for none
  customOption?: (text: string) => MultiSelectOption<T> | null
}>(), {
  placeholder: 'Rechercher...',
  noResultsText: 'Aucun résultat',
})

const emit = defineEmits<{
  'update:modelValue': [value: T[]]
}>()

const listboxId = `multiselect-${useId()}`

// the text being searched; where a typed text can be added, it stays when the list closes, for the form to see it
const search = defineModel<string>('search', { default: '' })
const isOpen = ref(false)
const highlightedIndex = ref(-1)
const containerRef = ref<HTMLElement | null>(null)
const inputRef = ref<HTMLInputElement | null>(null)

// Selected options resolved from modelValue IDs
const selectedOptions = computed(() => {
  const idSet = new Set(props.modelValue)
  return props.options.filter(o => idSet.has(o.id))
})

// Two-level group structure: section > group > options
interface OptionGroup {
  name: string
  options: MultiSelectOption<T>[]
}

interface OptionSection {
  name: string
  groups: OptionGroup[]
}

// « f16 » finds « F-16C »
function plain(text: string): string {
  return text.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '')
}

function matches(option: MultiSelectOption<T>, query: string): boolean {
  const names = [option.label, option.hint ?? '']
  if (names.some((name) => name.toLowerCase().includes(query))) return true
  const short = plain(query)
  return !!short && names.some((name) => plain(name).includes(short))
}

const filteredSections = computed((): OptionSection[] => {
  const query = search.value.toLowerCase().trim()
  const custom = query ? props.customOption?.(search.value.trim()) : null
  const all = custom ? [...props.options, custom] : props.options

  // Build section > group > options structure
  const sectionMap = new Map<string, Map<string, MultiSelectOption<T>[]>>()

  for (const option of all) {
    const sectionName = option.section ?? ''
    const groupName = option.group ?? ''
    if (query && option !== custom && !matches(option, query)) continue

    if (!sectionMap.has(sectionName)) sectionMap.set(sectionName, new Map())
    const groupMap = sectionMap.get(sectionName)!
    if (!groupMap.has(groupName)) groupMap.set(groupName, [])
    groupMap.get(groupName)!.push(option)
  }

  // Preserve original ordering
  const sectionOrder: string[] = []
  const groupOrderPerSection = new Map<string, string[]>()

  for (const option of all) {
    const s = option.section ?? ''
    const g = option.group ?? ''
    if (!sectionOrder.includes(s)) sectionOrder.push(s)
    if (!groupOrderPerSection.has(s)) groupOrderPerSection.set(s, [])
    const groups = groupOrderPerSection.get(s)!
    if (!groups.includes(g)) groups.push(g)
  }

  return sectionOrder
    .filter(s => sectionMap.has(s))
    .map(s => ({
      name: s,
      groups: groupOrderPerSection.get(s)!
        .filter(g => sectionMap.get(s)!.has(g))
        .map(g => ({ name: g, options: sectionMap.get(s)!.get(g)! })),
    }))
})

// Flat list for keyboard navigation
const flatFilteredOptions = computed(() =>
  filteredSections.value.flatMap(s => s.groups.flatMap(g => g.options))
)

// Convert section+group+option position to flat index
function flatIndex(sectionIndex: number, groupIndex: number, optionIndex: number): number {
  let idx = 0
  for (let si = 0; si < sectionIndex; si++) {
    for (const g of filteredSections.value[si].groups) {
      idx += g.options.length
    }
  }
  for (let gi = 0; gi < groupIndex; gi++) {
    idx += filteredSections.value[sectionIndex].groups[gi].options.length
  }
  return idx + optionIndex
}

function isSelected(id: T): boolean {
  return props.modelValue.includes(id)
}

function toggleOption(id: T) {
  const newValue = isSelected(id)
    ? props.modelValue.filter(v => v !== id)
    : [...props.modelValue, id]
  emit('update:modelValue', newValue)
  search.value = ''
  inputRef.value?.focus()
}

function removeOption(id: T) {
  emit('update:modelValue', props.modelValue.filter(v => v !== id))
}

function openDropdown() {
  isOpen.value = true
  highlightedIndex.value = -1
}

function closeDropdown() {
  isOpen.value = false
  if (!props.customOption) search.value = ''
  highlightedIndex.value = -1
}

function focusInput() {
  inputRef.value?.focus()
}

function scrollToHighlighted() {
  nextTick(() => {
    const listbox = document.getElementById(listboxId)
    if (!listbox) return
    const items = listbox.querySelectorAll('[role="option"]')
    const item = items[highlightedIndex.value] as HTMLElement | undefined
    item?.scrollIntoView({ block: 'nearest' })
  })
}

function handleKeydown(event: KeyboardEvent) {
  const options = flatFilteredOptions.value

  switch (event.key) {
    case 'ArrowDown':
      event.preventDefault()
      if (!isOpen.value) {
        openDropdown()
      } else {
        highlightedIndex.value = Math.min(highlightedIndex.value + 1, options.length - 1)
        scrollToHighlighted()
      }
      break

    case 'ArrowUp':
      event.preventDefault()
      if (isOpen.value) {
        highlightedIndex.value = Math.max(highlightedIndex.value - 1, 0)
        scrollToHighlighted()
      }
      break

    case 'Enter':
      event.preventDefault()
      if (isOpen.value && highlightedIndex.value >= 0 && highlightedIndex.value < options.length) {
        toggleOption(options[highlightedIndex.value].id)
      }
      break

    case 'Escape':
      closeDropdown()
      search.value = ''
      break

    case 'Backspace':
      if (search.value === '' && props.modelValue.length > 0) {
        removeOption(props.modelValue[props.modelValue.length - 1])
      }
      break
  }
}

// Click outside detection
function onClickOutside(event: MouseEvent) {
  if (containerRef.value && !containerRef.value.contains(event.target as Node)) {
    closeDropdown()
  }
}

// Tab to the next field closes the list, which would cover it
function onFocusOut(event: FocusEvent) {
  const next = event.relatedTarget as Node | null
  if (next && !containerRef.value?.contains(next)) closeDropdown()
}

onMounted(() => {
  document.addEventListener('mousedown', onClickOutside)
})

onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onClickOutside)
})

// Reset highlight when search changes
watch(search, () => {
  if (search.value && !isOpen.value) {
    openDropdown()
  }
  // Enter takes the first option found, never the first of the whole list (just after a pick), nor the typed text
  // alone: « apache » is a search that found nothing, not a type
  const first = flatFilteredOptions.value[0]
  highlightedIndex.value = search.value.trim() && props.options.some((o) => o.id === first?.id) ? 0 : -1
})
</script>

<template>
  <div ref="containerRef" class="relative" @focusout="onFocusOut">
    <!-- Selected tags + search input wrapper -->
    <div
      class="flex flex-wrap items-center gap-2 min-h-[38px] rounded-md border border-gray-300 px-2 py-1.5
             focus-within:border-veaf-500 focus-within:ring-1 focus-within:ring-veaf-500 bg-white cursor-text"
      @click="focusInput"
    >
      <!-- Tags -->
      <span
        v-for="selected in selectedOptions"
        :key="selected.id"
        class="inline-flex items-center gap-1 px-2 py-0.5 rounded-sm text-xs font-medium"
        :class="selected.colorClass || 'bg-veaf-100 text-veaf-800'"
      >
        {{ selected.label }}
        <button
          type="button"
          class="opacity-60 hover:opacity-100"
          @click.stop="removeOption(selected.id)"
          @mousedown.prevent
          :aria-label="`Retirer ${selected.label}`"
        >
          <i class="fa-solid fa-xmark text-xs"></i>
        </button>
      </span>

      <!-- Search input -->
      <input
        :id="inputId"
        ref="inputRef"
        v-model="search"
        type="text"
        class="flex-1 min-w-[120px] outline-hidden text-sm bg-transparent"
        :placeholder="selectedOptions.length === 0 ? placeholder : ''"
        @focus="openDropdown"
        @keydown="handleKeydown"
        role="combobox"
        aria-autocomplete="list"
        :aria-expanded="isOpen"
        :aria-controls="listboxId"
        :aria-activedescendant="isOpen && highlightedIndex >= 0 ? `${listboxId}-${highlightedIndex}` : undefined"
      />

      <!-- Chevron -->
      <i
        class="fa-solid fa-chevron-down text-gray-400 text-xs ml-auto transition-transform"
        :class="{ 'rotate-180': isOpen }"
      ></i>
    </div>

    <!-- Dropdown -->
    <Transition
      enter-active-class="transition duration-150 ease-out"
      enter-from-class="opacity-0 -translate-y-1"
      enter-to-class="opacity-100 translate-y-0"
      leave-active-class="transition duration-100 ease-in"
      leave-from-class="opacity-100 translate-y-0"
      leave-to-class="opacity-0 -translate-y-1"
    >
      <div
        v-if="isOpen"
        :id="listboxId"
        role="listbox"
        tabindex="-1"
        aria-multiselectable="true"
        @mousedown.prevent
        class="absolute z-50 mt-1 w-full bg-white border border-gray-300 rounded-md shadow-lg max-h-60 overflow-auto"
      >
        <template v-for="(section, sectionIndex) in filteredSections" :key="section.name">
          <!-- Section header (époque) -->
          <div
            v-if="section.name"
            class="px-3 py-1.5 text-xs font-bold text-gray-600 uppercase tracking-wide bg-gray-100 border-b border-gray-200"
            :class="{ 'border-t': sectionIndex > 0 }"
          >
            {{ section.name }}
          </div>

          <template v-for="(group, groupIndex) in section.groups" :key="group.name">
            <!-- Group header (type de module) -->
            <div
              v-if="group.name"
              class="px-3 py-1 text-xs font-semibold text-gray-500 tracking-wide bg-gray-50"
            >
              {{ group.name }}
            </div>

            <!-- Options -->
            <div
              v-for="(option, optionIndex) in group.options"
              :key="option.id"
              :id="`${listboxId}-${flatIndex(sectionIndex, groupIndex, optionIndex)}`"
              role="option"
              :aria-selected="isSelected(option.id)"
              class="flex items-center px-3 py-1.5 text-sm cursor-pointer"
              :class="{
                'bg-gray-100': highlightedIndex === flatIndex(sectionIndex, groupIndex, optionIndex) && !isSelected(option.id),
                'bg-gray-50 text-gray-500': isSelected(option.id),
                'text-gray-900': !isSelected(option.id),
              }"
              @click="toggleOption(option.id)"
              @mouseenter="highlightedIndex = flatIndex(sectionIndex, groupIndex, optionIndex)"
            >
              <span
                class="w-2 h-2 rounded-full mr-2 shrink-0"
                :class="{
                  'bg-gray-300': isSelected(option.id),
                  'bg-blue-500': !isSelected(option.id) && option.colorClass === 'module-aircraft',
                  'bg-emerald-500': !isSelected(option.id) && option.colorClass === 'module-helicopter',
                  'bg-amber-500': !isSelected(option.id) && option.colorClass === 'module-special',
                  'bg-gray-400': !isSelected(option.id) && !option.colorClass,
                }"
              ></span>
              {{ option.label }}
              <span v-if="option.hint" class="ml-2 text-xs text-gray-500">{{ option.hint }}</span>
            </div>
          </template>
        </template>

        <!-- No results -->
        <div v-if="flatFilteredOptions.length === 0" class="px-3 py-3 text-sm text-gray-500 text-center">
          {{ noResultsText }}
        </div>
      </div>
    </Transition>
  </div>
</template>

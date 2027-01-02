<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { downloadReplay, getReplay, getReplayRadio } from '@/api/replays'
import type { ReplayAircraft, ReplayDetail, ReplayRadio } from '@/types/replays'
import { aircraftLabel, formatDuration } from '@/utils/dcsStats'
import { formatFileSize, formatOffset, formatReplayPeriod } from '@/utils/replays'
import { useToast } from '@/composables/useToast'
import { useAuthStore } from '@/stores/auth'
import AppBreadcrumb from '@/components/ui/AppBreadcrumb.vue'
import SortableTh from '@/components/ui/SortableTh.vue'
import { useTableSort } from '@/composables/useTableSort'

const props = defineProps<{ id: string }>()
const toast = useToast()
const auth = useAuthStore()
// a member gets only their own aircraft from the backend and may take only their own flight; ROLE_REPLAYS_ALL takes
// the whole file too. The backend refuses what this hides.
const seeAll = computed(() => auth.canSeeAllReplays)

const data = ref<ReplayDetail | null>(null)
const loading = ref(true)
const error = ref<string | null>(null)
// the download being prepared: 'all', or the object id of a flight
const preparing = ref<'all' | number | null>(null)

async function load() {
  loading.value = true
  error.value = null
  try {
    data.value = await getReplay(Number(props.id))
    loadRadio()
  } catch (e: unknown) {
    const status = (e as { response?: { status?: number } }).response?.status
    error.value =
      status === 404
        ? "Cet enregistrement n'existe plus (les fichiers sont gardés quelques jours), ou tu n'y voles pas."
        : 'Impossible de charger cet enregistrement.'
  } finally {
    loading.value = false
  }
}

watch(() => props.id, load, { immediate: true })

const { sort, sorted: aircraft } = useTableSort(() => data.value?.aircraft ?? [], {
  pilot: (a) => a.pilot,
  model: (a) => aircraftLabel(a.name || a.type),
  group: (a) => a.group_name,
  created: (a) => a.created_offset,
  deleted: (a) => a.deleted_offset,
})

const myFlights = computed(() => data.value?.aircraft.filter((a) => a.mine) ?? [])

// the recorded SRS radio each offered download carries ('all', or a flight's object id); null: being checked or
// unknown. With radio, the download is a zip (the .acmi, one track per side, a LISEZ-MOI).
const radio = ref<Record<string, ReplayRadio | null>>({})
const SIDE_LABELS: Record<string, string> = { blue: 'bleus', red: 'rouges' }

async function loadRadio() {
  const recording = data.value?.recording.id
  if (recording === undefined) return
  const keys: ('all' | number)[] = [
    ...(seeAll.value ? ['all' as const] : []),
    ...myFlights.value.map((a) => a.object_id),
  ]
  radio.value = Object.fromEntries(keys.map((k) => [String(k), null]))
  await Promise.all(
    keys.map(async (key) => {
      try {
        radio.value[String(key)] = await getReplayRadio(recording, key === 'all' ? undefined : key)
      } catch {
        radio.value[String(key)] = {
          tracks: [],
          reason: 'Impossible de savoir si la radio est disponible.',
        }
      }
    }),
  )
}

const radioLines = computed(() =>
  Object.entries(radio.value).map(([key, value]) => {
    const flight: ReplayAircraft | undefined = myFlights.value.find((a) => String(a.object_id) === key)
    let label = 'Tout le fichier'
    if (flight)
      label = myFlights.value.length > 1 ? `Ton vol de ${formatOffset(flight.created_offset)}` : 'Mon vol seul'
    let text = 'vérification…'
    if (value && value.tracks.length > 0) {
      const tracks = value.tracks.map((t) => `${SIDE_LABELS[t.side] ?? t.side} (${t.transmissions} émissions)`)
      text = `avec la radio, une piste par camp : ${tracks.join(', ')}. Le téléchargement est un zip.`
    } else if (value) {
      text = `sans radio. ${value.reason ?? ''}`.trim()
    }
    return { key, label, text, available: !!value && value.tracks.length > 0 }
  }),
)
const anyRadio = computed(() => radioLines.value.some((line) => line.available))

async function download(flight?: number) {
  if (!data.value || preparing.value !== null) return
  preparing.value = flight ?? 'all'
  try {
    await downloadReplay(data.value.recording.id, flight)
  } catch {
    toast.error('Le téléchargement ne démarre pas. Réessaie dans un moment.')
  } finally {
    preparing.value = null
  }
}
</script>

<template>
  <div>
    <AppBreadcrumb :show-title="false" />

    <div v-if="loading" class="card text-center py-8 text-gray-500">
      <i class="fa-solid fa-spinner fa-spin mr-2"></i>Chargement…
    </div>
    <div v-else-if="error" class="card text-center py-8 text-red-600" data-test="error">
      <i class="fa-solid fa-triangle-exclamation mr-2"></i>{{ error }}
      <div class="mt-4">
        <router-link :to="{ name: 'replays' }" class="btn-secondary">
          <i class="fa-solid fa-arrow-left mr-1"></i>Tous les replays
        </router-link>
      </div>
    </div>
    <template v-else-if="data">
      <div class="card mb-6">
        <h1 class="text-2xl font-bold mb-1">
          <i class="fa-solid fa-film mr-2"></i>{{ data.recording.title || 'Enregistrement Tacview' }}
        </h1>
        <p class="text-gray-600 mb-4">
          {{ data.recording.server_name ?? 'Serveur inconnu' }} ·
          {{ formatReplayPeriod(data.recording.recorded_at, data.recording.ended_at) }} ·
          <span title="Le temps enregistré par Tacview, pauses de la mission exclues">
            {{ formatDuration(data.recording.duration) }} de vol enregistré
          </span>
          · {{ formatFileSize(data.recording.size) }}
        </p>
        <div class="flex flex-wrap gap-2">
          <button
            v-if="seeAll"
            type="button"
            class="btn-primary"
            :disabled="preparing !== null"
            data-test="download-all"
            @click="download()"
          >
            <i :class="preparing === 'all' ? 'fa-solid fa-spinner fa-spin' : 'fa-solid fa-download'" class="mr-1"></i>Tout le
            fichier
          </button>
          <button
            v-if="myFlights.length === 1"
            type="button"
            :class="seeAll ? 'btn-secondary' : 'btn-primary'"
            :disabled="preparing !== null"
            data-test="download-mine"
            @click="download(myFlights[0].object_id)"
          >
            <i
              :class="preparing === myFlights[0].object_id ? 'fa-solid fa-spinner fa-spin' : 'fa-solid fa-plane-up'"
              class="mr-1"
            ></i
            >Mon vol seul
          </button>
        </div>
        <p v-if="myFlights.length > 1" class="text-sm text-gray-500 mt-2">
          <i class="fa-solid fa-circle-info mr-1"></i>Tu as plusieurs vols dans cet enregistrement : choisis-le dans la
          liste.
        </p>
        <div v-if="radioLines.length" class="text-sm mt-3" data-test="radio">
          <p v-for="line in radioLines" :key="line.key" :data-test="`radio-${line.key}`">
            <i
              :class="
                line.available ? 'fa-solid fa-tower-broadcast text-veaf-600' : 'fa-solid fa-volume-xmark text-gray-400'
              "
              class="mr-1"
            ></i
            ><span class="font-semibold">{{ line.label }}</span> :
            {{ line.text }}
          </p>
          <p v-if="anyRadio" class="text-gray-500 mt-1" data-test="radio-help">
            Dans Tacview (Standard ou plus) : décompresse le zip et ouvre le .acmi, puis menu Analysis, Media 1, et
            ouvre une piste .mp3 (Media 2 pour l'autre camp). Elle se cale toute seule sur l'heure écrite dans son nom.
            Sinon, cale à la main 0:00 de la piste sur le tout début du fichier. Chaque émission est un repère de la
            barre de temps de Tacview : fréquence, nom SRS de celui qui parle et camp. Le zip contient un LISEZ-MOI qui
            redit tout ça.
          </p>
        </div>
        <p class="text-sm text-gray-500 mt-2">
          « Mon vol seul » garde la période de ton vol, de ton apparition à ta disparition (10 secondes de marge) : le
          fichier pèse moins lourd, et sa préparation peut prendre quelques secondes. Il contient tout ce qui vole pendant
          ce temps-là, pas seulement ton avion.
        </p>
      </div>

      <div class="card">
        <h2 class="text-lg font-semibold mb-3">
          <i class="fa-solid fa-jet-fighter mr-2"></i>{{ seeAll ? 'Avions' : 'Tes vols' }} ({{ data.aircraft.length }})
        </h2>
        <p v-if="data.aircraft.length === 0" class="text-gray-500">Aucun avion dans cet enregistrement.</p>
        <div v-else class="overflow-x-auto">
          <table class="w-full text-sm">
            <thead>
              <tr class="text-left border-b border-gray-200">
                <SortableTh v-model="sort" column="pilot" class="py-2 pr-3">Pilote</SortableTh>
                <SortableTh v-model="sort" column="model" class="py-2 pr-3">Avion</SortableTh>
                <SortableTh v-model="sort" column="group" class="py-2 pr-3">Groupe</SortableTh>
                <SortableTh v-model="sort" column="created" class="py-2 pr-3 text-right">Apparu à</SortableTh>
                <SortableTh v-model="sort" column="deleted" class="py-2 pr-3 text-right">Disparu à</SortableTh>
                <th class="py-2"></th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="a in aircraft"
                :key="a.object_id"
                class="border-b border-gray-100"
                :class="a.mine ? 'bg-veaf-50 font-semibold' : ''"
                data-test="aircraft-row"
              >
                <td class="py-2 pr-3">
                  <i v-if="a.mine" class="fa-solid fa-user mr-1 text-veaf-600" title="Ton vol"></i>{{ a.pilot || '-' }}
                </td>
                <!-- the model is the Tacview Name ("FA-18C_hornet"); the type is its class ("Air+FixedWing") -->
                <td class="py-2 pr-3" :title="a.type" data-test="aircraft-model">{{ aircraftLabel(a.name || a.type) }}</td>
                <td class="py-2 pr-3">{{ a.group_name || '-' }}</td>
                <td class="py-2 pr-3 text-right">{{ formatOffset(a.created_offset) }}</td>
                <td class="py-2 pr-3 text-right">{{ formatOffset(a.deleted_offset) }}</td>
                <td class="py-2 text-right">
                  <button
                    v-if="a.mine && myFlights.length > 1"
                    type="button"
                    class="btn-secondary text-xs"
                    :disabled="preparing !== null"
                    data-test="download-flight"
                    @click="download(a.object_id)"
                  >
                    <i class="fa-solid fa-plane-up mr-1"></i>Mon vol seul
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>
  </div>
</template>

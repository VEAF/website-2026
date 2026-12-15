// The profile the user previews the campaign map with, and the capabilities they unticked. State of the page:
// it lives in memory for the visit (the 30 s refresh does not touch it) and every page load starts on Public; a
// server's live map starts on the user's own level, since all it has to show is what Public hides.
// Nothing is kept in the browser or sent to the account.
import { computed, ref, watch, type Ref } from 'vue'
import {
  PROFILES,
  allowedProfiles,
  defaultProfile,
  profileCapabilities,
  type Capability,
  type Profile,
} from '@/utils/campaign'

const LIVE_CAPABILITIES: Capability[] = ['ownUnits', 'enemyDetectedUnits', 'enemyHiddenUnits']
// Unticked until the user ticks it: a server's map is watched from one side, and with the undetected enemies on it blue
// and red would look the same to the game master (David, 2026-12-15). A campaign's map starts with everything ticked
const LIVE_UNTICKED: Capability[] = ['enemyHiddenUnits']

/** `view` is the level the server gave the user (`public`, `advanced`, `full`, or unknown until loaded); `liveOnly`
 * tells a server's live map, which has no supply nor resources to tick. */
export function useCampaignProfile(view: Ref<string | null | undefined>, liveOnly: Ref<boolean> = ref(false)) {
  const chosen = ref<Profile | null>(null)
  // null: the map's own start, the user having touched nothing
  const touched = ref<Capability[] | null>(null)
  const unticked = computed(() => touched.value ?? (liveOnly.value ? LIVE_UNTICKED : []))
  // what was ticked on a campaign's map does not follow on a server's, nor the other way
  watch(liveOnly, () => (touched.value = null))

  const allowed = computed(() => allowedProfiles(view.value))
  // a profile above the real level (the level can change between two refreshes) falls back on the highest allowed
  const profile = computed<Profile>(() => {
    if (!chosen.value) return (liveOnly.value ? allowed.value.at(-1) : undefined) ?? defaultProfile(view.value)
    const highest = Math.min(PROFILES.indexOf(chosen.value), allowed.value.length - 1)
    return highest >= 0 ? PROFILES[highest] : defaultProfile(view.value)
  })
  const capabilities = computed(() =>
    profileCapabilities(profile.value).filter((c) => !liveOnly.value || LIVE_CAPABILITIES.includes(c)),
  )
  const disabled = computed(() => new Set(unticked.value.filter((c) => capabilities.value.includes(c))))

  function setProfile(next: Profile) {
    if (!allowed.value.includes(next)) return
    chosen.value = next
    touched.value = null
  }

  function toggle(capability: Capability) {
    if (!capabilities.value.includes(capability)) return
    chosen.value = profile.value
    touched.value = disabled.value.has(capability)
      ? unticked.value.filter((c) => c !== capability)
      : [...unticked.value, capability]
  }

  return { profile, allowed, capabilities, disabled, setProfile, toggle }
}

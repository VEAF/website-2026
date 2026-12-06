// The profile the user previews the campaign map with, and the capabilities they unticked. State of the page:
// it lives in memory for the visit (the 30 s refresh does not touch it) and every page load starts on Public.
// Nothing is kept in the browser or sent to the account.
import { computed, ref, type Ref } from 'vue'
import {
  PROFILES,
  allowedProfiles,
  defaultProfile,
  profileCapabilities,
  type Capability,
  type Profile,
} from '@/utils/campaign'

/** `view` is the level the server gave the user (`public`, `advanced`, `full`, or unknown until loaded). */
export function useCampaignProfile(view: Ref<string | null | undefined>) {
  const chosen = ref<Profile | null>(null)
  const unticked = ref<Capability[]>([])

  const allowed = computed(() => allowedProfiles(view.value))
  // a profile above the real level (the level can change between two refreshes) falls back on the highest allowed
  const profile = computed<Profile>(() => {
    if (!chosen.value) return defaultProfile(view.value)
    const highest = Math.min(PROFILES.indexOf(chosen.value), allowed.value.length - 1)
    return highest >= 0 ? PROFILES[highest] : defaultProfile(view.value)
  })
  const capabilities = computed(() => profileCapabilities(profile.value))
  const disabled = computed(() => new Set(unticked.value.filter((c) => capabilities.value.includes(c))))

  function setProfile(next: Profile) {
    if (!allowed.value.includes(next)) return
    chosen.value = next
    unticked.value = []
  }

  function toggle(capability: Capability) {
    if (!capabilities.value.includes(capability)) return
    chosen.value = profile.value
    unticked.value = disabled.value.has(capability)
      ? unticked.value.filter((c) => c !== capability)
      : [...unticked.value, capability]
  }

  return { profile, allowed, capabilities, disabled, setProfile, toggle }
}

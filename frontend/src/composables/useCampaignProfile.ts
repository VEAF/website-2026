// The profile the user previews the campaign map with, and the capabilities they unticked. State of the page,
// kept in the browser (localStorage) so it survives the 30 s refresh and a reload; never sent to the account.
import { computed, ref, type Ref } from 'vue'
import {
  PROFILES,
  allowedProfiles,
  defaultProfile,
  profileCapabilities,
  type Capability,
  type Profile,
} from '@/utils/campaign'

export const PROFILE_STORAGE_KEY = 'veaf.campaign.profile'

function load(): { profile: Profile | null; off: Capability[] } {
  try {
    const raw = JSON.parse(localStorage.getItem(PROFILE_STORAGE_KEY) ?? 'null')
    const profile = PROFILES.includes(raw?.profile) ? (raw.profile as Profile) : null
    return { profile, off: Array.isArray(raw?.off) ? raw.off : [] }
  } catch {
    return { profile: null, off: [] }
  }
}

/** `view` is the level the server gave the user (`public`, `advanced`, `full`, or unknown until loaded). */
export function useCampaignProfile(view: Ref<string | null | undefined>) {
  const stored = load()
  const chosen = ref<Profile | null>(stored.profile)
  const unticked = ref<Capability[]>(stored.off)

  const allowed = computed(() => allowedProfiles(view.value))
  // a stored or chosen profile above the real level is never used
  const profile = computed<Profile>(() =>
    chosen.value && allowed.value.includes(chosen.value) ? chosen.value : defaultProfile(view.value),
  )
  const capabilities = computed(() => profileCapabilities(profile.value))
  const disabled = computed(() => new Set(unticked.value.filter((c) => capabilities.value.includes(c))))

  function save() {
    try {
      localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify({ profile: profile.value, off: [...disabled.value] }))
    } catch {
      // storage refused (private mode): the choice lasts for this page only
    }
  }

  function setProfile(next: Profile) {
    if (!allowed.value.includes(next)) return
    chosen.value = next
    unticked.value = []
    save()
  }

  function toggle(capability: Capability) {
    if (!capabilities.value.includes(capability)) return
    chosen.value = profile.value
    unticked.value = disabled.value.has(capability)
      ? unticked.value.filter((c) => c !== capability)
      : [...unticked.value, capability]
    save()
  }

  return { profile, allowed, capabilities, disabled, setProfile, toggle }
}

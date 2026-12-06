// The profile the user previews the campaign map with, and the capabilities they unticked. State of the page,
// kept in the browser (see `utils/campaignPrefs.ts`) so it survives the 30 s refresh and a reload; never sent to
// the account.
import { computed, ref, type Ref } from 'vue'
import {
  PROFILES,
  allowedProfiles,
  defaultProfile,
  profileCapabilities,
  type Capability,
  type Profile,
} from '@/utils/campaign'
import { readPrefs, writePrefs } from '@/utils/campaignPrefs'

/** `view` is the level the server gave the user (`public`, `advanced`, `full`, or unknown until loaded). */
export function useCampaignProfile(view: Ref<string | null | undefined>) {
  const stored = readPrefs()
  const chosen = ref<Profile | null>(stored.profile ?? null)
  const unticked = ref<Capability[]>(stored.off ?? [])

  const allowed = computed(() => allowedProfiles(view.value))
  // a remembered profile above the real level falls back on the highest one allowed
  const profile = computed<Profile>(() => {
    if (!chosen.value) return defaultProfile(view.value)
    const highest = Math.min(PROFILES.indexOf(chosen.value), allowed.value.length - 1)
    return highest >= 0 ? PROFILES[highest] : defaultProfile(view.value)
  })
  const capabilities = computed(() => profileCapabilities(profile.value))
  const disabled = computed(() => new Set(unticked.value.filter((c) => capabilities.value.includes(c))))

  function save() {
    writePrefs({ profile: profile.value, off: [...disabled.value] })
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

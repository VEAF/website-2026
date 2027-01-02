import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import * as authApi from '@/api/auth'
import type { DiscordCallbackResponse } from '@/types/api'
import * as usersApi from '@/api/users'
import type { UserMe } from '@/types/user'

export const useAuthStore = defineStore('auth', () => {
  const token = ref<string | null>(localStorage.getItem('access_token'))
  const user = ref<UserMe | null>(null)

  const isAuthenticated = computed(() => !!token.value)
  const isAdmin = computed(() => user.value?.roles.includes('ROLE_ADMIN') ?? false)
  // May speak on a public server (any logged-in account with no active radio ban): the radio page and its links. The
  // backend decides (`can_send_radio` of /users/me); each server's own right comes with /radio/servers.
  const canSendRadio = computed(() => user.value?.can_send_radio ?? false)
  // May listen on a public server (any logged-in account); a radio ban takes sending away, not listening
  const canListenRadio = computed(() => user.value?.can_listen_radio ?? false)
  const isMember = computed(() => {
    if (!user.value) return false
    const memberStatuses = [2, 3, 4, 5, 6, 7, 8]
    return memberStatuses.includes(user.value.status)
  })
  // The Tacview replays (the Tacview tab of the Replays page): every recording (ROLE_REPLAYS_ALL or admin), else a
  // member's own flights. The backend decides.
  const canSeeAllReplays = computed(() => isAdmin.value || (user.value?.roles.includes('ROLE_REPLAYS_ALL') ?? false))
  const canOpenReplays = computed(() => isMember.value || canSeeAllReplays.value)
  const hasRole = (role: string) => isAdmin.value || (user.value?.roles.includes(role) ?? false)
  // The SITAC's recordings (the backend's `/sitac-replay` list): the replays' readers, the recordings admin (who reads
  // them all) and ROLE_SITAC_BUFFER (the last two hours of each server). The backend decides.
  const canReadSitacRecordings = computed(() => canOpenReplays.value || hasRole('ROLE_SITAC_RECORDINGS_ADMIN'))
  const canOpenSitacRecordings = computed(() => canReadSitacRecordings.value || hasRole('ROLE_SITAC_BUFFER'))
  // The Replays page (VMCT FEAT-REPLAYS-ONE-PAGE): open to whoever may see one of its tabs
  const canOpenReplaysPage = computed(() => canOpenReplays.value || canOpenSitacRecordings.value)

  // The mission upload page (ROLE_MISSION_UPLOAD, from the Discord role « DCS Mission », or admin). The backend decides.
  const canUploadMissions = computed(() => hasRole('ROLE_MISSION_UPLOAD'))

  // The page that gives the Discord role « Cadet VEAF » (ROLE_CADETS, from the Discord role of the cadets' coordinator,
  // or admin). The backend decides.
  const canManageCadets = computed(() => hasRole('ROLE_CADETS'))

  async function login(email: string, password: string) {
    const data = await authApi.login(email, password)
    token.value = data.access_token
    localStorage.setItem('access_token', data.access_token)
    await fetchUser()
  }

  async function register(email: string, password: string, nickname: string) {
    const data = await authApi.register(email, password, nickname)
    token.value = data.access_token
    localStorage.setItem('access_token', data.access_token)
    await fetchUser()
  }

  /** Complete a Discord OAuth round trip: a login (new token) or a link to the current account. */
  async function completeDiscord(code: string, state: string) {
    return openDiscordSession(await authApi.discordCallback(code, state))
  }

  /** First Discord login, no account of their own: create it. */
  async function discordSignup(signupToken: string) {
    return openDiscordSession(await authApi.discordSignup(signupToken))
  }

  /** First Discord login, but the person already has an account: link it. */
  async function discordSignupLink(signupToken: string, email: string, password: string) {
    return openDiscordSession(await authApi.discordSignupLink(signupToken, email, password))
  }

  async function openDiscordSession(data: DiscordCallbackResponse) {
    if (data.access_token) {
      token.value = data.access_token
      localStorage.setItem('access_token', data.access_token)
    }
    await fetchUser()
    return data
  }

  async function logout() {
    await authApi.logout()
    token.value = null
    user.value = null
    localStorage.removeItem('access_token')
  }

  async function fetchUser() {
    if (!token.value) return
    try {
      user.value = await usersApi.getMe()
    } catch {
      token.value = null
      user.value = null
      localStorage.removeItem('access_token')
    }
  }

  return { token, user, isAuthenticated, isAdmin, canSendRadio, canListenRadio, isMember, canSeeAllReplays, canOpenReplays, canReadSitacRecordings, canOpenSitacRecordings, canOpenReplaysPage, canUploadMissions, canManageCadets, login, register, completeDiscord, discordSignup, discordSignupLink, logout, fetchUser }
})

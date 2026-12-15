import { onScopeDispose, ref } from 'vue'
import axios from 'axios'
import { getCampaignLive, openCampaignLease } from '@/api/campaign'
import { isLiveFresh } from '@/utils/campaignLive'
import type { CampaignLive } from '@/types/campaign'

// The "Temps réel" switch of the game master, the controller and the base pilots (the backend picks the bot's view for each). Switched on, and while the tab is visible, it opens the bot's lease (the
// mission then sends the players every second and the ground units every few seconds, for 60 s), renews it every
// 30 s and reads the live tables every second. A hidden tab, the switch off or the page left stops it all: with
// nobody renewing, the lease runs out and the mission stops sending. Nothing is kept between visits.

export const LEASE_RENEW_MS = 30_000
export const POLL_MS = 1_000
export const LAG_MS = 5_000

// Refusals that will not change by trying again: the switch goes off and says why
const FINAL_REASONS = new Set([
  'server_not_running',
  'realtime_forbidden',
  'bot_outdated',
  'unknown_campaign',
  'unknown_server',
])

function reasonOf(e: unknown): string {
  const reason = axios.isAxiosError(e) ? e.response?.data?.detail?.reason : null
  return typeof reason === 'string' ? reason : 'bot_error'
}

/**
 * @param key the campaign key, read at each call
 * @param onCapture called when the bot counts a capture pushed by the mission: the caller reads the SITAC again
 */
export function useCampaignRealtime(key: () => string, onCapture: () => void) {
  const on = ref(false)
  const live = ref<CampaignLive | null>(null)
  const lagging = ref(false)
  const error = ref<string | null>(null)

  let leaseTimer: ReturnType<typeof setInterval> | null = null
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let freshAt = 0
  let polling = false
  let lastSeq: number | null = null

  function fail(e: unknown) {
    const reason = reasonOf(e)
    error.value = reason
    if (FINAL_REASONS.has(reason)) switchOff()
  }

  /** Stop, and forget the live tables: the map goes back to the saved positions. */
  function switchOff() {
    on.value = false
    lagging.value = false
    stop()
    live.value = null
    lastSeq = null
  }

  async function lease() {
    try {
      await openCampaignLease(key())
    } catch (e) {
      fail(e)
    }
  }

  async function poll() {
    if (polling || !on.value) return
    polling = true
    try {
      const data = await getCampaignLive(key())
      if (!on.value) return
      error.value = null
      live.value = data
      if (isLiveFresh(data)) freshAt = Date.now()
      const seq = data.refresh?.seq
      if (typeof seq === 'number') {
        if (lastSeq !== null && seq !== lastSeq) onCapture()
        lastSeq = seq
      }
    } catch (e) {
      fail(e)
    } finally {
      polling = false
      lagging.value = on.value && Date.now() - freshAt > LAG_MS
    }
  }

  function stop() {
    if (leaseTimer) clearInterval(leaseTimer)
    if (pollTimer) clearInterval(pollTimer)
    leaseTimer = pollTimer = null
  }

  function run() {
    stop()
    if (!on.value || document.hidden) return
    freshAt = Date.now()
    leaseTimer = setInterval(lease, LEASE_RENEW_MS)
    pollTimer = setInterval(poll, POLL_MS)
    // the lease first, so the first read already counts it
    lease().then(poll)
  }

  function toggle() {
    error.value = null
    if (on.value) return switchOff()
    on.value = true
    lagging.value = false
    run()
  }

  // run() stops while the tab is hidden, and starts again once it is shown if the switch is on
  document.addEventListener('visibilitychange', run)
  onScopeDispose(() => {
    stop()
    document.removeEventListener('visibilitychange', run)
  })

  return { on, live, lagging, error, toggle }
}

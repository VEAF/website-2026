import type { RouteRecordRaw } from 'vue-router'

// The campaign pages, apart from the main router so their records can be tested without a browser history
export const campaignRoutes: RouteRecordRaw[] = [
  {
    path: '/campaign',
    name: 'campaigns',
    component: () => import('@/views/CampaignListView.vue'),
    meta: { breadcrumb: [{ label: 'Campagnes', icon: 'fa-solid fa-map-location-dot' }] },
  },
  {
    // the key is `{instance}@{folder}`: it can hold spaces and an at sign
    path: '/campaign/:campaignKey',
    name: 'campaign',
    component: () => import('@/views/CampaignMapView.vue'),
    props: true,
  },
  {
    // the save history of a campaign (game master or campaign admin; the backend refuses anyone else)
    path: '/campaign/:campaignKey/history',
    name: 'campaign-history',
    component: () => import('@/views/CampaignHistoryView.vue'),
    props: true,
    meta: {
      requiresAuth: true,
      breadcrumb: [
        { label: 'Campagnes', to: 'campaigns', icon: 'fa-solid fa-map-location-dot' },
        { label: 'Historique des sauvegardes', icon: 'fa-solid fa-clock-rotate-left' },
      ],
    },
  },
  {
    // the same page widened: the site header stays, the map workspace takes all the rest of the window (same
    // component as above, so switching keeps the data, the tools and the open panel); the path is kept from the
    // old full-screen tab so its links still work
    path: '/campaign/:campaignKey/fullscreen',
    name: 'campaign-fullscreen',
    component: () => import('@/views/CampaignMapView.vue'),
    props: (route) => ({ campaignKey: route.params.campaignKey, wide: true }),
    meta: { wide: true },
  },
  {
    // the SITAC's recordings (VMCT FEAT-SITAC-FLIGHT-RECORDING 03): those the visitor flew in, all of them for
    // ROLE_REPLAYS_ALL, and the buffers for ROLE_SITAC_BUFFER (the backend decides)
    path: '/sitac/recordings',
    name: 'sitac-recordings',
    component: () => import('@/views/SitacRecordingsView.vue'),
    meta: {
      requiresAuth: true,
      breadcrumb: [{ label: 'Enregistrements de la SITAC', icon: 'fa-solid fa-map-location-dot' }],
    },
  },
  {
    // a saved recording replayed on the map, the whole page under the site header
    path: '/sitac/recordings/:id(\\d+)',
    name: 'sitac-replay',
    component: () => import('@/views/SitacReplayView.vue'),
    props: (route) => ({ kind: 'recording', id: route.params.id }),
    meta: { requiresAuth: true, wide: true },
  },
  {
    // a recording's zip opened from the PC, read by the browser alone (D19): no role, nothing sent to the site
    path: '/sitac/recordings/local',
    name: 'sitac-local-replay',
    component: () => import('@/views/SitacLocalReplayView.vue'),
    meta: { wide: true },
  },
  {
    // the buffer of a server replayed (ROLE_SITAC_BUFFER)
    path: '/sitac/buffer/:serverId(\\d+)',
    name: 'sitac-buffer-replay',
    component: () => import('@/views/SitacReplayView.vue'),
    props: (route) => ({ kind: 'buffer', id: route.params.serverId }),
    meta: { requiresAuth: true, wide: true },
  },
]

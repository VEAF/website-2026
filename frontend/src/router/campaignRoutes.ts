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
]

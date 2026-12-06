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
    // the same map alone, filling a tab of its own; the view level is still the server's choice
    path: '/campaign/:campaignKey/fullscreen',
    name: 'campaign-fullscreen',
    component: () => import('@/views/CampaignMapView.vue'),
    props: (route) => ({ campaignKey: route.params.campaignKey, fullscreen: true }),
    meta: { bare: true },
  },
]

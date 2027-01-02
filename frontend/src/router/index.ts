import { START_LOCATION, createRouter, createWebHistory } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { campaignRoutes } from './campaignRoutes'
import { routeTitle, setPageTitle } from '@/utils/pageTitle'
import { closeLiveRadioOutside } from '@/utils/liveRadioSession'

/** The place left on a page, once its data is there again: until then the page is too short to scroll to it. */
async function whenTallEnough(path: string, place: { left: number; top: number }) {
  const until = Date.now() + 1500
  const start = window.scrollY
  while (document.documentElement.scrollHeight < place.top + window.innerHeight && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 50))
    // gone to another page, or scrolling by hand: the old place no longer matters
    if (router.currentRoute.value.path !== path || window.scrollY > start) return false
  }
  return place
}

const router = createRouter({
  history: createWebHistory(),
  // A new page opens at its top, and « back » where it was left; a tab or a filter in the address moves nothing
  scrollBehavior(to, from, saved) {
    if (saved) return whenTallEnough(to.path, saved)
    if (to.path === from.path) return false
    return { top: 0 }
  },
  routes: [
    {
      path: '/',
      name: 'home',
      component: () => import('@/views/HomeView.vue'),
      meta: { fullWidth: true },
    },
    {
      path: '/login',
      name: 'login',
      component: () => import('@/views/LoginView.vue'),
      meta: { title: 'Connexion' },
    },
    {
      path: '/register',
      name: 'register',
      component: () => import('@/views/RegisterView.vue'),
      meta: { title: 'Inscription' },
    },
    {
      path: '/reset-password',
      name: 'reset-password',
      component: () => import('@/views/ResetPasswordView.vue'),
      meta: { title: 'Mot de passe oublié' },
    },
    {
      path: '/reset-password/:token',
      name: 'reset-password-confirm',
      component: () => import('@/views/ResetPasswordConfirmView.vue'),
      meta: { title: 'Nouveau mot de passe' },
    },
    {
      path: '/calendar',
      name: 'calendar',
      component: () => import('@/views/CalendarView.vue'),
      meta: {
        fullWidth: true,
        breadcrumb: [{ label: 'Calendrier', icon: 'fa-solid fa-calendar-days' }],
      },
    },
    {
      path: '/calendar/new',
      name: 'event-create',
      component: () => import('@/views/EventEditView.vue'),
      meta: {
        requiresAuth: true,
        fullWidth: true,
        breadcrumb: [
          { label: 'Calendrier', to: 'calendar', icon: 'fa-solid fa-calendar-days' },
          { label: 'Créer un événement' },
        ],
      },
    },
    {
      path: '/calendar/:id',
      name: 'event-detail',
      component: () => import('@/views/EventDetailView.vue'),
      meta: { fullWidth: true },
      props: true,
    },
    {
      path: '/calendar/:id/edit',
      name: 'event-edit',
      component: () => import('@/views/EventEditView.vue'),
      meta: {
        requiresAuth: true,
        fullWidth: true,
        breadcrumb: [
          { label: 'Calendrier', to: 'calendar', icon: 'fa-solid fa-calendar-days' },
          { label: "Modifier l'événement" },
        ],
      },
      props: true,
    },
    {
      path: '/roster',
      name: 'roster',
      component: () => import('@/views/RosterView.vue'),
      meta: {
        breadcrumb: [{ label: 'Roster', icon: 'fa-solid fa-users' }],
      },
    },
    {
      path: '/roster/cadets',
      name: 'cadet-role',
      component: () => import('@/views/CadetRoleView.vue'),
      meta: {
        requiresAuth: true,
        requiresCadets: true,
        breadcrumb: [{ label: 'Roster', to: 'roster', icon: 'fa-solid fa-users' }, { label: 'Rôle cadet' }],
      },
    },
    {
      path: '/servers',
      name: 'servers',
      component: () => import('@/views/ServersView.vue'),
      meta: {
        breadcrumb: [{ label: 'Serveurs', icon: 'fa-solid fa-server' }],
      },
    },
    {
      path: '/servers/:serverName',
      name: 'server-detail',
      component: () => import('@/views/ServerDetailView.vue'),
      props: true,
      meta: {
        breadcrumb: [
          { label: 'Serveurs', to: 'servers', icon: 'fa-solid fa-server' },
          { label: '' },
        ],
      },
    },
    {
      path: '/leaderboard',
      name: 'leaderboard',
      component: () => import('@/views/LeaderboardView.vue'),
      meta: {
        breadcrumb: [{ label: 'Classements', icon: 'fa-solid fa-trophy' }],
      },
    },
    {
      path: '/missions/depot',
      name: 'mission-upload',
      component: () => import('@/views/MissionUploadView.vue'),
      meta: {
        requiresAuth: true,
        requiresMissionUpload: true,
        breadcrumb: [
          { label: 'Serveurs DCS', icon: 'fa-solid fa-server', to: 'servers' },
          { label: 'Déposer une mission' },
        ],
      },
    },
    {
      path: '/replays',
      name: 'replays',
      component: () => import('@/views/ReplaysView.vue'),
      // the Tacview files, the SITAC's recordings and both by mission run (VMCT FEAT-REPLAYS-ONE-PAGE): each tab
      // follows its own right, the page opens to whoever may see one
      meta: {
        requiresAuth: true,
        requiresReplaysPage: true,
        breadcrumb: [{ label: 'Replays', icon: 'fa-solid fa-film' }],
      },
    },
    {
      path: '/replays/:id(\\d+)',
      name: 'replay-detail',
      component: () => import('@/views/ReplayDetailView.vue'),
      props: true,
      meta: {
        requiresAuth: true,
        requiresReplays: true,
        breadcrumb: [{ label: 'Replays', icon: 'fa-solid fa-film', to: 'replays' }, { label: 'Enregistrement' }],
      },
    },
    {
      path: '/user/:nickname',
      name: 'user-profile',
      component: () => import('@/views/UserProfileView.vue'),
      props: true,
    },
    {
      path: '/profile',
      name: 'profile',
      component: () => import('@/views/ProfileEditView.vue'),
      meta: { title: 'Mon profil', requiresAuth: true },
    },
    ...campaignRoutes,
    {
      path: '/radio',
      name: 'radio',
      component: () => import('@/views/RadioView.vue'),
      // open to visitors: the page invites them to sign up (VMCT FEAT-CAMPAIGN-SITAC-ACCESS)
      meta: {
        breadcrumb: [{ label: 'Message radio', icon: 'fa-solid fa-tower-broadcast' }],
      },
    },
    {
      path: '/map/:server',
      name: 'map',
      component: () => import('@/views/MapView.vue'),
      props: true,
      meta: { title: 'Carte' },
    },
    {
      path: '/mission-maker',
      name: 'mission-maker',
      component: () => import('@/views/MissionMakerView.vue'),
      meta: { title: 'Mission Maker' },
    },
    {
      // TeamSpeak is no longer used: voice goes through Discord (and SRS in flight)
      path: '/teamspeak',
      redirect: '/discord',
    },
    {
      path: '/discord',
      name: 'discord-voice',
      component: () => import('@/views/DiscordVoiceView.vue'),
      meta: {
        breadcrumb: [{ label: 'Discord', icon: 'fa-brands fa-discord' }],
      },
    },
    {
      path: '/office',
      name: 'office',
      component: () => import('@/views/OfficeView.vue'),
      meta: { title: "Le bureau de l'association" },
    },
    {
      path: '/recruitment/:userId',
      name: 'recruitment',
      component: () => import('@/views/RecruitmentView.vue'),
      meta: { title: 'Historique de recrutement', requiresAuth: true },
      props: true,
    },
    {
      path: '/metrics',
      name: 'metrics',
      component: () => import('@/views/MetricsView.vue'),
      meta: { title: 'Métriques' },
    },
    {
      path: '/design-system',
      name: 'design-system',
      component: () => import('@/views/DesignSystemView.vue'),
      meta: {
        breadcrumb: [{ label: 'Design System', icon: 'fa-solid fa-palette' }],
      },
    },
    // Admin routes
    {
      path: '/admin',
      name: 'admin',
      component: () => import('@/views/admin/DashboardView.vue'),
      meta: {
        requiresAuth: true,
        requiresAdmin: true,
        breadcrumb: [
          { label: 'Administration', icon: 'fa-solid fa-screwdriver-wrench' },
        ],
      },
    },
    {
      path: '/admin/users',
      name: 'admin-users',
      component: () => import('@/views/admin/UsersView.vue'),
      meta: {
        requiresAuth: true,
        requiresAdmin: true,
        breadcrumb: [
          { label: 'Administration', to: 'admin', icon: 'fa-solid fa-screwdriver-wrench' },
          { label: 'Utilisateurs' },
        ],
      },
    },
    {
      path: '/admin/modules',
      name: 'admin-modules',
      component: () => import('@/views/admin/ModulesView.vue'),
      meta: {
        requiresAuth: true,
        requiresAdmin: true,
        breadcrumb: [
          { label: 'Administration', to: 'admin', icon: 'fa-solid fa-screwdriver-wrench' },
          { label: 'Modules' },
        ],
      },
    },
    {
      path: '/admin/calendar',
      name: 'admin-calendar',
      component: () => import('@/views/admin/CalendarAdminView.vue'),
      meta: {
        requiresAuth: true,
        requiresAdmin: true,
        breadcrumb: [
          { label: 'Administration', to: 'admin', icon: 'fa-solid fa-screwdriver-wrench' },
          { label: 'Calendrier' },
        ],
      },
    },
    {
      path: '/admin/pages',
      name: 'admin-pages',
      component: () => import('@/views/admin/PagesView.vue'),
      meta: {
        requiresAuth: true,
        requiresAdmin: true,
        breadcrumb: [
          { label: 'Administration', to: 'admin', icon: 'fa-solid fa-screwdriver-wrench' },
          { label: 'Pages' },
        ],
      },
    },
    {
      path: '/admin/pages/:id',
      name: 'admin-page-detail',
      component: () => import('@/views/admin/PageDetailView.vue'),
      meta: {
        requiresAuth: true,
        requiresAdmin: true,
        breadcrumb: [
          { label: 'Administration', to: 'admin', icon: 'fa-solid fa-screwdriver-wrench' },
          { label: 'Pages', to: 'admin-pages' },
          { label: '' },
        ],
      },
    },
    {
      path: '/admin/files',
      name: 'admin-files',
      component: () => import('@/views/admin/FilesView.vue'),
      meta: {
        requiresAuth: true,
        requiresAdmin: true,
        breadcrumb: [
          { label: 'Administration', to: 'admin', icon: 'fa-solid fa-screwdriver-wrench' },
          { label: 'Fichiers' },
        ],
      },
    },
    {
      path: '/admin/servers',
      name: 'admin-servers',
      component: () => import('@/views/admin/ServersView.vue'),
      meta: {
        requiresAuth: true,
        requiresAdmin: true,
        breadcrumb: [
          { label: 'Administration', to: 'admin', icon: 'fa-solid fa-screwdriver-wrench' },
          { label: 'Serveurs' },
        ],
      },
    },
    {
      path: '/admin/discord-roles',
      name: 'admin-discord-roles',
      component: () => import('@/views/admin/DiscordRolesView.vue'),
      meta: {
        requiresAuth: true,
        requiresAdmin: true,
        breadcrumb: [
          { label: 'Administration', to: 'admin', icon: 'fa-solid fa-screwdriver-wrench' },
          { label: 'Rôles Discord' },
        ],
      },
    },
    {
      path: '/admin/radio-messages',
      name: 'admin-radio-messages',
      component: () => import('@/views/admin/RadioMessagesView.vue'),
      meta: {
        requiresAuth: true,
        requiresAdmin: true,
        breadcrumb: [
          { label: 'Administration', to: 'admin', icon: 'fa-solid fa-screwdriver-wrench' },
          { label: 'Messages radio' },
        ],
      },
    },
    {
      path: '/admin/radio-bans',
      name: 'admin-radio-bans',
      component: () => import('@/views/admin/RadioBansView.vue'),
      meta: {
        requiresAuth: true,
        requiresAdmin: true,
        breadcrumb: [
          { label: 'Administration', to: 'admin', icon: 'fa-solid fa-screwdriver-wrench' },
          { label: 'Bannis radio' },
        ],
      },
    },
    {
      path: '/admin/veaf-flights',
      name: 'admin-veaf-flights',
      component: () => import('@/views/admin/VeafFlightsView.vue'),
      meta: {
        requiresAuth: true,
        requiresAdmin: true,
        breadcrumb: [
          { label: 'Administration', to: 'admin', icon: 'fa-solid fa-screwdriver-wrench' },
          { label: 'Vols VEAF' },
        ],
      },
    },
    {
      path: '/admin/players',
      name: 'admin-players',
      component: () => import('@/views/admin/PlayersView.vue'),
      meta: {
        requiresAuth: true,
        requiresAdmin: true,
        breadcrumb: [
          { label: 'Administration', to: 'admin', icon: 'fa-solid fa-screwdriver-wrench' },
          { label: 'Joueurs DCS' },
        ],
      },
    },
    {
      path: '/admin/urls',
      name: 'admin-urls',
      component: () => import('@/views/admin/UrlsView.vue'),
      meta: {
        requiresAuth: true,
        requiresAdmin: true,
        breadcrumb: [
          { label: 'Administration', to: 'admin', icon: 'fa-solid fa-screwdriver-wrench' },
          { label: 'URLs' },
        ],
      },
    },
    {
      path: '/admin/menu',
      name: 'admin-menu',
      component: () => import('@/views/admin/MenuView.vue'),
      meta: {
        requiresAuth: true,
        requiresAdmin: true,
        breadcrumb: [
          { label: 'Administration', to: 'admin', icon: 'fa-solid fa-screwdriver-wrench' },
          { label: 'Menu' },
        ],
      },
    },
    {
      path: '/admin/activities',
      name: 'admin-activities',
      component: () => import('@/views/admin/ActivitiesView.vue'),
      meta: {
        requiresAuth: true,
        requiresAdmin: true,
        breadcrumb: [
          { label: 'Administration', to: 'admin', icon: 'fa-solid fa-screwdriver-wrench' },
          { label: 'Activités' },
        ],
      },
    },
    // Error pages
    {
      path: '/error/404',
      name: 'error-404',
      component: () => import('@/views/Error404View.vue'),
      meta: {
        breadcrumb: [{ label: 'Erreur 404', icon: 'fa-solid fa-plane-slash' }],
      },
    },
    {
      path: '/error/403',
      name: 'error-403',
      component: () => import('@/views/Error403View.vue'),
      meta: {
        breadcrumb: [{ label: 'Erreur 403', icon: 'fa-solid fa-lock' }],
      },
    },
    {
      path: '/error/500',
      name: 'error-500',
      component: () => import('@/views/Error500View.vue'),
      meta: {
        breadcrumb: [{ label: 'Erreur 500', icon: 'fa-solid fa-explosion' }],
      },
    },
    // Discord OAuth callback
    {
      path: '/auth/discord/callback',
      name: 'discord-callback',
      component: () => import('@/views/DiscordCallbackView.vue'),
      meta: { title: 'Connexion Discord' },
    },
    // Redirect old /pages/ URLs
    {
      path: '/pages/:slug(.*)',
      redirect: to => ({ name: 'page', params: { slug: to.params.slug } }),
    },
    // CMS catch-all (must be LAST)
    {
      path: '/:slug(.*)',
      name: 'page',
      component: () => import('@/views/PageView.vue'),
      props: true,
      // PageView sets its own width: a page may be wider than the site's container
      meta: { fullWidth: true },
    },
  ],
})

router.beforeEach(async (to) => {
  const auth = useAuthStore()

  // Fetch user if token exists but user not loaded
  if (auth.isAuthenticated && !auth.user) {
    await auth.fetchUser()
  }

  if (to.meta.requiresAuth && !auth.isAuthenticated) {
    return { name: 'login', query: { redirect: to.fullPath } }
  }

  if (to.meta.requiresAdmin && !auth.isAdmin) {
    return { name: 'error-403' }
  }

  if (to.meta.requiresReplays && !auth.canOpenReplays) {
    return { name: 'error-403' }
  }

  if (to.meta.requiresMissionUpload && !auth.canUploadMissions) {
    return { name: 'error-403' }
  }

  if (to.meta.requiresCadets && !auth.canManageCadets) {
    return { name: 'error-403' }
  }

  if (to.meta.requiresReplaysPage && !auth.canOpenReplaysPage) {
    return { name: 'error-403' }
  }
})

// The live radio plays on the radio page and the campaign map only: any other page stops it
router.afterEach((to) => closeLiveRadioOutside(to.name))

// A page whose name comes with its data (a page, an event, a profile) sets it itself, later
router.afterEach((to, from, failure) => {
  if (!failure && (to.path !== from.path || from === START_LOCATION)) setPageTitle(routeTitle(to))
})

export default router

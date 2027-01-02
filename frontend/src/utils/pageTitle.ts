import type { RouteLocationNormalized } from 'vue-router'

const SITE = 'VEAF - Virtual European Air Force'

/** The browser tab's title: the page's name first, as tabs, bookmarks and screen readers cut or read it from the start. */
export function setPageTitle(name?: string | null) {
  document.title = name ? `${name} - VEAF` : SITE
}

/** The name a route gives its page: its `title`, else the last step of its breadcrumb. */
export function routeTitle(to: Pick<RouteLocationNormalized, 'meta'>): string | undefined {
  const breadcrumb = to.meta.breadcrumb as { label: string }[] | undefined
  return (to.meta.title as string | undefined) ?? breadcrumb?.[breadcrumb.length - 1]?.label
}

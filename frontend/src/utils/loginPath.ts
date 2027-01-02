/** Where a dead session leads: the sign-in page, which says why and then goes back to the page that was open. */
export function expiredLoginPath({ pathname, search }: Pick<Location, 'pathname' | 'search'>): string {
  const query = new URLSearchParams({ expired: '1' })
  // a Discord return address works once: going back to it would fail
  if (pathname !== '/' && !pathname.startsWith('/auth/')) query.set('redirect', pathname + search)
  return `/login?${query}`
}

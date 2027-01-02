/** Where a refused call leads: the sign-in page, which then goes back to the page that was open, and says that the
 *  session ended when there was one. */
export function loginPath({ pathname, search }: Pick<Location, 'pathname' | 'search'>, expired: boolean): string {
  const query = new URLSearchParams(expired ? { expired: '1' } : {})
  // a Discord return address works once: going back to it would fail
  if (pathname !== '/' && !pathname.startsWith('/auth/')) query.set('redirect', pathname + search)
  return query.size ? `/login?${query}` : '/login'
}

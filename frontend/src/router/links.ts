// Addresses the site's own links share, apart from the router so a component imports them without the routes

/** The list of the SITAC's recordings: the SITAC tab of the Replays page (VMCT FEAT-REPLAYS-ONE-PAGE 02). A path, not a
 * name: the campaign pages are tested with their own routes only, where the Replays page has no record. */
export const SITAC_RECORDINGS_LIST = { path: '/replays', query: { tab: 'sitac' } } as const

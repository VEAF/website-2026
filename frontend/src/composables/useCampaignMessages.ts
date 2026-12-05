// Strings of the campaign map, in French like the rest of the site (no i18n library).

const messages = {
  fr: {
    title: 'Situation tactique',
    listTitle: 'Campagnes dynamiques',
    listIntro: 'Choisissez une campagne pour voir la carte de situation.',
    noCampaign: 'Aucune campagne en cours.',
    back: 'Toutes les campagnes',
    loading: 'Chargement…',
    updatedAt: 'Sauvegarde du {date}',
    stale: 'Données figées : dernière sauvegarde il y a {age}.',
    stopped: 'Le serveur est arrêté : carte à la date de la dernière sauvegarde ({date}).',
    publicView: 'Vue publique. Les positions des joueurs, les ravitailleurs, les garnisons et les missions sont réservés aux membres habilités.',
    unknown_campaign: 'Cette campagne est introuvable.',
    no_sitac_block: "Cette campagne n'est pas encore compatible avec la carte.",
    state_missing: "L'état de la campagne est momentanément indisponible. Réessayez dans quelques secondes.",
    state_unreadable: "L'état de la campagne est illisible pour le moment. Réessayez dans quelques secondes.",
    bot_unreachable: 'Le bot DCS ne répond pas.',
    bot_error: 'Le bot DCS a renvoyé une erreur.',
    status: 'Serveur',
    credits: 'Crédits',
    stock: 'Stock',
    missions: 'Missions',
    players: 'Joueurs en vol',
    noPlayer: 'Personne en vol.',
    reward: '{n} cr.',
    'layer.imagery': 'Satellite',
    'layer.streets': 'Plan',
    'layer.territory': 'Territoire',
    'layer.front': 'Ligne de front',
    'layer.connections': 'Liaisons',
    'layer.zones': 'Zones',
    'layer.convoys': 'Convois',
    'layer.support': 'Soutien',
    'layer.players': 'Joueurs',
    'layer.ejected': 'Pilotes éjectés',
    'layer.bullseye': 'Bullseye',
    'kind.airfield': 'Terrain',
    'kind.outpost': 'Avant-poste',
    'kind.factory': 'Usine',
    'kind.depot': 'Dépôt',
    'side.blue': 'Bleu',
    'side.red': 'Rouge',
    'side.neutral': 'Neutre',
    'support.awacs': 'AWACS',
    'support.tanker_boom': 'Ravitailleur (perche)',
    'support.tanker_basket': 'Ravitailleur (panier)',
    'support.tanker_both': 'Ravitailleur (perche et panier)',
    'support.tanker': 'Ravitailleur',
    waypoint: 'WP {n}',
    garrison: 'Garnison {alive} / {total}',
    buildings: 'Bâtiments debout {standing} / {total}',
    capturing: 'Capture par {side} : {time}',
    asleep: 'Zone endormie',
    convoy: 'Convoi {side} : {from} → {to} ({n} véhicules)',
    ejected: 'Pilote éjecté, {alt} m',
    bullseyeOf: 'Bullseye {side}',
    openCampaign: 'Carte de campagne',
  },
} as const

export type CampaignMessageKey = keyof (typeof messages)['fr']

/** `t('garrison', { alive: 5, total: 6 })`; an unknown key (a bot reason we have no text for) gives `fallback`. */
export function useCampaignMessages() {
  const locale = 'fr'
  function t(key: string, params: Record<string, string | number> = {}, fallback?: string): string {
    const table = messages.fr as Record<string, string>
    const text = table[key] ?? fallback ?? key
    return text.replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? ''))
  }
  return { t, locale }
}

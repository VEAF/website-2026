/** The site's roles a Discord role may grant: the backend refuses any other (never ROLE_ADMIN). */
export const GRANTABLE_ROLES = [
  { value: 'ROLE_CAMPAIGN_MAP', label: 'Carte de campagne : visiteur (obsolète, sans effet)' },
  { value: 'ROLE_CAMPAIGN_ADVANCED', label: 'Carte de campagne : pilote avancé (obsolète, sans effet)' },
  { value: 'ROLE_CAMPAIGN_CONTROLLER', label: 'Carte de campagne : contrôleur (GCI, contrôle aérien)' },
  { value: 'ROLE_CAMPAIGN_GAMEMASTER', label: 'Carte de campagne : maître de jeu' },
  { value: 'ROLE_CAMPAIGN_ADMIN', label: 'Campagne : administrateur (restaure même avec des joueurs)' },
  { value: 'ROLE_RADIO', label: 'Radio : parler sur tous les serveurs (pour un invité ; membres et cadets le peuvent déjà)' },
  { value: 'ROLE_RADIO_LISTEN', label: 'Radio : écouter tous les serveurs, sans émettre (pour un invité)' },
  { value: 'ROLE_REPLAYS_ALL', label: 'Replays : voir tous les vols et télécharger les fichiers entiers (un membre ne voit que les siens)' },
  { value: 'ROLE_SITAC_RECORDER', label: 'SITAC : enregistrer (garder la mémoire, magnétoscope, programmations, désactiver)' },
  { value: 'ROLE_SITAC_BUFFER', label: 'SITAC : regarder la mémoire des deux dernières heures' },
  { value: 'ROLE_SITAC_RECORDINGS_ADMIN', label: 'SITAC : administrer les enregistrements (exporter, importer, supprimer)' },
  { value: 'ROLE_MISSION_UPLOAD', label: 'Missions : déposer un .miz sur un serveur (une mission peut lancer du code sur la machine)' },
  { value: 'ROLE_CADETS', label: 'Cadets : donner ou retirer le rôle Discord des cadets (pour le coordinateur)' },
]

/** Every role an administrator may give to an account. */
export const ACCOUNT_ROLES = [
  { value: 'ROLE_USER', label: 'Utilisateur' },
  { value: 'ROLE_RECRUITER', label: 'Recruteur' },
  ...GRANTABLE_ROLES,
  { value: 'ROLE_ADMIN', label: 'Administrateur' },
]

// A website user's actions in a running campaign (VMCT FEAT-CAMPAIGN-SITAC-GAME-MASTER): the marker commands the
// map's menu offers at a point, by campaign role, and the notice an answer becomes. The mission checks each command's
// level as in game: the menu only spares the user a command his role would be refused.
import axios from 'axios'
import type { CampaignActionResult } from '@/types/campaign'
import type { Profile } from '@/utils/campaign'

/**
 * The role the backend acts for, as it says in the map's `action_role` (VMCT FEAT-CAMPAIGN-SITAC-ACCESS): the game
 * master, the controller, or a base pilot (a cadet or a member on a private campaign, any logged-in user on a public
 * one); none for anyone else. The mission then gives a pilot the level of the in-game table.
 */
export type ActionRole = 'game_master' | 'controller' | 'pilot'

const ACTION_ROLES: readonly string[] = ['game_master', 'controller', 'pilot']

export function actionRole(value: string | null | undefined): ActionRole | null {
  return value && ACTION_ROLES.includes(value) ? (value as ActionRole) : null
}

/** The role whose commands the map offers under *profile*: a game master who previews a lower profile is offered what that
 * profile's user may do. The backend still acts for the real role. */
export function profileRole(role: ActionRole | null, profile: Profile): ActionRole | null {
  if (!role || profile === 'full') return role
  return profile === 'controller' && role !== 'pilot' ? 'controller' : 'pilot'
}

// DCS's smoke and signal flare colours (`trigger.smokeColor`, `trigger.flareColor`), as the VEAF aliases read them
export const SMOKE_COLORS = ['red', 'green', 'blue', 'white', 'orange'] as const
export const SIGNAL_COLORS = ['red', 'green', 'white', 'yellow'] as const
// The game master's tasks at a point: the zone nearest the point (`_task <kind>`), or a free task with its order
export const TASK_KINDS = ['attack', 'capture', 'resupply', 'defend'] as const

export interface MarkerCommand {
  id: string // the entry's key in the menu, and its label's key (`action.<id>`)
  group: 'smoke' | 'signal' | 'fire' | 'task'
  text?: string // the marker's text; none for an entry that asks for it (the free task's order)
  color?: string // the swatch of a smoke or a flare
  confirm?: boolean // it costs or destroys: the user confirms first
  asks?: 'taskText' // the entry asks for a text, appended as the task's `text`
}

/** The marker commands the map's menu offers to *role*: none for a visitor. The tasks are a campaign's: on a server's
 * map (*tasks* false), the tactical notes take their place (VMCT FEAT-SITAC-LIVE-FEEDBACK). */
export function markerCommands(role: ActionRole | null, tasks = true): MarkerCommand[] {
  if (!role) return []
  const commands: MarkerCommand[] = [
    ...SMOKE_COLORS.map((c) => ({ id: `smoke.${c}`, group: 'smoke' as const, text: `-smoke, color ${c}`, color: c })),
    ...SIGNAL_COLORS.map((c) => ({ id: `signal.${c}`, group: 'signal' as const, text: `-signal, color ${c}`, color: c })),
  ]
  if (role === 'game_master') {
    commands.push(
      { id: 'light', group: 'fire', text: '-light', confirm: true },
      { id: 'shell', group: 'fire', text: '-shell', confirm: true },
    )
  }
  if (role === 'game_master' && tasks) {
    commands.push(
      ...TASK_KINDS.map((k) => ({ id: `task.${k}`, group: 'task' as const, text: `_task ${k}` })),
      { id: 'task.free', group: 'task', asks: 'taskText' },
    )
  }
  return commands
}

/** The marker's text of a free task with its order (`_task free, text <order>`), or null for an empty order. */
export function freeTaskText(order: string): string | null {
  const text = order.replace(/\s+/g, ' ').trim()
  return text ? `_task free, text ${text}` : null
}

/** How the game master ends a task of his: `cancel` removes it unpaid, `paid` pays its reward to the players' side. */
export type TaskEnd = 'cancel' | 'paid'
/** What became of a task he ended; `unsure` when the mission refused (it is most likely closed already) or did not answer. */
export type TaskFate = TaskEnd | 'unsure'

/** The marker's text that ends the task number *id* (VMCT `veafCampaignEconomy.taskCommand`). */
export function closeTaskText(id: number, end: TaskEnd): string {
  return `_task close, id ${id}, ${end}`
}

/** The age of a save read from the site is off by the backend's cache, 30 s: how much later than a task's end a save
 * must be written, in ms, for its still holding the task to mean something. */
export const TASK_END_MARGIN_MS = 60_000

/**
 * Whether a task ended at *endedAt* and still in the save is only waiting for the next one. A save surely written
 * after it (*savedAt*, null when unknown) that still has the task says the mission does: it restarted from an older save.
 */
export function awaitsNextSave(endedAt: number, savedAt: number | null): boolean {
  return savedAt === null || savedAt < endedAt + TASK_END_MARGIN_MS
}

/** A typed marker command, trimmed; null when empty or longer than the backend takes (200 characters). */
export function typedCommand(text: string): string | null {
  const trimmed = text.trim()
  return trimmed && trimmed.length <= 200 ? trimmed : null
}

type Translate = (key: string, params?: Record<string, string | number>, fallback?: string) => string

/**
 * The notice of an answer: done, or refused and why. The mission's own message says it (what the side was told, or
 * why it refused, in the mission's language); the reason's text stands in when it sent none.
 */
export function actionNotice(result: CampaignActionResult, t: Translate): { ok: boolean; text: string } {
  if (result.ok) return { ok: true, text: result.message || t('action.done') }
  const reason = t(`action.refused.${result.reason ?? 'unknown'}`, {}, t('action.refused.unknown'))
  return { ok: false, text: result.message || reason }
}

/** A write the page could not even ask for; `reason` reads like a backend refusal's. */
export class ActionRefused extends Error {
  constructor(readonly reason: string) {
    super(reason)
    this.name = 'ActionRefused'
  }
}

/** Why a write failed: the page's own refusal, or the backend's `detail.reason`; undefined when neither says. */
export function refusalReason(e: unknown): string | undefined {
  if (e instanceof ActionRefused) return e.reason
  const reason = axios.isAxiosError(e) ? e.response?.data?.detail?.reason : undefined
  return typeof reason === 'string' ? reason : undefined
}

/** The notice of a request the site or the bot refused before the mission answered (the HTTP error's `reason`). */
export function actionErrorNotice(reason: string | undefined, t: Translate): string {
  return t(`action.error.${reason ?? 'bot_error'}`, {}, t('action.error.bot_error'))
}

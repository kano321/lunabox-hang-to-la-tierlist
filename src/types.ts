export type TierColor = string

export interface TierDef {
  id: string
  /** Locale key used when the player has not renamed this tier. */
  nameKey: string
  color: TierColor
  customName?: string
}

export interface Board {
  id: string
  name: string
  tiers: TierDef[]
  /** tier id -> ordered game ids. UNRANKED_TIER holds the待排 pool. */
  rankings: Record<string, string[]>
  createdAt: number
  updatedAt: number
}

export interface GameCacheItem {
  name: string
  cover_url?: string
  company?: string
  status?: string
  rating?: number
  aliases?: string[]
  release_date?: string
}

export interface PersistedState {
  version: 1
  boards: Board[]
  activeBoardId: string
  cache: Record<string, GameCacheItem>
  columns: number
  /** Display size of game cards inside tiers. */
  cardSize: 'sm' | 'md' | 'lg'
  /** Whether game names are drawn under the cover inside each card. */
  showNames: boolean
  updatedAt: number
}

export const UNRANKED_TIER = 'unranked'

export const DEFAULT_TIERS: TierDef[] = [
  { id: 'hang', nameKey: 'tiers.hang', color: '#EF1A11' },
  { id: 'top', nameKey: 'tiers.top', color: '#F79633' },
  { id: 'elite', nameKey: 'tiers.elite', color: '#F9F018' },
  { id: 'npc', nameKey: 'tiers.npc', color: '#F9E8B8' },
  { id: 'la', nameKey: 'tiers.la', color: '#FFFFFF' },
]

export const DEFAULT_COLUMNS = 3

export function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

export function defaultState(): PersistedState {
  const boardId = makeId('board')
  return {
    version: 1,
    boards: [
      {
        id: boardId,
        name: '',
        tiers: DEFAULT_TIERS.map(t => ({ ...t })),
        rankings: { ...Object.fromEntries([...DEFAULT_TIERS.map(t => t.id), UNRANKED_TIER].map(id => [id, []])) },
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ],
    activeBoardId: boardId,
    cache: {},
    columns: DEFAULT_COLUMNS,
    cardSize: 'md',
    showNames: true,
    updatedAt: Date.now(),
  }
}

export function isValidState(value: unknown): value is PersistedState {
  if (!value || typeof value !== 'object') return false
  const s = value as Partial<PersistedState>
  if (s.version !== 1 || !Array.isArray(s.boards) || s.boards.length === 0) return false
  if (typeof s.activeBoardId !== 'string') return false
  for (const board of s.boards) {
    if (!board || typeof board.id !== 'string' || typeof board.name !== 'string') return false
    if (!Array.isArray(board.tiers) || board.tiers.length === 0) return false
    if (!board.rankings || typeof board.rankings !== 'object') return false
  }
  return true
}

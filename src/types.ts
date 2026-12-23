export type TierColor = string

/** Size of the colored label on the left of a tier row (DIP). */
export interface TierHeaderSize {
  width: number
  fontSize: number
  minHeight: number
}

export interface TierDef {
  id: string
  /** Locale key used when the player has not renamed this tier. */
  nameKey: string
  color: TierColor
  customName?: string
  /** Optional per-row override of the header size. */
  header?: Partial<TierHeaderSize>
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
  /** Default size of every tier row header; individual tiers may override it. */
  headerSize: TierHeaderSize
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

/** Extra palette used when adding new rows beyond the five defaults. */
export const EXTRA_TIER_COLORS = [
  '#8BC34A', '#90A4AE', '#9C27B0', '#00BCD4',
  '#CDDC39', '#FF4081', '#795548', '#607D8B',
]

export const DEFAULT_COLUMNS = 3
export const MIN_TIER_ROWS = 1
export const MAX_TIER_ROWS = 12

export const DEFAULT_HEADER_SIZE: TierHeaderSize = { width: 132, fontSize: 20, minHeight: 50 }
export const MIN_HEADER_SIZE: TierHeaderSize = { width: 64, fontSize: 12, minHeight: 36 }
export const MAX_HEADER_SIZE: TierHeaderSize = { width: 320, fontSize: 40, minHeight: 160 }

export function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const num = typeof value === 'number' && Number.isFinite(value) ? value : fallback
  return Math.max(min, Math.min(max, Math.round(num)))
}

/** Accepts #RGB or #RRGGBB (with or without leading #) and returns canonical #RRGGBB. */
export function normalizeHexColor(input: string): string | undefined {
  const match = /^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/.exec(input.trim())
  if (!match) return undefined
  const hex = match[1]
  const full = hex.length === 3 ? hex.split('').map(ch => ch + ch).join('') : hex
  return `#${full.toUpperCase()}`
}

export function resolveHeaderSize(base: TierHeaderSize, tier: TierDef): TierHeaderSize {
  const override = tier.header ?? {}
  return {
    width: clampNumber(override.width, base.width, MIN_HEADER_SIZE.width, MAX_HEADER_SIZE.width),
    fontSize: clampNumber(override.fontSize, base.fontSize, MIN_HEADER_SIZE.fontSize, MAX_HEADER_SIZE.fontSize),
    minHeight: clampNumber(override.minHeight, base.minHeight, MIN_HEADER_SIZE.minHeight, MAX_HEADER_SIZE.minHeight),
  }
}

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
    headerSize: { ...DEFAULT_HEADER_SIZE },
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

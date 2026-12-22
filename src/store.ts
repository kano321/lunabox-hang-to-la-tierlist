import type { Context, Game } from 'lunabox'
import {
  DEFAULT_TIERS,
  UNRANKED_TIER,
  defaultState,
  isValidState,
  makeId,
  type Board,
  type GameCacheItem,
  type PersistedState,
  type TierDef,
} from './types'

const STORAGE_KEY = 'hang-to-la-tierlist:state:v1'
const DB_TABLE = 'hang_to_la_tierlist_state'
const DB_KEY = 'state'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function cacheFromGame(game: Game): GameCacheItem {
  return {
    name: game.name,
    cover_url: game.cover_url,
    company: game.company,
    status: typeof game.status === 'string' ? game.status : undefined,
    rating: game.rating,
    aliases: game.aliases,
    release_date: game.release_date,
  }
}

/** All tier ids of a board, including the unranked pool. */
function allTierIds(board: Board): string[] {
  return [...board.tiers.map(t => t.id), UNRANKED_TIER]
}

function ensureRankings(board: Board): void {
  for (const id of allTierIds(board)) {
    if (!Array.isArray(board.rankings[id])) board.rankings[id] = []
  }
  for (const key of Object.keys(board.rankings)) {
    if (!allTierIds(board).includes(key)) delete board.rankings[key]
  }
}

/** Old snapshots predate cardSize; fill in defaults so they keep working. */
function normalizeState(state: PersistedState): PersistedState {
  if (state.cardSize !== 'sm' && state.cardSize !== 'md' && state.cardSize !== 'lg') {
    state.cardSize = 'md'
  }
  if (typeof state.showNames !== 'boolean') state.showNames = true
  if (typeof state.columns !== 'number') state.columns = 3
  for (const board of state.boards) ensureRankings(board)
  return state
}

/** Fetch the whole library even when the host caps the per-request limit. */
export async function listAllGames(ctx: Context): Promise<Game[]> {
  const games: Game[] = []
  let offset = 0
  for (let page = 0; page < 50; page += 1) {
    const result = await ctx.games.list({ limit: 500, offset })
    games.push(...result.games)
    offset += result.games.length
    if (result.games.length === 0 || offset >= result.total) break
  }
  return games
}

export interface TierStore {
  getState(): PersistedState
  subscribe(fn: () => void): () => void
  /** Notify subscribers without changing data (used on language changes). */
  refresh(): void
  /** Loads the SQLite snapshot. Storage is already applied synchronously. */
  ready(): Promise<void>
  syncLibrary(games: Game[]): void
  refreshLibrary(): Promise<void>
  createBoard(name: string): string
  renameBoard(id: string, name: string): void
  deleteBoard(id: string): void
  selectBoard(id: string): void
  setTierName(tierId: string, name: string): void
  setTierColor(tierId: string, color: string): void
  restoreDefaultTiers(): void
  setColumns(columns: number): void
  setCardSize(size: 'sm' | 'md' | 'lg'): void
  setShowNames(show: boolean): void
  placeGame(gameId: string, tierId: string, index?: number): void
  moveGame(gameId: string, fromTier: string, toTier: string, index: number): void
  shiftGame(gameId: string, delta: number): void
  resetBoard(): void
  exportState(): string
  importState(json: string): boolean
  tierOf(gameId: string): { tierId: string; index: number } | undefined
  tierName(tier: TierDef): string
}

export function createStore(ctx: Context): TierStore {
  let state: PersistedState = defaultState()
  const stored = ctx.storage.get<unknown>(STORAGE_KEY)
  if (isValidState(stored)) state = normalizeState(clone(stored))

  const listeners = new Set<() => void>()
  let dbReady = false
  let saveQueue: Promise<void> = Promise.resolve()

  function notify(): void {
    state.updatedAt = Date.now()
    for (const fn of listeners) fn()
  }

  function persist(): void {
    ctx.storage.set(STORAGE_KEY, state)
    if (!dbReady) return
    const payload = JSON.stringify(state)
    saveQueue = saveQueue
      .then(async () => {
        await ctx.db.exec(
          `INSERT INTO ${DB_TABLE} (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
          [DB_KEY, payload],
        )
      })
      .catch(err => ctx.logger.error('[tierlist] failed to persist state', err))
  }

  function commit(mutate: (draft: PersistedState) => void): void {
    const draft = clone(state)
    mutate(draft)
    state = draft
    persist()
    notify()
  }

  function activeBoard(draft: PersistedState): Board | undefined {
    return draft.boards.find(b => b.id === draft.activeBoardId) ?? draft.boards[0]
  }

  function removeFromAll(board: Board, gameId: string): void {
    for (const id of allTierIds(board)) {
      board.rankings[id] = (board.rankings[id] ?? []).filter(g => g !== gameId)
    }
  }

  function insertInto(board: Board, gameId: string, tierId: string, index?: number): void {
    ensureRankings(board)
    const target = allTierIds(board).includes(tierId) ? tierId : UNRANKED_TIER
    const list = board.rankings[target]
    const at = index === undefined ? list.length : Math.max(0, Math.min(index, list.length))
    list.splice(at, 0, gameId)
    board.updatedAt = Date.now()
  }

  const api: TierStore = {
    getState: () => state,

    refresh() { notify() },

    subscribe(fn) {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },

    async ready() {
      try {
        await ctx.db.exec(
          `CREATE TABLE IF NOT EXISTS ${DB_TABLE} (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
        )
        dbReady = true
        const row = await ctx.db.queryOne<{ value: string }>(
          `SELECT value FROM ${DB_TABLE} WHERE key = ?`,
          [DB_KEY],
        )
        if (row?.value) {
          const parsed: unknown = JSON.parse(row.value)
          if (isValidState(parsed) && parsed.updatedAt >= state.updatedAt) {
            state = normalizeState(clone(parsed))
            notify()
          }
        }
        // Make sure the freshly read snapshot also lives in host storage.
        ctx.storage.set(STORAGE_KEY, state)
      } catch (err) {
        ctx.logger.warn('[tierlist] SQLite persistence unavailable, using host storage', err)
      }
    },

    syncLibrary(games) {
      if (games.length === 0) return
      const ids = new Set(games.map(g => g.id))
      commit(draft => {
        for (const game of games) draft.cache[game.id] = cacheFromGame(game)
        for (const id of Object.keys(draft.cache)) {
          if (!ids.has(id)) delete draft.cache[id]
        }
        for (const board of draft.boards) {
          ensureRankings(board)
          for (const game of games) {
            const present = allTierIds(board).some(tier => board.rankings[tier]?.includes(game.id))
            if (!present) board.rankings[UNRANKED_TIER].push(game.id)
          }
          for (const tier of allTierIds(board)) {
            board.rankings[tier] = (board.rankings[tier] ?? []).filter(id => ids.has(id))
          }
          board.updatedAt = Date.now()
        }
        if (!draft.boards.some(b => b.id === draft.activeBoardId)) {
          draft.activeBoardId = draft.boards[0].id
        }
      })
    },

    async refreshLibrary() {
      try {
        api.syncLibrary(await listAllGames(ctx))
      } catch (err) {
        ctx.logger.error('[tierlist] failed to load game library', err)
      }
    },

    createBoard(name) {
      const id = makeId('board')
      commit(draft => {
        draft.boards.push({
          id,
          name,
          tiers: DEFAULT_TIERS.map(t => ({ ...t })),
          rankings: Object.fromEntries(
            [...DEFAULT_TIERS.map(t => t.id), UNRANKED_TIER].map(tier => [tier, []]),
          ),
          createdAt: Date.now(),
          updatedAt: Date.now(),
        })
        draft.activeBoardId = id
      })
      return id
    },

    renameBoard(id, name) {
      commit(draft => {
        const board = draft.boards.find(b => b.id === id)
        if (board) board.name = name
      })
    },

    deleteBoard(id) {
      if (state.boards.length <= 1) return
      commit(draft => {
        draft.boards = draft.boards.filter(b => b.id !== id)
        if (draft.activeBoardId === id) draft.activeBoardId = draft.boards[0].id
      })
    },

    selectBoard(id) {
      if (!state.boards.some(b => b.id === id)) return
      commit(draft => { draft.activeBoardId = id })
    },

    setTierName(tierId, name) {
      commit(draft => {
        const board = activeBoard(draft)
        if (!board) return
        const tier = board.tiers.find(t => t.id === tierId)
        if (tier) tier.customName = name
      })
    },

    setTierColor(tierId, color) {
      commit(draft => {
        const board = activeBoard(draft)
        const tier = board?.tiers.find(t => t.id === tierId)
        if (tier) tier.color = color
      })
    },

    restoreDefaultTiers() {
      commit(draft => {
        const board = activeBoard(draft)
        if (!board) return
        board.tiers = DEFAULT_TIERS.map(t => ({ ...t }))
        ensureRankings(board)
      })
    },

    setColumns(columns) {
      commit(draft => { draft.columns = Math.max(1, Math.min(4, columns)) })
    },

    setCardSize(size) {
      commit(draft => { draft.cardSize = size })
    },

    setShowNames(show) {
      commit(draft => { draft.showNames = show })
    },

    placeGame(gameId, tierId, index) {
      commit(draft => {
        const board = activeBoard(draft)
        if (!board) return
        removeFromAll(board, gameId)
        insertInto(board, gameId, tierId, index)
      })
    },

    moveGame(gameId, fromTier, toTier, index) {
      api.placeGame(gameId, toTier, index)
    },

    shiftGame(gameId, delta) {
      commit(draft => {
        const board = activeBoard(draft)
        if (!board) return
        ensureRankings(board)
        const source = allTierIds(board).find(tier => board.rankings[tier]?.includes(gameId))
        if (!source || source === UNRANKED_TIER) return
        const list = board.rankings[source]
        const from = list.indexOf(gameId)
        const to = Math.max(0, Math.min(list.length - 1, from + delta))
        if (from === to) return
        list.splice(from, 1)
        list.splice(to, 0, gameId)
        board.updatedAt = Date.now()
      })
    },

    resetBoard() {
      commit(draft => {
        const board = activeBoard(draft)
        if (!board) return
        const ranked = board.tiers.flatMap(t => board.rankings[t.id] ?? [])
        for (const tier of board.tiers) board.rankings[tier.id] = []
        board.rankings[UNRANKED_TIER] = [
          ...ranked,
          ...(board.rankings[UNRANKED_TIER] ?? []),
        ]
        board.updatedAt = Date.now()
      })
    },

    exportState() {
      return JSON.stringify(state, null, 2)
    },

    importState(json) {
      let parsed: unknown
      try {
        parsed = JSON.parse(json)
      } catch {
        return false
      }
      if (!isValidState(parsed)) return false
      const next = clone(parsed)
      for (const board of next.boards) ensureRankings(board)
      state = next
      persist()
      notify()
      return true
    },

    tierOf(gameId) {
      const board = activeBoard(state)
      if (!board) return undefined
      for (const tier of allTierIds(board)) {
        const index = board.rankings[tier]?.indexOf(gameId) ?? -1
        if (index >= 0) return { tierId: tier, index }
      }
      return undefined
    },

    tierName(tier) {
      return tier.customName || ctx.i18n.t(tier.nameKey)
    },
  }

  // Keep the cache fresh when games change outside this plugin.
  ctx.on('game/added', game => {
    commit(draft => {
      draft.cache[game.id] = cacheFromGame(game)
      for (const board of draft.boards) {
        ensureRankings(board)
        const present = allTierIds(board).some(tier => board.rankings[tier]?.includes(game.id))
        if (!present) board.rankings[UNRANKED_TIER].push(game.id)
      }
    })
  })
  ctx.on('game/updated', game => {
    commit(draft => { draft.cache[game.id] = cacheFromGame(game) })
  })
  ctx.on('game/deleted', ({ id }) => {
    commit(draft => {
      delete draft.cache[id]
      for (const board of draft.boards) removeFromAll(board, id)
    })
  })

  void api.ready()
  return api
}

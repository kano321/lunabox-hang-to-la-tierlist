import {
  Box,
  Button,
  Checkbox,
  Column,
  Empty,
  Icon,
  IconButton,
  Input,
  NumberInput,
  Row,
  ScrollArea,
  Select,
  Text,
  Textarea,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Context,
  type Game,
} from 'lunabox'
import { CARD_METRICS, GameChip, type CardSize, type DragInfo } from './GameChip'
import { exportBoardImage } from './imageExport'
import { listAllGames, type TierStore } from './store'
import {
  DEFAULT_HEADER_SIZE,
  MAX_HEADER_SIZE,
  MAX_TIER_ROWS,
  MIN_HEADER_SIZE,
  MIN_TIER_ROWS,
  UNRANKED_TIER,
  normalizeHexColor,
  resolveHeaderSize,
  type Board,
  type TierDef,
  type TierHeaderSize,
} from './types'

const PAGE_SIZE = 12
const POOL_ITEM_GAP = 4
const EXPORT_DIR_KEY = 'hang-to-la-tierlist:exportDir'
const EDITOR_ROW_HEIGHT = 50
const EDITOR_ROW_GAP = 4
const EDITOR_HEIGHT = 620

interface TierDrag {
  tierId: string
  from: number
  to: number
  dy: number
}

/** Reference board width (DIP) used to estimate wrapping for drop hit-testing. */
const LAYOUT_WIDTH = 1611
const CARD_GAP = 8
const TIER_BORDER = 1
const TIER_PADDING = 8
const TIER_MIN_HEIGHT = 50
const POOL_HEADER_HEIGHT = 54
const POOL_FILTERS_HEIGHT = 140
const POOL_HEADER_MARGIN = 12
/** Vertical space between a pool card and the next grid row. */
const POOL_ROW_GAP = POOL_ITEM_GAP + 16 + CARD_GAP
/**
 * LunaBox reports pan deltas slightly smaller than layout DIPs at non-100% scaling
 * (measured ~6/7 at 150% on Windows). Scale them so the ghost stays under the cursor.
 */
const PAN_SCALE = 7 / 6

interface BoardGeometry {
  perLine: number[]
  tierTops: number[]
  tierHeights: number[]
  tierContentLefts: number[]
  poolGridTop: number
  poolColumns: number
  poolRowStep: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

/** Estimate row wrapping and vertical offsets so the pointer can be mapped onto tiers. */
function buildGeometry(board: Board, size: CardSize, headerSize: TierHeaderSize): BoardGeometry {
  const { width, height } = CARD_METRICS[size]
  const perLine: number[] = []
  const tierTops: number[] = []
  const tierHeights: number[] = []
  const tierContentLefts: number[] = []
  let y = 0
  for (const tier of board.tiers) {
    const header = resolveHeaderSize(headerSize, tier)
    const contentLeft = TIER_BORDER + header.width + TIER_PADDING
    const contentWidth = LAYOUT_WIDTH - contentLeft - TIER_PADDING - TIER_BORDER
    const lineCapacity = Math.max(1, Math.floor((contentWidth + CARD_GAP) / (width + CARD_GAP)))
    const count = board.rankings[tier.id]?.length ?? 0
    const lines = count > 0 ? Math.ceil(count / lineCapacity) : 0
    const contentHeight = lines > 0 ? lines * height + (lines - 1) * CARD_GAP + TIER_PADDING * 2 : 0
    const rowHeight = Math.max(TIER_MIN_HEIGHT, header.minHeight, header.fontSize + 20, contentHeight) + TIER_BORDER * 2
    perLine.push(lineCapacity)
    tierTops.push(y)
    tierHeights.push(rowHeight)
    tierContentLefts.push(contentLeft)
    y += rowHeight + CARD_GAP
  }
  const poolHeaderTop = y + POOL_HEADER_MARGIN
  const poolGridTop = poolHeaderTop + POOL_HEADER_HEIGHT + CARD_GAP + POOL_FILTERS_HEIGHT + CARD_GAP
  const poolColumns = Math.max(1, Math.floor((LAYOUT_WIDTH + CARD_GAP) / (width + CARD_GAP)))
  return {
    perLine,
    tierTops,
    tierHeights,
    tierContentLefts,
    poolGridTop,
    poolColumns,
    poolRowStep: height + POOL_ROW_GAP,
  }
}

interface DragMotion {
  dx: number
  dy: number
  listeners: Set<() => void>
}

const noopDragStart = () => {}
const noopDragMove = (_dx: number, _dy: number) => {}
const noopDragEnd = () => {}
const noopTap = (_gameId: string) => {}

/**
 * Floating card that follows the pointer. It subscribes to the motion object
 * directly so each pan event only re-renders this small component, not the board.
 */
function FloatingChip(props: {
  motion: DragMotion
  gameId: string
  name: string
  cover?: string
  size: CardSize
  showNames: boolean
}) {
  const { motion, gameId, name, cover, size, showNames } = props
  const [, setTick] = useState(0)
  useEffect(() => {
    const notify = () => setTick(tick => (tick + 1) % 1000000)
    motion.listeners.add(notify)
    return () => { motion.listeners.delete(notify) }
  }, [motion])
  const metrics = CARD_METRICS[size]
  // Keep the card visuals stable; only the wrapper position changes while dragging.
  const face = useMemo(() => (
    <GameChip
      gameId={gameId}
      name={name}
      cover={cover}
      size={size}
      showNames={showNames}
      visualOnly
      dragging
      onDragStart={noopDragStart}
      onDragMove={noopDragMove}
      onDragEnd={noopDragEnd}
      onTap={noopTap}
    />
  ), [gameId, name, cover, size, showNames])
  return (
    <Box
      position="absolute"
      left={motion.dx}
      top={motion.dy}
      width={metrics.width}
      height={metrics.height}
      zIndex={1000}
      pointerEvents="none"
      radius="sm"
      shadow="lg"
    >
      {face}
    </Box>
  )
}

const COLOR_OPTIONS = [
  { value: '#EF1A11', labelKey: 'colors.red' },
  { value: '#F79633', labelKey: 'colors.orange' },
  { value: '#F9F018', labelKey: 'colors.yellow' },
  { value: '#8BC34A', labelKey: 'colors.green' },
  { value: '#F9E8B8', labelKey: 'colors.beige' },
  { value: '#FFFFFF', labelKey: 'colors.white' },
  { value: '#90A4AE', labelKey: 'colors.gray' },
]

interface Props {
  ctx: Context
  store: TierStore
}

type ModalKind = 'new' | 'rename' | 'tiers' | 'layout' | 'backup' | null

function csvCell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`
}

export function createTierBoardPage({ ctx, store }: Props) {
  return function TierBoardPage() {
    const t = (key: string, args?: Record<string, unknown>) => ctx.i18n.t(key, args)
    const [state, setState] = useState(() => store.getState())
    const [games, setGames] = useState<Game[]>([])
    const [search, setSearch] = useState('')
    const [status, setStatus] = useState('all')
    const [sort, setSort] = useState('recent')
    const [page, setPage] = useState(1)
    const [drag, setDrag] = useState<DragInfo | null>(null)
    const [modal, setModal] = useState<ModalKind>(null)
    const [draftText, setDraftText] = useState('')
    const [colorDrafts, setColorDrafts] = useState<Record<string, string>>({})
    const tierDragRef = useRef<TierDrag | null>(null)
    const [tierDrag, setTierDrag] = useState<TierDrag | null>(null)
    const [includePool, setIncludePool] = useState(false)
    const [exportDir, setExportDir] = useState(() => {
      const saved = ctx.storage.get<string>(EXPORT_DIR_KEY)
      return typeof saved === 'string' && saved.trim() ? saved : ctx.paths.data
    })
    const [notice, setNotice] = useState('')
    const dragRef = useRef<DragInfo | null>(null)
    const motionRef = useRef<DragMotion>({ dx: 0, dy: 0, listeners: new Set() })

    const board: Board = state.boards.find(b => b.id === state.activeBoardId) ?? state.boards[0]
    const boardName = board.name || t('toolbar.boardLabel')

    useEffect(() => store.subscribe(() => setState(store.getState())), [])

    useEffect(() => {
      let active = true
      void listAllGames(ctx).then(
        result => {
          if (!active) return
          setGames(result)
          store.syncLibrary(result)
        },
        err => ctx.logger.error('[tierlist] failed to load games', err),
      )
      return () => { active = false }
    }, [])

    const nameOf = (gameId: string) => state.cache[gameId]?.name || gameId
    const coverOf = (gameId: string) => state.cache[gameId]?.cover_url

    const rankedIds = new Set(board.tiers.flatMap(tier => board.rankings[tier.id] ?? []))
    const poolGames = games.filter(game => {
      if (rankedIds.has(game.id)) return false
      if (search.trim()) {
        const q = search.trim().toLowerCase()
        const cache = state.cache[game.id]
        const haystack = [game.name, cache?.company ?? '', ...(cache?.aliases ?? [])].join(' ').toLowerCase()
        if (!haystack.includes(q)) return false
      }
      if (status !== 'all' && String(game.status ?? '') !== status) return false
      return true
    })
    const sortedGames = [...poolGames].sort((a, b) => {
      if (sort === 'name') return nameOf(a.id).localeCompare(nameOf(b.id))
      if (sort === 'rating') return (state.cache[b.id]?.rating ?? 0) - (state.cache[a.id]?.rating ?? 0)
      if (sort === 'played') return String(b.last_played_at ?? '').localeCompare(String(a.last_played_at ?? ''))
      return String(b.created_at ?? '').localeCompare(String(a.created_at ?? ''))
    })
    const totalPages = Math.max(1, Math.ceil(sortedGames.length / PAGE_SIZE))
    const currentPage = Math.min(page, totalPages)
    const pageGames = sortedGames.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE)

    function currentBoard() {
      return state.boards.find(b => b.id === state.activeBoardId) ?? state.boards[0]
    }

    function tierLabel(tierId: string) {
      if (tierId === UNRANKED_TIER) return t('pool.title')
      const tier = currentBoard().tiers.find(item => item.id === tierId)
      return tier ? store.tierName(tier) : tierId
    }

    function handleDragStart(gameId: string) {
      const live = currentBoard()
      const found = store.tierOf(gameId)
      const fromTier = found?.tierId ?? UNRANKED_TIER
      const fromIndex = found?.index ?? 0
      const metrics = CARD_METRICS[state.cardSize]
      const geometry = buildGeometry(live, state.cardSize, state.headerSize)
      let startX: number
      let startY: number
      if (fromTier === UNRANKED_TIER) {
        const inPage = Math.max(0, pageGames.findIndex(game => game.id === gameId))
        const col = inPage % geometry.poolColumns
        const row = Math.floor(inPage / geometry.poolColumns)
        startX = col * (metrics.width + CARD_GAP) + metrics.width / 2
        startY = geometry.poolGridTop + row * geometry.poolRowStep + metrics.height / 2
      } else {
        const tierIndex = Math.max(0, live.tiers.findIndex(tier => tier.id === fromTier))
        const col = fromIndex % geometry.perLine[tierIndex]
        const line = Math.floor(fromIndex / geometry.perLine[tierIndex])
        startX = geometry.tierContentLefts[tierIndex]
          + col * (metrics.width + CARD_GAP) + metrics.width / 2
        startY = geometry.tierTops[tierIndex] + TIER_BORDER + TIER_PADDING
          + line * (metrics.height + CARD_GAP) + metrics.height / 2
      }
      const info: DragInfo = {
        gameId,
        fromTier,
        fromIndex,
        startX,
        startY,
        dx: 0,
        dy: 0,
        targetTier: fromTier,
        targetIndex: fromIndex,
        moved: false,
      }
      motionRef.current.dx = 0
      motionRef.current.dy = 0
      dragRef.current = info
      setDrag(info)
    }

    function handleDragMove(dx: number, dy: number) {
      const cur = dragRef.current
      if (!cur) return
      const motion = motionRef.current
      motion.dx += dx * PAN_SCALE
      motion.dy += dy * PAN_SCALE
      // Move the floating ghost immediately without re-rendering the board.
      motion.listeners.forEach(notify => notify())

      const live = currentBoard()
      const metrics = CARD_METRICS[state.cardSize]
      const geometry = buildGeometry(live, state.cardSize, state.headerSize)
      const px = cur.startX + motion.dx
      const py = cur.startY + motion.dy

      let targetTierIndex = -1
      for (let i = 0; i < live.tiers.length; i += 1) {
        const bottom = geometry.tierTops[i] + geometry.tierHeights[i]
        if (py < bottom + CARD_GAP / 2) {
          targetTierIndex = i
          break
        }
      }
      let targetTier: string
      let targetIndex: number
      if (targetTierIndex < 0) {
        targetTier = UNRANKED_TIER
        targetIndex = (live.rankings[UNRANKED_TIER] ?? []).length
      } else {
        targetTier = live.tiers[targetTierIndex].id
        // The dragged card is removed before re-inserting, so index the remaining cards.
        const perLine = geometry.perLine[targetTierIndex]
        const remaining = (live.rankings[targetTier] ?? []).filter(id => id !== cur.gameId)
        const total = remaining.length
        const contentLeft = geometry.tierContentLefts[targetTierIndex]
        const contentTop = geometry.tierTops[targetTierIndex] + TIER_BORDER + TIER_PADDING
        const relX = px - contentLeft
        const relY = py - contentTop
        const linesUsed = total > 0 ? Math.ceil(total / perLine) : 0
        const cardAreaHeight = linesUsed > 0
          ? linesUsed * metrics.height + (linesUsed - 1) * CARD_GAP
          : 0
        if (total === 0) {
          targetIndex = 0
        } else if (relY > cardAreaHeight) {
          // Below the last row of this tier: append to the end.
          targetIndex = total
        } else {
          const line = clamp(Math.floor(relY / (metrics.height + CARD_GAP)), 0, linesUsed - 1)
          // Count how many remaining cards on this line sit before the pointer.
          const slot = clamp(
            Math.ceil((relX - metrics.width / 2) / (metrics.width + CARD_GAP)),
            0,
            perLine,
          )
          targetIndex = clamp(line * perLine + slot, 0, total)
        }
      }

      const changed = cur.targetTier !== targetTier || cur.targetIndex !== targetIndex || !cur.moved
      cur.moved = true
      cur.dx = motion.dx
      cur.dy = motion.dy
      cur.targetTier = targetTier
      cur.targetIndex = targetIndex
      if (changed) setDrag({ ...cur })
    }

    function handleDragEnd() {
      const cur = dragRef.current
      dragRef.current = null
      setDrag(null)
      if (!cur || !cur.moved) return
      if (cur.targetTier === cur.fromTier && cur.targetIndex === cur.fromIndex) return
      store.moveGame(cur.gameId, cur.fromTier, cur.targetTier, cur.targetIndex)
      setNotice(t('actions.rankedToast', { name: nameOf(cur.gameId), tier: tierLabel(cur.targetTier) }))
    }

    async function handleTap(gameId: string) {
      const current = currentBoard()
      const found = store.tierOf(gameId)
      const choice = await ctx.ui.select({
        title: t('actions.quickRank'),
        message: t('actions.selectPrompt', { name: nameOf(gameId) }),
        default: found?.tierId ?? UNRANKED_TIER,
        options: [
          { value: UNRANKED_TIER, label: t('actions.unrankOption') },
          ...current.tiers.map(tier => ({ value: tier.id, label: store.tierName(tier) })),
        ],
      })
      if (!choice) return
      store.placeGame(gameId, choice)
      setNotice(t('actions.rankedToast', { name: nameOf(gameId), tier: tierLabel(choice) }))
    }

    function renderChip(gameId: string, dimmed: boolean, interactive = true) {
      const metrics = CARD_METRICS[state.cardSize]
      const isDragging = interactive && drag?.gameId === gameId
      const shared = {
        gameId,
        name: nameOf(gameId),
        cover: coverOf(gameId),
        size: state.cardSize,
        showNames: state.showNames,
      }
      if (!interactive) {
        // Invisible spacer copy: reserves the original row height while the live row floats.
        return (
          <Box width={metrics.width} height={metrics.height} pointerEvents="none">
            <GameChip
              {...shared}
              dimmed
              highlight={false}
              visualOnly
              onDragStart={noopDragStart}
              onDragMove={noopDragMove}
              onDragEnd={noopDragEnd}
              onTap={noopTap}
            />
          </Box>
        )
      }
      return (
        <Box width={metrics.width} height={metrics.height} zIndex={isDragging ? 1000 : undefined}>
          {/* The source card stays mounted so it keeps receiving pan deltas. */}
          <GameChip
            chipKey={gameId}
            {...shared}
            dragging={isDragging}
            dimmed={isDragging || dimmed}
            highlight={false}
            onDragStart={handleDragStart}
            onDragMove={handleDragMove}
            onDragEnd={handleDragEnd}
            onTap={id => { void handleTap(id) }}
          />
          {/* Floating copy that follows the pointer; ignores all pointer events. */}
          {isDragging && drag ? (
            <FloatingChip
              motion={motionRef.current}
              gameId={gameId}
              name={shared.name}
              cover={shared.cover}
              size={shared.size}
              showNames={shared.showNames}
            />
          ) : null}
        </Box>
      )
    }

    /** Row body shared by the live row and its invisible height placeholder. */
    function renderTierRowBody(tier: TierDef, ids: string[], label: string, header: TierHeaderSize, isTarget: boolean, interactive: boolean) {
      return (
        <>
          <Box
            width={header.width}
            alignSelf="stretch"
            background={tier.color}
            align="center"
            justify="center"
            border={1}
            borderColor="divider"
          >
            <Column gap="xs" align="center">
              <Text text={label} size={header.fontSize} weight="bold" color="#111111" maxLines={2} />
              <Text text={String(ids.length)} size={Math.max(11, Math.round(header.fontSize * 0.55))} color="#111111" />
            </Column>
          </Box>
          <Box grow={1} minHeight={header.minHeight} background="chipBg" padding="sm" align="center">
            <Row gap="sm" align="center" wrap>
              {ids.length === 0 && !isTarget && (
                <Text text={t('board.dropHere', { tier: label })} size="xs" tone="faint" />
              )}
              {ids.map(gameId => (
                <Row key={gameId} gap="sm" align="center" zIndex={drag?.gameId === gameId ? 60 : undefined}>
                  {renderChip(gameId, !!drag && drag.gameId !== gameId, interactive)}
                </Row>
              ))}
            </Row>
          </Box>
        </>
      )
    }

    /** Classic tier-list row: solid colour label on the left, grey drop area on the right. */
    function renderTierRow(tier: TierDef) {
      const ids = board.rankings[tier.id] ?? []
      const label = store.tierName(tier)
      const header = resolveHeaderSize(state.headerSize, tier)
      const isTarget = drag?.targetTier === tier.id
      const isSourceRow = !!drag && drag.fromTier === tier.id
      return (
        <Box key={tier.id} width="full">
          <Row
            radius="sm"
            align="stretch"
            border={1}
            borderColor={isTarget ? 'accent' : 'divider'}
            background={isTarget ? 'accentSoft' : undefined}
            position={isSourceRow ? 'absolute' : undefined}
            top={isSourceRow ? 0 : undefined}
            left={isSourceRow ? 0 : undefined}
            width="full"
            zIndex={isSourceRow ? 100 : undefined}
          >
            {renderTierRowBody(tier, ids, label, header, isTarget, true)}
          </Row>
          {isSourceRow ? (
            <Box opacity={0} pointerEvents="none">
              {/* Reserves the original slot height while the live row floats above later rows. */}
              <Row radius="sm" align="stretch" border={1} borderColor={isTarget ? 'accent' : 'divider'}>
                {renderTierRowBody(tier, ids, label, header, isTarget, false)}
              </Row>
            </Box>
          ) : null}
        </Box>
      )
    }

    async function exportFile(kind: 'json' | 'csv' | 'image') {
      try {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
        const safeName = (board.name || 'tierlist').replace(/[^\w\u4e00-\u9fa5-]/g, '_')
        const filename = `${safeName}-${stamp}${kind === 'image' ? '-image' : ''}`
        const sep = ctx.process.platform === 'windows' ? '\\' : '/'
        const rawDir = exportDir.trim().replace(/^["']|["']$/g, '') || ctx.paths.data
        const dir = rawDir.replace(/[\\/]+$/, '') || sep
        if (!(await ctx.fs.exists(dir))) await ctx.fs.mkdir(dir)
        ctx.storage.set(EXPORT_DIR_KEY, dir)
        const ranked = board.tiers.reduce((n, tier) => n + (board.rankings[tier.id]?.length ?? 0), 0)
        let path: string
        if (kind === 'image') {
          path = await exportBoardImage({
            ctx,
            board,
            cache: state.cache,
            cardSize: state.cardSize,
            showNames: state.showNames,
            headerSize: state.headerSize,
            tierName: item => store.tierName(item),
            title: t('plugin.title'),
            subtitle: `${boardName} · ${t('toolbar.rankedCount', { ranked, total: games.length })}`,
            poolTitle: t('pool.title'),
            includePool,
            poolIds: sortedGames.map(game => game.id),
            dir,
            filename,
          })
        } else {
          path = `${dir}${sep}${filename}.${kind}`
          let content: string
          if (kind === 'json') {
            content = store.exportState()
          } else {
            const lines = ['档位,排名,游戏名,开发商']
            for (const tier of board.tiers) {
              const ids = board.rankings[tier.id] ?? []
              ids.forEach((id, index) => {
                const cache = state.cache[id] ?? {}
                lines.push([
                  csvCell(store.tierName(tier)),
                  String(index + 1),
                  csvCell(cache.name ?? id),
                  csvCell(cache.company ?? ''),
                ].join(','))
              })
            }
            ;(board.rankings[UNRANKED_TIER] ?? []).forEach((id, index) => {
              const cache = state.cache[id] ?? {}
              lines.push([
                csvCell(t('pool.title')),
                String(index + 1),
                csvCell(cache.name ?? id),
                csvCell(cache.company ?? ''),
              ].join(','))
            })
            content = '\uFEFF' + lines.join('\r\n')
          }
          await ctx.fs.writeFile(path, content)
        }
        await ctx.shell.openPath(path)
        setNotice(t('modals.savedTo', { path }))
      } catch (err) {
        ctx.logger.error('[tierlist] export failed', err)
        ctx.ui.toast(t(kind === 'image' ? 'modals.exportImageFailed' : 'modals.exportFailed'), 'error')
      }
    }

    async function pickFolder() {
      try {
        let picked = ''
        if (ctx.process.platform === 'windows') {
          const script = [
            'Add-Type -AssemblyName System.Windows.Forms',
            '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
            '$d.Description = $env:TIERLIST_PICK_TITLE',
            '$d.ShowNewFolderButton = $true',
            'if ($env:TIERLIST_EXPORT_DIR -and (Test-Path -LiteralPath $env:TIERLIST_EXPORT_DIR)) { $d.SelectedPath = $env:TIERLIST_EXPORT_DIR }',
            'if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) }',
          ].join('; ')
          const result = await ctx.process.exec('powershell.exe', ['-NoProfile', '-STA', '-Command', script], {
            timeout: 120000,
            env: { TIERLIST_EXPORT_DIR: exportDir, TIERLIST_PICK_TITLE: t('modals.exportDirPickTitle') },
          })
          if (result.code === 0) picked = result.stdout.trim()
        } else if (ctx.process.platform === 'darwin') {
          const result = await ctx.process.exec(
            'osascript',
            ['-e', `POSIX path of (choose folder with prompt "${t('modals.exportDirPickTitle')}")`],
            { timeout: 120000 },
          )
          if (result.code === 0) picked = result.stdout.trim()
        } else {
          const result = await ctx.process.exec(
            'zenity',
            ['--file-selection', '--directory', `--title=${t('modals.exportDirPickTitle')}`],
            { timeout: 120000 },
          )
          if (result.code === 0) picked = result.stdout.trim()
        }
        if (picked) {
          setExportDir(picked)
          ctx.storage.set(EXPORT_DIR_KEY, picked)
        }
      } catch (err) {
        ctx.logger.warn('[tierlist] folder picker unavailable', err)
        ctx.ui.toast(t('modals.exportDirPickFailed'), 'error')
      }
    }

    function setColorDraft(tierId: string, value: string) {
      setColorDrafts(prev => ({ ...prev, [tierId]: value }))
    }

    function finishTierDrag(save: boolean) {
      const current = tierDragRef.current
      if (!current) return
      tierDragRef.current = null
      setTierDrag(null)
      if (save && current.from !== current.to) store.moveTier(current.tierId, current.to)
    }

    function renderTierHandle(tier: TierDef, index: number) {
      const active = tierDrag?.tierId === tier.id
      const disabled = board.tiers.length <= MIN_TIER_ROWS
      const dotColor = active ? 'accent' : 'textMuted'
      return (
        <Box
          width={28} height={36} align="center" justify="center" radius="sm"
          clip={!active} opacity={disabled ? 0.35 : 1}
          hoverBackground={disabled ? undefined : 'accentSoft'}
        >
          <Column gap={3} pointerEvents="none">
            {[0, 1, 2].map(i => (
              <Row key={String(i)} gap={3}>
                <Box width={3} height={3} radius="full" background={dotColor} />
                <Box width={3} height={3} radius="full" background={dotColor} />
              </Row>
            ))}
          </Column>
          {/* LunaBox fires pressOut on leaving the pressed box. Unclip its hit area
              while held, keeping its origin fixed so pan deltas stay relative. */}
          {!disabled && (
            <Box
              position="absolute" inset={-EDITOR_HEIGHT} springPress
              label={t('modals.moveTierRow', { tier: store.tierName(tier) })}
              onPressIn={() => {
                const start = { tierId: tier.id, from: index, to: index, dy: 0 }
                tierDragRef.current = start
                setTierDrag({ ...start })
              }}
              onPan={({ dy }) => {
                const current = tierDragRef.current
                if (!current || current.tierId !== tier.id) return
                current.dy += dy
                const offset = Math.round(current.dy / (EDITOR_ROW_HEIGHT + EDITOR_ROW_GAP))
                const to = clamp(current.from + offset, 0, board.tiers.length - 1)
                if (current.to === to) return
                current.to = to
                setTierDrag({ ...current })
              }}
              onPressOut={() => finishTierDrag(true)}
            />
          )}
        </Box>
      )
    }

    function renderModal() {
      if (!modal) return null
      const close = () => {
        finishTierDrag(false)
        setModal(null)
      }

      if (modal === 'new' || modal === 'rename') {
        const key = 'tier-board-name'
        return (
          <Box modal onClose={close} padding="lg" width={600} maxWidth={600} height={240} radius="lg" surface="panel" gap="md">
            <Text text={modal === 'new' ? t('modals.newBoardTitle') : t('modals.renameBoard')} size="lg" weight="bold" wrap />
            <Input
              key={key}
              value={draftText}
              placeholder={t('modals.newBoardPlaceholder')}
              onChange={setDraftText}
            />
            <Row gap="sm">
              <Button label={t('modals.cancel')} variant="ghost" onPress={close} />
              <Button
                label={modal === 'new' ? t('modals.create') : t('modals.save')}
                variant="primary"
                inputKeys={[key]}
                onPress={values => {
                  const trimmed = (values?.[key] ?? draftText).trim()
                  if (!trimmed) return
                  if (modal === 'new') store.createBoard(trimmed)
                  else store.renameBoard(board.id, trimmed)
                  close()
                }}
              />
            </Row>
          </Box>
        )
      }

      if (modal === 'tiers') {
        return (
          <Box modal onClose={close} padding="lg" width={820} maxWidth={820} height={EDITOR_HEIGHT} radius="lg" surface="panel" gap="sm">
            <Text text={t('modals.editTiersTitle')} size="lg" weight="bold" wrap />
            <Row gap="sm" align="center" wrap>
              <Text text={t('modals.rowCountLabel')} size="xs" tone="muted" />
              <Box width={124}>
                <Select
                  value={String(board.tiers.length)}
                  options={Array.from({ length: MAX_TIER_ROWS - MIN_TIER_ROWS + 1 }, (_, i) => ({
                    value: String(i + MIN_TIER_ROWS),
                    label: t('modals.rowCountOption', { count: i + MIN_TIER_ROWS }),
                  }))}
                  onChange={value => store.setTierCount(Number(value))}
                />
              </Box>
              <Button
                icon="plus"
                label={t('modals.addTierRow')}
                variant="secondary"
                disabled={board.tiers.length >= MAX_TIER_ROWS}
                onPress={() => store.addTier()}
              />
              <Text text={t('modals.customColorHint')} size="xs" tone="faint" wrap />
            </Row>
            <ScrollArea grow={1} gap={EDITOR_ROW_GAP} padding="sm">
              {/* Offset a possible clipped first child inside modal scroll areas. */}
              <Box height={24} />
              {board.tiers.map((tier, index) => (
                <Row
                  key={tier.id} gap="xs" align="center" paddingX="sm" paddingY={4} radius="sm" surface="card"
                  height={EDITOR_ROW_HEIGHT} clip={tierDrag?.tierId !== tier.id}
                  background={tierDrag?.tierId === tier.id ? 'accentSoft' : undefined}
                >
                  {renderTierHandle(tier, index)}
                  <Box width={16} height={24} radius="full" background={tier.color} border={1} borderColor="divider" />
                  <Box width={280}>
                    <Input
                      value={tier.customName ?? store.tierName(tier)}
                      placeholder={t('modals.tierNameLabel')}
                      onChange={value => store.setTierName(tier.id, value)}
                    />
                  </Box>
                  <Box width={120}>
                    <Input
                      key={`hex-${tier.id}`}
                      value={colorDrafts[tier.id] ?? tier.color}
                      placeholder={t('modals.customColorPlaceholder')}
                      onChange={value => {
                        setColorDraft(tier.id, value)
                        const hex = normalizeHexColor(value)
                        if (hex) store.setTierColor(tier.id, hex)
                      }}
                      onSubmit={value => {
                        const hex = normalizeHexColor(value)
                        if (hex) {
                          store.setTierColor(tier.id, hex)
                          setColorDraft(tier.id, hex)
                        } else {
                          setColorDraft(tier.id, tier.color)
                        }
                      }}
                    />
                  </Box>
                  <Row gap={3} align="center">
                    {COLOR_OPTIONS.map(option => (
                      <Box
                        key={option.value}
                        label={t(option.labelKey)}
                        width={22}
                        height={22}
                        radius="full"
                        background={option.value}
                        border={tier.color === option.value ? 2 : 1}
                        borderColor={tier.color === option.value ? 'accent' : 'divider'}
                        onPress={() => {
                          store.setTierColor(tier.id, option.value)
                          setColorDraft(tier.id, option.value)
                        }}
                      />
                    ))}
                  </Row>
                  <IconButton
                    icon="delete-outline"
                    label={t('modals.removeTierRow')}
                    disabled={board.tiers.length <= MIN_TIER_ROWS}
                    onPress={() => {
                      store.removeTier(tier.id)
                      setColorDrafts(prev => {
                        const next = { ...prev }
                        delete next[tier.id]
                        return next
                      })
                    }}
                  />
                  {tierDrag && tierDrag.to === index && tierDrag.from !== index && (
                    <Box
                      position="absolute" left={0} right={0} height={3} radius="full"
                      top={tierDrag.from > index ? 0 : EDITOR_ROW_HEIGHT - 3}
                      background="primary" pointerEvents="none"
                    />
                  )}
                </Row>
              ))}
            </ScrollArea>
            <Row gap="sm">
              <Button label={t('modals.restoreDefaultTiers')} variant="ghost" onPress={() => {
                store.restoreDefaultTiers()
                setColorDrafts({})
              }} />
              <Button label={t('modals.close')} variant="primary" onPress={close} />
            </Row>
          </Box>
        )
      }

      if (modal === 'layout') {
        return (
          <Box modal onClose={close} padding="lg" width={720} maxWidth={720} height={560} radius="lg" surface="panel" gap="sm">
            <Text text={t('modals.layoutTitle')} size="lg" weight="bold" wrap />
            <Text text={t('modals.layoutDefaultHint')} size="xs" tone="muted" wrap />
            <Row gap="sm" align="center" wrap>
              <Text text={t('modals.headerWidth')} size="xs" tone="muted" />
              <Box width={80}>
                <NumberInput
                  value={state.headerSize.width}
                  min={MIN_HEADER_SIZE.width}
                  max={MAX_HEADER_SIZE.width}
                  step={4}
                  onChange={value => store.setHeaderSize({ width: value })}
                />
              </Box>
              <Text text={t('modals.headerFontSize')} size="xs" tone="muted" />
              <Box width={68}>
                <NumberInput
                  value={state.headerSize.fontSize}
                  min={MIN_HEADER_SIZE.fontSize}
                  max={MAX_HEADER_SIZE.fontSize}
                  step={1}
                  onChange={value => store.setHeaderSize({ fontSize: value })}
                />
              </Box>
              <Text text={t('modals.headerMinHeight')} size="xs" tone="muted" />
              <Box width={80}>
                <NumberInput
                  value={state.headerSize.minHeight}
                  min={MIN_HEADER_SIZE.minHeight}
                  max={MAX_HEADER_SIZE.minHeight}
                  step={4}
                  onChange={value => store.setHeaderSize({ minHeight: value })}
                />
              </Box>
              <Button label={t('modals.applyHeaderToAll')} variant="ghost" onPress={() => store.applyHeaderSizeToAll()} />
            </Row>
            <Text text={t('modals.perRowHeaderHint')} size="xs" tone="muted" wrap />
            <Row gap="xs" align="center" paddingX="sm">
              <Box width={130}><Text text={t('modals.tierNameLabel')} size="xs" tone="faint" /></Box>
              <Box width={80}><Text text={t('modals.headerWidth')} size="xs" tone="faint" /></Box>
              <Box width={68}><Text text={t('modals.headerFontSize')} size="xs" tone="faint" /></Box>
              <Box width={80}><Text text={t('modals.headerMinHeight')} size="xs" tone="faint" /></Box>
            </Row>
            <ScrollArea grow={1} gap="xs" padding="sm">
              <Box height={24} />
              {board.tiers.map(tier => {
                const header = resolveHeaderSize(state.headerSize, tier)
                return (
                  <Row key={tier.id} gap="xs" align="center" paddingX="sm" paddingY={4} radius="sm" surface="card">
                    <Box width={130}>
                      <Text text={store.tierName(tier)} size="xs" weight="bold" maxLines={1} />
                    </Box>
                    <Box width={80}>
                      <NumberInput
                        value={header.width}
                        min={MIN_HEADER_SIZE.width}
                        max={MAX_HEADER_SIZE.width}
                        step={4}
                        onChange={value => store.setTierHeaderSize(tier.id, { width: value })}
                      />
                    </Box>
                    <Box width={68}>
                      <NumberInput
                        value={header.fontSize}
                        min={MIN_HEADER_SIZE.fontSize}
                        max={MAX_HEADER_SIZE.fontSize}
                        step={1}
                        onChange={value => store.setTierHeaderSize(tier.id, { fontSize: value })}
                      />
                    </Box>
                    <Box width={80}>
                      <NumberInput
                        value={header.minHeight}
                        min={MIN_HEADER_SIZE.minHeight}
                        max={MAX_HEADER_SIZE.minHeight}
                        step={4}
                        onChange={value => store.setTierHeaderSize(tier.id, { minHeight: value })}
                      />
                    </Box>
                  </Row>
                )
              })}
            </ScrollArea>
            <Row gap="sm">
              <Button label={t('modals.resetHeaderSize')} variant="ghost" onPress={() => store.setHeaderSize(DEFAULT_HEADER_SIZE)} />
              <Button label={t('modals.close')} variant="primary" onPress={close} />
            </Row>
          </Box>
        )
      }

      if (modal === 'backup') {
        const backupKey = 'tier-backup-json'
        return (
          <Box modal onClose={close} padding="lg" width={860} maxWidth={860} height={650} radius="lg" surface="panel" gap="sm">
            <Text text={t('modals.backupTitle')} size="lg" weight="bold" wrap />
            <Text text={t('modals.backupDesc')} size="xs" tone="muted" wrap />
            <Column gap="xs">
              <Text text={t('modals.exportDirLabel')} size="xs" tone="muted" />
              <Input
                key="tier-export-dir"
                value={exportDir}
                placeholder={ctx.paths.data}
                onChange={setExportDir}
              />
              <Row gap="sm" align="center" wrap>
                <Button
                  label={t('modals.exportDirPick')}
                  size="sm"
                  variant="secondary"
                  onPress={() => { void pickFolder() }}
                />
                <Button
                  label={t('modals.exportDirReset')}
                  size="sm"
                  variant="ghost"
                  onPress={() => setExportDir(ctx.paths.data)}
                />
              </Row>
              <Text text={t('modals.exportDirHint')} size="xs" tone="faint" wrap />
            </Column>
            <Row gap="sm" align="center" wrap>
              <Button icon="image-move" label={t('modals.exportImageBtn')} variant="secondary" onPress={() => { void exportFile('image') }} />
              <Button label={t('modals.exportJsonBtn')} variant="secondary" onPress={() => { void exportFile('json') }} />
              <Button label={t('modals.exportCsvBtn')} variant="secondary" onPress={() => { void exportFile('csv') }} />
            </Row>
            <Checkbox
              checked={includePool}
              label={t('modals.includePoolInImage')}
              onChange={setIncludePool}
            />
            <Text text={t('modals.importPlaceholder')} size="xs" tone="muted" wrap />
            <Textarea
              key={backupKey}
              value={draftText}
              rows={6}
              placeholder={t('modals.importPlaceholder')}
              onChange={setDraftText}
            />
            <Row gap="sm">
              <Button label={t('modals.cancel')} variant="ghost" onPress={close} />
              <Button
                label={t('modals.importBtn')}
                variant="primary"
                inputKeys={[backupKey]}
                onPress={values => {
                  const ok = store.importState(values?.[backupKey] ?? draftText)
                  ctx.ui.toast(ok ? t('modals.importSuccess', { count: games.length }) : t('modals.importInvalid'), ok ? 'success' : 'error')
                  if (ok) close()
                }}
              />
            </Row>
          </Box>
        )
      }
      return null
    }

    const poolIsTarget = drag?.targetTier === UNRANKED_TIER

    return (
      <Column gap="md" padding="lg" height="full">
        <Row gap="sm" align="center" wrap>
          <Icon name="trophy" />
          <Column gap={2} grow={1}>
            <Text text={t('plugin.title')} size="xl" weight="bold" />
            <Text text={t('toolbar.rankedCount', { ranked: board.tiers.reduce((n, tier) => n + (board.rankings[tier.id]?.length ?? 0), 0), total: games.length })} size="xs" tone="muted" />
          </Column>
          <Button icon="image-move" label={t('toolbar.exportImage')} onPress={() => { void exportFile('image') }} />
          <Button icon="backup-restore" label={t('toolbar.exportImport')} onPress={() => { setDraftText(store.exportState()); setModal('backup') }} />
          <Text text={t('toolbar.saved')} size="xs" tone="success" />
        </Row>

        <Row gap="sm" align="center" wrap>
          <Box width={200}>
            <Select
              value={board.id}
              options={state.boards.map(item => ({ value: item.id, label: item.name || t('toolbar.boardLabel') }))}
              onChange={value => store.selectBoard(value)}
            />
          </Box>
          <Button icon="plus" label={t('toolbar.newBoard')} onPress={() => { setDraftText(''); setModal('new') }} />
          <Button icon="pencil" label={t('toolbar.renameBoard')} onPress={() => { setDraftText(board.name); setModal('rename') }} />
          <Button icon="palette" label={t('toolbar.editTiers')} onPress={() => {
            setColorDrafts(Object.fromEntries(board.tiers.map(tier => [tier.id, tier.color])))
            setModal('tiers')
          }} />
          <Button icon="tune-variant" label={t('toolbar.layoutSettings')} onPress={() => setModal('layout')} />
          <Button icon="delete-outline" label={t('toolbar.resetBoard')} onPress={async () => {
            const ok = await ctx.ui.confirm({ title: t('toolbar.resetBoard'), message: t('modals.confirmResetBoard', { name: boardName }), danger: true })
            if (ok) store.resetBoard()
          }} />
          <Box width={132}>
            <Select
              value={state.cardSize}
              options={[
                { value: 'sm', label: t('toolbar.cardSizeSm') },
                { value: 'md', label: t('toolbar.cardSizeMd') },
                { value: 'lg', label: t('toolbar.cardSizeLg') },
              ]}
              onChange={value => store.setCardSize(value as CardSize)}
            />
          </Box>
          <Checkbox
            checked={state.showNames}
            label={t('toolbar.showNames')}
            onChange={checked => store.setShowNames(checked)}
          />
        </Row>

        {notice ? <Text text={notice} size="xs" tone="success" wrap /> : null}
        {drag ? (
          <Text text={t('board.dragHint', { tier: tierLabel(drag.targetTier) })} size="xs" tone="accent" wrap />
        ) : (
          <Text text={t('quickBar.hint')} size="xs" tone="muted" wrap />
        )}

        <ScrollArea grow={1} gap="sm">
          {board.tiers.map(tier => renderTierRow(tier))}

          <Row
            gap="sm"
            align="center"
            wrap
            padding="sm"
            radius="md"
            marginTop="md"
            border={1}
            borderColor={poolIsTarget ? 'accent' : 'divider'}
            background={poolIsTarget ? 'accentSoft' : undefined}
          >
            <Text text={t('pool.title')} size="lg" weight="bold" />
            <Text text={t('pool.count', { count: poolGames.length })} size="xs" tone="muted" />
            {poolIsTarget && <Text text={t('board.dropUnranked')} size="xs" tone="accent" />}
            <IconButton icon="refresh" label={t('pool.refresh')} onPress={() => {
              void listAllGames(ctx).then(result => {
                setGames(result)
                store.syncLibrary(result)
              })
            }} />
          </Row>

          <Row gap="sm" align="center" wrap>
            <Box width={260}>
              <Input value={search} placeholder={t('pool.searchPlaceholder')} onChange={setSearch} />
            </Box>
            <Box width={140}>
              <Select
                value={status}
                options={[
                  { value: 'all', label: t('pool.statusAll') },
                  { value: 'not_started', label: t('pool.statusNotStarted') },
                  { value: 'want_to_play', label: t('pool.statusWantToPlay') },
                  { value: 'playing', label: t('pool.statusPlaying') },
                  { value: 'completed', label: t('pool.statusCompleted') },
                  { value: 'on_hold', label: t('pool.statusOnHold') },
                  { value: 'dropped', label: t('pool.statusDropped') },
                ]}
                onChange={setStatus}
              />
            </Box>
            <Box width={140}>
              <Select
                value={sort}
                options={[
                  { value: 'recent', label: t('pool.sortRecent') },
                  { value: 'name', label: t('pool.sortName') },
                  { value: 'rating', label: t('pool.sortRating') },
                  { value: 'played', label: t('pool.sortPlayed') },
                ]}
                onChange={setSort}
              />
            </Box>
          </Row>

          {pageGames.length === 0 ? (
            <Empty icon="gamepad-variant" title={t('pool.noMatches')} description={t('pool.allRanked')} />
          ) : (
            <Row gap="sm" wrap>
              {pageGames.map(game => (
                <Column
                  key={game.id}
                  gap={POOL_ITEM_GAP}
                  width={CARD_METRICS[state.cardSize].width}
                  zIndex={drag?.gameId === game.id ? 60 : undefined}
                >
                  {renderChip(game.id, false)}
                  <Text text={state.cache[game.id]?.company ?? ''} size="xs" tone="faint" maxLines={1} />
                </Column>
              ))}
            </Row>
          )}

          <Row gap="sm" align="center">
            <Button label={t('pool.prevPage')} size="sm" disabled={currentPage <= 1} onPress={() => setPage(p => Math.max(1, p - 1))} />
            <Text text={t('pool.pageInfo', { page: currentPage, totalPages })} size="xs" tone="muted" />
            <Button label={t('pool.nextPage')} size="sm" disabled={currentPage >= totalPages} onPress={() => setPage(p => Math.min(totalPages, p + 1))} />
          </Row>
        </ScrollArea>

        {renderModal()}
      </Column>
    )
  }
}

export function createDetailTab({ ctx, store }: Props) {
  return function TierDetailTab({ gameId }: { gameId: string }) {
    const t = (key: string, args?: Record<string, unknown>) => ctx.i18n.t(key, args)
    const [state, setState] = useState(() => store.getState())
    useEffect(() => store.subscribe(() => setState(store.getState())), [])
    const board = state.boards.find(b => b.id === state.activeBoardId) ?? state.boards[0]
    const found = store.tierOf(gameId)
    const tier = found ? board.tiers.find(item => item.id === found.tierId) : undefined
    const label = found?.tierId === UNRANKED_TIER
      ? t('pool.title')
      : tier ? store.tierName(tier) : t('detail.notRanked')
    return (
      <Column gap="md" padding="md">
        <Text text={t('detail.title')} size="lg" weight="bold" />
        <Text text={t('detail.currentTier', { board: board.name || t('toolbar.boardLabel') })} size="xs" tone="muted" />
        <Row gap="sm" align="center">
          {found && <Box width={12} height={12} radius="full" background={tier?.color ?? '#90A4AE'} border={1} borderColor="divider" />}
          <Text text={label} weight="bold" />
          {found && <Text text={`#${found.index + 1}`} size="xs" tone="muted" />}
        </Row>
        <Row gap="sm" wrap>
          {board.tiers.map(item => (
            <Button key={item.id} label={store.tierName(item)} size="sm" onPress={() => store.placeGame(gameId, item.id)} />
          ))}
          <Button label={t('quickBar.unrank')} size="sm" onPress={() => store.placeGame(gameId, UNRANKED_TIER)} />
        </Row>
      </Column>
    )
  }
}

export function registerQuickRank({ ctx, store }: Props) {
  ctx.ui.slot('game.actions', {
    id: 'tierlist-quick-rank',
    title: ctx.i18n.t('actions.quickRank'),
    icon: 'trophy-outline',
    async run(game: Game) {
      const snapshot = store.getState()
      const board = snapshot.boards.find(b => b.id === snapshot.activeBoardId)
      if (!board) return
      const choice = await ctx.ui.select({
        title: ctx.i18n.t('actions.quickRank'),
        message: ctx.i18n.t('actions.selectPrompt', { name: game.name }),
        options: [
          { value: UNRANKED_TIER, label: ctx.i18n.t('actions.unrankOption') },
          ...board.tiers.map(tier => ({ value: tier.id, label: store.tierName(tier) })),
        ],
      })
      if (!choice) return
      store.placeGame(game.id, choice)
      const item = board.tiers.find(tier => tier.id === choice)
      const label = choice === UNRANKED_TIER
        ? ctx.i18n.t('pool.title')
        : item ? store.tierName(item) : choice
      ctx.ui.toast(ctx.i18n.t('actions.rankedToast', { name: game.name, tier: label }), 'success')
    },
  })
}

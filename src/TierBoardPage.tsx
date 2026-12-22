import {
  Box,
  Button,
  Checkbox,
  Column,
  Empty,
  Icon,
  IconButton,
  Input,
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
import { listAllGames, type TierStore } from './store'
import { UNRANKED_TIER, type Board, type TierDef } from './types'

const PAGE_SIZE = 12
const POOL_ITEM_GAP = 4
const EXPORT_DIR_KEY = 'hang-to-la-tierlist:exportDir'

/** Reference board width (DIP) used to estimate wrapping for drop hit-testing. */
const LAYOUT_WIDTH = 1611
const CARD_GAP = 8
const TIER_LABEL_WIDTH = 132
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
  perLine: number
  tierTops: number[]
  tierHeights: number[]
  poolGridTop: number
  poolColumns: number
  poolRowStep: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

/** Estimate row wrapping and vertical offsets so the pointer can be mapped onto tiers. */
function buildGeometry(board: Board, size: CardSize): BoardGeometry {
  const { width, height } = CARD_METRICS[size]
  const innerWidth = LAYOUT_WIDTH - TIER_LABEL_WIDTH - TIER_BORDER * 2 - TIER_PADDING * 2
  const perLine = Math.max(1, Math.floor((innerWidth + CARD_GAP) / (width + CARD_GAP)))
  const tierTops: number[] = []
  const tierHeights: number[] = []
  let y = 0
  for (const tier of board.tiers) {
    const count = board.rankings[tier.id]?.length ?? 0
    const lines = count > 0 ? Math.ceil(count / perLine) : 0
    const contentHeight = lines > 0 ? lines * height + (lines - 1) * CARD_GAP + TIER_PADDING * 2 : 0
    const rowHeight = Math.max(TIER_MIN_HEIGHT, contentHeight) + TIER_BORDER * 2
    tierTops.push(y)
    tierHeights.push(rowHeight)
    y += rowHeight + CARD_GAP
  }
  const poolHeaderTop = y + POOL_HEADER_MARGIN
  const poolGridTop = poolHeaderTop + POOL_HEADER_HEIGHT + CARD_GAP + POOL_FILTERS_HEIGHT + CARD_GAP
  const poolColumns = Math.max(1, Math.floor((LAYOUT_WIDTH + CARD_GAP) / (width + CARD_GAP)))
  return {
    perLine,
    tierTops,
    tierHeights,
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
  { value: '#EF1A11', label: '红' },
  { value: '#F79633', label: '橙' },
  { value: '#F9F018', label: '黄' },
  { value: '#8BC34A', label: '绿' },
  { value: '#F9E8B8', label: '米' },
  { value: '#FFFFFF', label: '白' },
  { value: '#90A4AE', label: '灰' },
]

interface Props {
  ctx: Context
  store: TierStore
}

type ModalKind = 'new' | 'rename' | 'tiers' | 'backup' | null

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
      const geometry = buildGeometry(live, state.cardSize)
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
        const col = fromIndex % geometry.perLine
        const line = Math.floor(fromIndex / geometry.perLine)
        startX = TIER_BORDER + TIER_LABEL_WIDTH + TIER_PADDING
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
      const geometry = buildGeometry(live, state.cardSize)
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
        const remaining = (live.rankings[targetTier] ?? []).filter(id => id !== cur.gameId)
        const total = remaining.length
        const contentLeft = TIER_BORDER + TIER_LABEL_WIDTH + TIER_PADDING
        const contentTop = geometry.tierTops[targetTierIndex] + TIER_BORDER + TIER_PADDING
        const relX = px - contentLeft
        const relY = py - contentTop
        const linesUsed = total > 0 ? Math.ceil(total / geometry.perLine) : 0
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
            geometry.perLine,
          )
          targetIndex = clamp(line * geometry.perLine + slot, 0, total)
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

    function renderChip(gameId: string, dimmed: boolean) {
      const metrics = CARD_METRICS[state.cardSize]
      const isDragging = drag?.gameId === gameId
      const shared = {
        gameId,
        name: nameOf(gameId),
        cover: coverOf(gameId),
        size: state.cardSize,
        showNames: state.showNames,
      }
      return (
        <Box width={metrics.width} height={metrics.height}>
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

    /** Classic tier-list row: solid colour label on the left, grey drop area on the right. */
    function renderTierRow(tier: TierDef) {
      const ids = board.rankings[tier.id] ?? []
      const label = store.tierName(tier)
      const isTarget = drag?.targetTier === tier.id
      return (
        <Row
          key={tier.id}
          radius="sm"
          align="stretch"
          border={1}
          borderColor={isTarget ? 'accent' : 'divider'}
          background={isTarget ? 'accentSoft' : undefined}
        >
          <Box
            width={132}
            alignSelf="stretch"
            background={tier.color}
            align="center"
            justify="center"
            border={1}
            borderColor="divider"
          >
            <Column gap="xs" align="center">
              <Text text={label} size="lg" weight="bold" color="#111111" maxLines={2} />
              <Text text={String(ids.length)} size="xs" color="#111111" />
            </Column>
          </Box>
          <Box grow={1} background="chipBg" padding="sm" align="center">
            <Row gap="sm" align="center" wrap>
              {ids.length === 0 && !isTarget && (
                <Text text={t('board.dropHere', { tier: label })} size="xs" tone="faint" />
              )}
              {ids.map(gameId => (
                <Row key={gameId} gap="sm" align="center">
                  {renderChip(gameId, !!drag && drag.gameId !== gameId)}
                </Row>
              ))}
            </Row>
          </Box>
        </Row>
      )
    }

    async function exportFile(kind: 'json' | 'csv') {
      try {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
        const safeName = (board.name || 'tierlist').replace(/[^\w\u4e00-\u9fa5-]/g, '_')
        const filename = `${safeName}-${stamp}.${kind}`
        const sep = ctx.process.platform === 'windows' ? '\\' : '/'
        const rawDir = exportDir.trim().replace(/^["']|["']$/g, '') || ctx.paths.data
        const dir = rawDir.replace(/[\\/]+$/, '') || sep
        if (!(await ctx.fs.exists(dir))) await ctx.fs.mkdir(dir)
        ctx.storage.set(EXPORT_DIR_KEY, dir)
        const path = `${dir}${sep}${filename}`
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
        await ctx.shell.openPath(path)
        setNotice(t('modals.savedTo', { path }))
      } catch (err) {
        ctx.logger.error('[tierlist] export failed', err)
        ctx.ui.toast(t('modals.exportFailed'), 'error')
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

    function renderModal() {
      if (!modal) return null
      const close = () => setModal(null)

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
          <Box modal onClose={close} padding="lg" width={800} maxWidth={800} height={590} radius="lg" surface="panel" gap="sm">
            <Text text={t('modals.editTiersTitle')} size="lg" weight="bold" wrap />
            <Column gap="xs">
              {board.tiers.map(tier => (
                <Column key={tier.id} gap="xs" paddingX="sm" paddingY="xs" radius="sm" surface="card">
                  <Row gap="sm" align="center">
                    <Box width={18} height={28} radius="full" background={tier.color} border={1} borderColor="divider" />
                    <Input
                      value={tier.customName ?? store.tierName(tier)}
                      placeholder={t('modals.tierNameLabel')}
                      onChange={value => store.setTierName(tier.id, value)}
                    />
                  </Row>
                  <Row gap="xs">
                    {COLOR_OPTIONS.map(option => (
                      <Button
                        key={option.value}
                        label={option.label}
                        size="sm"
                        variant={tier.color === option.value ? 'primary' : 'ghost'}
                        onPress={() => store.setTierColor(tier.id, option.value)}
                      />
                    ))}
                  </Row>
                </Column>
              ))}
            </Column>
            <Row gap="sm">
              <Button label={t('modals.restoreDefaultTiers')} variant="ghost" onPress={() => store.restoreDefaultTiers()} />
              <Button label={t('modals.close')} variant="primary" onPress={close} />
            </Row>
          </Box>
        )
      }

      const backupKey = 'tier-backup-json'
      return (
        <Box modal onClose={close} padding="lg" width={860} maxWidth={860} height={600} radius="lg" surface="panel" gap="sm">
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
          <Row gap="sm">
            <Button label={t('modals.exportJsonBtn')} variant="secondary" onPress={() => { void exportFile('json') }} />
            <Button label={t('modals.exportCsvBtn')} variant="secondary" onPress={() => { void exportFile('csv') }} />
          </Row>
          <Text text={t('modals.importPlaceholder')} size="xs" tone="muted" wrap />
          <Textarea
            key={backupKey}
            value={draftText}
            rows={7}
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

    const poolIsTarget = drag?.targetTier === UNRANKED_TIER

    return (
      <Column gap="md" padding="lg" height="full">
        <Row gap="sm" align="center" wrap>
          <Icon name="trophy" />
          <Column gap={2} grow={1}>
            <Text text={t('plugin.title')} size="xl" weight="bold" />
            <Text text={t('toolbar.rankedCount', { ranked: board.tiers.reduce((n, tier) => n + (board.rankings[tier.id]?.length ?? 0), 0), total: games.length })} size="xs" tone="muted" />
          </Column>
          <Button icon="backup-restore" label={t('toolbar.exportImport')} size="sm" onPress={() => { setDraftText(store.exportState()); setModal('backup') }} />
          <Text text={t('toolbar.saved')} size="xs" tone="success" />
        </Row>

        <Row gap="sm" align="center" wrap>
          <Select
            value={board.id}
            options={state.boards.map(item => ({ value: item.id, label: item.name || t('toolbar.boardLabel') }))}
            onChange={value => store.selectBoard(value)}
          />
          <Button icon="plus" label={t('toolbar.newBoard')} size="sm" onPress={() => { setDraftText(''); setModal('new') }} />
          <Button icon="pencil" label={t('modals.renameBoard')} size="sm" onPress={() => { setDraftText(board.name); setModal('rename') }} />
          <Button icon="cog-outline" label={t('toolbar.editTiers')} size="sm" onPress={() => setModal('tiers')} />
          <Button icon="delete-outline" label={t('toolbar.resetBoard')} size="sm" onPress={async () => {
            const ok = await ctx.ui.confirm({ title: t('toolbar.resetBoard'), message: t('modals.confirmResetBoard', { name: boardName }), danger: true })
            if (ok) store.resetBoard()
          }} />
          <Select
            value={state.cardSize}
            options={[
              { value: 'sm', label: t('toolbar.cardSizeSm') },
              { value: 'md', label: t('toolbar.cardSizeMd') },
              { value: 'lg', label: t('toolbar.cardSizeLg') },
            ]}
            onChange={value => store.setCardSize(value as CardSize)}
          />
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
            <Input value={search} placeholder={t('pool.searchPlaceholder')} onChange={setSearch} />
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
          </Row>

          {pageGames.length === 0 ? (
            <Empty icon="gamepad-variant" title={t('pool.noMatches')} description={t('pool.allRanked')} />
          ) : (
            <Row gap="sm" wrap>
              {pageGames.map(game => (
                <Column key={game.id} gap={POOL_ITEM_GAP} width={CARD_METRICS[state.cardSize].width}>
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

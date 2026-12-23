import { Box, Image, Text, useRef } from 'lunabox'

/** Pointer travel (DIP) before a press becomes a drag instead of a tap. */
const DRAG_THRESHOLD = 8
/** If pan events stop for this long, the mouse button must have been released. */
const IDLE_RELEASE_MS = 420
/** Inner padding of a chip card on each side (spacing `xs` = 4). */
const CHIP_PADDING = 4
/** Gap between cover and name caption. */
const CAPTION_GAP = 2

export type CardSize = 'sm' | 'md' | 'lg'

export interface CardMetrics {
  width: number
  height: number
  coverHeight: number
  /** Horizontal step used to compute the insertion index while dragging. */
  stepX: number
}

export const CARD_METRICS: Record<CardSize, CardMetrics> = {
  sm: { width: 84, height: 66, coverHeight: 36, stepX: 90 },
  // md/lg leave room for a two-line caption so long titles never cover the cover.
  md: { width: 116, height: 92, coverHeight: 50, stepX: 124 },
  lg: { width: 152, height: 108, coverHeight: 66, stepX: 160 },
}

export interface DragInfo {
  gameId: string
  fromTier: string
  fromIndex: number
  /** Pointer position in scroll-content coordinates when the drag started. */
  startX: number
  startY: number
  /** Cumulative pointer travel since the drag started. */
  dx: number
  dy: number
  targetTier: string
  targetIndex: number
  moved: boolean
}

export interface GameChipProps {
  /** Stable node key for the host description tree. */
  chipKey?: string
  gameId: string
  name: string
  cover?: string
  size?: CardSize
  /** Draw the name caption under the cover. */
  showNames?: boolean
  dragging?: boolean
  dimmed?: boolean
  highlight?: boolean
  onDragStart: (gameId: string) => void
  onDragMove: (dx: number, dy: number) => void
  onDragEnd: () => void
  /** Short press: open the tier picker. */
  onTap: (gameId: string) => void
  /** Render the card visuals without attaching drag/tap gestures (used for the floating ghost). */
  visualOnly?: boolean
}

export function GameChip(props: GameChipProps) {
  const { chipKey, gameId, name, cover, size = 'md', showNames = true, dragging, dimmed, highlight, visualOnly } = props
  const metrics = CARD_METRICS[size]
  const draggingRef = useRef(false)
  /** True after a drag finished (release or idle timeout), until the next press. */
  const finishedRef = useRef(false)
  const suppressTapRef = useRef(false)
  const travelRef = useRef(0)
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const coverHeight = showNames ? metrics.coverHeight : metrics.height - CHIP_PADDING * 2
  const maxCaptionLines = size === 'sm' ? 1 : 2

  function clearIdleTimer() {
    if (idleTimerRef.current !== null) {
      clearTimeout(idleTimerRef.current)
      idleTimerRef.current = null
    }
  }

  function finishDrag() {
    clearIdleTimer()
    if (!draggingRef.current) return
    draggingRef.current = false
    finishedRef.current = true
    suppressTapRef.current = true
    props.onDragEnd()
  }

  return (
    <Box
      key={chipKey}
      width={metrics.width}
      height={metrics.height}
      padding={CHIP_PADDING}
      gap={CAPTION_GAP}
      radius="sm"
      surface="card"
      border={1}
      borderColor={highlight ? 'accent' : 'cardBorder'}
      background={highlight ? 'accentSoft' : undefined}
      opacity={visualOnly ? 1 : dimmed ? 0.32 : 1}
      pointerEvents={visualOnly ? 'none' : undefined}
      springPress={!visualOnly}
      onPressIn={visualOnly ? undefined : () => {
        clearIdleTimer()
        draggingRef.current = false
        finishedRef.current = false
        suppressTapRef.current = false
        travelRef.current = 0
      }}
      onPan={visualOnly ? undefined : ev => {
        if (finishedRef.current) return
        travelRef.current += Math.abs(ev.dx) + Math.abs(ev.dy)
        if (!draggingRef.current) {
          if (travelRef.current < DRAG_THRESHOLD) return
          draggingRef.current = true
          props.onDragStart(gameId)
        }
        props.onDragMove(ev.dx, ev.dy)
        // Pan events stop once the button is released outside the card, so finish on idle.
        clearIdleTimer()
        idleTimerRef.current = setTimeout(finishDrag, IDLE_RELEASE_MS)
      }}
      onPress={visualOnly ? undefined : () => {
        if (suppressTapRef.current) {
          suppressTapRef.current = false
          return
        }
        props.onTap(gameId)
      }}
    >
      {cover ? (
        <Image src={cover} width="full" height={coverHeight} fit="cover" radius={2} clip pointerEvents={visualOnly ? 'none' : undefined} />
      ) : (
        <Box
          width="full"
          height={coverHeight}
          radius={2}
          background={dragging ? 'accent' : 'chipBg'}
          align="center"
          justify="center"
          pointerEvents={visualOnly ? 'none' : undefined}
        >
          <Text
            text={name.slice(0, 1)}
            size={size === 'sm' ? 'base' : 'lg'}
            weight="bold"
            tone={dragging ? 'light' : 'muted'}
          />
        </Box>
      )}
      {showNames && (
        <Text text={name} size="xs" maxLines={maxCaptionLines} tone="strong" />
      )}
    </Box>
  )
}

export { CHIP_PADDING, CAPTION_GAP }

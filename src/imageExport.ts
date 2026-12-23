import type { Context } from 'lunabox'
import { CAPTION_GAP, CARD_METRICS, CHIP_PADDING, type CardSize } from './GameChip'
import { resolveHeaderSize, type Board, type GameCacheItem, type TierDef, type TierHeaderSize } from './types'

const PAGE_PAD_X = 28
const PAGE_PAD_Y = 24
const TITLE_HEIGHT = 96
const FOOTER_HEIGHT = 40
const ROW_BORDER = 1
const TIER_PADDING = 8
const CARD_GAP = 8
const ROW_GAP = 8
const POOL_HEADER_HEIGHT = 48
const POOL_ROW_GAP = 14
const COVER_BATCH_SIZE = 24

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

export interface ImageExportOptions {
  ctx: Context
  board: Board
  cache: Record<string, GameCacheItem>
  cardSize: CardSize
  showNames: boolean
  headerSize: TierHeaderSize
  tierName(tier: TierDef): string
  title: string
  subtitle: string
  poolTitle: string
  includePool: boolean
  poolIds: string[]
  /** Directory where the PNG (and temporary HTML) will be written. */
  dir: string
  /** PNG filename without extension. */
  filename: string
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function escapeUri(value: string): string {
  return escapeHtml(value).replace(/`/g, '%60')
}

function bytesToBase64(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]
    const b = i + 1 < bytes.length ? bytes[i + 1] : undefined
    const c = i + 2 < bytes.length ? bytes[i + 2] : undefined
    out += B64_CHARS[a >> 2]
    out += B64_CHARS[((a & 3) << 4) | ((b ?? 0) >> 4)]
    out += b === undefined ? '=' : B64_CHARS[((b & 15) << 2) | ((c ?? 0) >> 6)]
    out += c === undefined ? '=' : B64_CHARS[c & 63]
  }
  return out
}

function mimeFromPath(path: string): string {
  const ext = path.split('?')[0].toLowerCase().split('.').pop() ?? ''
  const map: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    avif: 'image/avif',
    gif: 'image/gif',
    bmp: 'image/bmp',
    svg: 'image/svg+xml',
  }
  return map[ext] ?? 'image/jpeg'
}

function toFileUrl(path: string): string {
  const norm = path.replace(/\\/g, '/')
  const raw = norm.startsWith('file://') ? norm : `file:///${norm.replace(/^\/+/, '')}`
  return encodeURI(raw.replace(/#/g, '%23').replace(/\?/g, '%3F'))
}

function sep(ctx: Context): string {
  return ctx.process.platform === 'windows' ? '\\' : '/'
}

/** Walk upwards from plugin paths to locate host data folders such as LunaBox/covers. */
function ancestorRoots(ctx: Context): string[] {
  const roots = new Set<string>()
  for (const start of [ctx.paths.data, ctx.paths.plugin]) {
    if (!start) continue
    let cur = start.replace(/[\\/]+$/, '')
    for (let i = 0; i < 6; i += 1) {
      if (cur) roots.add(cur)
      const parent = cur.replace(/[\\/][^\\/]+$/, '')
      if (!parent || parent === cur) break
      cur = parent
    }
  }
  return [...roots]
}

/** Expand a host cover URL (including /local/covers/... virtual paths) into real file candidates. */
function coverCandidates(ctx: Context, url: string, roots: string[]): string[] {
  const s = sep(ctx)
  let raw = url.replace(/[?#].*$/, '')
  if (raw.startsWith('file://')) {
    try { raw = decodeURIComponent(new URL(raw).pathname) } catch { raw = raw.slice(7) }
  }
  const candidates: string[] = []
  const push = (value: string) => { if (value && !candidates.includes(value)) candidates.push(value) }
  if (/^[A-Za-z]:[\\/]/.test(raw) || raw.startsWith('\\\\') || raw.startsWith('/')) {
    push(raw)
    if (/^\/[A-Za-z]:\//.test(raw)) push(raw.slice(1))
  }
  const virtual = /^\/?local\/(.+)$/.exec(raw)
  if (virtual) {
    const sub = virtual[1].replace(/^\/+/, '')
    const file = sub.split('/').pop() ?? ''
    for (const root of roots) {
      push(`${root}${s}${sub}`)
      push(`${root}${s}local${s}${sub}`)
      if (file) push(`${root}${s}covers${s}${file}`)
    }
  }
  return candidates
}

const POWERSHELL_COVERS = [
  '$items = $env:TIERLIST_COVERS | ConvertFrom-Json',
  '$result = @{}',
  'foreach ($item in $items) {',
  '  $key = [string]$item.key',
  "  $result[$key] = ''",
  '  foreach ($p0 in @($item.paths)) {',
  '    try {',
  '      $p = [string]$p0',
  "      if ($p.StartsWith('file://')) { $p = [Uri]::UnescapeDataString(([Uri]$p).LocalPath) }",
  '      if (-not [IO.Path]::IsPathRooted($p)) { $p = [IO.Path]::GetFullPath($p) }',
  '      if (-not [IO.File]::Exists($p)) { continue }',
  '      $bytes = [IO.File]::ReadAllBytes($p)',
  '      $ext = [IO.Path]::GetExtension($p).ToLowerInvariant()',
  "      $mime = switch ($ext) { '.png' {'image/png'} '.jpg' {'image/jpeg'} '.jpeg' {'image/jpeg'} '.webp' {'image/webp'} '.avif' {'image/avif'} '.gif' {'image/gif'} '.bmp' {'image/bmp'} '.svg' {'image/svg+xml'} default {'image/jpeg'} }",
  '      $result[$key] = "data:$mime;base64," + [Convert]::ToBase64String($bytes)',
  '      break',
  '    } catch {}',
  '  }',
  '}',
  '[Console]::Out.Write(($result | ConvertTo-Json -Compress))',
].join('; ')

const PYTHON_COVERS = [
  'import sys, json, base64, mimetypes',
  'items = json.loads(sys.stdin.read())',
  'out = {}',
  'for it in items:',
  "    out[it['key']] = ''",
  "    for p0 in it['paths']:",
  '        p = p0',
  "        if p.startswith('file://'):",
  '            from urllib.parse import urlparse, unquote',
  '            p = unquote(urlparse(p).path)',
  '        try:',
  "            with open(p, 'rb') as f: data = f.read()",
  "            mime = mimetypes.guess_type(p)[0] or 'image/jpeg'",
  "            out[it['key']] = 'data:' + mime + ';base64,' + base64.b64encode(data).decode('ascii')",
  '            break',
  '        except Exception:',
  '            continue',
  'print(json.dumps(out))',
].join('\n')

interface CoverEntry {
  key: string
  paths: string[]
}

async function readLocalCovers(ctx: Context, entries: CoverEntry[]): Promise<Record<string, string>> {
  const result: Record<string, string> = {}
  for (let offset = 0; offset < entries.length; offset += COVER_BATCH_SIZE) {
    const batch = entries.slice(offset, offset + COVER_BATCH_SIZE)
    try {
      let stdout = ''
      if (ctx.process.platform === 'windows') {
        const res = await ctx.process.exec('powershell.exe', ['-NoProfile', '-STA', '-Command', POWERSHELL_COVERS], {
          timeout: 60000,
          env: { TIERLIST_COVERS: JSON.stringify(batch) },
        })
        stdout = res.stdout
      } else {
        const res = await ctx.process.exec('python3', ['-c', PYTHON_COVERS], {
          timeout: 60000,
          input: JSON.stringify(batch),
        })
        stdout = res.stdout
      }
      if (stdout.trim()) {
        const parsed: unknown = JSON.parse(stdout)
        if (parsed && typeof parsed === 'object') {
          for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
            if (typeof value === 'string' && value.startsWith('data:')) result[key] = value
          }
        }
      }
    } catch (err) {
      ctx.logger.warn('[tierlist] could not embed local covers', err)
    }
  }
  return result
}

async function downloadRemoteCover(ctx: Context, url: string, filePath: string): Promise<boolean> {
  try {
    const res = await ctx.http.downloadFile(url, { filePath, timeoutMs: 10000 })
    return Boolean(res.ok && res.bytesWritten > 0)
  } catch (err) {
    ctx.logger.warn('[tierlist] remote cover download failed', url, err)
    return false
  }
}

async function fetchRemoteCover(ctx: Context, url: string): Promise<string | undefined> {
  try {
    const response = await Promise.race([
      fetch(url),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('cover timeout')), 4000)),
    ])
    if (!response.ok) return undefined
    const contentType = response.headers?.get('content-type') ?? mimeFromPath(url)
    const mime = contentType.split(';')[0].trim() || mimeFromPath(url)
    const buffer = await response.arrayBuffer()
    return `data:${mime};base64,${bytesToBase64(new Uint8Array(buffer))}`
  } catch (err) {
    ctx.logger.warn('[tierlist] could not fetch remote cover', url, err)
    return undefined
  }
}

async function resolveCovers(ctx: Context, covers: string[]): Promise<{ map: Map<string, string>; tempFiles: string[] }> {
  const s = sep(ctx)
  const roots = ancestorRoots(ctx)
  const resolved = new Map<string, string>()
  const entries: CoverEntry[] = []
  const tempFiles: string[] = []
  const baseDir = ctx.paths.data.replace(/[\\/]+$/, '')
  const remote = covers.filter(cover => /^https?:\/\//i.test(cover))
  for (const cover of covers) {
    if (cover.startsWith('data:')) resolved.set(cover, cover)
    else if (!/^https?:\/\//i.test(cover)) entries.push({ key: cover, paths: coverCandidates(ctx, cover, roots) })
  }
  await Promise.all(remote.map(async (url, index) => {
    const tmp = `${baseDir}${s}.tierlist-cover-${index}.img`
    if (await downloadRemoteCover(ctx, url, tmp)) {
      tempFiles.push(tmp)
      entries.push({ key: url, paths: [tmp, ...coverCandidates(ctx, url, roots)] })
    } else {
      const data = await fetchRemoteCover(ctx, url)
      if (data) resolved.set(url, data)
    }
  }))
  const fromDisk = await readLocalCovers(ctx, entries)
  for (const [key, value] of Object.entries(fromDisk)) resolved.set(key, value)
  return { map: resolved, tempFiles }
}

interface RowLayout {
  tier: TierDef
  header: TierHeaderSize
  ids: string[]
  height: number
}

interface ImageLayout {
  width: number
  height: number
  perLine: number
  rows: RowLayout[]
  poolPerLine: number
  poolHeight: number
  contentWidth: number
}

function computeLayout(options: ImageExportOptions): ImageLayout {
  const { board, cardSize, headerSize, includePool, poolIds } = options
  const card = CARD_METRICS[cardSize]
  const headers = board.tiers.map(tier => resolveHeaderSize(headerSize, tier))
  const maxHeader = headers.reduce((max, h) => Math.max(max, h.width), 0)
  const contentWidth = Math.max(card.width * 7 + CARD_GAP * 6 + TIER_PADDING * 2, 900)
  const width = PAGE_PAD_X * 2 + maxHeader + ROW_BORDER * 2 + contentWidth
  // Conservative capacity: the flex content area is slightly wider for rows with smaller headers.
  const innerContentWidth = contentWidth - TIER_PADDING * 2 - 4
  const perLine = Math.max(1, Math.floor((innerContentWidth + CARD_GAP) / (card.width + CARD_GAP)))
  const rows: RowLayout[] = board.tiers.map((tier, index) => {
    const header = headers[index]
    const ids = board.rankings[tier.id] ?? []
    const lines = ids.length > 0 ? Math.ceil(ids.length / perLine) : 0
    const cardArea = lines > 0 ? lines * card.height + (lines - 1) * CARD_GAP : 0
    const rowBody = Math.max(header.minHeight, header.fontSize + 20, lines > 0 ? cardArea + TIER_PADDING * 2 : 44)
    return { tier, header, ids, height: rowBody + ROW_BORDER * 2 }
  })
  const rowsHeight = rows.reduce((sum, row) => sum + row.height + ROW_GAP, 0)
  const poolPerLine = Math.max(1, Math.floor((width - PAGE_PAD_X * 2 + CARD_GAP) / (card.width + CARD_GAP)))
  const poolLines = includePool && poolIds.length > 0 ? Math.ceil(poolIds.length / poolPerLine) : 0
  const poolHeight = poolLines > 0
    ? POOL_HEADER_HEIGHT + poolLines * (card.height + 20 + POOL_ROW_GAP)
    : (includePool ? POOL_HEADER_HEIGHT + 44 : 0)
  const height = PAGE_PAD_Y * 2 + TITLE_HEIGHT + rowsHeight + poolHeight + FOOTER_HEIGHT
  return { width, height, perLine, rows, poolPerLine, poolHeight, contentWidth }
}

function renderCardHtml(
  name: string,
  cover: string | undefined,
  options: ImageExportOptions,
  covers: Map<string, string>,
): string {
  const card = CARD_METRICS[options.cardSize]
  const inner = card.height - CHIP_PADDING * 2
  const coverHeight = options.showNames ? card.coverHeight : inner
  const src = cover ? covers.get(cover) : undefined
  const coverHtml = src
    ? `<img class="cover" src="${escapeUri(src)}" style="height:${coverHeight}px" />`
    : `<div class="cover-ph" style="height:${coverHeight}px"><span>${escapeHtml(name.slice(0, 1))}</span></div>`
  const caption = options.showNames
    ? `<div class="caption ${options.cardSize === 'sm' ? 'line1' : 'line2'}">${escapeHtml(name)}</div>`
    : ''
  return `<div class="card" style="width:${card.width}px;height:${card.height}px" title="${escapeHtml(name)}">${coverHtml}${caption}</div>`
}

function renderRowHtml(row: RowLayout, options: ImageExportOptions, covers: Map<string, string>): string {
  const { cache } = options
  const label = options.tierName(row.tier)
  const count = row.ids.length
  const subSize = Math.max(11, Math.round(row.header.fontSize * 0.55))
  const cards = row.ids.length === 0
    ? ''
    : row.ids.map(id => renderCardHtml(cache[id]?.name ?? id, cache[id]?.cover_url, options, covers)).join('')
  return `<div class="row">
    <div class="tier-head" style="width:${row.header.width}px;font-size:${row.header.fontSize}px;background:${escapeHtml(row.tier.color)}">
      <div class="tier-name">${escapeHtml(label)}</div>
      <div class="tier-count" style="font-size:${subSize}px">${count}</div>
    </div>
    <div class="row-content">${cards}</div>
  </div>`
}

function renderPoolHtml(_layout: ImageLayout, options: ImageExportOptions, covers: Map<string, string>): string {
  if (!options.includePool) return ''
  const { cache, poolIds, poolTitle } = options
  const cards = poolIds.length === 0
    ? `<div class="pool-empty">${escapeHtml(poolTitle)}</div>`
    : poolIds.map(id => {
      const game = cache[id]
      const card = renderCardHtml(game?.name ?? id, game?.cover_url, options, covers)
      const company = game?.company ?? ''
      return `<div class="pool-item" style="width:${CARD_METRICS[options.cardSize].width}px">${card}<div class="pool-company">${escapeHtml(company)}</div></div>`
    }).join('')
  return `<div class="pool"><div class="pool-title">${escapeHtml(poolTitle)} <span>${poolIds.length}</span></div><div class="pool-grid">${cards}</div></div>`
}

function buildBoardHtml(options: ImageExportOptions, layout: ImageLayout, covers: Map<string, string>): string {
  const { ctx } = options
  const card = CARD_METRICS[options.cardSize]
  const coverHeight = options.showNames ? card.coverHeight : card.height - CHIP_PADDING * 2
  const style = `
    * { box-sizing: border-box; }
    html, body { margin:0; padding:0; width:${layout.width}px; height:${layout.height}px; overflow:hidden;
      background:#18181B; color:#F4F4F5; font-family:"Microsoft YaHei","PingFang SC","Hiragino Sans GB","Noto Sans CJK SC",sans-serif; }
    .page { padding:${PAGE_PAD_Y}px ${PAGE_PAD_X}px; }
    .title { display:flex; align-items:baseline; justify-content:space-between; height:${TITLE_HEIGHT - 24}px; }
    .title h1 { margin:0; font-size:30px; font-weight:700; letter-spacing:0.5px; }
    .title .sub { color:#A1A1AA; font-size:14px; }
    .row { display:flex; margin-bottom:${ROW_GAP}px; border:${ROW_BORDER}px solid #3F3F46; border-radius:6px; overflow:hidden; }
    .tier-head { flex:none; background:#FFFFFF; color:#111111; display:flex; flex-direction:column; align-items:center;
      justify-content:center; text-align:center; padding:6px 8px; border-right:1px solid #3F3F46; font-weight:700; }
    .tier-name { max-width:100%; overflow:hidden; display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; line-height:1.2; }
    .tier-count { opacity:0.75; margin-top:2px; font-weight:600; }
    .row-content { flex:1; background:#27272A; padding:${TIER_PADDING}px; display:flex; flex-wrap:wrap;
      align-content:flex-start; align-items:flex-start; gap:${CARD_GAP}px; }
    .card { background:#3F3F46; border:1px solid #52525B; border-radius:6px; padding:${CHIP_PADDING}px;
      display:flex; flex-direction:column; gap:${CAPTION_GAP}px; overflow:hidden; }
    .cover, .cover-ph { width:100%; height:${coverHeight}px; border-radius:3px; flex:none; }
    .cover { object-fit:cover; display:block; }
    .cover-ph { background:#52525B; color:#D4D4D8; display:flex; align-items:center; justify-content:center; font-size:18px; font-weight:700; }
    .caption { font-size:11px; line-height:1.25; color:#FAFAFA; overflow:hidden; display:-webkit-box; -webkit-box-orient:vertical; }
    .caption.line1 { -webkit-line-clamp:1; }
    .caption.line2 { -webkit-line-clamp:2; }
    .pool { margin-top:12px; }
    .pool-title { font-size:18px; font-weight:700; height:${POOL_HEADER_HEIGHT}px; display:flex; align-items:center; gap:8px; }
    .pool-title span { font-size:12px; color:#A1A1AA; font-weight:400; }
    .pool-grid { display:flex; flex-wrap:wrap; align-items:flex-start; gap:${CARD_GAP}px ${CARD_GAP}px; }
    .pool-item { display:flex; flex-direction:column; gap:4px; margin-bottom:${POOL_ROW_GAP - CARD_GAP}px; }
    .pool-company { font-size:11px; color:#A1A1AA; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    .pool-empty { color:#A1A1AA; font-size:13px; }
    .footer { color:#71717A; font-size:11px; height:${FOOTER_HEIGHT}px; display:flex; align-items:flex-end; }
  `
  const body = layout.rows.map(row => renderRowHtml(row, options, covers)).join('')
  return `<!doctype html><html lang="zh"><head><meta charset="utf-8"><style>${style}</style></head><body>
    <div class="page">
      <div class="title"><h1>${escapeHtml(options.title)}</h1><div class="sub">${escapeHtml(options.subtitle)}</div></div>
      ${body}
      ${renderPoolHtml(layout, options, covers)}
      <div class="footer">LunaBox · Hang-to-La Tier List</div>
    </div>
  </body></html>`
}

function browserCandidates(ctx: Context): string[] {
  const platform = ctx.process.platform
  if (platform === 'windows') {
    return [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      'msedge',
      'chrome',
    ]
  }
  if (platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      'google-chrome',
      'chromium',
    ]
  }
  return ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser', 'msedge']
}

async function renderHtmlToPng(
  ctx: Context,
  htmlPath: string,
  pngPath: string,
  width: number,
  height: number,
  profileDir: string,
): Promise<void> {
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--disable-extensions',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--force-device-scale-factor=2',
    '--virtual-time-budget=6000',
    `--user-data-dir=${profileDir}`,
    `--window-size=${width},${height}`,
    `--screenshot=${pngPath}`,
    toFileUrl(htmlPath),
  ]
  for (const binary of browserCandidates(ctx)) {
    try {
      const res = await ctx.process.exec(binary, args, { timeout: 90000 })
      if (res.code === 0 && await ctx.fs.exists(pngPath)) return
      ctx.logger.warn('[tierlist] headless renderer returned an error', binary, res.stderr)
    } catch (err) {
      ctx.logger.warn('[tierlist] headless renderer unavailable', binary, err)
    }
  }
  throw new Error('No headless Chromium-based browser found')
}

/** Text wrapping approximation for the SVG fallback renderer. */
function wrapSvgText(text: string, maxUnits: number, maxLines: number): string[] {
  const lines: string[] = []
  let current = ''
  let units = 0
  for (const ch of text) {
    const unit = /[\u2e80-\u9fff\uff00-\uffef]/.test(ch) ? 2 : 1
    if (units + unit > maxUnits && current) {
      lines.push(current)
      if (lines.length >= maxLines) {
        lines[maxLines - 1] = lines[maxLines - 1].slice(0, -1) + '…'
        return lines
      }
      current = ch
      units = unit
    } else {
      current += ch
      units += unit
    }
  }
  if (current) lines.push(current)
  return lines.slice(0, maxLines)
}

function buildSvgFallback(options: ImageExportOptions, layout: ImageLayout, covers: Map<string, string>): string {
  const { cache } = options
  const card = CARD_METRICS[options.cardSize]
  const coverHeight = options.showNames ? card.coverHeight : card.height - CHIP_PADDING * 2
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${layout.width}" height="${layout.height}" viewBox="0 0 ${layout.width} ${layout.height}">`,
    `<rect width="100%" height="100%" fill="#18181B"/>`,
    `<text x="${PAGE_PAD_X}" y="${PAGE_PAD_Y + 30}" fill="#F4F4F5" font-size="30" font-weight="700" font-family="sans-serif">${escapeHtml(options.title)}</text>`,
    `<text x="${layout.width - PAGE_PAD_X}" y="${PAGE_PAD_Y + 30}" text-anchor="end" fill="#A1A1AA" font-size="14" font-family="sans-serif">${escapeHtml(options.subtitle)}</text>`,
  ]
  let y = PAGE_PAD_Y + TITLE_HEIGHT
  for (const row of layout.rows) {
    const header = row.header
    const label = options.tierName(row.tier)
    parts.push(`<rect x="${PAGE_PAD_X}" y="${y}" width="${header.width + 2}" height="${row.height}" rx="6" fill="${escapeHtml(row.tier.color)}" stroke="#3F3F46"/>`)
    const cx = PAGE_PAD_X + header.width / 2 + 1
    const nameLines = wrapSvgText(label, Math.max(4, Math.floor(header.width / (header.fontSize * 0.55))), 2)
    const cy = y + row.height / 2 - (nameLines.length - 1) * header.fontSize * 0.6
    nameLines.forEach((line, i) => {
      parts.push(`<text x="${cx}" y="${cy + i * header.fontSize * 1.2}" text-anchor="middle" fill="#111111" font-size="${header.fontSize}" font-weight="700" font-family="sans-serif">${escapeHtml(line)}</text>`)
    })
    parts.push(`<text x="${cx}" y="${y + row.height - 10}" text-anchor="middle" fill="#333333" font-size="${Math.max(11, Math.round(header.fontSize * 0.55))}" font-family="sans-serif">${row.ids.length}</text>`)
    const contentX = PAGE_PAD_X + header.width + 2
    parts.push(`<rect x="${contentX}" y="${y}" width="${layout.contentWidth}" height="${row.height}" rx="6" fill="#27272A" stroke="#3F3F46"/>`)
    row.ids.forEach((id, index) => {
      const line = Math.floor(index / layout.perLine)
      const col = index % layout.perLine
      const x = contentX + TIER_PADDING + col * (card.width + CARD_GAP)
      const cardY = y + TIER_PADDING + line * (card.height + CARD_GAP)
      const name = cache[id]?.name ?? id
      const src = cache[id]?.cover_url ? covers.get(cache[id].cover_url ?? '') : undefined
      parts.push(`<rect x="${x}" y="${cardY}" width="${card.width}" height="${card.height}" rx="6" fill="#3F3F46" stroke="#52525B"/>`)
      const imgX = x + CHIP_PADDING
      const imgY = cardY + CHIP_PADDING
      const imgW = card.width - CHIP_PADDING * 2
      if (src) {
        parts.push(`<image x="${imgX}" y="${imgY}" width="${imgW}" height="${coverHeight}" href="${escapeUri(src)}" xlink:href="${escapeUri(src)}" preserveAspectRatio="xMidYMid slice"/>`)
      } else {
        parts.push(`<rect x="${imgX}" y="${imgY}" width="${imgW}" height="${coverHeight}" rx="3" fill="#52525B"/>`)
        parts.push(`<text x="${imgX + imgW / 2}" y="${imgY + coverHeight / 2 + 6}" text-anchor="middle" fill="#D4D4D8" font-size="18" font-weight="700" font-family="sans-serif">${escapeHtml(name.slice(0, 1))}</text>`)
      }
      if (options.showNames) {
        const capLines = wrapSvgText(name, Math.floor(imgW / 6), options.cardSize === 'sm' ? 1 : 2)
        capLines.forEach((lineText, i) => {
          parts.push(`<text x="${imgX}" y="${imgY + coverHeight + 12 + i * 14}" fill="#FAFAFA" font-size="11" font-family="sans-serif">${escapeHtml(lineText)}</text>`)
        })
      }
    })
    y += row.height + ROW_GAP
  }
  if (options.includePool) {
    parts.push(`<text x="${PAGE_PAD_X}" y="${y + 24}" fill="#F4F4F5" font-size="18" font-weight="700" font-family="sans-serif">${escapeHtml(options.poolTitle)} (${options.poolIds.length})</text>`)
    y += POOL_HEADER_HEIGHT
    options.poolIds.forEach((id, index) => {
      const line = Math.floor(index / layout.poolPerLine)
      const col = index % layout.poolPerLine
      const x = PAGE_PAD_X + col * (card.width + CARD_GAP)
      const cardY = y + line * (card.height + 20 + POOL_ROW_GAP)
      const name = cache[id]?.name ?? id
      const src = cache[id]?.cover_url ? covers.get(cache[id].cover_url ?? '') : undefined
      parts.push(`<rect x="${x}" y="${cardY}" width="${card.width}" height="${card.height}" rx="6" fill="#3F3F46" stroke="#52525B"/>`)
      if (src) {
        parts.push(`<image x="${x + CHIP_PADDING}" y="${cardY + CHIP_PADDING}" width="${card.width - CHIP_PADDING * 2}" height="${coverHeight}" href="${escapeUri(src)}" xlink:href="${escapeUri(src)}" preserveAspectRatio="xMidYMid slice"/>`)
      }
      if (options.showNames) {
        parts.push(`<text x="${x + CHIP_PADDING}" y="${cardY + CHIP_PADDING + coverHeight + 12}" fill="#FAFAFA" font-size="11" font-family="sans-serif">${escapeHtml(wrapSvgText(name, Math.floor((card.width - 8) / 6), 1)[0] ?? '')}</text>`)
      }
    })
  }
  parts.push(`<text x="${PAGE_PAD_X}" y="${layout.height - 10}" fill="#71717A" font-size="11" font-family="sans-serif">LunaBox · Hang-to-La Tier List</text>`)
  parts.push('</svg>')
  return parts.join('')
}

/** Export the full tier board as a PNG (or SVG fallback) and return the written file path. */
export async function exportBoardImage(options: ImageExportOptions): Promise<string> {
  const { ctx, board, cache, dir, filename } = options
  const layout = computeLayout(options)
  const usedIds = [
    ...board.tiers.flatMap(tier => board.rankings[tier.id] ?? []),
    ...(options.includePool ? options.poolIds : []),
  ]
  const { map: covers, tempFiles } = await resolveCovers(ctx, usedIds
    .map(id => cache[id]?.cover_url)
    .filter((url): url is string => typeof url === 'string' && url.length > 0))

  const s = sep(ctx)
  const profileDir = `${ctx.paths.data.replace(/[\\/]+$/, '')}${s}tierlist-export-profile`
  const pngPath = `${dir}${s}${filename}.png`
  const htmlPath = `${dir}${s}.${filename}.html`
  try {
    await ctx.fs.writeFile(htmlPath, buildBoardHtml(options, layout, covers))
    try {
      await renderHtmlToPng(ctx, htmlPath, pngPath, layout.width, layout.height, profileDir)
      return pngPath
    } catch (err) {
      ctx.logger.warn('[tierlist] PNG renderer unavailable, writing SVG image instead', err)
      const svgPath = `${dir}${s}${filename}.svg`
      await ctx.fs.writeFile(svgPath, buildSvgFallback(options, layout, covers))
      return svgPath
    }
  } finally {
    for (const file of [...tempFiles, htmlPath]) {
      try {
        if (await ctx.fs.exists(file)) await ctx.fs.remove(file)
      } catch (err) {
        ctx.logger.warn('[tierlist] failed to clean temporary export file', err)
      }
    }
  }
}

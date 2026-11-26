import { ThunderApiError, ThunderTransportError, type WebDownloadResult } from '@hikyuu/miao'
import type {
  BinaryFetchProvider,
  BinaryFetchResult,
  PageFetchProvider,
  PageFetchResult,
  ProxyResult
} from '@/common/miao-proxy.ts'
import { CLOUDFLARE_PROBE_CHARS, detectCloudflareBlock } from '@/common/cloudflare.ts'
import { createMiaoClient } from '@/download/miao-client.ts'
import { useConfigStore } from '@/store/config-store.ts'

/**
 * miao 代理通道：把「过盾 + 发请求」整体交给 miao。
 *
 * 两条能力对应 miao 的两个动词：
 * - `web.fetch` → 页面（服务端真浏览器，Turnstile 也能过）；
 * - `web.download` → 字节（`mode: 'auto'`：先纯 HTTP，撞挑战再由服务端降级到浏览器下载栈）。
 *
 * 与旧做法（本仓库自管 FlareSolverr 会话、拿凭证自己发）的区别：脚本侧拿不到
 * 过盾 UA（`GM_xmlhttpRequest` 不能改 UA），凭证必然不匹配，所以请求必须由
 * miao 发。挑战没过时销毁 miao 侧该站点的会话，下次请求从干净状态重新过盾，
 * 因此这里不再记「最近失败过」的账去挡住重试。
 */

/**
 * 超时：SDK 默认 150s，必须大于服务端的过盾超时（默认 120s），
 * 否则会把「还在过盾」误判成失败。
 */
const PROXY_TIMEOUT_MS = 150_000

/** 种子文件上限：服务端 `torrentBase64` 解码后 ≤ 5MiB */
const MAX_TORRENT_BYTES = 5 * 1024 * 1024

/** 销毁会话的超时：一次本地 REST，不该让失败路径再等一个过盾周期 */
const SESSION_DESTROY_TIMEOUT_MS = 5_000

function originOf(url: string): string {
  try {
    return new URL(url).origin
  } catch {
    return url
  }
}

/**
 * 挑战没过就销毁 miao 侧该站点的会话（`web.invalidate` = `DELETE /api/v1/web/clearance`）。
 *
 * 会话里留着的是这份没过挑战的凭证，下次请求命中缓存只会再撞一次墙；销毁后
 * 才会重新过盾。销毁失败不影响本次的失败原因，也不阻塞本次返回。
 */
export async function destroyMiaoSession(url: string): Promise<void> {
  const origin = originOf(url)
  try {
    const { baseUrl } = useConfigStore().common.miao
    await createMiaoClient(baseUrl.trim()).web.invalidate(origin, {
      timeoutMs: SESSION_DESTROY_TIMEOUT_MS
    })
    console.log('[miao] 挑战未通过，已销毁站点会话', { origin })
  } catch (error) {
    console.warn('[miao] 销毁站点会话失败', { origin, error })
  }
}

/** 哪些失败算「挑战没过」：过盾器跑过、可能留下坏会话的错误码 */
function isChallengeFailure(error: unknown): boolean {
  if (!(error instanceof ThunderApiError)) return false
  return error.isChallengeFailed || error.code === 'CHALLENGE_TIMEOUT'
}

/** 页面：交给 miao 过盾后取回 HTML */
export const miaoPageFetch: PageFetchProvider = async (url) => {
  try {
    const { baseUrl } = useConfigStore().common.miao
    const fetched = await createMiaoClient(baseUrl).web.fetch(url, {
      timeoutMs: PROXY_TIMEOUT_MS
    })
    console.log('[miao] 代取页面成功', {
      url,
      status: fetched.status,
      solved: fetched.solved,
      cached: fetched.cached,
      elapsedMs: fetched.elapsedMs,
      length: fetched.html.length
    })
    // 请求成功但拿回的仍是挑战页：这份会话没过关，销毁它给下次清场。
    // 结果原样回传，拦截判定仍由 fetchPageThroughCloudflare 统一做。
    if (
      detectCloudflareBlock({
        status: fetched.status,
        body: fetched.html.slice(0, CLOUDFLARE_PROBE_CHARS),
        finalUrl: fetched.url
      })
    ) {
      void destroyMiaoSession(url)
    }
    const result: PageFetchResult = {
      url: fetched.url,
      status: fetched.status,
      html: fetched.html,
      contentType: fetched.contentType
    }
    return { ok: true, ...result }
  } catch (error) {
    const reason = describeProxyError(error)
    console.warn('[miao] 代取页面失败', { url, reason, error })
    if (isChallengeFailure(error)) void destroyMiaoSession(url)
    return { ok: false, reason }
  }
}

/** 跳转页最多跟几跳：onejav 的 token 只有一次轮换机会，多跟无益，还能防止详情页自链成环 */
const MAX_REDIRECT_HOPS = 2

/** `WEB_REDIRECTED` 回传的落点页面（服务端已按本次 `maxBytes` 截断） */
export interface RedirectedPage {
  /** 跟随重定向后的最终落点 */
  url: string
  html: string
  status: number | undefined
  truncated: boolean
}

/** 标签属性串里取某个属性（引号可省） */
function attrOf(attrs: string, name: string): string | undefined {
  const pattern = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')
  const match = pattern.exec(attrs)
  return match?.[1] ?? match?.[2] ?? match?.[3]
}

/** HTML 里最常见的实体：链接查询串里的 `&` 一定是 `&amp;` */
function decodeEntities(value: string): string {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&#0*38;/g, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;/g, "'")
}

/** 相对链接绝对化；非 http(s)（`javascript:` / `mailto:` / 纯锚点）一律不收 */
function absoluteHref(href: string, baseUrl: string): string | null {
  const trimmed = href.trim()
  if (!trimmed || trimmed.startsWith('#')) return null
  try {
    const url = new URL(decodeEntities(trimmed), baseUrl)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null
  } catch {
    return null
  }
}

/** 下载按钮优先级：种子 > 压缩包 > 其他带 download 字样的链接 */
function downloadLinkScore(url: string, attrs: string): number {
  if (/\.torrent(?:[?#]|$)/i.test(url)) return 3
  if (/\.zip(?:[?#]|$)/i.test(url)) return 2
  return /download/i.test(url) || /download/i.test(attrs) ? 1 : 0
}

/** 页面上的一条「候选链接」：原始 href + 它所在标签的属性（用来判 download 线索） */
interface RawLink {
  href: string
  hints: string
}

/**
 * 收集页面里能指向下载的写法。
 *
 * 详情页的按钮不一定是 `<a href>`：跳转页常见 `<meta http-equiv=refresh>`，
 * 引导页常见 `onclick="location.href='…'"`，也有站点用 `<form action>` 提交。
 * 只认这几种「页面自己会走」的形态，不执行任何页面脚本。
 */
function collectLinks(html: string): RawLink[] {
  const links: RawLink[] = []
  for (const match of html.matchAll(/<a\b([^>]*)>/gi)) {
    const attrs = match[1] ?? ''
    const href = attrOf(attrs, 'href')
    if (href) links.push({ href, hints: attrs })
  }
  for (const match of html.matchAll(/<meta\b([^>]*)>/gi)) {
    const attrs = match[1] ?? ''
    if (!/http-equiv\s*=\s*["']?refresh/i.test(attrs)) continue
    const content = attrOf(attrs, 'content')
    const target = content ? /url\s*=\s*["']?([^"';,\s>]+)/i.exec(content)?.[1] : undefined
    if (target) links.push({ href: target, hints: attrs })
  }
  for (const match of html.matchAll(
    /(?:location(?:\.href)?\s*=|window\.open\(\s*)\s*["']([^"']+)["']/gi
  )) {
    links.push({ href: match[1] ?? '', hints: 'javascript' })
  }
  for (const match of html.matchAll(/<form\b([^>]*)>/gi)) {
    const attrs = match[1] ?? ''
    const action = attrOf(attrs, 'action')
    if (action) links.push({ href: action, hints: attrs })
  }
  return links
}

/**
 * 从落点页面里挑出候选下载链接（按优先级排序）。
 *
 * onejav 的详情页把当前有效的种子地址放在下载按钮上（href 指向 `file.onejav.com`，
 * 带 token）。旧 token 会被 302 回详情页，只能从回传的这张页面里重新取一次，
 * 否则每次重试拿的都是同一个失效链接。
 */
export function extractDownloadLinks(html: string, baseUrl: string): string[] {
  const scored = new Map<string, number>()
  for (const { href, hints } of collectLinks(html)) {
    const url = absoluteHref(href, baseUrl)
    if (!url) continue
    const score = downloadLinkScore(url, hints)
    if (score === 0) continue
    scored.set(url, Math.max(score, scored.get(url) ?? 0))
  }
  return [...scored.entries()].sort((a, b) => b[1] - a[1]).map(([url]) => url)
}

/** 错误体里的结构化字段：新版平铺在 `error` 上，老版套在 `error.details` 里 */
function errorPayload(body: unknown): Record<string, unknown> {
  const root = (body ?? {}) as Record<string, unknown>
  const error = (root.error ?? {}) as Record<string, unknown>
  const nested = (error.details ?? root.details ?? {}) as Record<string, unknown>
  return { ...nested, ...error }
}

/**
 * `WEB_REDIRECTED` → 落点页面；其它错误返回 null。
 *
 * 只要求「有 url 或 html」：老版本 miao 只回 `url`，页面源码要自己再取一次
 * （见 `pageFromLanding`），所以这里不能因为没有 html 就丢掉整条线索。
 */
export function redirectedPageOf(error: unknown): RedirectedPage | null {
  if (!(error instanceof ThunderApiError) || error.code !== 'WEB_REDIRECTED') return null
  const detail = errorPayload(error.body)
  const html = typeof detail.html === 'string' ? detail.html : ''
  const url = typeof detail.url === 'string' ? detail.url : ''
  if (!html && !url) return null
  return {
    url,
    html,
    status: typeof detail.status === 'number' ? detail.status : undefined,
    truncated: detail.truncated === true
  }
}

/** 日志用：页面标题，帮助判断落点是详情页还是挑战页 */
function pageTitle(html: string): string {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? ''
  return title.replace(/\s+/g, ' ').trim().slice(0, 80)
}

/**
 * 错误体没带页面源码时的补救：按落点 URL 再取一次页面。
 *
 * 落点页面本身是过盾后的产物，再取一次通常命中凭证缓存（一次纯 HTTP）；
 * 只有确实拿不到时才放弃，避免「明明可以自愈却直接判失败」。
 */
async function pageFromLanding(page: RedirectedPage): Promise<RedirectedPage | null> {
  if (!page.url) return null
  const fetched = await miaoPageFetch(page.url)
  if (!fetched.ok) {
    console.warn('[miao] 落点页面源码缺失，按落点重取也失败', {
      url: page.url,
      reason: fetched.reason
    })
    return null
  }
  console.log('[miao] 落点页面源码缺失，已按落点重取', {
    url: fetched.url,
    status: fetched.status,
    length: fetched.html.length
  })
  return {
    url: fetched.url || page.url,
    html: fetched.html,
    status: fetched.status,
    truncated: false
  }
}

/** 落点是挑战页 / 封禁页：这份会话没过关（与 `miaoPageFetch` 同口径） */
function pageBlocked(page: RedirectedPage): boolean {
  return (
    detectCloudflareBlock({
      status: page.status ?? 0,
      body: page.html.slice(0, CLOUDFLARE_PROBE_CHARS),
      ...(page.url ? { finalUrl: page.url } : {})
    }) !== null
  )
}

/** 下一页：页面自身与已经试过的地址都跳过，防止自链成环 */
function nextDownloadLink(page: RedirectedPage, attempted: Set<string>): string | null {
  const base = page.url || [...attempted][0] || ''
  for (const link of extractDownloadLinks(page.html, base)) {
    if (link !== page.url && !attempted.has(link)) return link
  }
  return null
}

function requestProxyDownload(url: string): Promise<WebDownloadResult> {
  const { baseUrl } = useConfigStore().common.miao
  return createMiaoClient(baseUrl).web.download(url, {
    mode: 'auto',
    maxBytes: MAX_TORRENT_BYTES,
    timeoutMs: PROXY_TIMEOUT_MS
  })
}

function toBinaryResult(file: WebDownloadResult): BinaryFetchResult {
  return {
    url: file.url,
    status: file.status,
    contentType: file.contentType,
    size: file.size,
    base64: file.base64
  }
}

/**
 * 过盾没过后 mansion 自己再来几次。
 *
 * 只重试一次：挑战没过基本都是这份会话不行（或过盾器这次没解开），清场后重新过盾
 * 有机会过；连打两次还不行就是站点风控 / 过盾器环境问题，再试只会加重风控。
 * 代价是单次下载最长可能等两个「过盾 + 导航」周期（各 10~110s）。
 */
const MAX_CHALLENGE_RETRIES = 1

/** 跟着落点页面里的下载按钮走一步：下一跳 / 挑战没过 / 收手原因 */
type PageFollow = { next: string } | { challenge: true } | { reason: string }

/**
 * 落点页面 → 下一步。
 *
 * 挑战页 / 封禁页：会话没过关，销毁后把「要不要重来」交给调用方（见 `MAX_CHALLENGE_RETRIES`）；
 * 页面里没有按钮：不猜，直接把原因交回去；跳数用尽：下载链接多半已彻底失效。
 */
function followPage(
  page: RedirectedPage,
  attempted: Set<string>,
  hop: number,
  requestUrl: string
): PageFollow {
  if (pageBlocked(page)) {
    void destroyMiaoSession(page.url || requestUrl)
    console.warn('[miao] 代下载落在挑战页', { url: requestUrl, page: page.url })
    return { challenge: true }
  }

  const next = nextDownloadLink(page, attempted)
  if (!next) {
    // 带上页面标题与长度：下次有人贴日志，能一眼看出落的是详情页还是别的页面
    console.warn('[miao] 代下载落在页面，没有可跟的下载按钮', {
      url: requestUrl,
      page: page.url,
      truncated: page.truncated,
      htmlLength: page.html.length,
      title: pageTitle(page.html)
    })
    return {
      reason: page.truncated
        ? '过盾后落在详情页，页面被截断且没有解析到下载按钮'
        : '过盾后落在详情页，页面里没有可用的下载按钮'
    }
  }
  if (hop >= MAX_REDIRECT_HOPS) {
    console.warn('[miao] 代下载跳转次数用尽', { url: requestUrl, page: page.url, next })
    return { reason: `过盾后连续 ${MAX_REDIRECT_HOPS} 次落在详情页，下载链接可能已失效` }
  }

  attempted.add(next)
  console.warn('[miao] 代下载落在详情页，改用页面里的下载按钮重试', {
    from: requestUrl,
    to: next,
    page: page.url,
    hop: hop + 1
  })
  return { next }
}

/**
 * 字节：交给 miao 代下载，回 base64。
 *
 * `mode: 'auto'` 把取字节方式交给服务端：纯 HTTP 能过就用它，撞到挑战再降级到
 * 过盾器浏览器的顶层导航下载栈；`file.mode` 记下这次实际走的是哪条。
 *
 * 落到详情页时不再直接判失败（onejav 的下载链接带 token，失效后会被站点 302 回详情页，
 * 而详情页上有当前有效的新链接）。落点统一以 `WEB_REDIRECTED` + `error.url` / `error.html`
 * 到达这里——浏览器栈与纯 HTTP 两条路径都是（后者由 miao 侧把「200 + text/html」改判成
 * 跳转页，见 miao 的 `web-download-redirect-page.md`）。
 *
 * 从页面里取出下载按钮重发，最多 `MAX_REDIRECT_HOPS` 跳；仍拿不到才把原因交回去。
 *
 * 过盾没过（`CHALLENGE_FAILED` / `CHALLENGE_TIMEOUT` / 落点是挑战页）也由这一层处置：
 * 销毁该站点会话后自己重来一次（`MAX_CHALLENGE_RETRIES`），不依赖 miao 侧的策略。
 */
export const miaoBrowserDownload: BinaryFetchProvider = async (url) => {
  const attempted = new Set<string>([url])
  let target = url
  let hops = 0
  let challengeRetries = 0

  /** 挑战没过：清场后还能不能再试一次 */
  const canRetryChallenge = (
    origin: string,
    trigger: 'challenge' | 'page',
    detail: Record<string, unknown>
  ): boolean => {
    if (challengeRetries >= MAX_CHALLENGE_RETRIES) return false
    challengeRetries += 1
    void destroyMiaoSession(origin)
    console.warn('[miao] 过盾未通过，销毁会话后重试一次', {
      ...detail,
      trigger,
      url: target,
      attempt: challengeRetries,
      maxRetries: MAX_CHALLENGE_RETRIES
    })
    return true
  }

  try {
    for (;;) {
      let file: WebDownloadResult
      try {
        file = await requestProxyDownload(target)
      } catch (error) {
        const page = redirectedPageOf(error)

        // 没有任何页面线索：过盾没过的错误可以自己清场重来，配置类错误直接失败
        if (!page) {
          if (
            isChallengeFailure(error) &&
            canRetryChallenge(target, 'challenge', {
              code: error instanceof ThunderApiError ? error.code : undefined
            })
          ) {
            continue
          }
          throw error
        }

        // 错误体可能只给落点 URL（老版本 miao / 页面过大没回源码）：按落点再取一次
        let resolved = page
        if (!resolved.html) resolved = (await pageFromLanding(resolved)) ?? resolved
        if (!resolved.html) {
          console.warn('[miao] 代下载落在页面但拿不到页面源码', { url: target, page: resolved.url })
          return { ok: false, reason: '过盾后落在页面，但没拿到页面源码（无法解析下载按钮）' }
        }

        const step = followPage(resolved, attempted, hops, target)
        if ('challenge' in step) {
          if (canRetryChallenge(resolved.url || target, 'page', { page: resolved.url })) continue
          return {
            ok: false,
            reason: `过盾后仍落在挑战页（已重试 ${MAX_CHALLENGE_RETRIES} 次，会话未通过验证）`
          }
        }
        if ('reason' in step) return { ok: false, reason: step.reason }
        target = step.next
        hops += 1
        continue
      }

      console.log('[miao] 代下载成功', {
        url: target,
        mode: file.mode,
        size: file.size,
        elapsedMs: file.elapsedMs,
        hops,
        challengeRetries
      })
      return { ok: true, ...toBinaryResult(file) }
    }
  } catch (error) {
    const reason = describeProxyError(error)
    console.warn('[miao] 代下载失败', { url: target, reason, error })
    if (isChallengeFailure(error)) void destroyMiaoSession(target)
    return { ok: false, reason }
  }
}

/** 通道失败 → 可展示给用户的一句话（进下载通知的「备注」行） */
export function describeProxyError(error: unknown): string {
  if (error instanceof ThunderTransportError) {
    return '无法连接 miao（未启动或未开启 REST 接口）'
  }
  if (error instanceof ThunderApiError) {
    switch (error.code) {
      case 'UNAUTHORIZED':
        return 'miao 启用了 token 鉴权，当前集成未配置 token'
      case 'WEB_DISABLED':
        return 'miao 未启用 web 能力（apiVersion 需 ≥ 3）'
      case 'WEB_HOST_WHITELIST_EMPTY':
        return 'miao 未配置站点白名单（fail-closed）'
      case 'WEB_HOST_NOT_ALLOWED':
        return '该站点不在 miao 的站点白名单内'
      case 'WEB_URL_INVALID':
        // fake_ip 是最常见的「配置看着没错却报错」：域名被本机代理的 fake-ip 接管
        return error.reason === 'fake_ip'
          ? '目标被解析到本机代理的 fake-ip，需在 miao 里开启「信任代理 fake-ip」'
          : `目标地址不被 miao 接受（${error.reason ?? '非法'}）`
      case 'COOKIE_EXPORT_DISABLED':
        return 'miao 关闭了过盾凭证导出'
      case 'SOLVER_UNAVAILABLE':
        return '过盾器未启动或地址不可达'
      case 'SOLVER_CHROME_MISSING':
        return '过盾器所在机器没有可用 Chrome'
      case 'WEB_BUSY':
        return '过盾任务繁忙'
      case 'WEB_RESPONSE_TOO_LARGE':
        return '目标文件超过 miao 的响应体上限'
      case 'CHALLENGE_TIMEOUT':
        return '过盾超时'
      case 'CHALLENGE_FAILED':
        return '过盾失败（拿回的仍是挑战页）'
      case 'WEB_REDIRECTED':
        // 正常路径已在通道内按页面里的下载按钮重试，走到这里是重试也没成或错误体没带 html
        return '浏览器打开了页面而不是下载文件（没有解析到可用的下载按钮）'
      default:
        return error.message || '调用 miao web 接口失败'
    }
  }
  return error instanceof Error ? error.message : String(error)
}

/** 日志用：把失败收成一行，不带 cookie */
export function summarizeProxyFailure(result: ProxyResult<unknown>): Record<string, unknown> {
  return result.ok ? { ok: true } : { ok: false, reason: result.reason }
}

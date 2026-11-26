// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ThunderApiError, ThunderTransportError } from '@hikyuu/miao'
import {
  describeProxyError,
  extractDownloadLinks,
  miaoBrowserDownload,
  miaoPageFetch
} from '@/download/miao-proxy.ts'
import { useConfigStore } from '@/store/config-store.ts'

/**
 * miao 代理通道：只关心「怎么调 miao、失败怎么说、失败后怎么清场」。
 * SDK 与服务地址都换成替身，真正的链路（guard / torrent）在各自的测试里验。
 */

const web = vi.hoisted(() => ({
  fetch: vi.fn<(url: string, options?: unknown) => Promise<unknown>>(),
  download: vi.fn<(url: string, options?: unknown) => Promise<unknown>>(),
  invalidate: vi.fn<(origin: string, options?: unknown) => Promise<void>>()
}))

vi.mock('@/download/miao-client.ts', () => ({
  createMiaoClient: () => ({
    web: { fetch: web.fetch, download: web.download, invalidate: web.invalidate }
  })
}))
vi.mock('@/store/config-store.ts', () => ({ useConfigStore: vi.fn<() => unknown>() }))

const BASE_URL = 'http://127.0.0.1:6427'

function fetched(overrides: Record<string, unknown> = {}) {
  return {
    url: 'https://onejav.com/torrent/abc',
    status: 200,
    html: '<html><body>ok</body></html>',
    contentType: 'text/html; charset=utf-8',
    userAgent: 'miao-ua',
    cookies: null,
    solved: false,
    cached: true,
    elapsedMs: 42,
    ...overrides
  }
}

function downloaded(overrides: Record<string, unknown> = {}) {
  return {
    url: 'https://file.onejav.com/a.torrent',
    status: 200,
    contentType: 'application/x-bittorrent',
    size: 5,
    base64: 'ZDM6YW5u',
    userAgent: 'miao-ua',
    cached: true,
    elapsedMs: 12,
    ...overrides
  }
}

beforeEach(() => {
  vi.mocked(useConfigStore).mockReturnValue({
    common: { miao: { savePath: 'L:\\Downloads', baseUrl: BASE_URL } }
  } as unknown as ReturnType<typeof useConfigStore>)
  web.fetch.mockReset()
  web.download.mockReset()
  web.invalidate.mockReset()
  web.invalidate.mockResolvedValue(undefined)
})

describe('miaoPageFetch', () => {
  it('成功：调 web.fetch，回 HTML 与状态', async () => {
    web.fetch.mockResolvedValue(fetched())

    const result = await miaoPageFetch('https://onejav.com/torrent/abc')

    expect(result).toEqual({
      ok: true,
      url: 'https://onejav.com/torrent/abc',
      status: 200,
      html: '<html><body>ok</body></html>',
      contentType: 'text/html; charset=utf-8'
    })
    expect(web.fetch).toHaveBeenCalledWith('https://onejav.com/torrent/abc', { timeoutMs: 150_000 })
  })

  it('挑战失败：销毁该 origin 的会话，且下一次请求不再被挡住', async () => {
    web.fetch
      .mockRejectedValueOnce(new ThunderApiError(502, 'CHALLENGE_FAILED', 'challenge'))
      .mockResolvedValueOnce(fetched())

    const first = await miaoPageFetch('https://onejav.com/a')
    expect(first).toEqual({ ok: false, reason: '过盾失败（拿回的仍是挑战页）' })
    expect(web.invalidate).toHaveBeenCalledWith('https://onejav.com', { timeoutMs: 5_000 })

    const second = await miaoPageFetch('https://onejav.com/b')
    expect(second.ok).toBe(true)
    expect(web.fetch).toHaveBeenCalledTimes(2)
  })

  it('过盾超时同样销毁会话', async () => {
    web.fetch.mockRejectedValue(new ThunderApiError(504, 'CHALLENGE_TIMEOUT', 'timeout'))

    const result = await miaoPageFetch('https://onejav.com/a')

    expect(result).toEqual({ ok: false, reason: '过盾超时' })
    expect(web.invalidate).toHaveBeenCalledWith('https://onejav.com', { timeoutMs: 5_000 })
  })

  it('代取回来仍是挑战页：结果原样回传，但销毁会话', async () => {
    web.fetch.mockResolvedValue(
      fetched({ status: 403, html: '<html><head><title>Just a moment...</title></head></html>' })
    )

    const result = await miaoPageFetch('https://onejav.com/torrent/a')

    expect(result.ok).toBe(true)
    expect(web.invalidate).toHaveBeenCalledWith('https://onejav.com', { timeoutMs: 5_000 })
  })

  it('配置类错误不销毁会话：改完白名单就能立刻重试', async () => {
    web.fetch
      .mockRejectedValueOnce(new ThunderApiError(403, 'WEB_HOST_NOT_ALLOWED', 'no'))
      .mockResolvedValueOnce(fetched())

    const first = await miaoPageFetch('https://onejav.com/a')
    expect(first).toEqual({ ok: false, reason: '该站点不在 miao 的站点白名单内' })
    expect(web.invalidate).not.toHaveBeenCalled()

    const second = await miaoPageFetch('https://onejav.com/a')
    expect(second.ok).toBe(true)
    expect(web.fetch).toHaveBeenCalledTimes(2)
  })

  it('miao 连不上：判为通道不可用，不销毁会话', async () => {
    web.fetch.mockRejectedValue(new ThunderTransportError('connect ECONNREFUSED'))

    const result = await miaoPageFetch('https://onejav.com/a')

    expect(result).toEqual({ ok: false, reason: '无法连接 miao（未启动或未开启 REST 接口）' })
    expect(web.invalidate).not.toHaveBeenCalled()
  })
})

describe('miaoBrowserDownload · auto 模式', () => {
  it('成功：调 web.download，让服务端自己选 http / browser', async () => {
    web.download.mockResolvedValue(downloaded())

    const result = await miaoBrowserDownload('https://file.onejav.com/a.torrent')

    expect(result).toMatchObject({ ok: true, size: 5, base64: 'ZDM6YW5u', status: 200 })
    // auto：先纯 HTTP，撞挑战由服务端降级到浏览器下载栈
    expect(web.download).toHaveBeenCalledWith('https://file.onejav.com/a.torrent', {
      mode: 'auto',
      maxBytes: 5 * 1024 * 1024,
      timeoutMs: 150_000
    })
  })

  it('文件超过上限：给出可读原因', async () => {
    web.download.mockRejectedValue(new ThunderApiError(502, 'WEB_RESPONSE_TOO_LARGE', 'too large'))

    const result = await miaoBrowserDownload('https://file.onejav.com/a.torrent')

    expect(result).toEqual({ ok: false, reason: '目标文件超过 miao 的响应体上限' })
  })

  it('挑战失败：销毁会话后在同一地址重试一次，成功就不再判失败', async () => {
    web.download
      .mockRejectedValueOnce(new ThunderApiError(502, 'CHALLENGE_FAILED', 'x'))
      .mockResolvedValueOnce(downloaded())

    const result = await miaoBrowserDownload('https://file.onejav.com/a.torrent')

    expect(result).toMatchObject({ ok: true, size: 5 })
    expect(web.invalidate).toHaveBeenCalledWith('https://file.onejav.com', { timeoutMs: 5_000 })
    expect(web.download).toHaveBeenCalledTimes(2)
    // 重试用的是同一个地址，不是换链接
    expect(web.download.mock.calls[1]?.[0]).toBe('https://file.onejav.com/a.torrent')
  })

  it('连续两次挑战失败：只重试一次，随后给出可读原因', async () => {
    web.download.mockRejectedValue(new ThunderApiError(502, 'CHALLENGE_FAILED', 'x'))

    const result = await miaoBrowserDownload('https://file.onejav.com/a.torrent')

    expect(result).toEqual({ ok: false, reason: '过盾失败（拿回的仍是挑战页）' })
    expect(web.download).toHaveBeenCalledTimes(2)
    expect(web.invalidate).toHaveBeenCalled()
  })

  it('配置类错误不重试：改完设置再说，别拿风控刷请求', async () => {
    web.download.mockRejectedValue(new ThunderApiError(502, 'SOLVER_UNAVAILABLE', 'x'))

    const result = await miaoBrowserDownload('https://file.onejav.com/a.torrent')

    expect(result).toEqual({ ok: false, reason: '过盾器未启动或地址不可达' })
    expect(web.download).toHaveBeenCalledTimes(1)
    expect(web.invalidate).not.toHaveBeenCalled()
  })
})

/** `WEB_REDIRECTED`：服务端回传落点详情页（`error.url` / `error.html`） */
function redirected(html: string, overrides: Record<string, unknown> = {}) {
  return new ThunderApiError(502, 'WEB_REDIRECTED', '浏览器打开了页面而不是下载文件', {
    error: {
      code: 'WEB_REDIRECTED',
      message: '浏览器打开了页面而不是下载文件',
      reason: 'redirected',
      url: 'https://onejav.com/torrent/fc2ppv4965813',
      html,
      contentType: 'text/html; charset=utf-8',
      status: 200,
      size: html.length,
      truncated: false,
      ...overrides
    }
  })
}

const OLD_TOKEN_LINK = 'https://file.onejav.com/torrents/abc/1/a.torrent?token=old'
const NEW_TOKEN_LINK = 'https://file.onejav.com/torrents/abc/2/a.torrent?token=new&d=1'

/** onejav 详情页：下载按钮带一次性 token，zip 与 torrent 并存 */
const DETAIL_HTML = `<html><body>
  <a title="Download .zip" href="https://file.onejav.com/torrents/abc/2/a.zip?token=new">zip</a>
  <a title="Download .torrent" href="${NEW_TOKEN_LINK.replace('&', '&amp;')}">torrent</a>
</body></html>`

describe('extractDownloadLinks', () => {
  it('按优先级取种子：.torrent 先于 .zip，绝对化并解开 &amp;', () => {
    expect(extractDownloadLinks(DETAIL_HTML, 'https://onejav.com/torrent/x')).toEqual([
      NEW_TOKEN_LINK,
      'https://file.onejav.com/torrents/abc/2/a.zip?token=new'
    ])
  })

  it('相对链接按落点页面绝对化；非 http(s) 与无 download 线索的链接不收', () => {
    const html = `
      <a href="/download/abc">dl</a>
      <a href="javascript:void(0)">js</a>
      <a href="#top">#</a>
      <a href="/torrent/other">别的种子页</a>`
    expect(extractDownloadLinks(html, 'https://onejav.com/torrent/x')).toEqual([
      'https://onejav.com/download/abc'
    ])
  })
})

describe('miaoBrowserDownload · 落在详情页（WEB_REDIRECTED）', () => {
  it('从详情页取下载按钮重发，成功后回种子字节', async () => {
    web.download
      .mockRejectedValueOnce(redirected(DETAIL_HTML))
      .mockResolvedValueOnce(downloaded({ url: NEW_TOKEN_LINK }))

    const result = await miaoBrowserDownload(OLD_TOKEN_LINK)

    expect(result).toMatchObject({ ok: true, size: 5, base64: 'ZDM6YW5u' })
    expect(web.download).toHaveBeenCalledTimes(2)
    expect(web.download.mock.calls[1]?.[0]).toBe(NEW_TOKEN_LINK)
    // 详情页是过盾成功的产物，不该销毁会话
    expect(web.invalidate).not.toHaveBeenCalled()
  })

  it('页面里没有下载按钮：不重试，给出可读原因', async () => {
    web.download.mockRejectedValue(redirected('<html><body><p>没有按钮</p></body></html>'))

    const result = await miaoBrowserDownload(OLD_TOKEN_LINK)

    expect(result).toEqual({ ok: false, reason: '过盾后落在详情页，页面里没有可用的下载按钮' })
    expect(web.download).toHaveBeenCalledTimes(1)
    expect(web.invalidate).not.toHaveBeenCalled()
  })

  it('页面被截断且没有按钮：原因里点明截断', async () => {
    web.download.mockRejectedValue(
      redirected('<html><body><a href="/x.tor', { truncated: true })
    )

    const result = await miaoBrowserDownload(OLD_TOKEN_LINK)

    expect(result).toMatchObject({ ok: false })
    expect((result as { reason: string }).reason).toContain('被截断')
  })

  it('落点是挑战页：销毁会话后重来一次，成功就继续下载', async () => {
    web.download
      .mockRejectedValueOnce(
        redirected('<html><head><title>Just a moment...</title></head></html>', { status: 403 })
      )
      .mockResolvedValueOnce(downloaded())

    const result = await miaoBrowserDownload(OLD_TOKEN_LINK)

    expect(result).toMatchObject({ ok: true, size: 5 })
    expect(web.download).toHaveBeenCalledTimes(2)
    // 挑战页的 cookie 会污染缓存，重试前必须先清掉这份会话
    expect(web.invalidate).toHaveBeenCalledWith('https://onejav.com', { timeoutMs: 5_000 })
    // 重试同一个地址，不拿挑战页当详情页去解析
    expect(web.download.mock.calls[1]?.[0]).toBe(OLD_TOKEN_LINK)
  })

  it('连续落在挑战页：只重试一次，原因里写明已重试', async () => {
    web.download.mockRejectedValue(
      redirected('<html><head><title>Just a moment...</title></head></html>', { status: 403 })
    )

    const result = await miaoBrowserDownload(OLD_TOKEN_LINK)

    expect(result).toMatchObject({ ok: false })
    expect((result as { reason: string }).reason).toContain('挑战页')
    expect((result as { reason: string }).reason).toContain('已重试 1 次')
    expect(web.download).toHaveBeenCalledTimes(2)
    expect(web.invalidate).toHaveBeenCalledWith('https://onejav.com', { timeoutMs: 5_000 })
  })

  it('连续跳转：最多跟 2 跳，第三页仍无进展就放弃', async () => {
    web.download
      .mockRejectedValueOnce(redirected('<a href="https://file.onejav.com/t2.torrent">a</a>'))
      .mockRejectedValueOnce(redirected('<a href="https://file.onejav.com/t3.torrent">b</a>'))
      .mockRejectedValueOnce(redirected('<a href="https://file.onejav.com/t4.torrent">c</a>'))

    const result = await miaoBrowserDownload(OLD_TOKEN_LINK)

    expect(result).toMatchObject({ ok: false })
    expect((result as { reason: string }).reason).toContain('连续 2 次')
    // 原链接 + 两跳
    expect(web.download).toHaveBeenCalledTimes(3)
  })

  it('详情页把原链接又给了回来：不原地重试（防成环）', async () => {
    web.download.mockRejectedValue(
      redirected(`<a href="${OLD_TOKEN_LINK.replace('&', '&amp;')}">同名链接</a>`)
    )

    const result = await miaoBrowserDownload(OLD_TOKEN_LINK)

    expect(result).toEqual({ ok: false, reason: '过盾后落在详情页，页面里没有可用的下载按钮' })
    expect(web.download).toHaveBeenCalledTimes(1)
  })

  it('老版 miao 把字段套在 error.details 里：同样能解析并重试', async () => {
    web.download
      .mockRejectedValueOnce(
        new ThunderApiError(502, 'WEB_REDIRECTED', '浏览器打开了页面而不是下载文件', {
          error: {
            code: 'WEB_REDIRECTED',
            message: '浏览器打开了页面而不是下载文件',
            reason: 'redirected',
            details: {
              url: 'https://onejav.com/torrent/fc2ppv4965813',
              html: DETAIL_HTML,
              contentType: 'text/html',
              status: 200,
              size: 13438,
              truncated: false
            }
          }
        })
      )
      .mockResolvedValueOnce(downloaded({ url: NEW_TOKEN_LINK }))

    const result = await miaoBrowserDownload(OLD_TOKEN_LINK)

    expect(result).toMatchObject({ ok: true, size: 5 })
    expect(web.download.mock.calls[1]?.[0]).toBe(NEW_TOKEN_LINK)
  })

  it('错误体只给了落点 URL：按落点取一次页面再解析', async () => {
    web.download
      .mockRejectedValueOnce(redirected(''))
      .mockResolvedValueOnce(downloaded({ url: NEW_TOKEN_LINK }))
    web.fetch.mockResolvedValue(fetched({ url: 'https://onejav.com/torrent/fc2ppv4965813', html: DETAIL_HTML }))

    const result = await miaoBrowserDownload(OLD_TOKEN_LINK)

    expect(result).toMatchObject({ ok: true, size: 5 })
    expect(web.fetch).toHaveBeenCalledWith('https://onejav.com/torrent/fc2ppv4965813', {
      timeoutMs: 150_000
    })
    expect(web.download.mock.calls[1]?.[0]).toBe(NEW_TOKEN_LINK)
  })

  it('页面里没有 <a>，按钮由 meta refresh 跳转：也认得出来', async () => {
    const metaPage = `<html><head><meta http-equiv="refresh" content="0; url=${NEW_TOKEN_LINK}"></head></html>`
    web.download
      .mockRejectedValueOnce(redirected(metaPage))
      .mockResolvedValueOnce(downloaded({ url: NEW_TOKEN_LINK }))

    const result = await miaoBrowserDownload(OLD_TOKEN_LINK)

    expect(result).toMatchObject({ ok: true, size: 5 })
    expect(web.download.mock.calls[1]?.[0]).toBe(NEW_TOKEN_LINK)
  })

  it('按钮由 onclick 里的 window.open 触发：也认得出来', async () => {
    const clickPage = `<html><body><button onclick="window.open('${NEW_TOKEN_LINK}')">下载</button></body></html>`
    web.download
      .mockRejectedValueOnce(redirected(clickPage))
      .mockResolvedValueOnce(downloaded({ url: NEW_TOKEN_LINK }))

    const result = await miaoBrowserDownload(OLD_TOKEN_LINK)

    expect(result).toMatchObject({ ok: true, size: 5 })
    expect(web.download.mock.calls[1]?.[0]).toBe(NEW_TOKEN_LINK)
  })
})

describe('describeProxyError', () => {
  it('过盾器相关的错误码各自给一句可操作的提示', () => {
    expect(describeProxyError(new ThunderApiError(502, 'SOLVER_UNAVAILABLE', 'x'))).toBe(
      '过盾器未启动或地址不可达'
    )
    expect(describeProxyError(new ThunderApiError(503, 'SOLVER_CHROME_MISSING', 'x'))).toContain('Chrome')
    expect(describeProxyError(new ThunderApiError(403, 'WEB_DISABLED', 'x'))).toContain('web 能力')
    expect(describeProxyError(new ThunderApiError(401, 'UNAUTHORIZED', 'x'))).toContain('token')
    expect(describeProxyError(new ThunderApiError(403, 'COOKIE_EXPORT_DISABLED', 'x'))).toContain('凭证导出')
  })

  it('fake-ip 被拒时给出可操作的提示，而不是只回 reason 原文', () => {
    expect(
      describeProxyError(new ThunderApiError(400, 'WEB_URL_INVALID', 'x', undefined, 'fake_ip'))
    ).toContain('信任代理 fake-ip')
    expect(
      describeProxyError(new ThunderApiError(400, 'WEB_URL_INVALID', 'x', undefined, 'scheme'))
    ).toBe('目标地址不被 miao 接受（scheme）')
  })

  it('未知错误退回原始消息', () => {
    expect(describeProxyError(new Error('boom'))).toBe('boom')
    expect(describeProxyError('str')).toBe('str')
  })
})

/**
 * javdb.com HTTP 客户端：cookie 管理 + 限速 + 登录态自检。
 *
 * 只依赖 Node 18+ 内置的 fetch，没有第三方运行时依赖。
 */

import { readFile, writeFile } from 'node:fs/promises';

import { CookieJar, type StoredCookie } from './cookies.js';
import type { CaptchaImage, HtmlResponse } from './types.js';

export const DEFAULT_BASE_URL = 'https://javdb.com';

export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36';

/** 登录态探测路径：匿名访问会 302 到 /login。 */
export const PROFILE_PATH = '/users/profile';

export interface JavdbClientOptions {
  baseUrl?: string;
  userAgent?: string;
  acceptLanguage?: string;
  /** 两次请求之间的最小间隔，默认 1200ms。 */
  minIntervalMs?: number;
  /** 单次请求超时，默认 30000ms。 */
  timeoutMs?: number;
  /** 便于替换实现（例如在测试环境注入假 fetch）。 */
  fetchImpl?: typeof fetch;
}

/** 与 fetch 的 redirect 取值一致，单独定义以免依赖 DOM lib。 */
export type RedirectMode = 'error' | 'follow' | 'manual';

export interface RequestOptions {
  /** 默认 follow；登录 POST 与登录态探测需要 manual。 */
  redirect?: RedirectMode;
}

function absoluteUrl(baseUrl: string, pathOrUrl: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  return baseUrl + (pathOrUrl.startsWith('/') ? pathOrUrl : '/' + pathOrUrl);
}

function setCookiesOf(response: Response): string[] {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headers.getSetCookie === 'function') return headers.getSetCookie();
  const single = response.headers.get('set-cookie');
  return single ? [single] : [];
}

async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    /* 已结束或不可取消，忽略 */
  }
}

export class JavdbClient {
  readonly baseUrl: string;
  readonly jar: CookieJar;

  private readonly userAgent: string;
  private readonly acceptLanguage: string;
  private readonly minIntervalMs: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private lastRequestAt = 0;

  constructor(options: JavdbClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.acceptLanguage = options.acceptLanguage ?? 'zh-CN,zh;q=0.9';
    this.minIntervalMs = options.minIntervalMs ?? 1200;
    this.timeoutMs = options.timeoutMs ?? 30000;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.jar = new CookieJar();
  }

  /** 当前 cookie jar 中的 cookie 数。 */
  get cookieCount(): number {
    return this.jar.size;
  }

  get cookieHeader(): string {
    return this.jar.headerFor(this.baseUrl + '/');
  }

  /** 把 cookie 持久化成 JSON（明文凭证，注意文件权限）。 */
  async saveCookies(file: string): Promise<void> {
    await writeFile(file, JSON.stringify(this.jar.toJSON(), null, 2), { encoding: 'utf-8', mode: 0o600 });
  }

  /** 从 JSON 恢复 cookie。 */
  async loadCookies(file: string): Promise<void> {
    const raw = await readFile(file, 'utf-8');
    const items = JSON.parse(raw) as StoredCookie[];
    for (const item of items) {
      if (!item || !item.name) continue;
      this.jar.setCookie(
        `${item.name}=${item.value}; Domain=${item.domain || 'javdb.com'}; Path=${item.path || '/'}`,
        this.baseUrl + '/',
      );
    }
  }

  /** 发一个请求，自动带上 cookie 与默认头。 */
  async request(pathOrUrl: string, init: RequestInit = {}, options: RequestOptions = {}): Promise<Response> {
    const url = absoluteUrl(this.baseUrl, pathOrUrl);
    await this.throttle();

    const headers = new Headers(init.headers);
    if (!headers.has('User-Agent')) headers.set('User-Agent', this.userAgent);
    if (!headers.has('Accept')) {
      headers.set('Accept', 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8');
    }
    if (!headers.has('Accept-Language')) headers.set('Accept-Language', this.acceptLanguage);

    const cookie = this.jar.headerFor(url);
    if (cookie) headers.set('Cookie', cookie);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(url, {
        ...init,
        headers,
        redirect: options.redirect ?? 'follow',
        signal: init.signal ?? controller.signal,
      });
      const setCookies = setCookiesOf(response);
      if (setCookies.length > 0) this.jar.setFromResponse(setCookies, url);
      return response;
    } finally {
      clearTimeout(timer);
      this.lastRequestAt = Date.now();
    }
  }

  /** 取一页 HTML。 */
  async getHtml(pathOrUrl: string, init: RequestInit = {}): Promise<HtmlResponse> {
    const response = await this.request(pathOrUrl, init);
    return { status: response.status, url: response.url, html: await response.text() };
  }

  /**
   * 登录态判定：/users/profile 返回 200 才算已登录。
   *
   * 必须用 redirect: 'manual'，否则匿名请求会被跟到 /login 并拿到 200。
   */
  async isLoggedIn(): Promise<boolean> {
    const response = await this.request(PROFILE_PATH, { method: 'GET' }, { redirect: 'manual' });
    const status = response.status;
    await discard(response);
    return status === 200;
  }

  /** 拉一张登录验证码。 */
  async fetchCaptcha(): Promise<CaptchaImage> {
    const response = await this.request(`/rucaptcha/?t=${Date.now()}`, { method: 'GET' });
    if (!response.ok) {
      throw new Error(`验证码接口异常: HTTP ${response.status}`);
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    return { image: buffer, contentType: response.headers.get('content-type') ?? 'image/gif' };
  }

  private async throttle(): Promise<void> {
    if (this.minIntervalMs <= 0) return;
    const wait = this.lastRequestAt + this.minIntervalMs - Date.now();
    if (wait > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, wait));
    }
  }
}

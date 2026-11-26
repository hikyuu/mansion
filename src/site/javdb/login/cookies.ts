/**
 * 极简 cookie jar：单域名场景够用，不引入第三方依赖。
 *
 * 只实现 RFC 6265 中与本站相关的部分：Domain / Path / Expires / Max-Age /
 * Secure / HttpOnly，已过期的条目直接丢弃。
 */

export interface StoredCookie {
  name: string;
  value: string;
  /** 小写，不带前导点，例如 javdb.com */
  domain: string;
  path: string;
  /** 毫秒时间戳；undefined 表示会话 cookie */
  expires?: number;
  httpOnly?: boolean;
  secure?: boolean;
}

function hostnameOf(url: string): string {
  return new URL(url).hostname.toLowerCase();
}

function pathnameOf(url: string): string {
  const path = new URL(url).pathname;
  return path.length > 0 ? path : '/';
}

function domainMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith('.' + domain);
}

function pathMatches(requestPath: string, cookiePath: string): boolean {
  if (requestPath === cookiePath) return true;
  if (!requestPath.startsWith(cookiePath)) return false;
  return cookiePath.endsWith('/') || requestPath.charAt(cookiePath.length) === '/';
}

export class CookieJar {
  private readonly store = new Map<string, StoredCookie>();

  private static key(cookie: StoredCookie): string {
    return `${cookie.domain}|${cookie.path}|${cookie.name}`;
  }

  /** 解析一批 Set-Cookie 头。 */
  setFromResponse(setCookieValues: string[], requestUrl: string): void {
    for (const raw of setCookieValues) {
      this.setCookie(raw, requestUrl);
    }
  }

  /** 解析单条 Set-Cookie 头。 */
  setCookie(raw: string, requestUrl: string): void {
    const parts = raw.split(';').map((part) => part.trim());
    const pair = parts.shift();
    if (!pair) return;

    const eq = pair.indexOf('=');
    if (eq <= 0) return;

    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (!name) return;

    let domain = hostnameOf(requestUrl);
    let path = pathnameOf(requestUrl);
    let expires: number | undefined;
    let httpOnly: boolean | undefined;
    let secure: boolean | undefined;

    for (const attr of parts) {
      const index = attr.indexOf('=');
      const key = (index === -1 ? attr : attr.slice(0, index)).trim().toLowerCase();
      const val = index === -1 ? '' : attr.slice(index + 1).trim();

      switch (key) {
        case 'domain':
          if (val) domain = val.replace(/^\./, '').toLowerCase();
          break;
        case 'path':
          if (val) path = val;
          break;
        case 'max-age': {
          const seconds = Number(val);
          if (Number.isFinite(seconds)) expires = Date.now() + seconds * 1000;
          break;
        }
        case 'expires': {
          const when = Date.parse(val);
          if (!Number.isNaN(when)) expires = when;
          break;
        }
        case 'httponly':
          httpOnly = true;
          break;
        case 'secure':
          secure = true;
          break;
        default:
          break;
      }
    }

    const cookie: StoredCookie = { name, value, domain, path, expires, httpOnly, secure };
    if (typeof expires === 'number' && expires <= Date.now()) {
      this.store.delete(CookieJar.key(cookie));
      return;
    }
    this.store.set(CookieJar.key(cookie), cookie);
  }

  /** 生成发往指定 URL 的 Cookie 请求头，无匹配项时返回空串。 */
  headerFor(url: string): string {
    const host = hostnameOf(url);
    const path = pathnameOf(url);
    const now = Date.now();
    const picked: StoredCookie[] = [];

    for (const cookie of this.store.values()) {
      if (typeof cookie.expires === 'number' && cookie.expires <= now) {
        this.store.delete(CookieJar.key(cookie));
        continue;
      }
      if (!domainMatches(host, cookie.domain)) continue;
      if (!pathMatches(path, cookie.path)) continue;
      picked.push(cookie);
    }

    picked.sort((a, b) => b.path.length - a.path.length);
    return picked.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
  }

  /** 按名字取值，方便调试。 */
  get(name: string): string | undefined {
    for (const cookie of this.store.values()) {
      if (cookie.name === name) return cookie.value;
    }
    return undefined;
  }

  has(name: string): boolean {
    return this.get(name) !== undefined;
  }

  get size(): number {
    return this.store.size;
  }

  toJSON(): StoredCookie[] {
    return [...this.store.values()];
  }

  static fromJSON(items: StoredCookie[]): CookieJar {
    const jar = new CookieJar();
    for (const item of items) {
      if (!item || !item.name || !item.domain) continue;
      jar.store.set(CookieJar.key(item), { ...item, path: item.path || '/' });
    }
    return jar;
  }

  clear(): void {
    this.store.clear();
  }
}

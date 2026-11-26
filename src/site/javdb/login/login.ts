/**
 * 纯 HTTP 登录 javdb：/login -> /rucaptcha/ -> POST /user_sessions。
 *
 * 关键约束（均来自实测，见 docs/javdb-client.md）：
 * 1. POST 必须带 `X-CSRF-Token` 请求头，只带隐藏域会被静默 302 回 /login；
 * 2. 验证码单次有效，所以只在识别结果形如 5 个字母时才提交；
 * 3. 302 -> /login 是 CSRF 失败或限流信号，必须停手；
 * 4. 校验顺序是 CSRF -> 验证码 -> 账号密码，验证码错时不暴露账号是否存在。
 */

import type { JavdbClient } from './client.js';
import type { CaptchaSolver, LoginOptions, LoginResult } from './types.js';

const CODE_PATTERN = /^[A-Za-z]{5}$/;
const TOKEN_PATTERN = /name="authenticity_token" value="([^"]+)"/;
const META_PATTERN = /<meta name="csrf-token" content="([^"]+)"/;
const MESSAGE_PATTERN = /<div class="message-header">(.*?)<\/div>/s;

function textOf(html: string, pattern: RegExp): string | undefined {
  const match = pattern.exec(html);
  return match?.[1]?.trim();
}

function stripTags(fragment: string): string {
  return fragment.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function isRootLocation(location: string, baseUrl: string): boolean {
  if (!location) return false;
  try {
    const resolved = new URL(location, baseUrl);
    return resolved.pathname === '/' || resolved.pathname === '';
  } catch {
    return false;
  }
}

/** 本地反复拉图，直到识别出合法结果；不会提交不合格的猜测。 */
async function acquireCaptcha(
  client: JavdbClient,
  solveCaptcha: CaptchaSolver,
  maxFetches: number,
): Promise<string | undefined> {
  for (let attempt = 1; attempt <= maxFetches; attempt += 1) {
    const captcha = await client.fetchCaptcha();
    let guess = '';
    try {
      guess = (await solveCaptcha(captcha.image, captcha.contentType)).trim();
    } catch {
      guess = '';
    }
    if (CODE_PATTERN.test(guess)) return guess;
  }
  return undefined;
}

export async function loginWithPassword(client: JavdbClient, options: LoginOptions): Promise<LoginResult> {
  const maxAttempts = options.maxAttempts ?? 3;
  const maxCaptchaFetches = options.maxCaptchaFetches ?? 8;
  const remember = options.remember ?? true;
  const { username, password } = options.credentials;

  if (!username || !password) {
    return { ok: false, attempts: 0, reason: 'credentials', message: '账号或密码为空' };
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const page = await client.request('/login', { method: 'GET' });
    const html = await page.text();
    const token = textOf(html, TOKEN_PATTERN);
    const meta = textOf(html, META_PATTERN);
    if (!token || !meta) {
      return { ok: false, attempts: attempt, reason: 'csrf', message: '登录页缺少 CSRF token' };
    }

    const guess = await acquireCaptcha(client, options.solveCaptcha, maxCaptchaFetches);
    if (!guess) {
      return {
        ok: false,
        attempts: attempt,
        reason: 'captcha',
        message: `${maxCaptchaFetches} 张验证码都没识别出合法结果`,
      };
    }

    const body = new URLSearchParams({
      authenticity_token: token,
      email: username,
      password,
      _rucaptcha: guess,
      ...(remember ? { remember: '1' } : {}),
      commit: '登入',
    });

    const response = await client.request(
      '/user_sessions',
      {
        method: 'POST',
        body,
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: client.baseUrl,
          Referer: `${client.baseUrl}/login`,
          'X-CSRF-Token': meta,
        },
      },
      { redirect: 'manual' },
    );

    if (response.status === 302) {
      const location = response.headers.get('location') ?? '';
      await response.body?.cancel();
      if (isRootLocation(location, client.baseUrl)) {
        return { ok: true, attempts: attempt };
      }
      return {
        ok: false,
        attempts: attempt,
        reason: 'throttled',
        message: `302 -> ${location}（CSRF 失败或触发限流，停止重试）`,
      };
    }

    const text = await response.text();
    const message = textOf(text, MESSAGE_PATTERN);
    if (message && message.includes('驗證碼')) {
      continue;
    }
    if (message) {
      return { ok: false, attempts: attempt, reason: 'credentials', message: stripTags(message) };
    }
    return { ok: false, attempts: attempt, message: `HTTP ${response.status}，无提示` };
  }

  return { ok: false, attempts: maxAttempts, reason: 'captcha', message: `连续 ${maxAttempts} 次未通过验证码` };
}

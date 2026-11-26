/**
 * 登录全链路联调（不是单元测试）：
 *   /login -> /rucaptcha -> OCR 服务 -> POST /user_sessions -> 保存 cookie -> 自检
 *
 * 使用全新的 cookie jar（不复用旧会话），因此会真实登录一次。
 * 运行：
 *   npm run build && JAVDB_USER=xxx JAVDB_PASS=xxx node dist/live-login.js
 */

import { copyFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { JavdbClient, createHttpCaptchaSolver, loginWithPassword } from './index.js';

const cookieFile = join(process.env.USERPROFILE ?? homedir(), '.javdb_cookies.json');

function titleOf(html: string): string {
  const match = /<title>(.*?)<\/title>/s.exec(html);
  return match?.[1]?.trim().slice(0, 60) ?? '(no title)';
}

async function main(): Promise<void> {
  const username = process.env.JAVDB_USER ?? '';
  const password = process.env.JAVDB_PASS ?? '';
  if (!username || !password) {
    console.error('缺少 JAVDB_USER / JAVDB_PASS 环境变量');
    process.exitCode = 1;
    return;
  }

  try {
    await copyFile(cookieFile, cookieFile + '.bak');
    console.log(`[backup] 旧 cookie 已备份到 ${cookieFile}.bak`);
  } catch {
    console.log('[backup] 没有旧 cookie，跳过备份');
  }

  const client = new JavdbClient();
  const started = Date.now();
  const result = await loginWithPassword(client, {
    credentials: { username, password },
    solveCaptcha: createHttpCaptchaSolver({ length: 5, charset: 'letters' }),
    maxAttempts: 3,
    remember: true,
  });
  console.log(`[login] ${JSON.stringify(result)}  用时 ${Date.now() - started}ms`);
  if (!result.ok) {
    console.error('[login] 失败，保留旧 cookie 未覆盖');
    process.exitCode = 1;
    return;
  }

  await client.saveCookies(cookieFile);
  console.log(`[cookie] 已写入 ${cookieFile}（${client.cookieCount} 条）`);

  const names = ['_jdb_session', 'remember_me_token', 'locale', 'theme', 'list_mode', '_rucaptcha_session_id'];
  console.log('[cookie] 命中:', names.filter((n) => client.jar.has(n)).join(', '));

  const logged = await client.isLoggedIn();
  console.log(`[check] isLoggedIn=${logged}`);

  const home = await client.getHtml('/');
  console.log(`[page] / HTTP ${home.status} ${home.html.length} 字符 ${titleOf(home.html)}`);
  console.log(`[page] 含「登出」: ${home.html.includes('登出')}`);
}

main().catch((error: unknown) => {
  console.error('[fatal]', error);
  process.exitCode = 1;
});

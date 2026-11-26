/**
 * 用法示例（不是测试）。
 *
 * 运行：
 *   JAVDB_USER=your@mail JAVDB_PASS=*** npx tsx src/example.ts
 *
 * 账号密码也可以从 Windows 凭据管理器取，在 shell 里先读出来再注入环境变量：
 *   eval "$(python tools/cred_store.py get --service javdb --show | awk -F': ' '/username|password/{print (NR==1?"export JAVDB_USER=":"export JAVDB_PASS=")$2}')"
 */

import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';

import { JavdbClient, createHttpCaptchaSolver, loginWithPassword, type CaptchaSolver } from './index.js';

/**
 * 人工识别验证码：把图片存到临时目录并打路径，你打开看 5 位字母后输入。
 * 想自动化就换成 tesseract.js / ddddocr 服务，接口签名一致。
 */
function humanSolver(): CaptchaSolver {
  return async (image, contentType) => {
    const ext = contentType.includes('gif') ? 'gif' : 'png';
    const file = join(tmpdir(), `javdb-captcha-${Date.now()}.${ext}`);
    await writeFile(file, image);

    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      console.log(`验证码已保存: ${file}`);
      const answer = await rl.question('输入图中的 5 位字母: ');
      return answer.trim();
    } finally {
      rl.close();
    }
  };
}

async function main(): Promise<void> {
  const username = process.env.JAVDB_USER ?? '';
  const password = process.env.JAVDB_PASS ?? '';
  const cookieFile = join(process.env.USERPROFILE ?? process.env.HOME ?? '.', '.javdb_cookies.json');

  const client = new JavdbClient();

  try {
    await client.loadCookies(cookieFile);
    console.log(`已载入 cookie: ${cookieFile}（${client.cookieCount} 条）`);
  } catch {
    console.log('没有现成 cookie，准备登录');
  }

  if (!(await client.isLoggedIn())) {
    console.log('当前不是登录态，开始登录');
    // 有本地 OCR 服务就用它，否则退回人工识别
    const solver: CaptchaSolver = process.env.OCR_URL
      ? createHttpCaptchaSolver({ url: process.env.OCR_URL, length: 5, charset: 'letters' })
      : humanSolver();
    const result = await loginWithPassword(client, {
      credentials: { username, password },
      solveCaptcha: solver,
      maxAttempts: 3,
    });
    if (!result.ok) {
      console.error('登录失败:', result.reason, result.message ?? '');
      process.exitCode = 1;
      return;
    }
    console.log(`登录成功（第 ${result.attempts} 次）`);
    await client.saveCookies(cookieFile);
  }

  const page = await client.getHtml('/v/0ea9Pk');
  console.log(`详情页 HTTP ${page.status}，${page.html.length} 字符`);
}

main().catch((error: unknown) => {
  console.error('未捕获错误:', error);
  process.exitCode = 1;
});

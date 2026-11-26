/**
 * 联调检查（手动运行，不是单元测试）：
 *   1. 载入已保存 cookie，判断登录态
 *   2. 抓首页与详情页，打印状态码/体积/标题
 *   3. 调用本地 OCR 服务，验证 HTTP 适配层与 length 参数
 *
 * 运行：
 *   npm run build && node dist/live-check.js
 */

import { readFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { JavdbClient, createHttpCaptchaSolver, recognizeCaptcha } from './index.js';

const cookieFile = join(process.env.USERPROFILE ?? homedir(), '.javdb_cookies.json');
const sampleCaptcha = join(process.env.TEMP ?? tmpdir(), 'cap_test_1.png');

function titleOf(html: string): string {
  const match = /<title>(.*?)<\/title>/s.exec(html);
  return match?.[1]?.trim().slice(0, 60) ?? '(no title)';
}

async function main(): Promise<void> {
  const client = new JavdbClient();

  try {
    await client.loadCookies(cookieFile);
    console.log(`[cookie] 载入 ${client.cookieCount} 条: ${cookieFile}`);
  } catch {
    console.log(`[cookie] 没有可用的 ${cookieFile}，将以匿名身份继续`);
  }

  const started = Date.now();
  const logged = await client.isLoggedIn();
  console.log(`[login] isLoggedIn=${logged} (${Date.now() - started}ms)`);

  const home = await client.getHtml('/');
  console.log(`[page] /        HTTP ${home.status}  ${home.html.length} 字符  ${titleOf(home.html)}`);

  const detail = await client.getHtml('/v/0ea9Pk');
  console.log(`[page] /v/0ea9Pk HTTP ${detail.status}  ${detail.html.length} 字符  ${titleOf(detail.html)}`);

  const image = await readFile(sampleCaptcha);
  const detailOcr = await recognizeCaptcha(image, 'image/png', { length: 5, charset: 'letters' });
  console.log(`[ocr]  best=${JSON.stringify(detailOcr.best)} 候选数=${detailOcr.candidates.length}`);

  const solver = createHttpCaptchaSolver({ length: 5, charset: 'letters' });
  const worst = await recognizeCaptcha(image, 'image/png', { length: 9, charset: 'letters' });
  const mismatchSolver = createHttpCaptchaSolver({ length: 9, charset: 'letters' });
  console.log(`[ocr]  length=9 实际 best=${JSON.stringify(worst.best)}`);
  console.log(`[ocr]  solver(length=5) -> ${JSON.stringify(await solver(image, 'image/png'))}`);
  console.log(`[ocr]  solver(length=9) -> ${JSON.stringify(await mismatchSolver(image, 'image/png'))}（长度不符应为空串）`);
}

main().catch((error: unknown) => {
  console.error('[fatal]', error);
  process.exitCode = 1;
});

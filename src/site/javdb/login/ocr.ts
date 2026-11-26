/**
 * 调用本地 ddddocr HTTP 服务（tools/ocr-service/server.py）的适配层。
 *
 * 服务端支持的关键参数：
 *   length   期望字符数，用于给候选结果排序与过滤
 *   charset  digits / lower / upper / letters / alnum，或自定义字符集合
 *   variants all 或 raw,gray2x,bin170,bin140 的子集
 */

import type { CaptchaSolver } from './types.js';

export const DEFAULT_OCR_URL = 'http://127.0.0.1:8192';

export interface OcrCandidate {
  text: string;
  confidence: number;
  variant: string;
  lengthMatch: boolean;
  error?: string;
}

export interface OcrResponse {
  ok: boolean;
  length: number;
  best: OcrCandidate | null;
  candidates: OcrCandidate[];
  error?: string;
}

export interface HttpOcrOptions {
  /** 服务地址，默认 http://127.0.0.1:8192 */
  url?: string;
  /** 期望字符数，默认 5；0 表示不限制 */
  length?: number;
  /** 字符集限制，默认 letters */
  charset?: string;
  /** 预处理子集，例如 'bin170,bin140'；默认全部 */
  variants?: string;
  timeoutMs?: number;
  /** 服务端设置了 OCR_TOKEN 时必填 */
  apiKey?: string;
  /** 长度不匹配时是否仍然返回文本，默认 false（让调用方换图重试） */
  acceptLengthMismatch?: boolean;
}

/** 服务端用 snake_case（length_match），这里统一转成 camelCase 再对外暴露。 */
interface RawCandidate {
  text?: string;
  confidence?: number;
  variant?: string;
  length_match?: boolean;
  lengthMatch?: boolean;
  error?: string;
}

interface RawResponse {
  ok?: boolean;
  length?: number;
  best?: RawCandidate | null;
  candidates?: RawCandidate[];
  error?: string;
}

function toCandidate(raw: RawCandidate): OcrCandidate {
  const candidate: OcrCandidate = {
    text: raw.text ?? '',
    confidence: raw.confidence ?? 0,
    variant: raw.variant ?? '',
    lengthMatch: raw.lengthMatch ?? raw.length_match ?? false,
  };
  if (raw.error) candidate.error = raw.error;
  return candidate;
}

function normalize(payload: RawResponse, fallbackLength: number): OcrResponse {
  return {
    ok: payload.ok ?? false,
    length: payload.length ?? fallbackLength,
    best: payload.best ? toCandidate(payload.best) : null,
    candidates: (payload.candidates ?? []).map(toCandidate),
    ...(payload.error ? { error: payload.error } : {}),
  };
}

function buildUrl(options: HttpOcrOptions): string {
  const base = (options.url ?? DEFAULT_OCR_URL).replace(/\/+$/, '');
  const params = new URLSearchParams();
  params.set('length', String(options.length ?? 5));
  if (options.charset) params.set('charset', options.charset);
  if (options.variants) params.set('variants', options.variants);
  return `${base}/ocr?${params.toString()}`;
}

/** 直接把图片丢给 OCR 服务，拿到完整候选列表。 */
export async function recognizeCaptcha(
  image: Buffer,
  contentType: string,
  options: HttpOcrOptions = {},
): Promise<OcrResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 20000);
  const headers: Record<string, string> = { 'Content-Type': contentType || 'image/png' };
  if (options.apiKey) headers['X-Api-Key'] = options.apiKey;

  try {
    const response = await fetch(buildUrl(options), {
      method: 'POST',
      // 复制一份：Buffer 被 fetch 消费后再复用会抛错，调用方往往会在重试里复用同一张图
      body: new Uint8Array(image),
      headers,
      signal: controller.signal,
    });
    const payload = (await response.json()) as RawResponse;
    const normalized = normalize(payload, options.length ?? 5);
    if (!response.ok) {
      return {
        ok: false,
        length: normalized.length,
        best: null,
        candidates: [],
        error: normalized.error ?? `HTTP ${response.status}`,
      };
    }
    return normalized;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, length: options.length ?? 5, best: null, candidates: [], error: message };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 生成可直接交给 loginWithPassword 的验证码回调。
 *
 * 长度不匹配时返回空串，登录流程会据此重新拉图，而不是白提交一次。
 */
export function createHttpCaptchaSolver(options: HttpOcrOptions = {}): CaptchaSolver {
  return async (image, contentType) => {
    const result = await recognizeCaptcha(image, contentType, options);
    const best = result.best;
    if (!best || !best.text) return '';
    if (!best.lengthMatch && !options.acceptLengthMismatch) return '';
    return best.text;
  };
}

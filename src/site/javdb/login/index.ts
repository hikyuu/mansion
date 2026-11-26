/** 包入口。 */

export { CookieJar, type StoredCookie } from './cookies.js';
export {
  JavdbClient,
  DEFAULT_BASE_URL,
  DEFAULT_USER_AGENT,
  PROFILE_PATH,
  type JavdbClientOptions,
  type RequestOptions,
} from './client.js';
export { loginWithPassword } from './login.js';
export {
  DEFAULT_OCR_URL,
  createHttpCaptchaSolver,
  recognizeCaptcha,
  type HttpOcrOptions,
  type OcrCandidate,
  type OcrResponse,
} from './ocr.js';
export type {
  CaptchaImage,
  CaptchaSolver,
  HtmlResponse,
  LoginCredentials,
  LoginFailureReason,
  LoginOptions,
  LoginResult,
} from './types.js';

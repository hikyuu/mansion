/** 公开类型定义。 */

export interface LoginCredentials {
  /** 用户名或邮箱，两者服务端都接受。 */
  username: string;
  password: string;
}

/**
 * 验证码识别回调：拿到图片二进制，返回 5 位字母。
 * 返回空串或不合法格式时，客户端会重新拉图（不会提交）。
 */
export type CaptchaSolver = (image: Buffer, contentType: string) => Promise<string>;

export type LoginFailureReason =
  /** 302 回 /login：CSRF 失败或触发站点限流，不应继续重试。 */
  | 'throttled'
  /** 验证码已通过，但账号或密码有问题。 */
  | 'credentials'
  /** 多张验证码都没能识别出合法结果。 */
  | 'captcha'
  /** 登录页结构变化，取不到 CSRF token。 */
  | 'csrf';

export interface LoginResult {
  ok: boolean;
  attempts: number;
  reason?: LoginFailureReason;
  /** 服务端返回的提示原文，便于排查。 */
  message?: string;
}

export interface LoginOptions {
  credentials: LoginCredentials;
  solveCaptcha: CaptchaSolver;
  /** 最多提交几次（每次消耗一张验证码）。默认 3，别再往上加。 */
  maxAttempts?: number;
  /** 单次提交前最多本地拉几张图用于识别。默认 8。 */
  maxCaptchaFetches?: number;
  /** 是否提交 remember=1，默认 true。 */
  remember?: boolean;
}

export interface HtmlResponse {
  status: number;
  url: string;
  html: string;
}

export interface CaptchaImage {
  image: Buffer;
  contentType: string;
}

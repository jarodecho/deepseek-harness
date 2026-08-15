/**
 * The pairing page: one static HTML document served at `/pair`. It posts the
 * boot-printed six-digit code back to the same path and the host answers with
 * a session cookie plus a redirect to the app root. Plain form, no script:
 * the page carries no secret and needs none to work. Product copy is Chinese;
 * the `__ERROR__` marker is replaced server-side with the failure notice after
 * a rejected exchange.
 * @module @deepseek-ai/dsh-host-remote-auth/pair-page
 */

export const PAIRING_PAGE = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>设备配对 · DeepSeek Harness</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; background: #f5f6f7; }
  .card { box-sizing: border-box; width: min(360px, calc(100vw - 32px)); padding: 24px; border-radius: 12px; background: #ffffff; box-shadow: 0 2px 12px rgba(0, 0, 0, 0.08); }
  h1 { margin: 0 0 8px; font-size: 20px; }
  p { margin: 0 0 16px; font-size: 14px; line-height: 1.6; color: #666666; }
  .error { margin: 0 0 12px; font-size: 14px; color: #c0392b; }
  input { box-sizing: border-box; width: 100%; padding: 12px; font-size: 20px; letter-spacing: 8px; text-align: center; border: 1px solid #cccccc; border-radius: 8px; background: #ffffff; color: inherit; }
  button { margin-top: 12px; width: 100%; padding: 12px; font-size: 16px; border: 0; border-radius: 8px; background: #4d6bfe; color: #ffffff; cursor: pointer; }
  @media (prefers-color-scheme: dark) {
    body { background: #17181a; }
    .card { background: #242629; }
    p { color: #aaaaaa; }
    input { border-color: #555555; background: #1c1d1f; }
  }
</style>
</head>
<body>
<div class="card">
  <h1>设备配对</h1>
  <p>在电脑终端的 <code>remote-auth</code> 启动行里找到 6 位配对码，输入后即可从这台电脑之外使用 DeepSeek Harness。</p>
  __ERROR__
  <form method="post" action="/pair">
    <input name="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" placeholder="6 位配对码" required autofocus>
    <button type="submit">配对</button>
  </form>
</div>
</body>
</html>
`

/** The failure notice shown after a rejected exchange, at the `__ERROR__` marker. */
export const PAIRING_ERROR = '<p class="error">配对码错误、已过期或尝试次数过多，请核对终端里的配对码后重试。</p>'

/**
 * Render the page with the failure notice present or absent.
 * @param failed - whether the previous exchange attempt was rejected.
 * @returns the complete document.
 */
export function pairingPage(failed: boolean): string {
  return PAIRING_PAGE.replace('__ERROR__', failed ? PAIRING_ERROR : '')
}

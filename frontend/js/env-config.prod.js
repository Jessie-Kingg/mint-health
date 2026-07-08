/**
 * 环境配置 — 生产环境示例
 *
 * 部署到生产服务器时：
 *   1. 修改下面的 API_BASE_URL 为实际生产地址
 *   2. 将此文件重命名为 env-config.js 替换开发版
 *   3. 或通过 CI/CD 在部署时自动替换
 *
 * 示例（Nginx 反向代理到同域）：
 *   API_BASE_URL: ''           // 空字符串 = 同域请求
 *
 * 示例（独立 API 服务器）：
 *   API_BASE_URL: 'https://api.mint-health.example.com'
 */

window.APP_CONFIG = {

  /** 后端服务基础 URL */
  API_BASE_URL: '',   // ← 生产环境：空字符串表示同域，或填实际地址

  /** 生产环境关闭 Mock 降级（强制使用真实 API） */
  USE_MOCK_FALLBACK: false,

  /** 生产环境减少日志 */
  DEBUG: false,

  /** API 请求超时 */
  API_TIMEOUT_MS: 30000,

  /** 图片压缩 */
  IMAGE_MAX_DIMENSION: 1024,
  IMAGE_QUALITY: 0.80,

  /** 同步延迟 */
  SYNC_DELAY_MS: 2000,
};

/**
 * 环境配置 — Environment Config
 *
 * ╔══════════════════════════════════════════════════════════════╗
 * ║  本项目是原生 JavaScript（无 Vite / CRA / Webpack），      ║
 * ║  环境变量通过 window.APP_CONFIG 全局对象注入。              ║
 * ║                                                              ║
 * ║  部署到生产环境时：                                          ║
 * ║    1. 复制 env-config.prod.js → env-config.js               ║
 * ║    2. 或通过 CI/CD 脚本动态生成此文件                        ║
 * ╚══════════════════════════════════════════════════════════════╝
 *
 * 加载顺序：此文件必须在所有业务脚本之前加载。
 */

window.APP_CONFIG = {

  // ======================== 后端 API 地址 ========================

  /** 后端服务基础 URL（不带尾部斜杠） */
  API_BASE_URL: 'http://127.0.0.1:3000',   // ← 开发环境
  // API_BASE_URL: 'https://api.mint-health.example.com', // ← 生产环境

  // ======================== 功能开关 ========================

  /** 后端不可用时是否启用 Mock 数据降级 */
  USE_MOCK_FALLBACK: true,

  /** 是否输出调试日志到控制台 */
  DEBUG: true,

  // ======================== 其他配置 ========================

  /** API 请求超时（毫秒） */
  API_TIMEOUT_MS: 30000,

  /** 图片压缩长边最大像素 */
  IMAGE_MAX_DIMENSION: 1024,

  /** JPEG 压缩质量 0–1 */
  IMAGE_QUALITY: 0.80,

  /** 数据备份：同步前延迟（毫秒） */
  SYNC_DELAY_MS: 2000,
};

// 为 Vite/CRA 用户提供的兼容别名（如果将来迁移框架）
// 可在 Vite 中使用 import.meta.env.VITE_API_BASE_URL
// 可在 CRA  中使用 process.env.REACT_APP_API_URL

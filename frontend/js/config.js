/**
 * 环境配置 — ES Module
 *
 * 供 api-client.js 等 ESM 模块 import 使用。
 *
 * ╔══════════════════════════════════════════════════════════════╗
 * ║  import.meta 写法：                                          ║
 * ║                                                              ║
 * ║  当前（原生 ESM）：从 window.APP_CONFIG 桥接                  ║
 * ║  将来（迁移 Vite）：改为 import.meta.env.VITE_API_BASE_URL    ║
 * ║                                                              ║
 * ║  Vite 迁移只需改这个文件，其他模块一行不动。                  ║
 * ╚══════════════════════════════════════════════════════════════╝
 */

// 从 env-config.js 注入的 window.APP_CONFIG 读取（原生 ESM 桥接）
// 迁移到 Vite 后，改为：import.meta.env 直接读取
const env = (typeof window !== 'undefined' && window.APP_CONFIG) || {};

export const APP_CONFIG = {
  /** 后端 API 基础地址 */
  API_BASE_URL: env.API_BASE_URL ?? 'http://127.0.0.1:3000',

  /** 是否启用 Mock 降级 */
  USE_MOCK_FALLBACK: env.USE_MOCK_FALLBACK !== false,

  /** 调试日志 */
  DEBUG: env.DEBUG !== false,

  /** 请求超时（毫秒） */
  API_TIMEOUT_MS: env.API_TIMEOUT_MS || 30000,

  /** 图片压缩 */
  IMAGE_MAX_DIMENSION: env.IMAGE_MAX_DIMENSION || 1024,
  IMAGE_QUALITY: env.IMAGE_QUALITY ?? 0.80,

  /** 同步延迟 */
  SYNC_DELAY_MS: env.SYNC_DELAY_MS || 2000,
};

// ─── 将来迁移到 Vite 时替换为以下代码 ───
// export const APP_CONFIG = {
//   API_BASE_URL:        import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:3000',
//   USE_MOCK_FALLBACK:   import.meta.env.VITE_USE_MOCK_FALLBACK !== 'false',
//   DEBUG:               import.meta.env.VITE_DEBUG !== 'false',
//   API_TIMEOUT_MS:      Number(import.meta.env.VITE_API_TIMEOUT_MS) || 30000,
//   IMAGE_MAX_DIMENSION: Number(import.meta.env.VITE_IMAGE_MAX_DIMENSION) || 1024,
//   IMAGE_QUALITY:       Number(import.meta.env.VITE_IMAGE_QUALITY) || 0.80,
//   SYNC_DELAY_MS:       Number(import.meta.env.VITE_SYNC_DELAY_MS) || 2000,
// };

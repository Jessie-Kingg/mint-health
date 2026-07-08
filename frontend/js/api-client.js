/**
 * API 客户端 — 食物识别请求封装
 *
 * 将前端 Canvas 压缩产出的 Base64（纯数据）发送到后端识别接口，
 * 接收结构化 JSON 结果。
 *
 * 用法：
 *   const result = await ApiClient.recognizeFood(pureBase64);
 *   // { success: true, data: { name, confidence, category, calories } }
 */

import { APP_CONFIG } from './config.js';

export const ApiClient = (() => {
  'use strict';

  // ======================== 配置 ========================

  /**
   * 获取 API 基础地址，按优先级从高到低：
   *   1. localStorage 用户自定义地址（mint_api_base_url）
   *   2. APP_CONFIG.API_BASE_URL（config.js，通过 window.APP_CONFIG 桥接）
   *   3. 硬编码默认值
   *
   * 将来迁移到 Vite：只需修改 config.js 为 import.meta.env 读取，
   * 此处无需任何改动。
   */
  const API_BASE = (() => {
    // 1. localStorage 用户手动覆盖
    const saved = localStorage.getItem('mint_api_base_url');
    if (saved !== null && saved !== '') return saved;

    // 2. 环境配置（config.js ← window.APP_CONFIG 桥接）
    if (APP_CONFIG.API_BASE_URL !== undefined && APP_CONFIG.API_BASE_URL !== null) {
      return APP_CONFIG.API_BASE_URL;
    }

    // 3. 硬编码默认（开发环境）
    return 'http://127.0.0.1:3000';
  })();

  const ENDPOINTS = {
    recognize: '/api/recognize-food',
    proxyVision: '/api/proxy/vision',
    nutrition: '/api/nutrition',
    sync: '/api/sync',
    backupDates: '/api/backup/dates',
    health: '/api/health',
  };

  /** 请求超时（毫秒），优先读环境配置 */
  const TIMEOUT_MS = APP_CONFIG.API_TIMEOUT_MS || 30000;

  // ======================== 工具函数 ========================

  /**
   * 从 Data URL 中提取纯 Base64（去除前缀）
   *
   * 输入: "data:image/jpeg;base64,/9j/4AAQSkZJRg..."
   * 输出: "/9j/4AAQSkZJRg..."
   *
   * 输入: "/9j/4AAQSkZJRg..."  （已经是纯 Base64）
   * 输出: "/9j/4AAQSkZJRg..."
   *
   * @param {string} dataUrl — Data URL 或纯 Base64
   * @returns {string} 纯 Base64 字符串
   */
  function stripDataUrlPrefix(dataUrl) {
    if (!dataUrl) return '';
    if (dataUrl.startsWith('data:')) {
      const commaIndex = dataUrl.indexOf(',');
      if (commaIndex !== -1) {
        return dataUrl.substring(commaIndex + 1);
      }
    }
    // 已经是纯 Base64 或无法识别格式，直接返回
    return dataUrl;
  }

  /**
   * 带超时的 fetch 封装
   * @param {string} url
   * @param {Object} options
   * @param {number} timeoutMs
   * @returns {Promise<Response>}
   */
  function fetchWithTimeout(url, options, timeoutMs) {
    return new Promise((resolve, reject) => {
      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort();
        reject(new Error('请求超时，请检查网络或后端服务'));
      }, timeoutMs);

      fetch(url, { ...options, signal: controller.signal })
        .then((response) => {
          clearTimeout(timer);
          resolve(response);
        })
        .catch((err) => {
          clearTimeout(timer);
          reject(err);
        });
    });
  }

  /**
   * 设置 API 基础地址（供用户自定义后端地址）
   * @param {string} url
   */
  function setBaseUrl(url) {
    if (url === null || url === '__RESET__') {
      localStorage.removeItem('mint_api_base_url');
      console.log('[ApiClient] API 地址已重置为环境默认值');
    } else {
      localStorage.setItem('mint_api_base_url', url);
      console.log('[ApiClient] API 地址已更新:', url);
    }
  }

  /**
   * 获取当前 API 基础地址
   *
   * 优先级：localStorage > window.APP_CONFIG > 硬编码默认值
   * 注意：空字符串 '' 是合法值（表示同域请求）
   *
   * @returns {string}
   */
  function getBaseUrl() {
    // localStorage 显式设置了值（含空字符串）
    const saved = localStorage.getItem('mint_api_base_url');
    if (saved !== null) return saved;

    // 使用环境配置
    return API_BASE;
  }

  // ======================== 核心 API ========================

  /**
   * 健康检查：测试后端是否可达
   * @returns {Promise<{ok: boolean, model: string}>}
   */
  async function healthCheck() {
    try {
      const base = getBaseUrl();
      const resp = await fetchWithTimeout(
        `${base}${ENDPOINTS.health}`,
        { method: 'GET' },
        5000
      );
      const data = await resp.json();
      return { ok: true, ...data };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  /**
   * AI 视觉代理：发送图片到后端 /api/proxy/vision 进行识别。
   *
   * 与 recognizeFood 功能相同，使用独立端点便于降级切换。
   *
   * @param {string} imageBase64 — 纯 Base64 字符串
   * @returns {Promise<{success: boolean, data?: {name, confidence, category, calories}, error?: string}>}
   */
  async function proxyVision(imageBase64) {
    const base = getBaseUrl();
    const url = `${base}${ENDPOINTS.proxyVision}`;

    console.log(`[ApiClient] 🤖 proxy/vision 请求, Base64 长度: ${imageBase64.length}`);

    try {
      const resp = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ image_base64: imageBase64 }),
        },
        TIMEOUT_MS
      );

      const result = await resp.json();

      if (!resp.ok || !result.success) {
        throw new Error(result.error || `HTTP ${resp.status}`);
      }

      console.log('[ApiClient] ✅ proxy/vision 成功:', result.data.name);
      return { success: true, data: result.data };

    } catch (err) {
      console.warn('[ApiClient] ❌ proxy/vision 失败:', err.message);
      return { success: false, error: err.message };
    }
  }

  /**
   * 识别图片中的食物（与 proxyVision 功能相同，保留兼容）
   *
   * @param {string} imageBase64 — 纯 Base64 字符串（不含 data:image/...;base64, 前缀）
   * @returns {Promise<{success: boolean, data?: {name, confidence, category, calories}, error?: string}>}
   *
   * @example
   *   // 从 currentPhotoData 中提取纯 Base64：
   *   const pureBase64 = ApiClient.stripDataUrlPrefix(currentPhotoData);
   *   const result = await ApiClient.recognizeFood(pureBase64);
   *   if (result.success) {
   *     console.log(result.data.name);      // "宫保鸡丁"
   *     console.log(result.data.category);  // "肉类"
   *     console.log(result.data.confidence);// 0.93
   *     console.log(result.data.calories);  // 480
   *   }
   */
  async function recognizeFood(imageBase64) {
    const base = getBaseUrl();
    const url = `${base}${ENDPOINTS.recognize}`;

    console.log(
      `[ApiClient] 发送识别请求, Base64 长度: ${imageBase64.length} 字符`
    );

    try {
      const resp = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            image_base64: imageBase64,
          }),
        },
        TIMEOUT_MS
      );

      const result = await resp.json();

      if (!resp.ok || !result.success) {
        const errMsg = result.error || `HTTP ${resp.status}`;
        console.error('[ApiClient] 识别失败:', errMsg);
        return { success: false, error: errMsg };
      }

      console.log('[ApiClient] 识别成功:', result.data);
      return { success: true, data: result.data };

    } catch (err) {
      // 区分网络错误和超时
      let message = err.message || '网络请求失败';
      if (err.name === 'AbortError') {
        message = '识别超时，AI 服务可能繁忙，请重试';
      } else if (message === 'Failed to fetch') {
        message = '无法连接到识别服务，请检查后端是否启动';
      }
      console.error('[ApiClient] 请求异常:', message);
      return { success: false, error: message };
    }
  }

  /**
   * 查询食物的营养成分（每 100 克）
   *
   * @param {string} foodName — 食物名称，如 "全麦面包" 或 "apple"
   * @returns {Promise<{success: boolean, data?: {food_name, calories_per_100g, protein_g, carbs_g, fat_g, fiber_g, source, match_quality, match_score}, error?: string}>}
   *
   * @example
   *   const result = await ApiClient.lookupNutrition("全麦面包");
   *   if (result.success) {
   *     console.log(result.data.calories_per_100g); // 266
   *     console.log(result.data.protein_g);         // 8.5
   *     console.log(result.data.match_quality);     // "fuzzy"
   *   }
   */
  async function lookupNutrition(foodName) {
    const base = getBaseUrl();
    const url = `${base}${ENDPOINTS.nutrition}`;

    console.log(`[ApiClient] 查询营养: "${foodName}"`);

    try {
      const resp = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ food_name: foodName }),
        },
        15000  // 营养查询一般很快
      );

      const result = await resp.json();

      if (!resp.ok || !result.success) {
        const errMsg = result.error || `HTTP ${resp.status}`;
        console.warn('[ApiClient] 营养查询失败:', errMsg);
        return { success: false, error: errMsg };
      }

      console.log('[ApiClient] 营养数据:', result.data);
      return { success: true, data: result.data };

    } catch (err) {
      let message = err.message || '网络请求失败';
      if (err.name === 'AbortError') {
        message = '营养查询超时';
      } else if (message === 'Failed to fetch') {
        message = '无法连接到营养查询服务';
      }
      console.warn('[ApiClient] 营养查询异常:', message);
      return { success: false, error: message };
    }
  }

  // ======================== 导出 ========================

  /**
   * 同步当天的增量记录到后端备份
   *
   * @param {Array} records — 当日记录数组
   * @param {string} [date] — 日期 YYYY-MM-DD，默认今天
   * @returns {Promise<{success: boolean, new_count?: number, total_count?: number}>}
   */
  async function syncRecords(records, date) {
    if (!records || records.length === 0) return { success: true, message: '无记录需同步' };

    const base = getBaseUrl();
    const url = `${base}${ENDPOINTS.sync}`;
    const today = date || new Date().toISOString().split('T')[0];

    // 清理：移除过大的照片字段，只保留缩略图引用（节省带宽）
    const lightRecords = records.map(r => {
      const clean = { ...r };
      // 保留 photo（缩略图 key），移除 photoFull（大图不需要备份到服务端）
      if (clean.photoFull && clean.photoFull.length > 5000) {
        delete clean.photoFull;
      }
      // 递归处理 meal 的 items
      if (clean.items) {
        clean.items = clean.items.map(item => {
          const ci = { ...item };
          if (ci.photoFull && ci.photoFull.length > 5000) {
            delete ci.photoFull;
          }
          return ci;
        });
      }
      return clean;
    });

    console.log(`[ApiClient] 同步 ${lightRecords.length} 条记录到 ${today}`);

    try {
      const resp = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ records: lightRecords, date: today }),
        },
        10000
      );

      const result = await resp.json();

      if (!resp.ok || !result.success) {
        console.warn('[ApiClient] 同步失败:', result.error || `HTTP ${resp.status}`);
        return { success: false, error: result.error };
      }

      console.log(`[ApiClient] 同步完成: +${result.new_count} 新增, 共 ${result.total_count} 条`);
      return { success: true, ...result };

    } catch (err) {
      console.warn('[ApiClient] 同步网络异常:', err.message);
      return { success: false, error: err.message };
    }
  }

  /**
   * 从后端恢复指定日期的备份数据
   *
   * @param {string} date — 日期 YYYY-MM-DD
   * @returns {Promise<{success: boolean, data?: {records: Array}}>}
   */
  async function restoreBackup(date) {
    const base = getBaseUrl();
    const url = `${base}${ENDPOINTS.sync}/${date}`;

    console.log(`[ApiClient] 请求恢复: ${date}`);

    try {
      const resp = await fetchWithTimeout(url, { method: 'GET' }, 10000);
      const result = await resp.json();

      if (!resp.ok || !result.success) {
        console.warn('[ApiClient] 恢复失败:', result.error || result.message);
        return { success: false, error: result.error || result.message };
      }

      const count = result.data?.record_count || 0;
      console.log(`[ApiClient] 恢复成功: ${count} 条记录`);
      return { success: true, data: result.data };

    } catch (err) {
      console.warn('[ApiClient] 恢复网络异常:', err.message);
      return { success: false, error: err.message };
    }
  }

  /**
   * 获取所有可恢��的备份日期
   * @returns {Promise<{success: boolean, dates?: string[]}>}
   */
  async function getBackupDates() {
    const base = getBaseUrl();
    const url = `${base}${ENDPOINTS.backupDates}`;

    try {
      const resp = await fetchWithTimeout(url, { method: 'GET' }, 5000);
      const result = await resp.json();
      if (result.success) {
        console.log(`[ApiClient] 可恢复日期: ${result.dates?.length || 0} 个`);
      }
      return result;
    } catch (err) {
      console.warn('[ApiClient] 获取备份日期失败:', err.message);
      return { success: false, error: err.message };
    }
  }

  return {
    recognizeFood,
    proxyVision,
    lookupNutrition,
    syncRecords,
    restoreBackup,
    getBackupDates,
    healthCheck,
    stripDataUrlPrefix,
    setBaseUrl,
    getBaseUrl,
    ENDPOINTS,
  };
})();

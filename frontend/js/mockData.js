/**
 * 模拟数据模块 — Mock Data
 *
 * 将所有硬编码的食物识别结果集中管理，供后端不可用时降级使用。
 *
 * UI 层只调用 fetchMockData()，不关心内部数据来源。
 *
 * 用法:
 *   const data = await fetchMockData(base64Image);
 *   // { name: '苹果', calories: 52, category: '水果', confidence: 0.3 }
 */

export const MockData = (() => {
  'use strict';

  /**
   * 完整模拟食物数据库（20 种常见食物）
   * 每项包含完整营养字段，与后端返回结构对齐。
   */
  const FOOD_DATABASE = [
    // ===== 水果 (4) =====
    {
      name: '苹果',
      calories: 52,
      category: '水果',
      confidence: 0.92,
      nutrition: { protein_g: 0.3, carbs_g: 13.8, fat_g: 0.2, fiber_g: 2.4, source: 'mock', match_quality: 'exact', match_score: 0.92 },
    },
    {
      name: '香蕉',
      calories: 89,
      category: '水果',
      confidence: 0.90,
      nutrition: { protein_g: 1.1, carbs_g: 22.8, fat_g: 0.3, fiber_g: 2.6, source: 'mock', match_quality: 'exact', match_score: 0.90 },
    },
    {
      name: '橙子',
      calories: 47,
      category: '水果',
      confidence: 0.88,
      nutrition: { protein_g: 0.9, carbs_g: 11.8, fat_g: 0.1, fiber_g: 2.4, source: 'mock', match_quality: 'exact', match_score: 0.88 },
    },
    {
      name: '葡萄',
      calories: 69,
      category: '水果',
      confidence: 0.85,
      nutrition: { protein_g: 0.7, carbs_g: 18.1, fat_g: 0.2, fiber_g: 0.9, source: 'mock', match_quality: 'exact', match_score: 0.85 },
    },

    // ===== 肉类 (5) =====
    {
      name: '鸡胸肉沙拉',
      calories: 220,
      category: '肉类',
      confidence: 0.88,
      nutrition: { protein_g: 25.0, carbs_g: 5.0, fat_g: 10.0, fiber_g: 2.0, source: 'mock', match_quality: 'exact', match_score: 0.88 },
    },
    {
      name: '煎鸡胸肉',
      calories: 167,
      category: '肉类',
      confidence: 0.90,
      nutrition: { protein_g: 25.3, carbs_g: 0.1, fat_g: 6.8, fiber_g: 0, source: 'mock', match_quality: 'exact', match_score: 0.90 },
    },
    {
      name: '牛排',
      calories: 250,
      category: '肉类',
      confidence: 0.87,
      nutrition: { protein_g: 26.0, carbs_g: 0, fat_g: 15.0, fiber_g: 0, source: 'mock', match_quality: 'exact', match_score: 0.87 },
    },
    {
      name: '红烧排骨',
      calories: 264,
      category: '肉类',
      confidence: 0.83,
      nutrition: { protein_g: 16.0, carbs_g: 5.0, fat_g: 21.5, fiber_g: 0, source: 'mock', match_quality: 'exact', match_score: 0.83 },
    },
    {
      name: '清蒸鱼',
      calories: 120,
      category: '肉类',
      confidence: 0.85,
      nutrition: { protein_g: 20.0, carbs_g: 0, fat_g: 4.0, fiber_g: 0, source: 'mock', match_quality: 'exact', match_score: 0.85 },
    },

    // ===== 主食 (5) =====
    {
      name: '米饭套餐',
      calories: 580,
      category: '主食',
      confidence: 0.82,
      nutrition: { protein_g: 15.0, carbs_g: 85.0, fat_g: 18.0, fiber_g: 3.0, source: 'mock', match_quality: 'fuzzy', match_score: 0.82 },
    },
    {
      name: '白米饭',
      calories: 116,
      category: '主食',
      confidence: 0.95,
      nutrition: { protein_g: 2.6, carbs_g: 25.9, fat_g: 0.3, fiber_g: 0.3, source: 'mock', match_quality: 'exact', match_score: 0.95 },
    },
    {
      name: '牛肉面',
      calories: 350,
      category: '主食',
      confidence: 0.84,
      nutrition: { protein_g: 12.0, carbs_g: 45.0, fat_g: 12.0, fiber_g: 2.0, source: 'mock', match_quality: 'fuzzy', match_score: 0.84 },
    },
    {
      name: '炒饭',
      calories: 170,
      category: '主食',
      confidence: 0.86,
      nutrition: { protein_g: 5.5, carbs_g: 22.0, fat_g: 6.5, fiber_g: 1.0, source: 'mock', match_quality: 'exact', match_score: 0.86 },
    },
    {
      name: '全麦面包',
      calories: 266,
      category: '主食',
      confidence: 0.89,
      nutrition: { protein_g: 8.5, carbs_g: 49.0, fat_g: 3.4, fiber_g: 2.7, source: 'mock', match_quality: 'exact', match_score: 0.89 },
    },

    // ===== 蔬菜 (3) =====
    {
      name: '凯撒沙拉',
      calories: 120,
      category: '蔬菜',
      confidence: 0.87,
      nutrition: { protein_g: 5.0, carbs_g: 8.0, fat_g: 7.0, fiber_g: 3.0, source: 'mock', match_quality: 'exact', match_score: 0.87 },
    },
    {
      name: '炒青菜',
      calories: 35,
      category: '蔬菜',
      confidence: 0.91,
      nutrition: { protein_g: 2.0, carbs_g: 5.0, fat_g: 0.5, fiber_g: 2.5, source: 'mock', match_quality: 'exact', match_score: 0.91 },
    },
    {
      name: '番茄炒蛋',
      calories: 85,
      category: '蔬菜',
      confidence: 0.86,
      nutrition: { protein_g: 5.5, carbs_g: 4.0, fat_g: 5.0, fiber_g: 1.0, source: 'mock', match_quality: 'exact', match_score: 0.86 },
    },

    // ===== 饮料 (2) =====
    {
      name: '牛奶',
      calories: 61,
      category: '饮料',
      confidence: 0.94,
      nutrition: { protein_g: 3.2, carbs_g: 4.8, fat_g: 3.3, fiber_g: 0, source: 'mock', match_quality: 'exact', match_score: 0.94 },
    },
    {
      name: '珍珠奶茶',
      calories: 68,
      category: '饮料',
      confidence: 0.88,
      nutrition: { protein_g: 1.0, carbs_g: 10.0, fat_g: 2.5, fiber_g: 0, source: 'mock', match_quality: 'fuzzy', match_score: 0.88 },
    },

    // ===== 零食 (1) =====
    {
      name: '巧克力蛋糕',
      calories: 350,
      category: '零食',
      confidence: 0.84,
      nutrition: { protein_g: 6.0, carbs_g: 45.0, fat_g: 16.0, fiber_g: 1.0, source: 'mock', match_quality: 'exact', match_score: 0.84 },
    },
  ];

  /**
   * 获取模拟食物识别结果（异步，模拟网络延迟 300–800ms）。
   *
   * @param {string} _base64Image — 保留参数以保持与真实 API 相同的签名，
   *                                实际上 mock 不读取图片内容
   * @returns {Promise<object>} { name, calories, category, confidence, nutrition }
   */
  async function fetchMockData(_base64Image) {
    // 模拟网络延迟 300–800ms（让 UI 感觉真实）
    const delay = 300 + Math.random() * 500;
    await new Promise(resolve => setTimeout(resolve, delay));

    // 随机选择一项
    const item = FOOD_DATABASE[Math.floor(Math.random() * FOOD_DATABASE.length)];

    // 深拷贝返回，标记为 mock 降级
    const result = JSON.parse(JSON.stringify(item));
    result.confidence = Math.min(result.confidence, 0.3); // 降级标记低置信度

    console.log('[MockData] 🎲 随机返回:', result.name, result.calories, 'kcal');
    return result;
  }

  /**
   * 直接获取模拟数据（同步版，用于需要同步调用的场景）
   * @returns {object}
   */
  function getMockDataSync() {
    const item = FOOD_DATABASE[Math.floor(Math.random() * FOOD_DATABASE.length)];
    const result = JSON.parse(JSON.stringify(item));
    result.confidence = 0;
    return result;
  }

  return {
    fetchMockData,
    getMockDataSync,
    FOOD_DATABASE,  // 暴露原始数据供测试/调试
  };
})();

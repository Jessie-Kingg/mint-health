"""
营养数据查询模块 — Nutrition Lookup Service

双源查询 + 模糊匹配，将 AI 识别的食物名称转为标准化的营养数据。

数据源：
  1. Open Food Facts API — 免费、无需 API Key（低调用量场景）
     主页: https://world.openfoodfacts.org/
     API:  https://world.openfoodfacts.org/cgi/search.pl
  2. USDA FoodData Central API — 需注册免费 API Key，数据科学级精度
     注册: https://fdc.nal.usda.gov/api-key-signup.html
     API:  https://api.nal.usda.gov/fdc/v1/

模糊匹配策略：
  第 1 层 — 精确匹配（name == "苹果"）
  第 2 层 — 去修饰词匹配（"全麦面包" → "面包"）
  第 3 层 — 英文翻译表匹配（"面包" → "bread"）
  第 4 层 — API 自带的搜索容错

依赖安装：
  pip install requests

环境变量：
  USDA_API_KEY           USDA FoodData Central API Key（可选，不设置则仅用 Open Food Facts）
  OFF_API_BASE_URL       Open Food Facts 基础地址（默认官方地址）
"""

import os
import re
import time
import json
import hashlib
import logging
import urllib.parse
from typing import Optional

# requests 为可选依赖（仅外部 API 查询时需要）
try:
    import requests
except ImportError:
    requests = None

logging.basicConfig(level=logging.INFO, format="[%(asctime)s] %(levelname)s %(message)s")

# =========================== 配置 ===========================

# USDA API Key → 去 https://fdc.nal.usda.gov/api-key-signup.html 免费注册
USDA_API_KEY = os.getenv("USDA_API_KEY", "7CgXcHXCUlqq3bPrFYZJ8Q6MxfMFCehzlPPpMBKz")

USDA_BASE_URL = "https://api.nal.usda.gov/fdc/v1"
OFF_BASE_URL = os.getenv("OFF_BASE_URL", "https://world.openfoodfacts.org")

# 请求超时
REQUEST_TIMEOUT = 10  # 秒

# 缓存配置
CACHE_FRESH_TTL = 24 * 3600      # 24 小时：缓存新鲜，直接返回
CACHE_STALE_TTL = 7 * 24 * 3600  # 7 天：过期后重新请求

# =========================== 内存缓存层 ===========================


class NutritionCache:
    """
    内存缓存管理器。

    以食物名称的 MD5 为 Key，存储标准化营养数据 + 时间戳。
    支持 TTL 分级：新鲜期（直接返回）→ 陈旧期（可用但建议刷新）→ 过期（删除重取）。

    用法:
        cache = NutritionCache()
        cache.seed()                    # 预置 50 种高频食物
        result = cache.get("苹果")       # 命中 → 直接返回
        cache.set("苹果", nutrition_obj) # 未命中 → 存入
    """

    def __init__(self):
        self._store: dict[str, dict] = {}  # { md5_key: { "result": ..., "stored_at": timestamp } }

    @staticmethod
    def _md5(text: str) -> str:
        """计算食物名称的 MD5 哈希作为缓存 Key"""
        return hashlib.md5(text.strip().lower().encode("utf-8")).hexdigest()

    def get(self, food_name: str) -> Optional[dict]:
        """
        查询缓存。

        返回:
            None          — 未命中或已过期（>7天）
            dict          — 命中，result 中的 _cache_status 字段标记状态：
                            "fresh" (<24h) | "stale" (24h–7d)
        """
        key = self._md5(food_name)
        entry = self._store.get(key)
        if not entry:
            return None

        age = time.time() - entry["stored_at"]

        if age > CACHE_STALE_TTL:
            # 超过 7 天 → 删除，视为未命中
            del self._store[key]
            logging.info("[Cache] 🗑 过期删除: '%s' (age=%.1fd)", food_name, age / 86400)
            return None

        result = dict(entry["result"])  # 浅拷贝
        if age <= CACHE_FRESH_TTL:
            result["_cache_status"] = "fresh"
            result["source"] = result.get("source", "unknown") + ":cached"
            logging.info("[Cache] ✅ 命中(fresh): '%s' (age=%.1fh)", food_name, age / 3600)
        else:
            result["_cache_status"] = "stale"
            result["source"] = result.get("source", "unknown") + ":cached"
            logging.info("[Cache] ⏳ 命中(stale): '%s' (age=%.1fh)", food_name, age / 3600)

        return result

    def set(self, food_name: str, result: dict) -> None:
        """存入缓存"""
        key = self._md5(food_name)
        self._store[key] = {
            "result": dict(result),
            "stored_at": time.time(),
        }
        logging.info("[Cache] 📝 写入: '%s' → %s (%.0f kcal)", food_name, key[:8], result.get("calories_per_100g", 0))

    def seed(self) -> int:
        """
        预置 50 种高频食物的基础营养数据作为种子缓存。

        数据来源：中国食物成分表 + USDA 公开数据（每 100g）。
        在 lookup_nutrition 首次启动时调用，确保常见查询瞬间返回。
        """
        seed_data = _get_seed_foods()
        count = 0
        for food_name, (cal, p, c, f, fib) in seed_data.items():
            if self.get(food_name) is None:
                self.set(food_name, {
                    "food_name": food_name,
                    "calories_per_100g": cal,
                    "protein_g": p,
                    "carbs_g": c,
                    "fat_g": f,
                    "fiber_g": fib,
                    "source": "seed_cache",
                    "match_quality": "exact",
                    "match_score": 1.0,
                })
                count += 1
        logging.info("[Cache] 🌱 种子缓存已加载: %d/%d 种食物", count, len(seed_data))
        return count

    @property
    def size(self) -> int:
        return len(self._store)

    def stats(self) -> dict:
        """返回缓存统计信息"""
        now = time.time()
        fresh = stale = 0
        for entry in self._store.values():
            age = now - entry["stored_at"]
            if age <= CACHE_FRESH_TTL:
                fresh += 1
            else:
                stale += 1
        return {"total": self.size, "fresh": fresh, "stale": stale}

    def clear(self) -> int:
        """清空所有缓存"""
        count = self.size
        self._store.clear()
        logging.info("[Cache] 🧹 已清空 %d 条缓存", count)
        return count


# 全局缓存实例（模块加载时创建，_get_seed_foods 定义后自动播种）
_cache = NutritionCache()


def _get_seed_foods() -> dict:
    """
    50 种高频食物种子数据。

    格式: { "食物名": (千卡/100g, 蛋白质g, 碳水g, 脂肪g, 纤维g) }
    """
    return {
        # ===== 主食 (10) =====
        "米饭":       (116, 2.6, 25.9, 0.3, 0.3),
        "面条":       (137, 4.5, 25.0, 1.2, 0.8),
        "馒头":       (223, 7.0, 44.2, 1.1, 1.3),
        "面包":       (266, 8.5, 49.0, 3.4, 2.7),
        "花卷":       (214, 6.4, 44.1, 1.0, 1.5),
        "饺子":       (198, 7.5, 28.0, 7.2, 1.2),
        "包子":       (227, 7.3, 28.0, 10.0, 1.2),
        "油条":       (386, 6.9, 50.0, 17.6, 0.9),
        "玉米":       (112, 3.3, 22.8, 1.2, 2.7),
        "红薯":       (86,  1.6, 20.1, 0.1, 3.0),

        # ===== 肉类 (10) =====
        "鸡肉":       (167, 25.3, 0,   6.8,  0),
        "鸡蛋":       (155, 12.6, 1.1, 10.6, 0),
        "猪肉":       (242, 16.5, 0,   19.5, 0),
        "牛肉":       (182, 22.0, 0,   10.0, 0),
        "羊肉":       (203, 19.0, 0,   14.1, 0),
        "鸭肉":       (240, 15.5, 0.1, 19.8, 0),
        "鱼肉":       (120, 20.0, 0,   4.0,  0),
        "虾":         (99,  21.0, 0.2, 0.8,  0),
        "排骨":       (264, 16.0, 0,   21.5, 0),
        "火腿":       (330, 14.0, 10.0, 27.0, 0),

        # ===== 蔬菜 (10) =====
        "番茄":       (18,  0.9, 3.9,  0.2,  1.2),
        "黄瓜":       (16,  0.7, 2.9,  0.1,  0.5),
        "白菜":       (13,  1.5, 2.2,  0.2,  1.0),
        "菠菜":       (23,  2.9, 3.6,  0.4,  2.2),
        "土豆":       (77,  2.0, 17.5, 0.1,  2.2),
        "西兰花":     (34,  2.8, 6.6,  0.4,  2.6),
        "胡萝卜":     (41,  0.9, 9.6,  0.2,  2.8),
        "豆腐":       (76,  8.1, 1.9,  4.8,  0.3),
        "蘑菇":       (22,  3.1, 3.3,  0.3,  1.0),
        "茄子":       (25,  1.0, 5.9,  0.2,  3.0),

        # ===== 水果 (10) =====
        "苹果":       (52,  0.3, 13.8, 0.2,  2.4),
        "香蕉":       (89,  1.1, 22.8, 0.3,  2.6),
        "橙子":       (47,  0.9, 11.8, 0.1,  2.4),
        "葡萄":       (69,  0.7, 18.1, 0.2,  0.9),
        "西瓜":       (30,  0.6, 7.6,  0.2,  0.4),
        "草莓":       (32,  0.7, 7.7,  0.3,  2.0),
        "芒果":       (60,  0.8, 15.0, 0.4,  1.6),
        "桃子":       (39,  0.9, 9.5,  0.3,  1.5),
        "梨":         (57,  0.4, 15.2, 0.1,  3.1),
        "猕猴桃":     (61,  1.1, 14.7, 0.5,  3.0),

        # ===== 饮料/乳品 (5) =====
        "牛奶":       (61,  3.2, 4.8,  3.3,  0),
        "酸奶":       (63,  3.5, 7.0,  2.5,  0),
        "豆浆":       (33,  2.9, 1.2,  1.5,  0.4),
        "咖啡":       (2,   0.1, 0,    0,    0),
        "果汁":       (45,  0.4, 10.4, 0.1,  0.2),

        # ===== 零食/其他 (5) =====
        "巧克力":     (546, 4.9, 59.4, 31.3, 7.0),
        "饼干":       (450, 7.0, 70.0, 15.0, 2.0),
        "蛋糕":       (350, 6.0, 45.0, 16.0, 1.0),
        "冰淇淋":     (207, 3.5, 24.0, 11.0, 0.7),
        "披萨":       (266, 11.0, 33.0, 10.0, 2.3),
    }

# 自动播种种子缓存
_cache.seed()

# =========================== 中文修饰词词典 ===========================
#
# 中文食物名称常带描述性前缀/后缀，去除它们以提高匹配率。
# 例如："全麦面包" → 提取核心词 "面包"
#       "红烧牛肉面" → 先查全名，失败则试 "牛肉面"

# 常见烹饪/口味/形态修饰词（可安全剥离）
MODIFIER_PATTERNS = [
    # 前缀 — 烹饪方式
    r"^(清蒸|红烧|糖醋|麻辣|香辣|酸辣|蒜蓉|葱爆|干煸|水煮|油焖|酱爆|回锅|鱼香|宫保|京酱|东坡|可乐|啤酒|盐焗|碳烤|铁板|砂锅|干锅|凉拌)",
    # 前缀 — 食材品质/形态
    r"^(全麦|粗粮|精制|有机|无糖|低脂|脱脂|全脂|鲜榨|现磨|手工|农家|野生|进口|新鲜|冷藏|冷冻|干燥|即食|速食)",
    # 后缀 — 形态
    r"(片|丝|丁|块|末|泥|汁|汤|酱|粉|面|饭|粥|煲|锅|卷|饼|包|饺|丸|糕|酥|派|挞|冻|羹)$",
    # 前缀 — 温度
    r"^(冰|热|温|冷|冻)",
    # 前缀 — 品牌/地名
    r"^(老北京|四川|重庆|广东|湖南|东北|新疆|日式|韩式|泰式|意式|法式|美式|墨西哥)",
    # 前缀 — 配料/口味
    r"^(珍珠|椰果|布丁|红豆|燕麦|黑糖|焦糖|抹茶|芝士|海盐|黑椒|孜然|咖喱|沙茶|麻酱|奶油|巧克力|草莓|蓝莓|芒果|柠檬|蜂蜜)",
    # 前缀 — 部位/形态
    r"^(鸡胸|鸡腿|鸡翅|猪里脊|牛腩|羊排|鱼片|虾仁)",
]

# 预处理形态 → 基础食材映射
# "鸡丁"本质是鸡肉，"肉丝"本质是猪肉，"鱼块"本质是鱼肉
PREPARED_FORM_TO_BASE = {
    "鸡丁": "鸡肉", "鸡块": "鸡肉", "鸡丝": "鸡肉", "鸡排": "鸡肉",
    "肉丁": "猪肉", "肉丝": "猪肉", "肉片": "猪肉", "肉末": "猪肉",
    "牛柳": "牛肉", "牛扒": "牛肉",
    "鱼片": "鱼肉", "鱼块": "鱼肉",
    "蛋花": "鸡蛋", "蛋羹": "鸡蛋",
}

# 中文→英文 常见食物翻译表（用于海外 API 搜索）
FOOD_NAME_TRANSLATIONS = {
    # 主食类
    "米饭": "cooked rice",
    "面条": "noodles",
    "馒头": "steamed bun",
    "面包": "bread",
    "包子": "steamed stuffed bun",
    "饺子": "dumpling",
    "粥": "porridge",
    "油条": "fried dough stick",
    "烧饼": "sesame cake",
    "粽子": "zongzi sticky rice dumpling",
    "年糕": "rice cake",
    "花卷": "steamed twisted roll",
    "烙饼": "pancake",
    "炒饭": "fried rice",
    # 肉类
    "鸡肉": "chicken",
    "猪肉": "pork",
    "牛肉": "beef",
    "羊肉": "lamb",
    "鸭肉": "duck",
    "鱼肉": "fish",
    "虾": "shrimp",
    "鸡蛋": "egg",
    "火腿": "ham",
    "香肠": "sausage",
    "培根": "bacon",
    "排骨": "ribs",
    "鸡腿": "chicken leg",
    "鸡胸": "chicken breast",
    "牛排": "steak",
    "猪蹄": "pig trotter",
    # 蔬菜
    "番茄": "tomato",
    "西红柿": "tomato",
    "土豆": "potato",
    "白菜": "napa cabbage",
    "菠菜": "spinach",
    "生菜": "lettuce",
    "黄瓜": "cucumber",
    "胡萝卜": "carrot",
    "西兰花": "broccoli",
    "花菜": "cauliflower",
    "茄子": "eggplant",
    "青椒": "green pepper",
    "洋葱": "onion",
    "蘑菇": "mushroom",
    "豆腐": "tofu",
    "豆芽": "bean sprouts",
    "芹菜": "celery",
    "玉米": "corn",
    "南瓜": "pumpkin",
    "红薯": "sweet potato",
    # 水果
    "苹果": "apple",
    "香蕉": "banana",
    "橙子": "orange",
    "葡萄": "grape",
    "西瓜": "watermelon",
    "草莓": "strawberry",
    "蓝莓": "blueberry",
    "芒果": "mango",
    "桃子": "peach",
    "梨": "pear",
    "猕猴桃": "kiwi fruit",
    "樱桃": "cherry",
    "柚子": "pomelo",
    "柠檬": "lemon",
    "牛油果": "avocado",
    "榴莲": "durian",
    "荔枝": "lychee",
    "火龙果": "dragon fruit",
    # 饮料
    "牛奶": "milk",
    "豆浆": "soy milk",
    "酸奶": "yogurt",
    "咖啡": "coffee",
    "茶": "tea",
    "果汁": "fruit juice",
    "可乐": "cola",
    "奶茶": "milk tea",
    # 零食/其他
    "巧克力": "chocolate",
    "饼干": "biscuit",
    "蛋糕": "cake",
    "冰淇淋": "ice cream",
    "薯片": "potato chips",
    "坚果": "nuts",
    "披萨": "pizza",
    "汉堡": "hamburger",
    "三明治": "sandwich",
    "沙拉": "salad",
    "寿司": "sushi",
}

# =========================== 标准输出结构 ===========================

# 营养数据标准化格式（每 100 克）
# {
#     "food_name":     str,    # 匹配到的食物名称
#     "calories":      float,  # 千卡 / 100g
#     "protein_g":     float,  # 蛋白质 g / 100g
#     "carbs_g":       float,  # 碳水化合物 g / 100g
#     "fat_g":         float,  # 脂肪 g / 100g
#     "fiber_g":       float,  # 膳食纤维 g / 100g
#     "source":        str,    # "usda" | "open_food_facts" | "fallback"
#     "match_quality": str,    # "exact" | "fuzzy" | "translated" | "estimated"
#     "match_score":   float,  # 匹配置信度 0-1
# }


def make_nutrition_result(food_name, calories, protein, carbs, fat,
                          fiber=0.0, source="unknown", match_quality="estimated",
                          match_score=0.0):
    """构造标准化营养对象"""
    return {
        "food_name": food_name,
        "calories_per_100g": round(float(calories), 1),
        "protein_g": round(float(protein), 1),
        "carbs_g": round(float(carbs), 1),
        "fat_g": round(float(fat), 1),
        "fiber_g": round(float(fiber), 1),
        "source": source,
        "match_quality": match_quality,
        "match_score": round(float(match_score), 2),
    }


# =========================== 模糊匹配引擎 ===========================


def strip_modifiers(food_name: str) -> list[str]:
    """
    剥离中文食物名称的修饰词，生成候选词列表（按优先级降序）。

    示例:
      "全麦面包"     → ["全麦面包", "麦面包", "面包"]
      "红烧牛肉面"   → ["红烧牛肉面", "牛肉面", "牛肉", "面"]
      "冰镇西瓜汁"   → ["冰镇西瓜汁", "镇西瓜汁", "西瓜汁", "西瓜"]
    """
    candidates = [food_name]

    for pattern in MODIFIER_PATTERNS:
        stripped = re.sub(pattern, "", candidates[-1])
        if stripped and stripped != candidates[-1] and len(stripped) >= 1:
            candidates.append(stripped)

    # 去重、保序、至少保留原名
    seen = set()
    unique = []
    for c in candidates:
        if c not in seen:
            seen.add(c)
            unique.append(c)

    # 追加预处理形态 → 基础食材映射
    # 例："鸡丁" → "鸡肉"（鸡丁本质就是鸡肉）
    for c in list(unique):
        if c in PREPARED_FORM_TO_BASE and PREPARED_FORM_TO_BASE[c] not in seen:
            unique.append(PREPARED_FORM_TO_BASE[c])
            seen.add(PREPARED_FORM_TO_BASE[c])

    # 过滤过短的（单字通常太宽泛）
    unique = [c for c in unique if len(c) >= 2 or c == food_name]

    return unique


def get_translation(food_name: str) -> Optional[str]:
    """获取中文食物名的英文翻译"""
    # 精确匹配
    if food_name in FOOD_NAME_TRANSLATIONS:
        return FOOD_NAME_TRANSLATIONS[food_name]
    # 前缀匹配（处理"牛肉面"这种复合词）
    for cn, en in FOOD_NAME_TRANSLATIONS.items():
        if food_name.endswith(cn) or food_name.startswith(cn):
            return en
    return None


# =========================== Open Food Facts API ===========================


def search_open_food_facts(query: str, page_size: int = 5) -> list[dict]:
    """
    搜索 Open Food Facts 数据库。

    返回: 产品列表，每个产品含 nutriments 字段
    """
    if requests is None:
        logging.debug("[Open Food Facts] requests 库未安装，跳过")
        return []

    url = f"{OFF_BASE_URL}/cgi/search.pl"
    params = {
        "search_terms": query,
        "search_simple": 1,
        "action": "process",
        "json": 1,
        "page_size": page_size,
        "sort_by": "unique_scans_n",
    }

    try:
        resp = requests.get(url, params=params, timeout=REQUEST_TIMEOUT,
                            headers={"User-Agent": "MintHealth/1.0 (food calorie app)"})
        data = resp.json()
        if data.get("count", 0) > 0:
            return data.get("products", [])
    except Exception as e:
        logging.warning("[Open Food Facts] 搜索 '%s' 失败: %s", query, e)

    return []


def parse_open_food_facts_nutrients(product: dict) -> Optional[dict]:
    """
    从 Open Food Facts 产品中提取标准化营养数据（每 100g）。
    """
    nutriments = product.get("nutriments", {})
    if not nutriments:
        return None

    calories = nutriments.get("energy-kcal_100g") or nutriments.get("energy-kcal")
    if calories is None:
        # 尝试从千焦换算 (1 kcal ≈ 4.184 kJ)
        kj = nutriments.get("energy_100g") or nutriments.get("energy")
        if kj:
            calories = float(kj) / 4.184

    if calories is None:
        return None

    return {
        "calories": float(calories),
        "protein": float(nutriments.get("proteins_100g", nutriments.get("proteins", 0) or 0)),
        "carbs": float(nutriments.get("carbohydrates_100g", nutriments.get("carbohydrates", 0) or 0)),
        "fat": float(nutriments.get("fat_100g", nutriments.get("fat", 0) or 0)),
        "fiber": float(nutriments.get("fiber_100g", nutriments.get("fiber", 0) or 0)),
        "product_name": product.get("product_name", ""),
    }


# =========================== USDA FoodData Central API ===========================


def search_usda(query: str, page_size: int = 5) -> list[dict]:
    """
    搜索 USDA FoodData Central。

    需要 USDA_API_KEY 环境变量。
    免费注册: https://fdc.nal.usda.gov/api-key-signup.html
    """
    if not USDA_API_KEY:
        logging.debug("[USDA] API Key 未配置，跳过")
        return []

    if requests is None:
        logging.debug("[USDA] requests 库未安装，跳过")
        return []

    url = f"{USDA_BASE_URL}/foods/search"
    params = {
        "api_key": USDA_API_KEY,
        "query": query,
        "pageSize": page_size,
        "dataType": ["Foundation", "SR Legacy"],  # 优先科学数据，排除品牌产品
    }

    try:
        resp = requests.get(url, params=params, timeout=REQUEST_TIMEOUT)
        data = resp.json()
        return data.get("foods", [])
    except Exception as e:
        logging.warning("[USDA] 搜索 '%s' 失败: %s", query, e)

    return []


def parse_usda_nutrients(food: dict) -> Optional[dict]:
    """
    从 USDA 食物对象中提取标准化营养数据（每 100g）。
    """
    nutrients = food.get("foodNutrients", [])
    if not nutrients:
        return None

    def find_value(name_pattern: str) -> Optional[float]:
        for n in nutrients:
            n_name = n.get("nutrientName", "").lower()
            if re.search(name_pattern, n_name):
                val = n.get("value")
                return float(val) if val else None
        return None

    calories = find_value("energy")
    protein = find_value("protein")
    carbs = find_value("carbohydrate")
    fat = find_value("total lipid|total fat")
    fiber = find_value("fiber")

    if calories is None:
        return None

    return {
        "calories": calories,
        "protein": protein or 0,
        "carbs": carbs or 0,
        "fat": fat or 0,
        "fiber": fiber or 0,
        "product_name": food.get("description", ""),
    }


# =========================== 内部估算兜底表 ===========================
#
# 当两个外部 API 都查不到时，使用内置的常见食物营养表。
# 数据来源：中国食物成分表 + USDA 公开数据。
# 单位：每 100 克

FALLBACK_NUTRITION_DB = {
    # ===== 主食 =====
    "米饭":      (116, 2.6, 25.9, 0.3, 0.3),
    "面条":      (137, 4.5, 25.0, 1.2, 0.8),
    "馒头":      (223, 7.0, 44.2, 1.1, 1.3),
    "面包":      (266, 8.5, 49.0, 3.4, 2.7),
    "花卷":      (214, 6.4, 44.1, 1.0, 1.5),
    "饺子":      (198, 7.5, 28.0, 7.2, 1.2),
    "粥":        (46,  1.1, 9.7,  0.3, 0.5),
    "油条":      (386, 6.9, 50.0, 17.6,0.9),
    "烧饼":      (330, 8.0, 60.0, 6.0, 2.0),
    "包子":      (227, 7.3, 28.0, 10.0,1.2),
    "年糕":      (154, 3.3, 33.0, 0.6, 0.7),
    "炒饭":      (170, 5.5, 22.0, 6.5, 1.0),
    "粽子":      (180, 4.5, 35.0, 3.0, 2.0),

    # ===== 肉类 =====
    "鸡肉":      (167, 25.3, 0,    6.8,  0),
    "猪肉":      (242, 16.5, 0,    19.5, 0),
    "牛肉":      (182, 22.0, 0,    10.0, 0),
    "羊肉":      (203, 19.0, 0,    14.1, 0),
    "鸭肉":      (240, 15.5, 0.1,  19.8, 0),
    "鱼肉":      (120, 20.0, 0,    4.0,  0),
    "虾":        (99,  21.0, 0.2,  0.8,  0),
    "鸡蛋":      (155, 12.6, 1.1,  10.6, 0),
    "火腿":      (330, 14.0, 10.0, 27.0, 0),
    "香肠":      (336, 13.0, 2.5,  30.0, 0),
    "培根":      (541, 12.0, 1.0,  53.0, 0),
    "排骨":      (264, 16.0, 0,    21.5, 0),

    # ===== 蔬菜 =====
    "番茄":      (18,  0.9, 3.9,  0.2,  1.2),
    "土豆":      (77,  2.0, 17.5, 0.1,  2.2),
    "白菜":      (13,  1.5, 2.2,  0.2,  1.0),
    "菠菜":      (23,  2.9, 3.6,  0.4,  2.2),
    "生菜":      (15,  1.4, 2.8,  0.2,  1.3),
    "黄瓜":      (16,  0.7, 2.9,  0.1,  0.5),
    "胡萝卜":    (41,  0.9, 9.6,  0.2,  2.8),
    "西兰花":    (34,  2.8, 6.6,  0.4,  2.6),
    "花菜":      (25,  1.9, 5.0,  0.3,  2.0),
    "茄子":      (25,  1.0, 5.9,  0.2,  3.0),
    "青椒":      (20,  0.9, 4.6,  0.2,  1.7),
    "洋葱":      (40,  1.1, 9.3,  0.1,  1.7),
    "蘑菇":      (22,  3.1, 3.3,  0.3,  1.0),
    "豆腐":      (76,  8.1, 1.9,  4.8,  0.3),
    "豆芽":      (30,  3.0, 5.0,  0.5,  1.8),
    "芹菜":      (16,  0.7, 3.0,  0.2,  1.6),
    "玉米":      (112, 3.3, 22.8, 1.2,  2.7),
    "南瓜":      (26,  1.0, 6.5,  0.1,  0.5),
    "红薯":      (86,  1.6, 20.1, 0.1,  3.0),

    # ===== 水果 =====
    "苹果":      (52,  0.3, 13.8, 0.2,  2.4),
    "香蕉":      (89,  1.1, 22.8, 0.3,  2.6),
    "橙子":      (47,  0.9, 11.8, 0.1,  2.4),
    "葡萄":      (69,  0.7, 18.1, 0.2,  0.9),
    "西瓜":      (30,  0.6, 7.6,  0.2,  0.4),
    "草莓":      (32,  0.7, 7.7,  0.3,  2.0),
    "蓝莓":      (57,  0.7, 14.5, 0.3,  2.4),
    "芒果":      (60,  0.8, 15.0, 0.4,  1.6),
    "桃子":      (39,  0.9, 9.5,  0.3,  1.5),
    "梨":        (57,  0.4, 15.2, 0.1,  3.1),
    "猕猴桃":    (61,  1.1, 14.7, 0.5,  3.0),
    "樱桃":      (63,  1.1, 16.0, 0.2,  2.1),
    "柚子":      (42,  0.8, 10.7, 0.1,  1.0),
    "柠檬":      (29,  1.1, 9.3,  0.3,  2.8),
    "牛油果":    (160, 2.0, 8.5,  14.7, 6.7),
    "榴莲":      (147, 1.5, 27.1, 5.3,  3.8),
    "荔枝":      (66,  0.8, 16.5, 0.4,  1.3),
    "火龙果":    (55,  1.1, 13.0, 0.4,  1.6),

    # ===== 饮料 =====
    "牛奶":      (61,  3.2, 4.8,  3.3,  0),
    "豆浆":      (33,  2.9, 1.2,  1.5,  0.4),
    "酸奶":      (63,  3.5, 7.0,  2.5,  0),
    "咖啡":      (2,   0.1, 0,    0,    0),
    "茶":        (1,   0,   0.2,  0,    0),
    "果汁":      (45,  0.4, 10.4, 0.1,  0.2),
    "可乐":      (42,  0,   10.6, 0,    0),
    "奶茶":      (68,  1.0, 10.0, 2.5,  0),

    # ===== 零食 =====
    "巧克力":    (546, 4.9, 59.4, 31.3, 7.0),
    "饼干":      (450, 7.0, 70.0, 15.0, 2.0),
    "蛋糕":      (350, 6.0, 45.0, 16.0, 1.0),
    "冰淇淋":    (207, 3.5, 24.0, 11.0, 0.7),
    "薯片":      (536, 5.0, 53.0, 33.0, 3.0),
    "坚果":      (600, 20.0,15.0, 55.0, 9.0),
    "披萨":      (266, 11.0,33.0, 10.0, 2.3),
    "汉堡":      (295, 12.0,30.0, 14.0, 1.5),
    "三明治":    (250, 10.0,30.0, 10.0, 2.0),
    "沙拉":      (45,  2.0, 5.0,  2.0,  2.5),
    "寿司":      (140, 5.0, 28.0, 1.5,  0.5),
}


def search_fallback(food_name: str) -> Optional[dict]:
    """
    在本地估算表中查找最接近的匹配。
    先精确匹配，再逐字缩减匹配。
    """
    # 精确匹配
    if food_name in FALLBACK_NUTRITION_DB:
        vals = FALLBACK_NUTRITION_DB[food_name]
        return {
            "calories": vals[0], "protein": vals[1],
            "carbs": vals[2], "fat": vals[3], "fiber": vals[4],
            "product_name": food_name,
        }

    # 子串匹配（按匹配长度降序，优先返回最长匹配）
    candidates = []
    for name, vals in FALLBACK_NUTRITION_DB.items():
        if name in food_name or food_name in name:
            candidates.append((len(name), name, vals))

    if candidates:
        candidates.sort(key=lambda x: x[0], reverse=True)
        best = candidates[0]
        return {
            "calories": best[2][0], "protein": best[2][1],
            "carbs": best[2][2], "fat": best[2][3], "fiber": best[2][4],
            "product_name": best[1],
        }

    return None


# =========================== 核心查询函数 ===========================


def lookup_nutrition(food_name: str) -> dict:
    """
    查询食物的营养成分（每 100 克）。

    查询优先级：
      1. USDA FoodData Central（需 API Key，数据最准）
      2. Open Food Facts（免费，国际数据）
      3. 本地估算表（离线兜底）

    参数:
        food_name: 食物名称，如 "苹果"、"全麦面包"、"宫保鸡丁"

    返回:
        {
            "food_name":         "面包",
            "calories_per_100g": 266.0,
            "protein_g":          8.5,
            "carbs_g":           49.0,
            "fat_g":              3.4,
            "fiber_g":            2.7,
            "source":            "usda",
            "match_quality":     "fuzzy",
            "match_score":        0.85,
        }
    """
    original_name = food_name.strip()

    # ═══════════════════════════════════════════════════════
    # 第 0 步：查缓存（MD5 Key，24h 新鲜 / 7d 过期）
    # ═══════════════════════════════════════════════════════
    cached = _cache.get(original_name)
    if cached is not None:
        # 新鲜期内直接返回，陈旧期也返回但记录日志
        return cached

    # ═══════════════════════════════════════════════════════
    # 缓存未命中 → 执行实际查询
    # ═══════════════════════════════════════════════════════
    candidates = strip_modifiers(original_name)
    logging.info("[Nutrition] 查询 '%s' → 候选词: %s", original_name, candidates)

    final_result = None

    # ---- 对每个候选词尝试查询 ----
    for candidate in candidates:
        result = _try_all_sources(candidate)
        if result:
            # 如果候选词 ≠ 原名，标记为 fuzzy
            if candidate != original_name:
                result["match_quality"] = "fuzzy"
                result["match_score"] = max(0.5, result["match_score"] - 0.15)
            final_result = result
            break

        # 尝试英文翻译
        if final_result is None:
            en_name = get_translation(candidate)
            if en_name:
                logging.info("[Nutrition] 翻译 '%s' → '%s'", candidate, en_name)
                result = _try_all_sources(en_name)
                if result:
                    result["match_quality"] = "translated"
                    result["match_score"] = max(0.4, result["match_score"] - 0.2)
                    final_result = result
                    break

    # ---- 全部失败，使用本地估算表 ----
    if final_result is None:
        logging.warning("[Nutrition] 外部 API 均未找到 '%s'，使用本地估算", original_name)
        fb = search_fallback(original_name)
        if fb:
            final_result = make_nutrition_result(
                food_name=fb["product_name"],
                calories=fb["calories"],
                protein=fb["protein"],
                carbs=fb["carbs"],
                fat=fb["fat"],
                fiber=fb["fiber"],
                source="fallback",
                match_quality="estimated",
                match_score=0.3,
            )
        else:
            # 彻底找不到，返回空营养值
            final_result = make_nutrition_result(
                food_name=original_name,
                calories=0, protein=0, carbs=0, fat=0, fiber=0,
                source="unknown",
                match_quality="unknown",
                match_score=0.0,
            )

    # ═══════════════════════════════════════════════════════
    # 存入缓存（7 天过期）
    # ═══════════════════════════════════════════════════════
    if final_result and final_result.get("calories_per_100g", 0) > 0:
        # 去除内部标记再存入缓存
        clean = {k: v for k, v in final_result.items() if not k.startswith("_")}
        _cache.set(original_name, clean)

    return final_result


def _try_all_sources(query: str) -> Optional[dict]:
    """依次尝试 USDA → Open Food Facts → Fallback"""

    # 1. USDA
    if USDA_API_KEY:
        foods = search_usda(query)
        for food in foods:
            nutrients = parse_usda_nutrients(food)
            if nutrients and nutrients["calories"] > 0:
                return make_nutrition_result(
                    food_name=nutrients["product_name"] or query,
                    calories=nutrients["calories"],
                    protein=nutrients["protein"],
                    carbs=nutrients["carbs"],
                    fat=nutrients["fat"],
                    fiber=nutrients["fiber"],
                    source="usda",
                    match_quality="exact" if nutrients["product_name"].lower() == query.lower() else "fuzzy",
                    match_score=0.9 if nutrients["product_name"].lower() == query.lower() else 0.75,
                )

    # 2. Open Food Facts
    products = search_open_food_facts(query)
    for product in products:
        nutrients = parse_open_food_facts_nutrients(product)
        if nutrients and nutrients["calories"] > 0:
            product_name = nutrients["product_name"] or query
            return make_nutrition_result(
                food_name=product_name,
                calories=nutrients["calories"],
                protein=nutrients["protein"],
                carbs=nutrients["carbs"],
                fat=nutrients["fat"],
                fiber=nutrients["fiber"],
                source="open_food_facts",
                match_quality="exact" if product_name.lower() == query.lower() else "fuzzy",
                match_score=0.8 if product_name.lower() == query.lower() else 0.6,
            )

    # 3. 本地估算
    fb = search_fallback(query)
    if fb:
        return make_nutrition_result(
            food_name=fb["product_name"],
            calories=fb["calories"],
            protein=fb["protein"],
            carbs=fb["carbs"],
            fat=fb["fat"],
            fiber=fb["fiber"],
            source="fallback",
            match_quality="estimated",
            match_score=0.35,
        )

    return None


# =========================== 自测 ===========================

if __name__ == "__main__":
    test_foods = [
        "苹果",
        "全麦面包",
        "红烧牛肉面",
        "宫保鸡丁",
        "pizza",
        "珍珠奶茶",
    ]

    print("=" * 70)
    print("  营养查询自测")
    print(f"  USDA API Key: {'***已配置***' if USDA_API_KEY else '❌ 未配置（将使用 Open Food Facts）'}")
    stats = _cache.stats()
    print(f"  缓存状态: {stats['total']} 条 (新鲜:{stats['fresh']} 陈旧:{stats['stale']})")
    print("=" * 70)

    # 第一轮：种子缓存命中
    print("\n--- 第 1 轮：应为缓存命中 (fresh) ---")
    for food in test_foods[:3]:
        print(f"\n🔍 查询: {food}")
        print(f"   候选词: {strip_modifiers(food)}")
        result = lookup_nutrition(food)
        print(f"   匹配: {result['food_name']}")
        print(f"   热量: {result['calories_per_100g']} kcal/100g")
        print(f"   蛋白质: {result['protein_g']}g  碳水: {result['carbs_g']}g  脂肪: {result['fat_g']}g")
        print(f"   来源: {result['source']}  质量: {result['match_quality']}  分数: {result['match_score']}")
        if result.get('_cache_status'):
            print(f"   ⚡ 缓存: {result['_cache_status']}")

    # 第二轮：相同查询再次命中
    print("\n\n--- 第 2 轮：相同查询（全部缓存命中）---")
    for food in test_foods[:3]:
        result = lookup_nutrition(food)
        status = result.get('_cache_status', 'miss')
        print(f"  {food:10s} → {result['food_name']:8s} | {result['calories_per_100g']:5.0f} kcal | cache={status}")

    print(f"\n📊 最终缓存统计: {_cache.stats()}")

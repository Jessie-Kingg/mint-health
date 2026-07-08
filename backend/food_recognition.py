"""
食物识别后端接口 — Qwen3-VL-30B-A3B-Thinking

将前端传来的纯 Base64 图片拼接为完整的 Data URL 格式后，
发送到 Qwen3-VL 模型进行食物识别，返回结构化 JSON。

部署方式（任选其一）：
  1. 云函数：Alibaba Cloud Function Compute / 其他 FaaS 平台
  2. 自建服务：python api/food-recognition.py  →  Flask 开发服务器
  3. 容器化：Docker + uvicorn/gunicorn

依赖安装：
  pip install flask openai

环境变量：
  DASHSCOPE_API_KEY  你的 DashScope API Key
  DASHSCOPE_BASE_URL 默认 https://dashscope.aliyuncs.com/compatible-mode/v1
"""

import os
import re
import json
import logging
import threading
from pathlib import Path
from flask import Flask, request, jsonify

# ---------- CORS 中间件 ----------
try:
    from flask_cors import CORS
except ImportError:
    CORS = None
    logging.warning("flask-cors 未安装，请执行: pip install flask-cors")

# ---------- 内部模块 ----------
try:
    from nutrition_lookup import lookup_nutrition
except ImportError:
    lookup_nutrition = None
    logging.warning("nutrition_lookup 模块未找到，营养查询功能不可用")

# ---------- DashScope OpenAI 兼容客户端 ----------
try:
    from openai import OpenAI
except ImportError:
    OpenAI = None
    logging.warning("openai 库未安装，请执行: pip install openai")

app = Flask(__name__)
logging.basicConfig(level=logging.INFO, format="[%(asctime)s] %(levelname)s %(message)s")

# =========================== CORS 配置 ===========================

# 允许的源列表（开发环境）
# 生产环境应替换为实际域名，如 'https://mint-health.example.com'
# 开发环境设为 '*' 允许所有源（最省事），或列出具体端口
_DEFAULT_ORIGINS = (
    "http://localhost:5173,http://127.0.0.1:5173,"   # Vite
    "http://localhost:5500,http://127.0.0.1:5500,"   # VS Code Live Server
    "http://localhost:3000,http://127.0.0.1:3000,"   # 后端同源
    "http://localhost:8080,http://127.0.0.1:8080"    # 其他常见端口
)
CORS_ORIGINS_ENV = os.getenv("CORS_ORIGINS", _DEFAULT_ORIGINS)
ALLOWED_ORIGINS = CORS_ORIGINS_ENV.split(",") if CORS_ORIGINS_ENV != "*" else ["*"]

if CORS is not None:
    CORS(app, origins=ALLOWED_ORIGINS, supports_credentials=True)
    logging.info("[CORS] ✅ 已启用，允许源: %s", ALLOWED_ORIGINS)
else:
    @app.after_request
    def add_cors_headers(response):
        """手动 CORS 降级方案（flask-cors 未安装时）"""
        origin = request.headers.get("Origin", "")
        if origin in ALLOWED_ORIGINS or "*" in ALLOWED_ORIGINS:
            response.headers["Access-Control-Allow-Origin"] = origin
        else:
            response.headers["Access-Control-Allow-Origin"] = ALLOWED_ORIGINS[0]
        response.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, DELETE, OPTIONS"
        response.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
        response.headers["Access-Control-Allow-Credentials"] = "true"
        return response

    @app.route("/<path:path>", methods=["OPTIONS"])
    @app.route("/", methods=["OPTIONS"])
    def handle_options(path=""):
        """处理浏览器预检请求"""
        return jsonify({"ok": True}), 200

    logging.info("[CORS] ⚠️ 手动模式（flask-cors 未安装），允许源: %s", ALLOWED_ORIGINS)

# =========================== 配置 ===========================

DASHSCOPE_API_KEY = os.getenv("DASHSCOPE_API_KEY", "")
DASHSCOPE_BASE_URL = os.getenv(
    "DASHSCOPE_BASE_URL",
    "https://dashscope.aliyuncs.com/compatible-mode/v1",
)
MODEL_NAME = "qwen3-vl-30b-a3b-thinking"

# 食物类别白名单
VALID_CATEGORIES = {"主食", "肉类", "蔬菜", "水果", "饮料", "零食", "汤品", "其他"}

# =========================== 核心逻辑 ===========================


def build_system_prompt() -> str:
    """构造 system prompt：严格约束 AI 输出格式"""
    return """你是一台食物热量分析仪。你的唯一任务是识别图片中的食物。

识别规则：
1. 仔细观察图片，判断图中是什么食物或菜品
2. 根据食物的主要成分，归类到：主食、肉类、蔬菜、水果、饮料、零食、汤品、其他
3. 估算该食物的热量（千卡），以一份/一人份为单位
4. 给出你的置信度（0-1之间的小数）

你必须**只输出**以下 JSON 格式，不要输出任何其他文字、解释或 markdown 标记：

{"name":"食物名称","confidence":0.92,"category":"主食","calories":350}

JSON 字段说明：
- name: 食物中文名称，简洁准确
- confidence: 识别置信度，0-1之间的小数
- category: 食物类别，必须是以下之一：主食、肉类、蔬菜、水果、饮料、零食、汤品、其他
- calories: 估算热量（千卡），整数"""


def build_user_prompt() -> str:
    """构造 user prompt"""
    return "请识别这张图片中的食物，直接返回 JSON。"


def build_api_messages(base64_str: str) -> list:
    """
    ╔══════════════════════════════════════════════════════════╗
    ║  关键步骤：将纯 Base64 拼接为 Data URL 格式              ║
    ║                                                          ║
    ║  输入:  "/9j/4AAQSkZJRg..."   (纯 Base64，无前缀)       ║
    ║  拼接:  "data:image/jpeg;base64," + pure_base64          ║
    ║  输出:  "data:image/jpeg;base64,/9j/4AAQSkZJRg..."       ║
    ╚══════════════════════════════════════════════════════════╝
    """
    # 拼接 Data URL（如果前端传入的已含前缀，则直接使用）
    if base64_str.startswith("data:"):
        data_url = base64_str
    else:
        # 默认图片来自前端 Canvas 压缩，输出格式为 JPEG
        data_url = f"data:image/jpeg;base64,{base64_str}"

    return [
        {"role": "system", "content": build_system_prompt()},
        {
            "role": "user",
            "content": [
                {
                    "type": "image_url",
                    "image_url": {"url": data_url},
                },
                {"type": "text", "text": build_user_prompt()},
            ],
        },
    ]


def parse_ai_response(raw_text: str) -> dict:
    """
    从 AI 返回的原始文本中提取 JSON。

    兼容以下情况：
      - 纯 JSON: '{"name":"苹果"...}'
      - Markdown 代码块: '```json { ... } ```'
      - 前后带杂文: '识别结果是 {"name":"苹果"...}，供参考'
    """
    # 尝试 1：去掉 markdown 代码块
    if "```" in raw_text:
        match = re.search(r"```(?:json)?\s*\n?([\s\S]*?)\n?```", raw_text)
        if match:
            raw_text = match.group(1).strip()

    # 尝试 2：提取第一个完整 JSON 对象
    match = re.search(r"\{[^{}]*\}", raw_text)
    if match:
        raw_text = match.group(0)

    # 解析
    try:
        result = json.loads(raw_text.strip())
    except json.JSONDecodeError:
        # 尝试修复常见问题：单引号 → 双引号，尾逗号等
        cleaned = raw_text.strip().replace("'", '"')
        cleaned = re.sub(r",\s*}", "}", cleaned)
        cleaned = re.sub(r",\s*]", "]", cleaned)
        try:
            result = json.loads(cleaned)
        except json.JSONDecodeError:
            raise ValueError(f"AI 返回内容无法解析为 JSON。原始内容：{raw_text[:200]}")

    # 校验必填字段
    if "name" not in result:
        raise ValueError("AI 返回的 JSON 缺少 'name' 字段")

    # 标准化
    return {
        "name": str(result.get("name", "")).strip(),
        "confidence": float(result.get("confidence", 0.5)),
        "category": str(result.get("category", "其他")).strip(),
        "calories": int(result.get("calories", 0)),
    }


def call_qwen_vl(base64_str: str) -> dict:
    """
    调用 Qwen3-VL 模型进行食物识别。

    参数:
        base64_str: 纯 Base64 字符串（不含 data:... 前缀）

    返回:
        {"name": "苹果", "confidence": 0.95, "category": "水果", "calories": 52}
    """
    if OpenAI is None:
        raise RuntimeError("openai 库未安装，请执行: pip install openai")

    client = OpenAI(
        api_key=DASHSCOPE_API_KEY,
        base_url=DASHSCOPE_BASE_URL,
    )

    messages = build_api_messages(base64_str)

    logging.info("发送请求到模型: %s", MODEL_NAME)
    logging.info("Base64 长度: %d 字符", len(base64_str))

    completion = client.chat.completions.create(
        model=MODEL_NAME,
        messages=messages,
        temperature=0.1,       # 低温 → 更稳定的 JSON 输出
        max_tokens=256,        # JSON 很短，没必要更多
        extra_body={
            "vl_high_resolution_images": True,   # 高清识别（Qwen VL 特有）
        },
    )

    raw_text = completion.choices[0].message.content.strip()
    logging.info("AI 原始返回: %s", raw_text)

    result = parse_ai_response(raw_text)

    # 校验类别
    if result["category"] not in VALID_CATEGORIES:
        logging.warning("未知类别 '%s'，归类为'其他'", result["category"])
        result["category"] = "其他"

    # 校验置信度
    result["confidence"] = max(0.0, min(1.0, result["confidence"]))

    # 校验热量
    if result["calories"] < 0:
        result["calories"] = 0
    if result["calories"] > 3000:
        result["calories"] = min(result["calories"], 3000)

    return result


# =========================== 数据备份配置 ===========================

BACKUP_DIR = Path(os.getenv("BACKUP_DIR", os.path.join(os.path.dirname(__file__), "backup")))
BACKUP_DIR.mkdir(parents=True, exist_ok=True)  # 确保备份目录存在

# 文件写入锁（防止并发写入时文件损坏）
_backup_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()


def _get_lock(date_str: str) -> threading.Lock:
    """获取指定日期的文件锁"""
    with _locks_guard:
        if date_str not in _backup_locks:
            _backup_locks[date_str] = threading.Lock()
        return _backup_locks[date_str]


def _backup_path(date_str: str) -> Path:
    """生成备份文件路径：/backup/2026-07-06.json"""
    # 安全校验：防止路径穿越
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", date_str):
        raise ValueError(f"非法日期格式: {date_str}")
    return BACKUP_DIR / f"{date_str}.json"


def read_backup(date_str: str) -> dict:
    """
    读取指定日期的备份文件。

    返回:
        {"records": [...], "date": "2026-07-06", "synced_at": "...", "record_count": N}
        如果文件不存在，返回空结构。
    """
    path = _backup_path(date_str)
    if not path.exists():
        return {"records": [], "date": date_str, "synced_at": None, "record_count": 0}

    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data
    except (json.JSONDecodeError, IOError) as e:
        logging.error("[Backup] 读取 %s 失败: %s", date_str, e)
        return {"records": [], "date": date_str, "synced_at": None, "record_count": 0}


def write_backup(date_str: str, incoming_records: list) -> dict:
    """
    将增量记录合并到指定日期的备份文件。

    合并策略：
      - 以 record.id 为主键去重
      - 新记录覆盖同名 ID 的旧记录（以更新时间为准）
      - 保留不在本次同步范围内的旧记录

    返回:
        {"success": True, "date": "...", "new_count": N, "total_count": M, "file": "..."}
    """
    path = _backup_path(date_str)
    lock = _get_lock(date_str)

    with lock:
        # 读取已有数据
        existing = read_backup(date_str)
        existing_records = existing.get("records", [])

        # 构建 ID 索引
        existing_map = {r.get("id"): r for r in existing_records if r.get("id")}

        # 合并：新记录覆盖旧记录（以 id 为键）
        new_added = 0
        for record in incoming_records:
            rid = record.get("id")
            if not rid:
                continue
            if rid not in existing_map:
                new_added += 1
            existing_map[rid] = record  # 更新或新增

        # 按创建时间倒序排列
        merged = sorted(
            existing_map.values(),
            key=lambda r: r.get("createdAt", ""),
            reverse=True,
        )

        # 写入文件
        backup_data = {
            "date": date_str,
            "synced_at": _now_iso(),
            "record_count": len(merged),
            "records": merged,
        }

        with open(path, "w", encoding="utf-8") as f:
            json.dump(backup_data, f, ensure_ascii=False, indent=2)

        logging.info("[Backup] 💾 %s: +%d 条新增 → 共 %d 条", date_str, new_added, len(merged))

        return {
            "success": True,
            "date": date_str,
            "new_count": new_added,
            "total_count": len(merged),
            "file": str(path),
        }


def list_backup_dates() -> list[str]:
    """列出所有已备份的日期"""
    dates = []
    for f in sorted(BACKUP_DIR.glob("*.json"), reverse=True):
        name = f.stem  # "2026-07-06"
        if re.match(r"^\d{4}-\d{2}-\d{2}$", name):
            dates.append(name)
    return dates


def _now_iso() -> str:
    """当前 UTC 时间 ISO 格式"""
    from datetime import datetime, timezone
    return datetime.now(timezone.utc).isoformat()


# =========================== Flask 路由 ===========================


@app.route("/api/recognize-food", methods=["POST"])
def recognize_food():
    """
    食物识别接口

    Request Body (JSON):
      {
        "image_base64": "/9j/4AAQSkZJRg..."    ← 纯 Base64，不含 data: 前缀
      }

    Response 200:
      {
        "success": true,
        "data": {
          "name":        "宫保鸡丁",
          "confidence":  0.93,
          "category":    "肉类",
          "calories":    480
        }
      }

    Response 400/500:
      {
        "success": false,
        "error": "错误描述"
      }
    """
    try:
        body = request.get_json(silent=True)
        if not body:
            return jsonify({"success": False, "error": "请求体为空或不是 JSON"}), 400

        base64_str = body.get("image_base64", "").strip()
        if not base64_str:
            return jsonify({"success": False, "error": "缺少 image_base64 字段"}), 400

        # 去除可能的空白字符和换行
        base64_str = re.sub(r"\s+", "", base64_str)

        # 校验 Base64 合法性（允许 data: 前缀透传）
        if base64_str.startswith("data:"):
            # 提取纯 Base64 部分用于长度校验
            if "," in base64_str:
                pure = base64_str.split(",", 1)[1]
            else:
                pure = base64_str
        else:
            pure = base64_str

        if len(pure) < 100:
            return jsonify({"success": False, "error": "Base64 数据过短，可能无效"}), 400

        # 调用模型
        result = call_qwen_vl(base64_str)

        logging.info("识别成功: name=%s, category=%s, confidence=%.2f, calories=%d",
                      result["name"], result["category"], result["confidence"], result["calories"])

        return jsonify({"success": True, "data": result})

    except ValueError as e:
        logging.error("解析错误: %s", e)
        return jsonify({"success": False, "error": str(e)}), 422

    except Exception as e:
        logging.exception("识别失败")
        return jsonify({"success": False, "error": f"识别服务异常: {str(e)}"}), 500


@app.route("/api/health", methods=["GET"])
def health():
    """健康检查"""
    return jsonify({
        "status": "ok",
        "model": MODEL_NAME,
        "api_configured": bool(DASHSCOPE_API_KEY),
        "nutrition_available": lookup_nutrition is not None,
    })


@app.route("/api/proxy/vision", methods=["POST"])
def proxy_vision():
    """
    AI 视觉代理接口 — 与 /api/recognize-food 相同逻辑，独立路径。

    Request Body (JSON):
      { "image_base64": "/9j/4AAQSkZJRg..." }

    Response 200:
      {
        "success": true,
        "data": { "name": "宫保鸡丁", "confidence": 0.93, "category": "肉类", "calories": 480 }
      }
    """
    try:
        body = request.get_json(silent=True)
        if not body:
            return jsonify({"success": False, "error": "请求体为空或不是 JSON"}), 400

        base64_str = body.get("image_base64", "").strip()
        if not base64_str:
            return jsonify({"success": False, "error": "缺少 image_base64 字段"}), 400

        base64_str = re.sub(r"\s+", "", base64_str)

        if base64_str.startswith("data:") and "," in base64_str:
            pure = base64_str.split(",", 1)[1]
        else:
            pure = base64_str

        if len(pure) < 100:
            return jsonify({"success": False, "error": "Base64 数据过短，可能无效"}), 400

        result = call_qwen_vl(base64_str)

        logging.info("识别成功(proxy): name=%s, category=%s, confidence=%.2f",
                      result["name"], result["category"], result["confidence"])

        return jsonify({"success": True, "data": result})

    except ValueError as e:
        logging.error("解析错误(proxy): %s", e)
        return jsonify({"success": False, "error": str(e)}), 422
    except Exception as e:
        logging.exception("识别失败(proxy)")
        return jsonify({"success": False, "error": f"识别服务异常: {str(e)}"}), 500


@app.route("/api/nutrition", methods=["POST"])
def nutrition():
    """
    营养查询接口

    接收 AI 识别出的食物名称，返回该食物的营养成分（每 100 克）。

    Request Body (JSON):
      { "food_name": "全麦面包" }

    Response 200:
      {
        "success": true,
        "data": {
          "food_name":         "面包",
          "calories_per_100g": 266.0,
          "protein_g":          8.5,
          "carbs_g":           49.0,
          "fat_g":              3.4,
          "fiber_g":            2.7,
          "source":            "fallback",
          "match_quality":     "fuzzy",
          "match_score":        0.65
        }
      }
    """
    try:
        body = request.get_json(silent=True)
        if not body:
            return jsonify({"success": False, "error": "请求体为空或不是 JSON"}), 400

        food_name = body.get("food_name", "").strip()
        if not food_name:
            return jsonify({"success": False, "error": "缺少 food_name 字段"}), 400

        if lookup_nutrition is None:
            return jsonify({"success": False, "error": "营养查询模块未安装"}), 503

        result = lookup_nutrition(food_name)

        logging.info("营养查询: '%s' → '%s' (source=%s, score=%.2f)",
                      food_name, result["food_name"],
                      result["source"], result["match_score"])

        return jsonify({"success": True, "data": result})

    except Exception as e:
        logging.exception("营养查询失败")
        return jsonify({"success": False, "error": f"查询异常: {str(e)}"}), 500


@app.route("/api/sync", methods=["POST"])
def sync_records():
    """
    数据备份同步接口（无需认证，纯数据备份）。

    前端将当天的完整历史记录 JSON 发过来，后端合并写入
    /backup/YYYY-MM-DD.json 文件。

    Request Body (JSON):
      {
        "records": [
          { "id": "record_123", "foodName": "苹果", "calories": 52, ... },
          { "id": "meal_456",  "foodName": "午餐合集", "calories": 520, "recordType": "meal", "items": [...], ... }
        ],
        "date": "2026-07-06"    ← 可选，默认今天
      }

    Response 200:
      {
        "success": true,
        "date": "2026-07-06",
        "new_count": 3,
        "total_count": 12,
        "file": "/path/to/backup/2026-07-06.json"
      }
    """
    try:
        body = request.get_json(silent=True)
        if not body:
            return jsonify({"success": False, "error": "请求体为空或不是 JSON"}), 400

        records = body.get("records", [])
        if not isinstance(records, list):
            return jsonify({"success": False, "error": "records 字段必须是数组"}), 400

        date_str = body.get("date", "").strip()
        if not date_str:
            from datetime import date
            date_str = date.today().isoformat()

        # 校验日期格式
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", date_str):
            return jsonify({"success": False, "error": f"日期格式错误: {date_str}，应为 YYYY-MM-DD"}), 400

        if len(records) == 0:
            return jsonify({
                "success": True,
                "date": date_str,
                "new_count": 0,
                "total_count": read_backup(date_str).get("record_count", 0),
                "message": "无新记录",
            })

        result = write_backup(date_str, records)

        return jsonify(result)

    except ValueError as e:
        return jsonify({"success": False, "error": str(e)}), 400
    except Exception as e:
        logging.exception("[Backup] 同步失败")
        return jsonify({"success": False, "error": f"备份异常: {str(e)}"}), 500


@app.route("/api/sync/<date_str>", methods=["GET"])
def get_backup(date_str):
    """
    获取指定日期的备份数据（用于前端数据恢复）。

    GET /api/sync/2026-07-06

    Response 200:
      {
        "success": true,
        "data": {
          "date": "2026-07-06",
          "synced_at": "2026-07-06T12:30:00Z",
          "record_count": 12,
          "records": [...]
        }
      }
    """
    try:
        data = read_backup(date_str)
        if data.get("record_count", 0) == 0:
            return jsonify({
                "success": True,
                "data": data,
                "message": "该日期暂无备份数据",
            })
        return jsonify({"success": True, "data": data})
    except ValueError as e:
        return jsonify({"success": False, "error": str(e)}), 400
    except Exception as e:
        logging.exception("[Backup] 读取失败")
        return jsonify({"success": False, "error": f"读取异常: {str(e)}"}), 500


@app.route("/api/backup/dates", methods=["GET"])
def get_backup_dates():
    """
    获取所有已备份的日期列表（用于前端恢复页面展示可恢复的日期）。

    GET /api/backup/dates

    Response 200:
      {
        "success": true,
        "dates": ["2026-07-06", "2026-07-05", "2026-07-04"]
      }
    """
    try:
        dates = list_backup_dates()
        return jsonify({"success": True, "dates": dates, "count": len(dates)})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


# =========================== 入口 ===========================

if __name__ == "__main__":
    # 支持环境变量配置端口（默认 3000）
    PORT = int(os.getenv("PORT", "3000"))
    HOST = os.getenv("HOST", "0.0.0.0")

    print("=" * 60)
    print("  🍃 Mint Health — 食物识别服务")
    print("  Model:       Qwen3-VL-30B-A3B-Thinking")
    print("=" * 60)
    print(f"  CORS:        {', '.join(ALLOWED_ORIGINS[:3])}{'...' if len(ALLOWED_ORIGINS) > 3 else ''}")
    print(f"  API Key:     {'✅ 已配置' if DASHSCOPE_API_KEY else '❌ 未配置'}")
    print(f"  Mock 降级:   {'✅ 启用' if os.getenv('USE_MOCK_FALLBACK', 'true').lower() == 'true' else '❌ 关闭'}")
    print(f"  备份目录:    {BACKUP_DIR}")
    print("  " + "-" * 56)
    print(f"  Server is running at http://{HOST}:{PORT}")
    print(f"    POST /api/proxy/vision   ← 视觉识别")
    print(f"    POST /api/recognize-food ← 食物识别")
    print(f"    POST /api/nutrition      ← 营养查询")
    print(f"    POST /api/sync           ← 数据备份")
    print(f"    GET  /api/health         ← 健康检查")
    print("=" * 60)

    app.run(host=HOST, port=PORT, debug=True)

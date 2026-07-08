"""
RAG 后端服务 — FastAPI + ChromaDB + OpenAI Embedding

提供基于向量检索的食物营养知识查询 + 多模态食物识别。

端点:
  POST /api/vision          图片识别 + 营养查询（核心接口）
  POST /api/rag/search      语义搜索食物营养数据
  POST /api/rag/enrich      根据食物名称补充完整营养信息
  POST /api/rag/nutrition   智能营养查询 (ChromaDB → USDA)
  POST /api/admin/ingest    重建向量索引
  GET  /api/rag/health      健康检查 + 集合统计

启动:
  uvicorn rag_server:app --host 0.0.0.0 --port 8000 --reload

依赖:
  pip install fastapi uvicorn chromadb openai
"""

import os
import re
import sys
import json
import logging
import asyncio
from typing import Optional
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

import chromadb
from chromadb.config import Settings as ChromaSettings
from openai import OpenAI

# ---------- 内部模块 ----------
sys.path.insert(0, os.path.dirname(__file__))

try:
    from nutrition_lookup import lookup_nutrition as usda_lookup
except ImportError:
    usda_lookup = None
    logging.warning("nutrition_lookup 模块未找到，USDA 兜底不可用")

try:
    from data_import import import_data
except ImportError:
    import_data = None
    logging.warning("data_import 模块未找到，/api/admin/ingest 不可用")

logging.basicConfig(
    level=logging.INFO,
    format="[%(asctime)s] %(levelname)s %(message)s",
)
log = logging.getLogger(__name__)

# =========================== 配置 ===========================

# ChromaDB 嵌入式存储（本地运行）
CHROMA_DB_DIR = os.path.join(os.path.dirname(__file__), "chroma_db")
COLLECTION_NAME = "food_knowledge"
EMBED_MODEL = "text-embedding-3-small"

CHROMA_CLIENT: Optional[chromadb.PersistentClient] = None
COLLECTION: Optional[chromadb.Collection] = None
OPENAI_CLIENT: Optional[OpenAI] = None

# CORS 允许的源
ALLOWED_ORIGINS = os.getenv("CORS_ORIGINS", "*").split(",")

# =========================== Qwen VL 配置（多模态识别） ===========================


QWEN_BASE_URL = os.getenv(
    "DASHSCOPE_BASE_URL",
    "https://dashscope.aliyuncs.com/compatible-mode/v1",
)
QWEN_MODEL_NAME = os.getenv("VISION_MODEL", "qwen3-vl-30b-a3b-thinking")

QWEN_CLIENT: Optional[OpenAI] = None

# =========================== 生命周期 ===========================


@asynccontextmanager
async def lifespan(app: FastAPI):
    """应用启动时初始化 ChromaDB、OpenAI Embedding 和 Qwen VL 客户端"""
    global CHROMA_CLIENT, COLLECTION, OPENAI_CLIENT, QWEN_CLIENT

    log.info("🚀 RAG 服务启动中...")

    # 初始化 ChromaDB（嵌入式 PersistentClient，数据存储在 chroma_db/ 目录）
    os.makedirs(CHROMA_DB_DIR, exist_ok=True)
    log.info("📦 初始化 ChromaDB（嵌入式）: %s", CHROMA_DB_DIR)

    CHROMA_CLIENT = chromadb.PersistentClient(
        path=CHROMA_DB_DIR,
        settings=ChromaSettings(anonymized_telemetry=False),
    )

    if CHROMA_CLIENT:
        try:
            COLLECTION = CHROMA_CLIENT.get_collection(COLLECTION_NAME)
            log.info("📚 ChromaDB 集合 '%s' 已加载，文档数: %d",
                     COLLECTION_NAME, COLLECTION.count())
        except Exception:
            log.warning("⚠️ 集合 '%s' 不存在，请运行 POST /api/admin/ingest 导入数据",
                       COLLECTION_NAME)
            COLLECTION = None

    # 初始化 OpenAI Embedding 客户端
    openai_key = os.getenv("OPENAI_API_KEY", "")
    if openai_key:
        OPENAI_CLIENT = OpenAI(api_key=openai_key)
        log.info("🤖 OpenAI Embedding 客户端已就绪，模型: %s", EMBED_MODEL)
    else:
        log.warning("⚠️ OPENAI_API_KEY 未设置，向量检索不可用")

    # 初始化 Qwen VL 多模态客户端
    qwen_key = os.getenv("DASHSCOPE_API_KEY", "")
    if qwen_key:
        QWEN_CLIENT = OpenAI(api_key=qwen_key, base_url=QWEN_BASE_URL)
        log.info("👁️  Qwen VL 客户端已就绪，模型: %s", QWEN_MODEL_NAME)
    else:
        log.warning("⚠️ DASHSCOPE_API_KEY 未设置，/api/vision 图片识别不可用")

    yield

    log.info("👋 RAG 服务已关闭")


# =========================== FastAPI 应用 ===========================

app = FastAPI(
    title="Mint Health RAG Service",
    description="基于 ChromaDB + OpenAI Embedding 的食物营养知识检索",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# =========================== 数据模型 ===========================


class SearchRequest(BaseModel):
    """语义搜索请求"""
    query: str = Field(
        ...,
        description="搜索查询文本，支持中英文。例如: 'apple nutrition facts' 或 '苹果热量'",
        min_length=1,
        max_length=500,
    )
    top_k: int = Field(
        default=5,
        description="返回结果数量",
        ge=1,
        le=20,
    )
    category: Optional[str] = Field(
        default=None,
        description="按类别过滤: 主食/肉类/蔬菜/水果/饮料/零食",
    )


class FoodResult(BaseModel):
    """单条食物查询结果"""
    food_id: str
    name_en: str
    name_cn: str
    category: str
    subcategory: str
    calories_per_100g: float
    protein_g: float
    carbs_g: float
    fat_g: float
    fiber_g: float
    serving_size: str
    serving_calories: float
    description: str
    relevance_score: float
    semantic_text: str


class SearchResponse(BaseModel):
    """搜索响应"""
    success: bool
    query: str
    results: list[FoodResult]
    total_found: int


class EnrichRequest(BaseModel):
    """根据食物名称补充营养信息"""
    food_name: str = Field(
        ...,
        description="食物名称，如 '苹果' 或 'chicken breast'",
        min_length=1,
    )


class NutritionRequest(BaseModel):
    """营养查询请求"""
    food_name: str = Field(
        ...,
        description="食物名称，如 '全麦面包' 或 '鸡胸肉'",
        min_length=1,
    )
    similarity_threshold: float = Field(
        default=0.7,
        description="ChromaDB 语义相似度阈值（0-1），低于此值降级 USDA",
        ge=0.0,
        le=1.0,
    )


class NutritionData(BaseModel):
    """标准化营养数据"""
    food_name: str
    name_en: str
    name_cn: str
    category: str
    calories_per_100g: float
    protein_g: float
    carbs_g: float
    fat_g: float
    fiber_g: float
    serving_size: str
    serving_calories: float
    description: str
    relevance_score: float
    source: str = Field(description="数据来源: chromadb | usda_api | fallback")


class NutritionResponse(BaseModel):
    """营养查询响应"""
    success: bool
    food_name: str
    data: Optional[NutritionData] = None
    source: str = ""
    message: str = ""


class VisionRequest(BaseModel):
    """图片识别请求"""
    image_base64: str = Field(
        ...,
        description="纯 Base64 字符串（不含 data:image/...;base64, 前缀）",
        min_length=100,
    )


class VisionResponse(BaseModel):
    """图片识别 + 营养查询响应"""
    success: bool
    name: str = Field(description="识别到的食物名称")
    confidence: float = Field(description="识别置信度 0-1")
    category: str = Field(description="食物类别")
    nutrition: Optional[NutritionData] = Field(default=None, description="完整营养数据")
    source: str = Field(description="数据来源: chromadb | usda_api | mock | unknown")
    message: str = ""


class IngestRequest(BaseModel):
    """重建索引请求"""
    reset: bool = Field(default=True, description="是否清空已有数据后重新导入")
    input_file: str = Field(default="usda_foods.json", description="数据文件路径")


class IngestResponse(BaseModel):
    """重建索应"""
    success: bool
    total: int = 0
    imported: int = 0
    errors: int = 0
    collection_count: int = 0
    message: str = ""


# =========================== 核心逻辑 ===========================


def embed_query(text: str) -> list[float]:
    """将查询文本转换为向量"""
    if OPENAI_CLIENT is None:
        raise HTTPException(status_code=503, detail="OpenAI 客户端未初始化")

    resp = OPENAI_CLIENT.embeddings.create(
        model=EMBED_MODEL,
        input=[text],
        encoding_format="float",
    )
    return resp.data[0].embedding


def search_similar_foods(
    query: str,
    top_k: int = 5,
    category: Optional[str] = None,
) -> list[FoodResult]:
    """
    向量语义搜索 + 可选类别过滤。

    查询流程:
      1. 将 query 文本转为 embedding 向量
      2. 在 ChromaDB 中搜索最相似的 top_k 条记录
      3. 可选：按 category 过滤结果
      4. 返回标准化 FoodResult 列表
    """
    if COLLECTION is None:
        raise HTTPException(
            status_code=503,
            detail="ChromaDB 集合未初始化，请先运行 data_import.py",
        )

    # 构造过滤条件
    where_filter = None
    if category:
        where_filter = {"category": category}

    # 生成查询向量
    query_embedding = embed_query(query)

    # ChromaDB 查询
    raw_results = COLLECTION.query(
        query_embeddings=[query_embedding],
        n_results=min(top_k * 3, COLLECTION.count()),  # 多取一些，过滤后截断
        where=where_filter,
        include=["documents", "metadatas", "distances"],
    )

    # 解析结果
    results = []
    if raw_results["ids"] and raw_results["ids"][0]:
        for i, food_id in enumerate(raw_results["ids"][0]):
            meta = raw_results["metadatas"][0][i] if raw_results["metadatas"] else {}
            doc = raw_results["documents"][0][i] if raw_results["documents"] else ""
            distance = raw_results["distances"][0][i] if raw_results["distances"] else 1.0

            # 余弦相似度 → 0-1 分数（cosine distance = 1 - cosine_similarity）
            relevance = max(0.0, 1.0 - distance)

            results.append(FoodResult(
                food_id=food_id,
                name_en=meta.get("name_en", ""),
                name_cn=meta.get("name_cn", ""),
                category=meta.get("category", ""),
                subcategory=meta.get("subcategory", ""),
                calories_per_100g=float(meta.get("calories_per_100g", 0)),
                protein_g=float(meta.get("protein_g", 0)),
                carbs_g=float(meta.get("carbs_g", 0)),
                fat_g=float(meta.get("fat_g", 0)),
                fiber_g=float(meta.get("fiber_g", 0)),
                serving_size=meta.get("serving_size", ""),
                serving_calories=float(meta.get("serving_calories", 0)),
                description=meta.get("description", ""),
                relevance_score=round(relevance, 4),
                semantic_text=doc[:300] if doc else "",
            ))

    # 按分数排序并截断
    results.sort(key=lambda x: x.relevance_score, reverse=True)
    return results[:top_k]


async def get_nutrition(
    food_name: str,
    similarity_threshold: float = 0.7,
) -> NutritionResponse:
    """
    营养查询：ChromaDB 语义检索优先，USDA API 兜底。

    执行流程:
      1. 构造中英双语查询文本
      2. ChromaDB 语义搜索 top_k=1
      3. 如果 similarity >= threshold → 直接返回向量库 metadata
      4. 如果 similarity < threshold 或 ChromaDB 不可用 →
         降级调用 USDA / Open Food Facts API
      5. USDA 也失败 → 返回本地估算数据

    参数:
        food_name:         食物名称（中文或英文）
        similarity_threshold: 语义相似度阈值，默认 0.7

    返回:
        NutritionResponse {
            success: true,
            source: "chromadb",  // 或 "usda_api" / "fallback"
            data: { food_name, calories_per_100g, protein_g, ... }
        }
    """
    log.info("[get_nutrition] 查询: '%s' (threshold=%.2f)", food_name, similarity_threshold)

    # ═══════════════════════════════════════════════════════
    # 第 1 步：ChromaDB 语义检索
    # ═══════════════════════════════════════════════════════
    if COLLECTION is not None and OPENAI_CLIENT is not None:
        try:
            # 构造富含语义的查询文本（中英双语，提高召回率）
            query = (
                f"{food_name} nutrition facts calories protein carbohydrates fat fiber "
                f"{food_name} 营养成分 热量 蛋白质 碳水 脂肪 膳食纤维 "
                f"What is the nutritional value of {food_name} per 100 grams"
            )

            results = search_similar_foods(query=query, top_k=1)

            if results:
                best = results[0]
                score = best.relevance_score

                log.info("[get_nutrition] ChromaDB 匹配: '%s' score=%.4f (threshold=%.2f)",
                         best.name_cn, score, similarity_threshold)

                if score >= similarity_threshold:
                    log.info("[get_nutrition] ✅ 命中 ChromaDB → 返回向量库数据")
                    return NutritionResponse(
                        success=True,
                        food_name=food_name,
                        source="chromadb",
                        message=f"语义匹配成功 (score={score:.2f})",
                        data=NutritionData(
                            food_name=best.name_cn or best.name_en,
                            name_en=best.name_en,
                            name_cn=best.name_cn,
                            category=best.category,
                            calories_per_100g=best.calories_per_100g,
                            protein_g=best.protein_g,
                            carbs_g=best.carbs_g,
                            fat_g=best.fat_g,
                            fiber_g=best.fiber_g,
                            serving_size=best.serving_size,
                            serving_calories=best.serving_calories,
                            description=best.description,
                            relevance_score=score,
                            source="chromadb",
                        ),
                    )
                else:
                    log.info("[get_nutrition] ⚠️ 相似度不足 (%.4f < %.2f)，降级 USDA",
                             score, similarity_threshold)
            else:
                log.info("[get_nutrition] ⚠️ ChromaDB 无匹配结果，降级 USDA")

        except Exception as e:
            log.warning("[get_nutrition] ChromaDB 查询异常: %s，降级 USDA", e)
    else:
        log.info("[get_nutrition] ChromaDB 未就绪，降级 USDA")

    # ═══════════════════════════════════════════════════════
    # 第 2 步：USDA / Open Food Facts API 兜底
    # ═══════════════════════════════════════════════════════
    if usda_lookup is not None:
        try:
            log.info("[get_nutrition] 🔄 降级 USDA/OpenFoodFacts 查询: '%s'", food_name)
            result = usda_lookup(food_name)

            if result and result.get("calories_per_100g", 0) > 0:
                log.info("[get_nutrition] ✅ USDA 返回: %s (%.0f kcal/100g)",
                         result.get("food_name", ""), result.get("calories_per_100g", 0))
                return NutritionResponse(
                    success=True,
                    food_name=food_name,
                    source="usda_api",
                    message=f"USDA/OpenFoodFacts 查询成功 (match: {result.get('match_quality', 'unknown')})",
                    data=NutritionData(
                        food_name=result.get("food_name", food_name),
                        name_en=result.get("food_name", food_name),
                        name_cn=result.get("food_name", food_name),
                        category=result.get("category", "其他") if "category" in result else "其他",
                        calories_per_100g=result.get("calories_per_100g", 0),
                        protein_g=result.get("protein_g", 0),
                        carbs_g=result.get("carbs_g", 0),
                        fat_g=result.get("fat_g", 0),
                        fiber_g=result.get("fiber_g", 0),
                        serving_size="100g",
                        serving_calories=result.get("calories_per_100g", 0),
                        description=f"来源: {result.get('source', 'unknown')}",
                        relevance_score=result.get("match_score", 0.3),
                        source="usda_api",
                    ),
                )
            else:
                log.warning("[get_nutrition] USDA 返回空数据或无热量值")
        except Exception as e:
            log.error("[get_nutrition] USDA 查询异常: %s", e)
    else:
        log.warning("[get_nutrition] USDA 模块未加载")

    # ═══════════════════════════════════════════════════════
    # 第 3 步：完全失败
    # ═══════════════════════════════════════════════════════
    log.error("[get_nutrition] ❌ 所有数据源均失败: '%s'", food_name)
    return NutritionResponse(
        success=False,
        food_name=food_name,
        source="none",
        message=f"未找到 '{food_name}' 的营养数据，请尝试更具体的食物名称",
    )


# =========================== Qwen VL 食物识别 ===========================


def call_qwen_vision(base64_str: str) -> dict:
    """
    调用 Qwen3-VL 多模态模型识别图片中的食物。

    参数:
        base64_str: 纯 Base64 字符串

    返回:
        {"name": "宫保鸡丁", "confidence": 0.93, "category": "肉类"}
    """
    if QWEN_CLIENT is None:
        raise HTTPException(
            status_code=503,
            detail="Qwen VL 客户端未初始化，请设置 DASHSCOPE_API_KEY",
        )

    # 拼接 Data URL
    if base64_str.startswith("data:"):
        data_url = base64_str
    else:
        data_url = f"data:image/jpeg;base64,{base64_str}"

    messages = [
        {
            "role": "system",
            "content": (
                "你是一台食物热量分析仪。识别图片中的食物，只输出 JSON："
                '{"name":"食物名称","confidence":0.92,"category":"主食/肉类/蔬菜/水果/饮料/零食/汤品/其他"}'
            ),
        },
        {
            "role": "user",
            "content": [
                {"type": "image_url", "image_url": {"url": data_url}},
                {"type": "text", "text": "识别图片中的食物，直接返回 JSON。"},
            ],
        },
    ]

    log.info("[Vision] 发送请求到 %s, Base64 长度: %d", QWEN_MODEL_NAME, len(base64_str))

    completion = QWEN_CLIENT.chat.completions.create(
        model=QWEN_MODEL_NAME,
        messages=messages,
        temperature=0.1,
        max_tokens=256,
        extra_body={"vl_high_resolution_images": True},
    )

    raw_text = completion.choices[0].message.content.strip()
    log.info("[Vision] AI 原始返回: %s", raw_text)

    # 解析 JSON
    if "```" in raw_text:
        match = re.search(r"```(?:json)?\s*\n?([\s\S]*?)\n?```", raw_text)
        if match:
            raw_text = match.group(1).strip()

    match = re.search(r"\{[^{}]*\}", raw_text)
    if match:
        raw_text = match.group(0)

    try:
        result = json.loads(raw_text.strip())
    except json.JSONDecodeError:
        cleaned = raw_text.strip().replace("'", '"')
        cleaned = re.sub(r",\s*}", "}", cleaned)
        try:
            result = json.loads(cleaned)
        except json.JSONDecodeError:
            raise ValueError(f"AI 返回无法解析: {raw_text[:200]}")

    return {
        "name": str(result.get("name", "未知")),
        "confidence": float(result.get("confidence", 0.5)),
        "category": str(result.get("category", "其他")),
    }


# =========================== API 端点 ===========================


@app.post("/api/vision", response_model=VisionResponse)
async def vision_recognition(req: VisionRequest):
    """
    图片食物识别 + 营养查询（核心接口）。

    完整链路:
      1. 接收 Base64 图片
      2. 调用 Qwen3-VL 多模态模型识别食物名称 + 类别 + 置信度
      3. 调用 get_nutrition() 查询完整营养数据（ChromaDB → USDA）
      4. 返回统一的 VisionResponse

    示例:
      POST /api/vision
      { "image_base64": "/9j/4AAQSkZJRg..." }

      Response:
      {
        "success": true,
        "name": "鸡胸肉",
        "confidence": 0.93,
        "category": "肉类",
        "nutrition": {
          "calories_per_100g": 167, "protein_g": 25.3,
          "carbs_g": 0, "fat_g": 6.8, "fiber_g": 0
        },
        "source": "chromadb"
      }
    """
    # ---- 1. AI 图片识别 ----
    try:
        vision_result = call_qwen_vision(req.image_base64)
    except HTTPException:
        raise
    except Exception as e:
        log.error("[Vision] 识别失败: %s", e)
        raise HTTPException(status_code=500, detail=f"图片识别失败: {str(e)}")

    food_name = vision_result["name"]
    confidence = vision_result["confidence"]
    category = vision_result["category"]

    log.info("[Vision] 识别结果: name=%s, confidence=%.2f, category=%s",
             food_name, confidence, category)

    # ---- 2. 营养查询 ----
    nutrition_data = None
    source = "unknown"

    try:
        nut_result = await get_nutrition(food_name, similarity_threshold=0.7)
        if nut_result.success and nut_result.data:
            nutrition_data = nut_result.data
            source = nut_result.source
            log.info("[Vision] 营养查询: source=%s, calories=%.0f",
                     source, nutrition_data.calories_per_100g)
        else:
            log.warning("[Vision] 营养查询未找到: %s", nut_result.message)
    except Exception as e:
        log.error("[Vision] 营养查询异常: %s", e)

    return VisionResponse(
        success=True,
        name=food_name,
        confidence=confidence,
        category=category,
        nutrition=nutrition_data,
        source=source,
        message=f"识别成功 (confidence={confidence:.2f})",
    )


@app.post("/api/admin/ingest", response_model=IngestResponse)
async def admin_ingest(req: IngestRequest):
    """
    管理接口：重新构建或更新向量索引。

    调用 data_import.import_data() 重新生成语义文本、
    Embedding 并写入 ChromaDB。

    示例:
      POST /api/admin/ingest
      { "reset": true, "input_file": "usda_foods.json" }

      Response:
      { "success": true, "total": 40, "imported": 40, "errors": 0,
        "collection_count": 40, "message": "索引重建完成" }
    """
    if import_data is None:
        raise HTTPException(
            status_code=503,
            detail="data_import 模块未加载，无法重建索引",
        )

    log.info("[Admin] 开始重建索引 (reset=%s, file=%s)", req.reset, req.input_file)

    try:
        # import_data 是同步函数，在线程池中运行避免阻塞
        result = await asyncio.to_thread(
            import_data,
            input_file=req.input_file,
            openai_api_key=OPENAI_API_KEY,
            reset=req.reset,
        )

        # 刷新全局集合引用
        global COLLECTION
        if CHROMA_CLIENT:
            try:
                COLLECTION = CHROMA_CLIENT.get_collection(COLLECTION_NAME)
            except Exception:
                COLLECTION = None

        return IngestResponse(
            success=True,
            total=result.get("total", 0),
            imported=result.get("imported", 0),
            errors=result.get("errors", 0),
            collection_count=result.get("collection_count", 0),
            message=f"索引重建完成: {result.get('imported', 0)}/{result.get('total', 0)} 条",
        )

    except Exception as e:
        log.exception("[Admin] 索引重建失败")
        raise HTTPException(status_code=500, detail=f"索引重建失败: {str(e)}")


@app.post("/api/rag/search", response_model=SearchResponse)
async def search_foods(req: SearchRequest):
    """
    语义搜索食物营养数据。

    支持中英文模糊查询，返回最相关的食物及其完整营养信息。

    示例:
      POST /api/rag/search
      { "query": "低卡路里的水果", "top_k": 5 }

      POST /api/rag/search
      { "query": "high protein meat", "top_k": 3, "category": "肉类" }
    """
    results = search_similar_foods(
        query=req.query,
        top_k=req.top_k,
        category=req.category,
    )

    return SearchResponse(
        success=True,
        query=req.query,
        results=results,
        total_found=len(results),
    )


@app.post("/api/rag/enrich")
async def enrich_food(req: EnrichRequest):
    """
    根据食物名称补充完整营养信息。

    使用语义搜索找到最匹配的食物，返回其完整营养数据。
    适用于 AI 识别出食物名后，从知识库中获取精准的营养成分。

    示例:
      POST /api/rag/enrich
      { "food_name": "苹果" }

      Response:
      {
        "success": true,
        "food_name": "苹果",
        "best_match": { "name_en": "Apple", "calories_per_100g": 52, ... }
      }
    """
    query = (
        f"{req.food_name} nutrition facts calories protein carbs fat "
        f"{req.food_name} 营养成分 热量 蛋白质 碳水 脂肪"
    )

    results = search_similar_foods(query=query, top_k=1)

    if not results:
        return {
            "success": False,
            "food_name": req.food_name,
            "message": "未找到匹配的食物营养数据",
        }

    best = results[0]
    return {
        "success": True,
        "food_name": req.food_name,
        "best_match": {
            "food_id": best.food_id,
            "name_en": best.name_en,
            "name_cn": best.name_cn,
            "category": best.category,
            "subcategory": best.subcategory,
            "calories_per_100g": best.calories_per_100g,
            "protein_g": best.protein_g,
            "carbs_g": best.carbs_g,
            "fat_g": best.fat_g,
            "fiber_g": best.fiber_g,
            "serving_size": best.serving_size,
            "serving_calories": best.serving_calories,
            "description": best.description,
            "relevance_score": best.relevance_score,
        },
    }


@app.post("/api/rag/nutrition", response_model=NutritionResponse)
async def nutrition_lookup(req: NutritionRequest):
    """
    营养查询：ChromaDB 语义检索 + USDA 兜底。

    智能三级降级：
      1. ChromaDB 语义匹配 (similarity >= 0.7) → 直接返回
      2. ChromaDB 匹配度不足 → USDA FoodData Central API
      3. USDA 也失败 → 返回错误

    示例:
      POST /api/rag/nutrition
      { "food_name": "鸡胸肉" }

      Response:
      {
        "success": true,
        "source": "chromadb",
        "data": {
          "food_name": "鸡胸肉", "calories_per_100g": 167,
          "protein_g": 25.3, "carbs_g": 0, "fat_g": 6.8,
          "relevance_score": 0.95
        }
      }

      POST /api/rag/nutrition
      { "food_name": "三文鱼刺身", "similarity_threshold": 0.7 }

      Response (ChromaDB 未命中 → USDA 兜底):
      {
        "success": true,
        "source": "usda_api",
        "data": { "food_name": "鱼肉", "calories_per_100g": 120, ... }
      }
    """
    return await get_nutrition(
        food_name=req.food_name,
        similarity_threshold=req.similarity_threshold,
    )


@app.get("/api/rag/health")
async def health_check():
    """健康检查 + 集合统计"""
    collection_ready = COLLECTION is not None
    openai_ready = OPENAI_CLIENT is not None

    return {
        "status": "ok" if (collection_ready and openai_ready) else "degraded",
        "service": "Mint Health RAG",
        "chromadb": {
            "ready": collection_ready,
            "storage_path": CHROMA_DB_DIR,
            "collection": COLLECTION_NAME,
            "document_count": COLLECTION.count() if collection_ready else 0,
        },
        "openai_embedding": {
            "ready": openai_ready,
            "model": EMBED_MODEL,
        },
        "qwen_vision": {
            "ready": QWEN_CLIENT is not None,
            "model": QWEN_MODEL_NAME,
        },
        "usda_fallback": {
            "ready": usda_lookup is not None,
        },
        "data_import": {
            "ready": import_data is not None,
        },
        "nutrition_threshold": 0.7,
    }


# =========================== 入口 ===========================

if __name__ == "__main__":
    import uvicorn

    port = int(os.getenv("PORT", "8000"))
    host = os.getenv("HOST", "0.0.0.0")

    print("=" * 60)
    print("  🍃 Mint Health — RAG 营养知识服务")
    print("=" * 60)
    print(f"  Embedding:  {EMBED_MODEL}")
    print(f"  ChromaDB:   {CHROMA_DB_DIR} (embedded)")
    print(f"  Collection: {COLLECTION_NAME}")
    print(f"  Server:     http://{host}:{port}")
    print(f"    POST /api/vision         ← 图片识别+营养查询 (核心)")
    print(f"    POST /api/rag/nutrition   ← 智能营养查询 (ChromaDB→USDA)")
    print(f"    POST /api/rag/search      ← 语义搜索")
    print(f"    POST /api/rag/enrich      ← 食物营养补充")
    print(f"    POST /api/admin/ingest    ← 重建向量索引")
    print(f"    GET  /api/rag/health      ← 健康检查")
    print(f"  Vision:     {QWEN_MODEL_NAME}")
    print(f"  Threshold:  similarity >= 0.7 → ChromaDB, else USDA")
    print("=" * 60)

    uvicorn.run(app, host=host, port=port)

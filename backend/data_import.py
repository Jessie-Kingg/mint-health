"""
ChromaDB 数据导入脚本 — USDA 营养知识库

功能：
  1. 读取 usda_foods.json 中的结构化营养数据
  2. 将每条数据转换为语义丰富的英文描述文本
  3. 使用 text-embedding-3-small 生成 1536 维向量
  4. 存入 ChromaDB 的 food_knowledge 集合（持久化）

用法：
  # 1. 设置 OpenAI API Key
  export OPENAI_API_KEY="sk-..."

  # 2. 安装依赖
  pip install chromadb openai

  # 3. 运行导入
  python data_import.py

  # 4. 可选：指定数据文件
  python data_import.py --input usda_foods.json
"""

import os
import json
import logging
import argparse
import time
from typing import Optional

import chromadb
from chromadb.config import Settings as ChromaSettings
from openai import OpenAI

logging.basicConfig(
    level=logging.INFO,
    format="[%(asctime)s] %(levelname)s %(message)s",
)
log = logging.getLogger(__name__)

# =========================== 配置 ===========================

# ChromaDB 嵌入式存储（本地运行）
CHROMA_DB_DIR = os.path.join(os.path.dirname(__file__), "chroma_db")

# Collection 名称
COLLECTION_NAME = "food_knowledge"

# Embedding 模型
EMBED_MODEL = "text-embedding-3-small"

# 批量大小（每批嵌入多少条）
BATCH_SIZE = 20

# 嵌入请求间隔（避免 OpenAI rate limit）
SLEEP_BETWEEN_BATCHES = 1.0  # 秒


# =========================== 语义文本生成 ===========================


def build_semantic_text(food: dict) -> str:
    """
    将 USDA 食物数据转换为丰富的语义描述文本。

    生成的文本将作为 embedding 的输入，文本质量直接影响检索效果。

    示例输入:
      { "name_en": "Apple", "name_cn": "苹果", "category": "水果",
        "nutrition_per_100g": { "calories_kcal": 52, "protein_g": 0.3, ... } }

    示例输出:
      "Apple is a fruit in the pome category. Per 100 grams, it contains
       52 calories, 0.3g protein, 13.8g carbohydrates, 0.2g fat, and
       2.4g dietary fiber. A typical serving is 1 piece (200g) providing
       104 calories. Apple is one of the most common fruits, rich in dietary
       fiber and antioxidants. Pectin helps lower cholesterol. It is
       recommended to eat with the skin for more fiber. Suitable for
       weight loss diet as a low calorie snack. [中文名: 苹果, 类别: 水果]"
    """
    n = food.get("nutrition_per_100g", {})
    name_en = food.get("name_en", "")
    name_cn = food.get("name_cn", "")
    category = food.get("category", "")
    subcategory = food.get("subcategory", "")
    description = food.get("description", "")
    serving = food.get("serving_size", "")
    serving_cal = food.get("serving_calories", 0)

    # 构建英文营养摘要
    text_parts = [
        f"{name_en} is a {subcategory} food in the {category} category.",
        f"Per 100 grams, {name_en} contains "
        f"{n.get('calories_kcal', 0)} calories, "
        f"{n.get('protein_g', 0)}g protein, "
        f"{n.get('carbs_g', 0)}g carbohydrates, "
        f"{n.get('fat_g', 0)}g fat, "
        f"and {n.get('fiber_g', 0)}g dietary fiber.",
    ]

    # 水分和糖分
    water = n.get("water_g", 0)
    sugar = n.get("sugar_g", 0)
    if water > 0:
        text_parts.append(f"It has a water content of {water}g per 100g.")
    if sugar > 0:
        text_parts.append(f"It contains {sugar}g of sugar per 100g.")

    # 份量信息
    if serving:
        text_parts.append(
            f"A typical serving size is {serving} providing {serving_cal} calories."
        )

    # 营养特点分析
    cal = n.get("calories_kcal", 0)
    protein = n.get("protein_g", 0)
    fat = n.get("fat_g", 0)
    fiber = n.get("fiber_g", 0)

    traits = []
    if cal < 50:
        traits.append("very low calorie")
    elif cal < 100:
        traits.append("low calorie")
    elif cal > 300:
        traits.append("high calorie")
    if protein > 15:
        traits.append("high protein")
    elif protein > 5:
        traits.append("moderate protein")
    if fat < 3:
        traits.append("low fat")
    elif fat > 15:
        traits.append("high fat")
    if fiber > 3:
        traits.append("high fiber")

    if traits:
        text_parts.append(f"Nutrition highlights: {', '.join(traits)}.")

    # 描述
    if description:
        text_parts.append(description)

    # 附加中文标签（提高中英文混合查询的召回率）
    text_parts.append(f"[Chinese name: {name_cn}, Category in Chinese: {category}]")

    return " ".join(text_parts)


# =========================== ChromaDB 操作 ===========================


def get_chroma_client() -> chromadb.PersistentClient:
    """获取 ChromaDB 嵌入式持久化客户端"""
    os.makedirs(CHROMA_DB_DIR, exist_ok=True)
    log.info("📦 初始化 ChromaDB（嵌入式）: %s", CHROMA_DB_DIR)
    return chromadb.PersistentClient(
        path=CHROMA_DB_DIR,
        settings=ChromaSettings(anonymized_telemetry=False),
    )


def get_or_create_collection(
    client: chromadb.PersistentClient,
    reset: bool = False,
) -> chromadb.Collection:
    """获取或创建 food_knowledge 集合"""
    if reset:
        try:
            client.delete_collection(COLLECTION_NAME)
            log.info("已删除旧集合 '%s'", COLLECTION_NAME)
        except Exception:
            pass

    collection = client.get_or_create_collection(
        name=COLLECTION_NAME,
        metadata={
            "description": "USDA food nutrition knowledge base for RAG",
            "embedding_model": EMBED_MODEL,
            "hnsw:space": "cosine",
        },
    )
    log.info("集合 '%s' 已就绪，当前文档数: %d", COLLECTION_NAME, collection.count())
    return collection


# =========================== Embedding 生成 ===========================


def create_embeddings(
    texts: list[str],
    client: OpenAI,
    model: str = EMBED_MODEL,
) -> list[list[float]]:
    """
    调用 OpenAI Embedding API 批量生成向量。

    参数:
        texts: 文本列表
        client: OpenAI 客户端
        model: 模型名称

    返回:
        1536 维向量列表
    """
    resp = client.embeddings.create(
        model=model,
        input=texts,
        encoding_format="float",
    )
    return [item.embedding for item in resp.data]


# =========================== 主流程 ===========================


def import_data(
    input_file: str,
    openai_api_key: Optional[str] = None,
    reset: bool = False,
) -> dict:
    """
    执行完整的数据导入流程。

    步骤:
      1. 加载 JSON 数据
      2. 生成语义文本
      3. 分批生成 embedding
      4. 写入 ChromaDB

    返回:
        {"total": N, "imported": N, "skipped": N, "errors": N}
    """
    api_key = openai_api_key or os.getenv("OPENAI_API_KEY")
    if not api_key:
        raise RuntimeError(
            "请设置 OPENAI_API_KEY 环境变量或通过 --api-key 参数传入"
        )

    # ---- 1. 加载数据 ----
    filepath = os.path.join(os.path.dirname(__file__), input_file) \
        if not os.path.isabs(input_file) else input_file

    log.info("加载数据文件: %s", filepath)
    with open(filepath, "r", encoding="utf-8") as f:
        foods = json.load(f)
    log.info("共加载 %d 条食物数据", len(foods))

    # ---- 2. 生成语义文本 ----
    log.info("生成语义文本...")
    texts = []
    metadatas = []
    ids = []

    for food in foods:
        semantic_text = build_semantic_text(food)
        texts.append(semantic_text)

        # 元数据（存储原始结构化信息，供检索时使用）
        metadatas.append({
            "food_id": food["id"],
            "name_en": food["name_en"],
            "name_cn": food["name_cn"],
            "category": food["category"],
            "subcategory": food.get("subcategory", ""),
            "calories_per_100g": food["nutrition_per_100g"]["calories_kcal"],
            "protein_g": food["nutrition_per_100g"]["protein_g"],
            "carbs_g": food["nutrition_per_100g"]["carbs_g"],
            "fat_g": food["nutrition_per_100g"]["fat_g"],
            "fiber_g": food["nutrition_per_100g"]["fiber_g"],
            "serving_size": food.get("serving_size", ""),
            "serving_calories": food.get("serving_calories", 0),
            "description": food.get("description", ""),
        })

        ids.append(food["id"])

    # ---- 3. 初始化 ChromaDB ----
    chroma_client = get_chroma_client()
    collection = get_or_create_collection(chroma_client, reset=reset)

    # ---- 4. 初始化 OpenAI 客户端 ----
    oai_client = OpenAI(api_key=api_key)

    # ---- 5. 分批嵌入 ----
    total = len(texts)
    imported = 0
    errors = 0

    for i in range(0, total, BATCH_SIZE):
        batch_end = min(i + BATCH_SIZE, total)
        batch_texts = texts[i:batch_end]
        batch_ids = ids[i:batch_end]
        batch_metas = metadatas[i:batch_end]

        log.info("Embedding 批次 %d-%d / %d ...", i + 1, batch_end, total)

        try:
            embeddings = create_embeddings(batch_texts, oai_client)

            collection.add(
                ids=batch_ids,
                embeddings=embeddings,
                documents=batch_texts,
                metadatas=batch_metas,
            )

            imported += len(batch_texts)
            log.info("  ✅ 已导入 %d 条", len(batch_texts))

        except Exception as e:
            log.error("  ❌ 批次失败: %s", e)
            errors += len(batch_texts)

        if batch_end < total:
            time.sleep(SLEEP_BETWEEN_BATCHES)

    # ---- 6. 结果汇总 ----
    log.info("=" * 60)
    log.info("导入完成！")
    log.info("  总数据:  %d 条", total)
    log.info("  已导入:  %d 条", imported)
    log.info("  失败:    %d 条", errors)
    log.info("  集合:    %s (共 %d 条)", COLLECTION_NAME, collection.count())
    log.info("  存储:    %s", CHROMA_DB_DIR)
    log.info("=" * 60)

    return {
        "total": total,
        "imported": imported,
        "skipped": 0,
        "errors": errors,
        "collection_count": collection.count(),
    }


# =========================== 入口 ===========================

if __name__ == "__main__":
    parser = argparse.ArgumentParser(
        description="USDA 营养数据 → ChromaDB 导入脚本"
    )
    parser.add_argument(
        "--input", "-i",
        default="usda_foods.json",
        help="输入 JSON 文件路径（默认: usda_foods.json）",
    )
    parser.add_argument(
        "--api-key", "-k",
        default=None,
        help="OpenAI API Key（默认读取 OPENAI_API_KEY 环境变量）",
    )
    parser.add_argument(
        "--reset", "-r",
        action="store_true",
        help="重置集合（清空已有数据重新导入）",
    )
    parser.add_argument(
        "--batch-size", "-b",
        type=int,
        default=BATCH_SIZE,
        help=f"批量大小（默认: {BATCH_SIZE}）",
    )

    args = parser.parse_args()
    BATCH_SIZE = args.batch_size

    import_data(
        input_file=args.input,
        openai_api_key=args.api_key,
        reset=args.reset,
    )

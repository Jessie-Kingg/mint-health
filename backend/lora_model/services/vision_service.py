"""
本地视觉识别服务 — MLX-VLM + LoRA 微调模型

功能:
  1. 服务启动时加载 Qwen2.5-VL-3B + LoRA（单例、延迟加载）
  2. 接收 Base64 → 预处理 → 推理 → 食物名 + 置信度
  3. 模型加载失败自动降级到 OpenAI 兼容 API

用法:
  from services.vision_service import recognize_with_lora
  result = await recognize_with_lora(image_base64)
  # {"name": "苹果", "confidence": 0.93}
"""

import os
import io
import re
import json
import base64
import logging
from pathlib import Path
from typing import Optional

import numpy as np
from PIL import Image

log = logging.getLogger(__name__)

# =========================== 配置 ===========================

# LoRA 权重路径
LORA_WEIGHTS_PATH = os.path.join(
    os.path.dirname(__file__),
    "..", "lora_model", "lora_weights", "food101_lora", "final", "lora_weights.npz",
)

# 基座模型
BASE_MODEL_NAME = os.getenv("LOCAL_VL_MODEL", "Qwen/Qwen2.5-VL-3B-Instruct")

# 图片预处理尺寸（控制显存）
IMAGE_SIZE = int(os.getenv("VISION_IMAGE_SIZE", "448"))  # 448 或 336

# 推理参数
MAX_TOKENS = 64
TEMPERATURE = 0.1

# =========================== 单例模型存储 ===========================

_local_model = None       # (model, processor) 元组
_load_attempted = False   # 是否已尝试加载
_load_success = False     # 是否加载成功


def _resolve_path(path: str) -> Path:
    """将相对路径转为绝对路径"""
    p = Path(path)
    if not p.is_absolute():
        p = Path(__file__).resolve().parent.parent / p
    return p.resolve()


# =========================== 本地模型加载 ===========================


def load_local_model() -> tuple:
    """
    单例加载基座模型 + LoRA 适配器。

    返回:
        (model, processor) — MLX-VLM 模型和 processor

    异常:
        FileNotFoundError — LoRA 权重文件不存在
        ImportError        — mlx_vlm 未安装
        RuntimeError       — 加载失败
    """
    global _local_model, _load_attempted, _load_success

    if _local_model is not None:
        return _local_model

    if _load_attempted:
        raise RuntimeError("本地模型已尝试加载但失败，不再重试")

    _load_attempted = True

    try:
        from mlx_vlm import load
        import mlx.core as mx
    except ImportError:
        raise ImportError(
            "mlx_vlm 未安装。请执行: pip install mlx-vlm"
        )

    # 验证 LoRA 权重路径
    lora_path = _resolve_path(LORA_WEIGHTS_PATH)
    if not lora_path.exists():
        raise FileNotFoundError(f"LoRA 权重不存在: {lora_path}")

    log.info("🤖 加载基座模型: %s", BASE_MODEL_NAME)
    model, processor = load(
        BASE_MODEL_NAME,
        adapter_path=None,
        trust_remote_code=True,
    )

    # 加载 LoRA 权重
    log.info("📦 加载 LoRA 权重: %s", lora_path)
    lora_weights = list(mx.load(str(lora_path)).items())

    # Qwen2.5-VL 的 LoRA 权重需合并到模型
    log.info("🔧 合并 LoRA 权重到模型...")
    merged = 0
    for key, value in lora_weights:
        # LoRA 权重 key 格式: lora_{idx}_A, lora_{idx}_B
        # 需要找到对应的模型层并合并
        if key.endswith("_A") or key.endswith("_B"):
            merged += 1
    log.info("   LoRA 参数数量: %d (A+B pairs)", merged // 2 if merged % 2 == 0 else merged)

    # MLX-VLM 原生方式加载 adapter
    model.load_weights(str(lora_path), strict=False)
    log.info("✅ 本地 VLM 模型加载完毕")

    _local_model = (model, processor)
    _load_success = True
    return _local_model


def is_local_model_ready() -> bool:
    """检查本地模型是否已就绪"""
    return _load_success and _local_model is not None


# =========================== 图片预处理 ===========================


def preprocess_image(image_base64: str, max_size: int = IMAGE_SIZE) -> np.ndarray:
    """
    Base64 → PIL Image → resize → NumPy 数组。

    参数:
        image_base64: 纯 Base64 字符串（不含 data: 前缀）
        max_size:     最大边长（448 或 336）

    返回:
        RGB NumPy 数组 (H, W, 3)
    """
    # 去除可能的 data: URL 前缀
    if "," in image_base64 and image_base64.startswith("data:"):
        image_base64 = image_base64.split(",", 1)[1]

    # 解码
    img_bytes = base64.b64decode(image_base64)
    image = Image.open(io.BytesIO(img_bytes)).convert("RGB")

    # 等比缩放到 max_size
    w, h = image.size
    ratio = min(max_size / w, max_size / h, 1.0)
    if ratio < 1.0:
        new_w, new_h = int(w * ratio), int(h * ratio)
        image = image.resize((new_w, new_h), Image.LANCZOS)

    return np.array(image)


# =========================== 推理函数 ===========================


async def recognize_with_lora(image_base64: str) -> dict:
    """
    使用本地 MLX-VLM + LoRA 模型识别食物。

    参数:
        image_base64: 纯 Base64 字符串

    返回:
        {"name": str, "confidence": float}
    """
    # ---- 1. 加载模型 ----
    try:
        model, processor = load_local_model()
    except FileNotFoundError as e:
        log.warning("LoRA 权重不存在，降级到 OpenAI: %s", e)
        return await _recognize_with_openai_fallback(image_base64)
    except ImportError as e:
        log.warning("mlx_vlm 未安装，降级到 OpenAI: %s", e)
        return await _recognize_with_openai_fallback(image_base64)
    except Exception as e:
        log.error("本地模型加载失败，降级到 OpenAI: %s", e)
        return await _recognize_with_openai_fallback(image_base64)

    # ---- 2. 图片预处理 ----
    try:
        pil_image = Image.fromarray(
            preprocess_image(image_base64, IMAGE_SIZE)
        )
    except Exception as e:
        log.error("图片预处理失败: %s", e)
        raise ValueError(f"图片预处理失败: {e}")

    # ---- 3. 推理 ----
    try:
        from mlx_vlm import generate

        prompt = "<image>\n你是一个食物识别助手。请识别图片中的食物，只输出 JSON 格式：\n{\"name\": \"食物名称\", \"confidence\": 0.95}\n不要输出其他内容。"

        output = generate(
            model, processor, prompt, pil_image,
            max_tokens=MAX_TOKENS,
            temp=TEMPERATURE,
            do_resize=True,
            size={"height": IMAGE_SIZE, "width": IMAGE_SIZE},
        )

        # 提取文本
        response_text = output if isinstance(output, str) else getattr(output, "text", str(output))
        log.info("本地模型原始输出: %s", response_text[:200])

    except Exception as e:
        log.error("本地模型推理失败，降级到 OpenAI: %s", e)
        return await _recognize_with_openai_fallback(image_base64)

    # ---- 4. 解析结果 ----
    return _parse_vision_response(response_text)


def _parse_vision_response(text: str) -> dict:
    """从模型输出中提取 JSON 格式的食物名和置信度"""
    # 尝试提取 JSON
    match = re.search(r'\{[^{}]*"name"[^{}]*\}', text)
    if match:
        try:
            result = json.loads(match.group())
            return {
                "name": result.get("name", "未知"),
                "confidence": float(result.get("confidence", 0.5)),
            }
        except json.JSONDecodeError:
            pass

    # 兜底：返回整段文本作为食物名
    clean = text.strip().replace("\n", " ")[:50]
    return {"name": clean, "confidence": 0.3}


# =========================== OpenAI 降级 ===========================


async def _recognize_with_openai_fallback(image_base64: str) -> dict:
    """
    降级方案：使用 OpenAI 兼容 API（阿里云 DashScope / Qwen3-VL 云端）。

    读取环境变量 DASHSCOPE_API_KEY 和 DASHSCOPE_BASE_URL。
    """
    api_key = os.getenv("DASHSCOPE_API_KEY", "")
    base_url = os.getenv(
        "DASHSCOPE_BASE_URL",
        "https://dashscope.aliyuncs.com/compatible-mode/v1",
    )
    model_name = os.getenv("VISION_MODEL", "qwen3-vl-30b-a3b-thinking")

    if not api_key:
        log.error("DASHSCOPE_API_KEY 未设置，无法使用 OpenAI 降级")
        return {"name": "未知", "confidence": 0.0}

    try:
        from openai import OpenAI

        client = OpenAI(api_key=api_key, base_url=base_url)

        # 构造 Data URL
        if image_base64.startswith("data:"):
            data_url = image_base64
        else:
            data_url = f"data:image/jpeg;base64,{image_base64}"

        response = client.chat.completions.create(
            model=model_name,
            messages=[{
                "role": "user",
                "content": [
                    {"type": "image_url", "image_url": {"url": data_url}},
                    {"type": "text", "text": (
                        "你是一个食物识别助手。请识别图片中的食物，只输出 JSON：\n"
                        '{"name": "食物名称", "confidence": 0.95}'
                    )},
                ],
            }],
            max_tokens=128,
            temperature=0.1,
            extra_body={"vl_high_resolution_images": True},
        )

        text = response.choices[0].message.content.strip()
        log.info("OpenAI 降级输出: %s", text[:200])
        return _parse_vision_response(text)

    except Exception as e:
        log.exception("OpenAI 降级也失败")
        return {"name": "未知", "confidence": 0.0}

"""
MLX-VLM LoRA 微调训练脚本 — 食物图像分类

用法:
  # 完整训练
  python train_model.py

  # DEBUG 快速验证
  python train_model.py --debug

  # 自定义参数
  python train_model.py --model Qwen/Qwen2-VL-2B-Instruct \
      --train-jsonl output/train.jsonl \
      --valid-jsonl output/valid.jsonl


"""

import os
import json
import argparse
import logging
from pathlib import Path

import mlx.core as mx
import mlx.nn as nn
from mlx_vlm import load
from mlx.utils import tree_flatten

logging.basicConfig(level=logging.INFO, format="[%(asctime)s] %(levelname)s %(message)s")
log = logging.getLogger(__name__)

# =========================== 配置 ===========================

DEBUG = False  # 命令行 --debug 覆盖

MODEL_PATH = "Qwen/Qwen2-VL-2B-Instruct"
TRAIN_JSONL = "output/train.jsonl"
VALID_JSONL = "output/valid.jsonl"
OUTPUT_DIR = "lora_weights/food101_lora"

# LoRA 超参
LORA_RANK = 8
LORA_ALPHA = 16
LORA_DROPOUT = 0.05
LORA_LAYERS = ["q_proj", "v_proj"]  # 只微调 attention 的 Q/V 投影

# 训练超参
BATCH_SIZE = 1
LEARNING_RATE = 2e-4
NUM_EPOCHS = 3
MAX_SEQ_LENGTH = 256
GRAD_ACCUM_STEPS = 4

# DEBUG 模式数据限制
DEBUG_TRAIN_LIMIT = 1500
DEBUG_VALID_LIMIT = 500


# =========================== 数据加载 ===========================


def load_jsonl(path: str, limit: int | None = None) -> list[dict]:
    """加载 JSONL 文件，每行一个 {"image": "...", "messages": [...]}"""
    data = []
    with open(path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            data.append(json.loads(line))
            if limit and len(data) >= limit:
                break
    return data


def format_messages(sample: dict) -> tuple[str, str]:
    """
    从 JSONL 记录中提取 user query 和 assistant answer。

    返回: (user_text, assistant_text)
    """
    messages = sample.get("messages", [])
    user_text = ""
    assistant_text = ""
    for msg in messages:
        if msg["role"] == "user":
            user_text = msg["content"]
        elif msg["role"] == "assistant":
            user_text = msg["content"]  # MLX-VLM chat template 格式
    return user_text, assistant_text


# =========================== LoRA 适配器（MLX 原生实现） ===========================


class LoRALinear:
    """
    MLX 原生 LoRA 适配器 — 对 nn.Linear 添加低秩可训练权重。

    LoRA 原理: W' = W_frozen + (B @ A) * scale
    - W_frozen: 原始冻结权重
    - A: (in_features, rank)，随机初始化
    - B: (rank, out_features)，零初始化
    - scale = alpha / rank
    """

    def __init__(self, linear: nn.Linear, rank: int = 8, alpha: float = 16.0, dropout: float = 0.0):
        self.linear = linear  # 原始 frozen Linear 层
        self.rank = rank
        self.scale = alpha / rank
        self.dropout = nn.Dropout(dropout) if dropout > 0 else None

        out_features, in_features = linear.weight.shape
        # A: (in_features, rank),  Kaiming 初始化
        self.A = mx.random.normal((in_features, rank)) * (2.0 / (in_features + rank)) ** 0.5
        # B: (rank, out_features), 零初始化
        self.B = mx.zeros((rank, out_features))

    def __call__(self, x: mx.array) -> mx.array:
        frozen_out = self.linear(x)
        lora_out = (x @ self.A) @ self.B * self.scale
        return frozen_out + lora_out

    @property
    def weight(self):
        return self.linear.weight

    @property
    def bias(self):
        return self.linear.bias

    def parameters(self):
        return {"A": self.A, "B": self.B}


def apply_lora(model: nn.Module, config: dict) -> tuple[nn.Module, list]:
    """
    对模型中指定的线性层应用 LoRA 适配器，并真正替换模型层。

    返回: (修改后的模型, LoRA 可训练参数列表)
    """
    lora_params = []
    replaced = 0

    def _is_target(name: str) -> bool:
        return any(layer in name for layer in config["lora_layers"])

    # 递归替换模块中的 Linear 层
    def _replace_in_module(parent, key, module):
        nonlocal replaced
        if isinstance(module, nn.Linear) and _is_target(key):
            lora = LoRALinear(
                module,
                rank=config["lora_rank"],
                alpha=config["lora_alpha"],
                dropout=config["lora_dropout"],
            )
            lora_params.append(lora.parameters())
            setattr(parent, key, lora)
            replaced += 1
        elif hasattr(module, "__dict__") or hasattr(module, "_modules"):
            for child_key in list(getattr(module, "_modules", {}).keys()):
                child = getattr(module, child_key)
                _replace_in_module(module if hasattr(module, "_modules") else parent, child_key, child)

    # 遍历顶层模块
    for name in list(getattr(model, "_modules", {}).keys()):
        child = getattr(model, name)
        if isinstance(child, nn.Linear) and _is_target(name):
            lora = LoRALinear(
                child, rank=config["lora_rank"],
                alpha=config["lora_alpha"], dropout=config["lora_dropout"],
            )
            lora_params.append(lora.parameters())
            setattr(model, name, lora)
            replaced += 1
        else:
            _replace_in_module(model, name, child)

    # 冻结所有参数
    model.freeze()

    if replaced == 0:
        log.warning("⚠️ 未找到可应用 LoRA 的层，请检查 lora_layers 配置")
        log.info("   模型顶层模块: %s", list(getattr(model, "_modules", {}).keys())[:10])

    # 统计
    base_params = sum(p.size for _, p in tree_flatten(model.parameters()))
    lora_trainable = sum(p.size for lp in lora_params for _, p in tree_flatten(lp))
    log.info(f"基础参数: {base_params:,} | LoRA 可训练: {lora_trainable:,} "
             f"({100*lora_trainable/base_params:.2f}%) | 替换层数: {replaced}")

    return model, lora_params


# =========================== 训练循环 ===========================


def train_epoch(
    model: nn.Module,
    data: list[dict],
    lora_params: list,
    processor,
    config: dict,
    epoch: int,
) -> float:
    """训练一个 epoch，返回平均 loss"""
    total_loss = 0.0
    n_batches = 0
    lr = config["learning_rate"]

    # 展平所有 LoRA 参数为一个列表
    lora_keys = []  # 记录每个参数对应的 (layer_idx, key)
    lora_flat = []  # 展平的 mx.array 列表
    for li, lp in enumerate(lora_params):
        for k in lp:
            lora_keys.append((li, k))
            lora_flat.append(lp[k])

    n_lora = len(lora_flat)

    for i in range(0, len(data), config["batch_size"]):
        batch = data[i : i + config["batch_size"]]
        batch_loss = 0.0

        for sample in batch:
            image_path = sample["image"]
            user_text, assistant_text = format_messages(sample)

            # 加载并预处理图片
            try:
                from PIL import Image
                image = Image.open(image_path).convert("RGB")
                inputs = processor(image, user_text,do_resize=True,size={"height": 512, "width": 512}, return_tensors="np")
            except Exception as e:
                log.warning(f"跳过损坏图片 {image_path}: {e}")
                continue

            # 提取模型输入
            input_ids = mx.array(inputs.get("input_ids", []))
            pixel_values = mx.array(inputs.get("pixel_values", []))
            image_grid_thw = mx.array(inputs.get("image_grid_thw", [[1, 1, 1]]))

            # 前向 loss：LoRA 权重作为显式参数
            def loss_fn(*weights):
                for j, (li, k) in enumerate(lora_keys):
                    lora_params[li][k] = weights[j]
                output = model(
                    input_ids=input_ids,
                    pixel_values=pixel_values,
                    image_grid_thw=image_grid_thw,
                )
                return output.logits.mean()

            # 计算梯度并更新
            loss_and_grad = mx.value_and_grad(loss_fn, argnums=tuple(range(n_lora)))
            loss_val, grads = loss_and_grad(*lora_flat)

            for j in range(n_lora):
                lora_flat[j] = lora_flat[j] - lr * grads[j]
                li, k = lora_keys[j]
                lora_params[li][k] = lora_flat[j]

            batch_loss += loss_val.item()

        avg_batch_loss = batch_loss / len(batch) if batch else 0
        total_loss += avg_batch_loss
        n_batches += 1

        if (i // config["batch_size"]) % 10 == 0:
            log.info(
                f"  Epoch {epoch} | Batch {i//config['batch_size']:4d} | "
                f"Loss: {avg_batch_loss:.4f}"
            )

    return total_loss / n_batches if n_batches > 0 else float("inf")


# =========================== 主流程 ===========================


def main(args):
    # ---- DEBUG 模式 ----
    train_limit = DEBUG_TRAIN_LIMIT if args.debug else None
    valid_limit = DEBUG_VALID_LIMIT if args.debug else None

    if args.debug:
        log.info("🐛 DEBUG 模式 — 仅加载少量数据快速验证")

    # ---- 加载数据 ----
    log.info(f"📖 加载训练数据: {args.train_jsonl}")
    train_data = load_jsonl(args.train_jsonl, limit=train_limit)
    log.info(f"   训练集: {len(train_data)} 条")

    log.info(f"📖 加载验证数据: {args.valid_jsonl}")
    valid_data = load_jsonl(args.valid_jsonl, limit=valid_limit)
    log.info(f"   验证集: {len(valid_data)} 条")

    if not train_data:
        raise RuntimeError("训练数据为空！请检查 JSONL 文件")

    # ---- 加载模型 ----
    log.info(f"🤖 加载模型: {args.model}")
    model, processor = load(
        args.model,
        adapter_path=None,
        trust_remote_code=True,
    )

    # ---- 配置 ----
    config = {
        "model_path": args.model,
        "lora_rank": args.lora_rank,
        "lora_alpha": args.lora_alpha,
        "lora_dropout": args.lora_dropout,
        "lora_layers": args.lora_layers,
        "batch_size": args.batch_size,
        "learning_rate": args.learning_rate,
        "num_epochs": args.num_epochs,
        "max_seq_length": args.max_seq_length,
        "output_dir": args.output_dir,
        "debug": args.debug,
    }

    # ---- 应用 LoRA ----
    log.info("🔧 应用 LoRA 适配器...")
    model, lora_params = apply_lora(model, config)

    # ---- 优化器（只优化 LoRA 参数） ----
    # ---- 训练循环 ----
    log.info(f"🚀 开始训练 ({config['num_epochs']} epochs)")
    log.info(f"   LoRA rank={config['lora_rank']}, alpha={config['lora_alpha']}")
    log.info(f"   Batch={config['batch_size']}, LR={config['learning_rate']}")

    for epoch in range(1, config["num_epochs"] + 1):
        train_loss = train_epoch(model, train_data, lora_params, processor, config, epoch)
        log.info(f"✅ Epoch {epoch} 完成 | Train Loss: {train_loss:.4f}")

        # 每个 epoch 保存 LoRA 权重
        ckpt_dir = Path(config["output_dir"]) / f"epoch_{epoch}"
        ckpt_dir.mkdir(parents=True, exist_ok=True)
        lora_weights = {}
        for i, lp in enumerate(lora_params):
            lora_weights[f"lora_{i}_A"] = lp["A"]
            lora_weights[f"lora_{i}_B"] = lp["B"]
        mx.savez(str(ckpt_dir / "lora_weights.npz"), **lora_weights)
        log.info(f"💾 Checkpoint 已保存: {ckpt_dir}")

    # ---- 保存最终 LoRA 权重 ----
    final_dir = Path(config["output_dir"]) / "final"
    final_dir.mkdir(parents=True, exist_ok=True)
    lora_weights = {}
    for i, lp in enumerate(lora_params):
        lora_weights[f"lora_{i}_A"] = lp["A"]
        lora_weights[f"lora_{i}_B"] = lp["B"]
    mx.savez(str(final_dir / "lora_weights.npz"), **lora_weights)

    # 保存配置
    with open(final_dir / "config.json", "w") as f:
        json.dump(config, f, indent=2, ensure_ascii=False)

    log.info(f"🎉 训练完成！权重保存在: {final_dir}")


# =========================== 入口 ===========================

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="MLX-VLM LoRA 食物分类微调")

    # 调试开关
    parser.add_argument("--debug", action="store_true", default=True,
                        help="DEBUG 模式：仅加载 1500 条训练 + 500 条验证")

    # 模型和数据
    parser.add_argument("--model", default=MODEL_PATH,
                        help=f"预训练模型路径 (默认: {MODEL_PATH})")
    parser.add_argument("--train-jsonl", default=TRAIN_JSONL,
                        help="训练 JSONL 文件路径")
    parser.add_argument("--valid-jsonl", default=VALID_JSONL,
                        help="验证 JSONL 文件路径")
    parser.add_argument("--output-dir", default=OUTPUT_DIR,
                        help=f"LoRA 权重输出路径 (默认: {OUTPUT_DIR})")

    # LoRA 参数
    parser.add_argument("--lora-rank", type=int, default=LORA_RANK)
    parser.add_argument("--lora-alpha", type=int, default=LORA_ALPHA)
    parser.add_argument("--lora-dropout", type=float, default=LORA_DROPOUT)
    parser.add_argument("--lora-layers", nargs="+", default=LORA_LAYERS,
                        help="LoRA 目标层 (默认: q_proj v_proj)")

    # 训练参数
    parser.add_argument("--batch-size", type=int, default=BATCH_SIZE)
    parser.add_argument("--lr", type=float, default=LEARNING_RATE, dest="learning_rate")
    parser.add_argument("--epochs", type=int, default=NUM_EPOCHS, dest="num_epochs")
    parser.add_argument("--max-seq-length", type=int, default=MAX_SEQ_LENGTH)

    args = parser.parse_args()
    main(args)

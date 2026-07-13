"""
将 HuggingFace Food101 数据集转换为 MLX-VLM 微调所需的 JSONL 格式。
- 自动加载 food101 数据集，使用官方 train/test 划分
- 内置 101 类英文 → 中文食物名称映射
- 输出 train.jsonl (训练集) 和 valid.jsonl (验证集)
- 支持导出图片到本地类别文件夹

用法：
    python convert_food101_to_jsonl.py --output-dir output --export-images
"""

import json
import argparse
from pathlib import Path
from datasets import load_dataset
from tqdm import tqdm

# ============== Food101 中英类别映射（101类全量） ==============
FOOD101_CN_MAP = {
    "apple_pie": "苹果派",
    "baby_back_ribs": "烤肋排",
    "baklava": "巴克拉瓦",
    "beef_carpaccio": "生牛肉片",
    "beef_tartare": "牛肉塔塔",
    "beet_salad": "甜菜沙拉",
    "beignets": "贝奈特饼",
    "bibimbap": "石锅拌饭",
    "bread_pudding": "面包布丁",
    "breakfast_burrito": "早餐卷饼",
    "bruschetta": "意式烤面包",
    "caesar_salad": "凯撒沙拉",
    "cannoli": "卡诺里卷",
    "caprese_salad": "卡普雷塞沙拉",
    "carrot_cake": "胡萝卜蛋糕",
    "ceviche": "酸橘汁腌鱼",
    "cheesecake": "芝士蛋糕",
    "cheese_plate": "芝士拼盘",
    "chicken_curry": "咖喱鸡",
    "chicken_quesadilla": "鸡肉墨西哥薄饼",
    "chicken_wings": "鸡翅",
    "chocolate_cake": "巧克力蛋糕",
    "chocolate_mousse": "巧克力慕斯",
    "churros": "吉事果",
    "clam_chowder": "蛤蜊浓汤",
    "club_sandwich": "俱乐部三明治",
    "crab_cakes": "蟹饼",
    "creme_brulee": "焦糖布丁",
    "croque_madame": "火腿芝士三明治",
    "cup_cakes": "纸杯蛋糕",
    "deviled_eggs": "魔鬼蛋",
    "donuts": "甜甜圈",
    "dumplings": "饺子",
    "edamame": "毛豆",
    "eggs_benedict": "班尼迪克蛋",
    "escargots": "焗蜗牛",
    "falafel": "法拉费",
    "filet_mignon": "菲力牛排",
    "fish_and_chips": "炸鱼薯条",
    "foie_gras": "鹅肝酱",
    "french_fries": "薯条",
    "french_onion_soup": "法式洋葱汤",
    "french_toast": "法式吐司",
    "fried_calamari": "炸鱿鱼圈",
    "fried_rice": "炒饭",
    "frozen_yogurt": "冻酸奶",
    "garlic_bread": "蒜香面包",
    "gnocchi": "土豆团子",
    "greek_salad": "希腊沙拉",
    "grilled_cheese_sandwich": "烤芝士三明治",
    "grilled_salmon": "烤三文鱼",
    "guacamole": "鳄梨酱",
    "gyoza": "煎饺",
    "hamburger": "汉堡",
    "hot_and_sour_soup": "酸辣汤",
    "hot_dog": "热狗",
    "huevos_rancheros": "墨西哥牧场蛋",
    "hummus": "鹰嘴豆泥",
    "ice_cream": "冰淇淋",
    "lasagna": "千层面",
    "lobster_bisque": "龙虾浓汤",
    "lobster_roll_sandwich": "龙虾卷三明治",
    "macaroni_and_cheese": "芝士通心粉",
    "macarons": "马卡龙",
    "miso_soup": "味增汤",
    "mussels": "贻贝",
    "nachos": "玉米片",
    "omelette": "煎蛋卷",
    "onion_rings": "洋葱圈",
    "oysters": "生蚝",
    "pad_thai": "泰式炒河粉",
    "paella": "海鲜饭",
    "palmiers": "蝴蝶酥",
    "panna_cotta": "意式奶冻",
    "peking_duck": "北京烤鸭",
    "pho": "越南河粉",
    "pizza": "披萨",
    "pork_chop": "猪排",
    "poutine": "肉汁奶酪薯条",
    "prime_rib": "上等肋排",
    "pulled_pork_sandwich": "手撕猪肉三明治",
    "ramen": "拉面",
    "ravioli": "意大利馄饨",
    "red_velvet_cake": "红丝绒蛋糕",
    "risotto": "烩饭",
    "samosa": "咖喱角",
    "sashimi": "刺身",
    "scallops": "扇贝",
    "seaweed_salad": "海藻沙拉",
    "shrimp_and_grits": "虾仁玉米粥",
    "spaghetti_bolognese": "博洛尼亚肉酱意面",
    "spaghetti_carbonara": "卡邦尼意面",
    "spring_rolls": "春卷",
    "steak": "牛排",
    "strawberry_shortcake": "草莓酥饼",
    "sushi": "寿司",
    "tacos": "塔可",
    "takoyaki": "章鱼小丸子",
    "tiramisu": "提拉米苏",
    "tuna_tartare": "金枪鱼塔塔",
    "waffles": "华夫饼"
}

DEFAULT_QUESTION = "这是什么菜？"
SEED = 42


def convert_split(dataset_split, output_jsonl: Path, image_base_dir: Path, export_images: bool):
    """转换一个数据集分片为 JSONL 格式"""
    samples = []
    label_names = dataset_split.features["label"].names

    for idx, item in enumerate(tqdm(dataset_split, desc=f"处理 {output_jsonl.name}")):
        label_id = item["label"]
        en_name = label_names[label_id]
        cn_name = FOOD101_CN_MAP.get(en_name, en_name)

        # 导出图片到本地类别文件夹
        class_dir = image_base_dir / cn_name
        class_dir.mkdir(parents=True, exist_ok=True)
        image_path = class_dir / f"{idx:04d}.jpg"
        
        if export_images or not image_path.exists():
            item["image"].save(image_path)

        # 构造和原格式完全一致的样本
        sample = {
            "image": str(image_path.resolve()),
            "messages": [
                {"role": "user", "content": DEFAULT_QUESTION},
                {"role": "assistant", "content": cn_name}
            ]
        }
        samples.append(sample)

    # 写入 JSONL
    with open(output_jsonl, "w", encoding="utf-8") as f:
        for sample in samples:
            f.write(json.dumps(sample, ensure_ascii=False) + "\n")

    print(f"✅ 已生成 {output_jsonl}，共 {len(samples)} 条样本")
    return len(samples)


def main():
    parser = argparse.ArgumentParser(description="Food101 → MLX-VLM JSONL 转换工具")
    parser.add_argument("--output-dir", type=str, default="output", help="JSONL 输出目录")
    parser.add_argument("--image-dir", type=str, default="data/food101", help="图片导出目录")
    parser.add_argument("--export-images", action="store_true", default=True, help="导出图片到本地文件夹")
    args = parser.parse_args()

    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    image_dir = Path(args.image_dir)

    print("📥 正在加载 Food101 数据集（首次运行会自动下载，约5GB）...")
    dataset = load_dataset("ethz/food101")

    train_dataset = dataset["train"]
    valid_dataset = dataset["validation"]
    print(f"官方划分：训练集 {len(train_dataset)} 张，验证集 {len(valid_dataset)} 张")

    # 转换训练集
    convert_split(
        train_dataset,
        output_dir / "train.jsonl",
        image_dir / "train",
        export_images=args.export_images
    )

    # 转换验证集
    convert_split(
        valid_dataset,
        output_dir / "valid.jsonl",
        image_dir / "val",
        export_images=args.export_images
    )

    print("\n🎉 转换完成！")
    print(f"   训练集标注: {output_dir / 'train.jsonl'}")
    print(f"   验证集标注: {output_dir / 'valid.jsonl'}")
    print(f"   图片目录: {image_dir.resolve()}")


if __name__ == "__main__":
    main()
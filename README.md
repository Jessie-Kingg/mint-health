# 🍃 Mint Health

> 基于 MLX-VLM 本地推理 + LoRA 微调 + RAG 的智能食物热量识别与膳食管理应用  
> *AI-powered Food Calorie Recognition & Diet Management — runs locally on Apple Silicon*

[![Python](https://img.shields.io/badge/Python-3.12+-blue.svg)](https://www.python.org/)
[![MLX](https://img.shields.io/badge/MLX-Apple_Silicon-black.svg)](https://github.com/ml-explore/mlx)
[![FastAPI](https://img.shields.io/badge/FastAPI-0.110+-009688.svg)](https://fastapi.tiangolo.com/)
[![ChromaDB](https://img.shields.io/badge/ChromaDB-0.5+-orange.svg)](https://www.trychroma.com/)
[![JavaScript](https://img.shields.io/badge/JavaScript-ES_Module-yellow.svg)](https://developer.mozilla.org/en-US/docs/Web/JavaScript)
[![License](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

---

## 项目简介

Mint Health 是一款智能食物热量管理应用。用户拍照上传食物图片后，系统通过 **本地部署的 Qwen2.5-VL-3B + LoRA 微调模型**（基于 MLX 框架在 Apple Silicon 上高效推理）自动识别食物名称，并结合 **RAG（检索增强生成）** 技术从 ChromaDB 向量数据库中检索精准营养数据。

支持每日热量预算、历史归档、批量识别和完全离线运行。

---

## 核心功能

| 功能 | 描述 |
|------|------|
| 📸 **图片压缩预处理** | Canvas 端内压缩，长边 1024px，JPEG 0.80 |
| 🧠 **本地 LoRA 推理** | Qwen2.5-VL-3B + LoRA（rank=8），Apple Silicon MLX 原生推理 |
| ☁️ **云端降级** | 本地模型不可用时自动切换 Qwen3-VL 云端 API |
| 🔍 **RAG 语义检索** | ChromaDB + 阿里云百炼 text-embedding-v4，相似度 ≥ 0.7 直返 |
| 📡 **USDA 兜底** | 向量未命中时降级 USDA / Open Food Facts API |
| 🍽️ **批量记录** | 连续识别多道菜合并为同一餐食记录，展开查看详情 |
| 📊 **热量仪表盘** | SVG 环形进度条 + Chart.js 7 天趋势图 |
| 📋 **历史记录** | 按日期/餐别分组，左滑删除 |
| 🛡️ **纯离线模式** | `USE_MOCK_FALLBACK=true` 时零网络请求，20 种内置食物数据 |

---

## 技术栈

### 前端
- **原生 JavaScript** (ES Module)
- **HTML5** + **CSS3** · Canvas 压缩 · Chart.js
- **localStorage** 持久化 + 独立缩略图存储

### 后端
- **Python FastAPI** — RAG 服务主框架（:8000）
- **Python Flask** — 识别代理 + 营养查询 + 数据备份（:3000）
- **MLX + MLX-VLM** — Apple Silicon 本地推理
- **Qwen2.5-VL-3B-Instruct** — 基座视觉语言模型
- **LoRA** (rank=8, α=16, q_proj+v_proj) — Food-101 数据集微调
- **ChromaDB** — 嵌入式向量数据库
- **阿里云百炼 text-embedding-v4** — 文本向量化
- **USDA / Open Food Facts API** — 营养兜底

### 数据集
- **Food-101**：101 类国际食物，~101,000 张图片
- 微调使用 1,500 张训练样本（DEBUG 模式）
- JSONL 格式 → MLX-VLM LoRA 微调

---

## 项目结构

```
mint-health/
├── frontend/                              # 前端
│   ├── index.html                         # 登录/注册
│   ├── app.html                           # 主页面
│   ├── dashboard.html                     # 仪表盘
│   ├── history.html                       # 历史记录
│   ├── exercise.html                      # 运动记录
│   ├── css/
│   │   └── style.css
│   └── js/
│       ├── env-config.js                  # 环境变量（Mock 开关）
│       ├── config.js                      # ES Module 配置
│       ├── database.js                    # 数据层
│       ├── auth.js                        # 认证
│       ├── image-preprocessor.js          # Canvas 压缩
│       ├── mockData.js                    # 离线 Mock（20 种）
│       ├── api-client.js                  # API 封装
│       ├── app.js                         # 主逻辑
│       ├── history.js
│       ├── dashboard.js
│       └── exercise.js
│
├── backend/                               # 后端
│   ├── rag_server.py                      # FastAPI 入口（全部端点）
│   ├── food_recognition.py                # Flask 代理
│   ├── nutrition_lookup.py                # 营养查询 + 缓存
│   ├── data_import.py                     # ChromaDB 导入
│   ├── usda_foods.json                    # 40 种 USDA 数据
│   ├── requirements.txt
│   ├── Dockerfile
│   ├── docker-compose.yml
│   ├── .env.example
│   ├── services/
│   │   └── vision_service.py              # 本地 MLX 推理 + OpenAI 降级
│   ├── lora_model/
│   │   ├── train_model.py                 # MLX-VLM LoRA 训练脚本
│   │   ├── convert_food101_to_jsonl.py    # 数据集转换
│   │   └── lora_weights/
│   │       └── food101_lora/
│   │           └── final/lora_weights.npz
│   ├── organize_food_dataset.py           # 图片分类工具
│   ├── split_train_val.py                 # 训练/验证拆分
│   ├── convert_to_jsonl.py                # MLX JSONL 生成
│   └── fix_labels.py                      # Excel label 修复
│
├── .gitignore
└── README.md
```

---

## 本地启动

### 1. 克隆

```bash
git clone https://github.com/your-username/mint-health.git
cd mint-health
```

### 2. 后端

```bash
cd backend
pip install -r requirements.txt
cp .env.example .env   # 填入 API Key

# FastAPI RAG 服务（端口 8000）
python data_import.py   # 导入 ChromaDB 数据
python rag_server.py    # 启动

# Flask 代理（端口 3000，可选）
python food_recognition.py
```

### 3. 前端

```bash
# VS Code Live Server → frontend/index.html
# 或
cd frontend && python3 -m http.server 5500
```

### 4. 访问

| 服务 | 地址 |
|------|------|
| 前端 | `http://127.0.0.1:5500/frontend/index.html` |
| FastAPI | `http://127.0.0.1:8000/docs` |
| Flask | `http://127.0.0.1:3000/api/health` |

---

## LoRA 微调

### 数据集准备

```bash
# 1. 修复 label 格式
python fix_labels.py --input "data/food name-label.xlsx"

# 2. 按类别组织图片
python organize_food_dataset.py --data-dir ../data

# 3. 拆分为 train/val
python split_train_val.py --data-dir ../data

# 4. 生成 JSONL
python convert_to_jsonl.py --data-dir ../data --output-dir backend/lora_model/output
```

### 训练

```bash
cd backend/lora_model

# DEBUG 模式（默认 1,500 条训练 + 500 条验证，快速验证）
python train_model.py --debug

# 完整训练（全部数据）
python train_model.py --epochs 3 --batch-size 2
```

### 配置

| 参数 | 默认值 |
|------|--------|
| 基座模型 | `Qwen/Qwen2.5-VL-3B-Instruct` |
| 数据集 | Food-101 |
| 训练样本 | 1,500（DEBUG）/ 全量 |
| LoRA rank | 8 |
| LoRA alpha | 16 |
| LoRA layers | `q_proj`, `v_proj` |
| 学习率 | 2e-4 |
| 图片尺寸 | 512×512 |
| 权重输出 | `lora_weights/food101_lora/final/lora_weights.npz` |

---

## 环境变量

| 变量 | 说明 | 必填 |
|------|------|------|
| `DASHSCOPE_API_KEY` | 阿里云百炼（Embedding + 云端识别） | 否* |
| `DASHSCOPE_BASE_URL` | DashScope 端点 | 否 |
| `EMBED_MODEL` | 嵌入模型（默认 `text-embedding-v4`） | 否 |
| `LOCAL_VL_MODEL` | 本地 VLM 模型名 | 否 |
| `VISION_IMAGE_SIZE` | 本地推理图片尺寸（448/336） | 否 |
| `USDA_API_KEY` | USDA FoodData Central | 否 |
| `CORS_ORIGINS` | 跨域源 | 否 |
| `PORT` | 服务端口 | 否 |

> \* Mock 模式（`USE_MOCK_FALLBACK=true`）下零依赖运行。

---

## API 接口

### FastAPI（:8000）

| 端点 | 方法 | 说明 |
|------|------|------|
| `/api/vision` | POST | 图片识别 + 营养查询（本地 LoRA / 云端降级） |
| `/api/rag/nutrition` | POST | 智能营养查询（ChromaDB → USDA 三级降级） |
| `/api/rag/search` | POST | 语义搜索 |
| `/api/rag/enrich` | POST | 食物名 → 完整营养 |
| `/api/admin/ingest` | POST | 重建向量索引 |
| `/api/rag/health` | GET | 健康检查 + 统计 |

### Flask（:3000）

| 端点 | 方法 | 说明 |
|------|------|------|
| `/api/proxy/vision` | POST | 图片识别代理 |
| `/api/nutrition` | POST | 营养查询 |
| `/api/sync` | POST / GET | 数据备份/恢复 |
| `/api/health` | GET | 健康检查 |

### 请求示例

```bash
curl -X POST http://127.0.0.1:8000/api/vision \
  -H "Content-Type: application/json" \
  -d '{"image_base64": "/9j/4AAQSkZJRg..."}'

# Response
{
  "success": true,
  "name": "宫保鸡丁",
  "confidence": 0.93,
  "category": "肉类",
  "nutrition": {
    "calories_per_100g": 167,
    "protein_g": 25.3, "carbs_g": 0, "fat_g": 6.8
  },
  "source": "lora_local"
}
```

---

## 推理模式

```
┌────────────────────────────────────────────┐
│  USE_MOCK_FALLBACK=true (默认)              │
│  前端直接 Mock → 零网络请求 → 秒出结果      │
├────────────────────────────────────────────┤
│  后端启动 + LoRA 权重存在                   │
│  MLX 本地推理 → Qwen2.5-VL-3B + LoRA       │
│  → 101 类食物识别 → ~1s/张 (M1/M2/M3)      │
├────────────────────────────────────────────┤
│  后端启动 + LoRA 不存在                     │
│  降级 Qwen3-VL 云端 API (DashScope)         │
│  → 需要 DASHSCOPE_API_KEY                  │
└────────────────────────────────────────────┘
```

---

## 作者

**Jessie** — [1920455284@qq.com](mailto:1920455284@qq.com)

---

## License

MIT License.

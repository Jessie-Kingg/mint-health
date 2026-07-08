# Mint Health RAG Service — Dockerfile
#
# Build:
#   docker build -t mint-health-rag .
#
# Run (with docker-compose):
#   docker compose up -d
#
# Run (standalone):
#   docker run -p 8000:8000 --env-file .env mint-health-rag

FROM python:3.12-slim

WORKDIR /app

# 系统依赖
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    && rm -rf /var/lib/apt/lists/*

# Python 依赖
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# 应用代码
COPY . .

# 健康检查
HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
    CMD curl -f http://localhost:${PORT:-8000}/api/rag/health || exit 1

EXPOSE ${PORT:-8000}

CMD ["sh", "-c", "python rag_server.py"]

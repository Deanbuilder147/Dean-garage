#!/bin/bash
# 机甲战棋 - 后端网关启动脚本（由 launchd 守护调用）
# 工作目录固定为项目根，避免守护进程找不到文件

set -e
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$REPO_ROOT"

# 数据库放在项目内 data/ 目录（可写），含账号等数据
export DB_PATH="$REPO_ROOT/data/mecha-universe.db"
export JWT_SECRET="${JWT_SECRET:-mecha-universe-jwt-secret-change-in-production}"
export PORT=3006
export BCRYPT_ROUNDS=10
# 允许局域网任意来源访问（走前端代理时为同源，此设置仅兜底）
export CORS_ORIGINS='*'

exec node backend-gateway/dist/index.js

#!/bin/bash
# 机甲战棋 - 前端 dev server 启动脚本（由 launchd 守护调用）
# 绑定 0.0.0.0，局域网内任意设备可访问；API 请求交给本机 3006 网关

set -e
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$REPO_ROOT"

# 让前端 /api 与 /socket.io 统一代理到本机大一统网关（绕过逐端口分流）
export PROXY_TARGET="127.0.0.1:3006"

exec npm run dev --prefix frontend

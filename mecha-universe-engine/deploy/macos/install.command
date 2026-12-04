#!/bin/bash
# 机甲战棋 - macOS 一键部署脚本
# 用法：把整个项目放到任意目录后，双击本文件即可。
# 作用：检查环境 -> 编译内核/网关 -> 准备数据库 -> 安装开机自启服务 -> 立即启动。

set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$REPO_ROOT"

echo "======================================"
echo "  机甲战棋 - macOS 一键部署"
echo "  项目目录：$REPO_ROOT"
echo "======================================"
echo ""

# ---------- 1. 检查 Node / npm ----------
if ! command -v node >/dev/null 2>&1; then
  echo "❌ 未检测到 Node.js。请先安装 Node.js 20 或更高版本："
  echo "   推荐用 Homebrew：brew install node"
  echo "   或到 https://nodejs.org 下载安装。"
  exit 1
fi
NODE_MAJOR=$(node -v | sed 's/v\([0-9]*\).*/\1/')
echo "✅ Node.js $(node -v) / npm $(npm -v)"
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "❌ Node.js 版本过低（需 20+），请先升级。"
  exit 1
fi

# ---------- 2. 编译内核与网关 ----------
echo ""
echo "📦 正在编译共享内核..."
npm run build:kernel

echo "📦 正在安装依赖（首次较慢）..."
npm install >/dev/null 2>&1 || true
npm install --prefix backend-gateway >/dev/null 2>&1 || true
npm install --prefix frontend >/dev/null 2>&1 || true

echo "📦 正在编译后端网关..."
npm run build --workspace=backend-gateway

# ---------- 3. 准备数据库 ----------
echo ""
echo "🗄️  正在准备数据库..."
mkdir -p "$REPO_ROOT/data"
if [ ! -f "$REPO_ROOT/data/mecha-universe.db" ]; then
  if [ -f "$SCRIPT_DIR/initial-mecha-universe.db" ]; then
    cp "$SCRIPT_DIR/initial-mecha-universe.db" "$REPO_ROOT/data/mecha-universe.db"
    echo "   已从随附的初始库恢复（含 dean147 等账号）"
  else
    echo "   未找到初始库，网关将在首次启动时自动创建空库。"
  fi
else
  echo "   已存在数据库，保留不动：$REPO_ROOT/data/mecha-universe.db"
fi

# ---------- 4. 准备日志目录与脚本权限 ----------
mkdir -p "$SCRIPT_DIR/logs"
chmod +x "$SCRIPT_DIR/start-gateway.sh" "$SCRIPT_DIR/start-frontend.sh"

# ---------- 5. 安装 launchd 守护服务 ----------
echo ""
echo "⚙️  正在安装开机自启服务..."
LAUNCH_AGENTS="$HOME/Library/LaunchAgents"
mkdir -p "$LAUNCH_AGENTS"

for svc in gateway frontend; do
  src="$SCRIPT_DIR/com.mecha.$svc.plist"
  dst="$LAUNCH_AGENTS/com.mecha.$svc.plist"
  sed "s|PLACEHOLDER_REPO|$REPO_ROOT|g" "$src" > "$dst"
  # 先卸载旧服务（若存在），再加载新服务
  launchctl unload "$dst" >/dev/null 2>&1 || true
  launchctl load -w "$dst"
  echo "   ✅ com.mecha.$svc 已安装并启动"
done

# ---------- 6. 等待并自检 ----------
echo ""
echo "🔍 正在自检服务..."
sleep 5
GW=$(curl -s -o /dev/null -w "%{http_code}" --max-time 3 http://127.0.0.1:3006/api/auth/me 2>/dev/null || echo "000")
FE=$(curl -s -o /dev/null -w "%{http_code}" --max-time 3 http://127.0.0.1:8081/ 2>/dev/null || echo "000")
echo "   后端网关(3006): HTTP $GW （401 正常，表示服务活着）"
echo "   前端页面(8081): HTTP $FE （200 正常）"

# ---------- 7. 显示局域网地址 ----------
echo ""
echo "======================================"
echo "  ✅ 部署完成！"
echo "  局域网访问地址（任选其一）："
IP=$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || echo "")
if [ -n "$IP" ]; then
  echo "     http://$IP:8081"
else
  echo "     http://<这台电脑的局域网IP>:8081"
  echo "     （可用命令 ipconfig getifaddr en0 查看 IP）"
fi
echo ""
echo "  常用管理命令："
echo "     查看状态： launchctl list | grep com.mecha"
echo "     停止服务： launchctl unload ~/Library/LaunchAgents/com.mecha.gateway.plist"
echo "              launchctl unload ~/Library/LaunchAgents/com.mecha.frontend.plist"
echo "     启动服务： launchctl load -w ~/Library/LaunchAgents/com.mecha.gateway.plist"
echo "              launchctl load -w ~/Library/LaunchAgents/com.mecha.frontend.plist"
echo "     查看日志： tail -f $SCRIPT_DIR/logs/*.log"
echo "======================================"

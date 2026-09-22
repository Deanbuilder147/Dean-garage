# 机甲战棋游戏 - Frontend Dockerfile (Phase 29-TrueFinal: Nginx 内部监听 80)
FROM nginx:alpine

# ★ 2026-09-22 现网故障修复：
#   新版 nginx:alpine 的 /docker-entrypoint.d/10-listen-on-ipv6-by-default.sh 会执行
#   `apk manifest nginx`，在本机环境**挂住不返回** → 入口脚本卡死，nginx 永不监听 80，
#   健康检查连续失败（表现为前端 8081 拒连）。
#   该脚本仅用于向 default.conf 追加 IPv6 listen 指令，非必需，直接移除。
RUN rm -f /docker-entrypoint.d/10-listen-on-ipv6-by-default.sh

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY dist /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
  CMD curl -f http://localhost/ || exit 1

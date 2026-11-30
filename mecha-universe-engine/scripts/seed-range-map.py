#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
seed-range-map.py — 在本地开发 SQLite 中创建/更新「靶场」地图（用于试玩词条技能）。

- 100x100 画布（网关强制），仅中部 30x30 平原为可部署区，其余留空（void）以减重。
- 中央放若干 crystal/ruin 作为「靶子」，三个阵营出生点分散在平原四角。
- 幂等：固定 id = 'map-range-target'，重复运行只更新不新增。
- 设为 is_public=1 / review_status='approved'，登录用户（含 GM）在「创建战场」列表可见。

用法:
  python3 scripts/seed-range-map.py [db_path]
默认 db_path = 当前激活的本地 docker volume：
  mecha-server-data-20260922/volumes/mecha-universe-engine_gateway_data/mecha-universe.db
"""
import sqlite3, json, sys, os

DEFAULT_DB = '/Users/dingxuyang/CodeBuddy/20260604120036/mecha-server-data-20260922/volumes/mecha-universe-engine_gateway_data/mecha-universe.db'
DB = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_DB

MAP_ID = 'map-range-target'
MAP_NAME = '靶场'
WIDTH = HEIGHT = 100
F_MIN, F_MAX = 35, 64  # 中部 30x30 平原区

cells = []
# 中央平原
for q in range(F_MIN, F_MAX + 1):
    for r in range(F_MIN, F_MAX + 1):
        cells.append({'q': q, 'r': r, 'terrain': 'plain'})
# 靶子：中央 crystal 簇 + 几处 ruin
targets = [(49, 49), (50, 49), (49, 50), (50, 50), (55, 50), (45, 50)]
for (q, r) in targets:
    cells.append({'q': q, 'r': r, 'terrain': 'crystal'})
for (q, r) in [(58, 48), (42, 52), (52, 58)]:
    cells.append({'q': q, 'r': r, 'terrain': 'ruin'})

spawn_points = [
    {'q': 38, 'r': 38}, {'q': 38, 'r': 39},   # 攻击
    {'q': 61, 'r': 61}, {'q': 61, 'r': 60},   # 防守
    {'q': 38, 'r': 61}, {'q': 61, 'r': 38},   # 偷袭
]

attributes = json.dumps({
    'description': '词条技能试玩靶场：中部 30x30 平原，含 crystal/ruin 靶子，三阵营出生点分散。',
    'difficulty': '标准',
    'columns': WIDTH, 'rows': HEIGHT,
    'terrain': '平原',
})

if not os.path.exists(DB):
    print('[seed-range-map] DB 不存在:', DB)
    sys.exit(1)

conn = sqlite3.connect(DB)
cur = conn.cursor()
# 确保表存在（与生产建表语句一致）
cur.execute("""
CREATE TABLE IF NOT EXISTS maps (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, width INTEGER DEFAULT 100, height INTEGER DEFAULT 100,
  cells TEXT DEFAULT '[]', spawn_points TEXT DEFAULT '[]', is_public_copy INTEGER DEFAULT 0,
  is_public INTEGER DEFAULT 0, review_status TEXT DEFAULT 'pending', original_author_id TEXT,
  generation_status TEXT DEFAULT 'completed', attributes TEXT DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
)
""")

existing = cur.execute('SELECT id FROM maps WHERE id = ?', (MAP_ID,)).fetchone()
if existing:
    cur.execute(
        """UPDATE maps SET name=?, width=?, height=?, cells=?, spawn_points=?, is_public_copy=?,
           is_public=?, review_status=?, generation_status=?, attributes=?, updated_at=datetime('now')
           WHERE id=?""",
        (MAP_NAME, WIDTH, HEIGHT, json.dumps(cells), json.dumps(spawn_points),
         1, 1, 'approved', 'completed', attributes, MAP_ID)
    )
    print('[seed-range-map] 已更新地图:', MAP_NAME, '(id=%s)' % MAP_ID)
else:
    cur.execute(
        """INSERT INTO maps (id, name, width, height, cells, spawn_points, is_public_copy,
           is_public, review_status, original_author_id, generation_status, attributes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (MAP_ID, MAP_NAME, WIDTH, HEIGHT, json.dumps(cells), json.dumps(spawn_points),
         1, 1, 'approved', 'system', 'completed', attributes)
    )
    print('[seed-range-map] 已创建地图:', MAP_NAME, '(id=%s)' % MAP_ID)

conn.commit()
# 校验
row = cur.execute('SELECT name, COUNT(*) FROM maps WHERE id=? GROUP BY name', (MAP_ID,)).fetchone()
n = cur.execute('SELECT json_array_length(cells) FROM maps WHERE id=?', (MAP_ID,)).fetchone()[0]
print('[seed-range-map] 校验: name=%s, cells=%d, spawn=%d' % (row[0], n, len(spawn_points)))
conn.close()

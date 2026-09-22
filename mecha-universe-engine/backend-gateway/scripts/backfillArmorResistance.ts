/**
 * 阶段二补完：批量回填「防具抗性」(parts[].resistance)
 *
 * 背景：抗性词条（tags/resistance.cjs，on_damage_taken → 伤害-2）已于 2026-09-18 接通，
 *   但其数据依据 `equipState[].resistance` 此前从未被生产：
 *   - shared-kernel BattleEquipment 无该字段（已扩契约补上）；
 *   - buildEquipmentFromParts 构建 equipState 时把它丢弃（已修复透传）；
 *   - 存量单位的 attributes.parts 里也没有 resistance。
 * 本脚本为存量单位按**部件类型/名称**回填，使抗性词条在实战中可触发。
 *
 * 判定规则（顺序匹配，命中即止）：
 *   1. 部件已显式声明 resistance → 保留不改（人工配置优先）；
 *   2. 名称/槽位/类型命中「涂层 / coating / beam / 能量」 → 'beam'；
 *   3. 命中「反应 / reactive」 → 'explosive'；
 *   4. 命中「全身 / 装甲 / 护甲 / armor / 盾」 → 'kinetic'；
 *   5. 其余防具 → 不回填（保持 null）。
 * 注：规则 5 是刻意的——抗性必须显式声明才生效，
 *   否则任何带甲单位都会对实体伤害无差别 -2（见 tagProcessor.getArmorResistanceType）。
 *   数值口径对齐 skillContract.DAMAGE_KINDS。
 *
 * 运行方式（在 gateway 容器内）：
 *   cd /root/mecha-universe-engine/backend-gateway
 *   npx tsx scripts/backfillArmorResistance.ts           # DRY-RUN 预览
 *   npx tsx scripts/backfillArmorResistance.ts --apply   # 真正写库
 */
// 容器内运行（镜像不含 src，只含编译产物 dist），故从 dist 导入。
// 若在源码目录（含 src/）下用 tsx 运行，可改回 '../src/db/sqlite.js'。
import { initDatabase, all, run, saveToDisk } from '../dist/db/sqlite.js';

function safeParse(v: any): any {
  if (typeof v === 'string') {
    try { return JSON.parse(v); } catch { return undefined; }
  }
  return v;
}

const RULES: Array<[RegExp, string]> = [
  [/涂层|coat|beam|能量/i, 'beam'],
  [/反应|reactive/i, 'explosive'],
  [/全身|装甲|护甲|armor|盾/i, 'kinetic'],
];

/**
 * 可选兜底：--default=<kind>（如 --default=kinetic）。
 * 现实数据里防具部件往往只有 type='防具' + slot='左手/右手'，无任何可推断抗性的线索，
 * 故默认不给兜底（返回 null）；确需统一赋予时用该开关显式打开。
 * --default=null 为回滚语义：把已回填的 resistance 清空。
 */
const DEFAULT_ARG = process.argv.find((a) => a.startsWith('--default='));
const DEFAULT_KIND = DEFAULT_ARG ? DEFAULT_ARG.split('=')[1] : null;

function deriveResistance(part: any): string | null {
  if (part?.resistance) return String(part.resistance); // 已显式声明 → 保留
  const hay = [part?.name, part?.slot, part?.type, part?.normalizedType]
    .filter(Boolean).join(' ');
  for (const [re, kind] of RULES) {
    if (re.test(hay)) return kind;
  }
  if (DEFAULT_KIND && DEFAULT_KIND !== 'null') return DEFAULT_KIND;
  return null;
}

async function main() {
  const APPLY = process.argv.includes('--apply');
  await initDatabase();

  const units = all<{ id: string; attributes: string }>('SELECT id, attributes FROM units');

  let touchedUnits = 0;
  let touchedParts = 0;
  let skipped = 0;
  let failed = 0;
  const summary = new Map<string, number>();

  for (const u of units) {
    const attributes = safeParse(u.attributes);
    const parts = attributes?.parts;
    if (!parts || typeof parts !== 'object' || Object.keys(parts).length === 0) {
      skipped++;
      continue;
    }
    try {
      let changed = false;
      for (const key of Object.keys(parts)) {
        const p: any = (parts as any)[key];
        if (!p || typeof p !== 'object') continue;
        const t = String(p.normalizedType || p.type || '').trim();
        if (t !== '防具') continue;      // 仅处理防具部件
        // 回滚语义：--default=null 时清空已回填的 resistance
        if (DEFAULT_KIND === 'null') {
          if (p.resistance) { p.resistance = null; touchedParts++; changed = true; }
          continue;
        }
        const r = deriveResistance(p);
        if (!r) continue;                 // 无法判定 → 保持 null（不无差别减伤）
        if (p.resistance === r) continue; // 已一致
        p.resistance = r;
        touchedParts++;
        changed = true;
        const k = `${t} · ${p.name || p.slot || key} → ${r}`;
        summary.set(k, (summary.get(k) || 0) + 1);
      }
      if (changed) {
        if (APPLY) {
          run("UPDATE units SET attributes = ?, updated_at = datetime('now') WHERE id = ?", [
            JSON.stringify(attributes),
            u.id,
          ]);
        }
        touchedUnits++;
      }
    } catch (e: any) {
      failed++;
      console.error(`[FAIL] ${u.id}: ${e?.message || e}`);
    }
  }

  if (APPLY) saveToDisk();

  console.log('--- 回填明细（部件 → 抗性） ---');
  [...summary.entries()]
    .sort((a, b) => b[1] - a[1])
    .forEach(([k, v]) => console.log(`${v}\t${k}`));
  console.log(
    `\n完成。units=${units.length} 变更单位=${touchedUnits} 变更部件=${touchedParts} ` +
    `skipped=${skipped} failed=${failed} (mode=${APPLY ? 'APPLY' : 'DRY-RUN'})`,
  );
}

main().catch((e) => {
  console.error('回填脚本异常：', e);
  process.exit(1);
});

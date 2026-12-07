#!/usr/bin/env node
/**
 * merge-dual-entries.mjs — M49-B「中英双份合并」迁移脚本
 * ------------------------------------------------------------------
 * 背景：配置里 9 组词条同时存在中英两条同名记录。经逐对核对，两组并非重复，而是**互补**：
 *   中文侧 = 设计档案（description / range_text / engine_meta / mechanic_notes /
 *            needs_engine_feature「还缺哪个引擎能力」）
 *   英文侧 = 运行实现（trigger / roll / effects / target）
 * 直接删中文侧会丢设计档案与待办清单（M49 首轮曾因此误删并回滚过一次）。
 *
 * 本脚本的做法：**先搬后删、逐字无损**
 *   1. 把中文条目整份原样存进英文条目的 design_record.source_snapshot（零解释、零改写）
 *   2. 把可读的档案字段在 design_record 顶层再摊一份，便于人和界面直接读
 *   3. 断言 source_snapshot 与中文条目 JSON 逐字相等，不等就中止，绝不落盘
 *   4. 才删除中文键
 *
 * 为什么 design_record 放在这个位置不会造成二次结算：
 *   生产读取的是条目**顶层**的 roll / effects / trigger（skillExecutor、damagePipe、configLoader），
 *   而 design_record 是顶层的一个普通子对象，不会被当作 roll.segments 或 effects 遍历。
 *   （`applies_on` 的递归读取只出现在测试的 collectDecls 里，且它比较的是原始条目。）
 *
 * 用法：
 *   node scripts/merge-dual-entries.mjs           # 干跑，只打印将要发生什么
 *   node scripts/merge-dual-entries.mjs --apply   # 真正写盘
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.resolve(__dirname, '../services/combat-service/src/config/glossary-skill-config.json');
const APPLY = process.argv.includes('--apply');

/**
 * 9 组同名双份。
 * deletable = true  ：中文侧不承载会被结算执行的实现 → 搬档案 + 删中文键
 * deletable = false ：中文侧 roll.segments 含 live applies_on，会被 /skill 真实读取执行
 *                     → 删了就是行为回退，留待 S3「双骰子模型归一」一并处理
 */
const PAIRS = [
  { en: 'block', zh: '格挡', deletable: true, why: 'passive；分段不进 tag 总线（configTagBridge 已记「无六段树」），不执行' },
  { en: 'execute', zh: '斩杀', deletable: true, why: '中文侧无 roll、effects 为空，纯档案' },
  { en: 'duel', zh: '决斗', deletable: true, why: '中文侧无 roll、effects 为空，纯档案' },
  { en: 'snatch', zh: '抢夺', deletable: true, why: '中文侧无 roll、effects 为空，纯档案' },
  { en: 'sweep', zh: '扫射', deletable: true, why: 'passive；且分段与 sweep 逐字相同，无独有信息' },
  { en: 'lucky', zh: '幸运', deletable: true, why: '中文侧无 roll、effects 为空，纯档案' },
  { en: 'reactivate', zh: '再动', deletable: true, why: '中文侧无 roll、effects 为空，纯档案' },
  { en: 'throw', zh: '投掷', deletable: false, why: '主动类；roll.segments 含 damage_taken/mobility 两条 live applies_on，/skill 会真实执行' },
  { en: 'focused_fire', zh: '专注射击', deletable: false, why: '主动类；roll.segments 含 damage_dealt 两条 live applies_on，/skill 会真实执行' },
];

/** 摊到 design_record 顶层的可读档案字段（缺失则不写，不用空值伪造） */
const ARCHIVE_FIELDS = ['description', 'range_text', 'mechanic_notes', 'needs_engine_feature', 'engine_meta', 'category', 'type', 'aoe'];

function readConfig() {
  return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
}

function writeConfig(cfg) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2) + '\n');
}

/** 逐字无损：快照必须与源条目完全一致 */
function assertLossless(snapshot, source, zhKey) {
  const a = JSON.stringify(snapshot);
  const b = JSON.stringify(source);
  if (a !== b) {
    throw new Error(`[无损校验失败] 「${zhKey}」的快照与源条目不一致，已中止，未落盘`);
  }
}

function main() {
  const cfg = readConfig();
  const skills = cfg.skills || {};
  const before = Object.keys(skills).length;

  const plan = [];
  const skipped = [];
  for (const p of PAIRS) {
    const en = skills[p.en];
    const zh = skills[p.zh];
    if (!en) { skipped.push(`${p.en} 不存在，跳过`); continue; }
    if (!zh) { skipped.push(`${p.zh} 已合并（不存在），跳过`); continue; }
    if (!p.deletable) { skipped.push(`${p.zh}：${p.why} → 保留待 S3`); continue; }

    // 幂等：已带 design_record 的不重复搬
    if (en.design_record && en.design_record.source_snapshot) {
      skipped.push(`${p.en} 已有 design_record，跳过搬运（仅删中文键）`);
    }
    plan.push(p);
  }

  for (const p of plan) {
    const en = skills[p.en];
    const zh = skills[p.zh];
    if (!(en.design_record && en.design_record.source_snapshot)) {
      const record = {
        merged_from_key: p.zh,
        merged_at: '2026-12-07',
        merged_by: 'M49-B',
        merge_rule: '中文侧=设计档案，英文侧=运行实现；档案整份快照，实现字段一律不动',
      };
      for (const f of ARCHIVE_FIELDS) {
        if (zh[f] !== undefined) record[f] = zh[f];
      }
      record.source_snapshot = JSON.parse(JSON.stringify(zh));
      assertLossless(record.source_snapshot, zh, p.zh);
      en.design_record = record;
    }
    delete skills[p.zh];
  }

  const after = Object.keys(skills).length;
  console.log(`条数：${before} → ${after}（合并删除 ${plan.length} 组，保留 ${skipped.filter(s => s.includes('S3')).length} 组待 S3）`);
  for (const p of plan) console.log(`  ✓ ${p.en} ← 收编「${p.zh}」档案　${p.why}`);
  for (const s of skipped) console.log(`  · ${s}`);

  if (!APPLY) {
    console.log('\n[干跑] 未写盘。确认无误后加 --apply 执行。');
    return;
  }
  writeConfig(cfg);
  console.log(`\n[已写盘] ${CONFIG_PATH}`);
}

main();

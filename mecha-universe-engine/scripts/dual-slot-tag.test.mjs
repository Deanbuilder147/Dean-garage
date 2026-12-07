/**
 * dual-slot-tag.test.mjs — 双槽「只加标记、不上逻辑」门禁（M49-C）
 * ------------------------------------------------------------------
 * 用户裁决 2026-12-07 第 4 条：
 *   「双槽我觉得只要给它们 + 一个 tag 或者之类的就好，因为这个问题应该是在
 *     机体装备配置界面去确定的，不需要动词条库的逻辑程序链。」
 *
 * 据此定下的三条边界，本门禁逐条钉死：
 *   ① 词条（配置）只负责**声明**：带 `tags: ['dual_slot']`，且与 dual_slot / cost.slots 三者一致。
 *   ② 槽位**判定**只发生在装配界面（SkillsEditor / 机体装备配置），判定顺序 cost.slots → dual_slot → tags。
 *   ③ 词条库界面（GlossaryForgeCrystalView）**不得**出现任何槽位判定代码 —— 一旦出现，就是
 *      「逻辑链又长回词条库」，正是这条裁决要禁止的形态。
 *
 * 为什么三者必须一致：只打 tag 不写数值 → 装配界面读不到确切槽数；
 * 只写数值不打 tag → 界面与人工核对没有统一标记，正是历史上「按名字里有没有（双槽）来数槽」的病根。
 *
 * 运行：node --test scripts/dual-slot-tag.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CONFIG_PATH = path.join(ROOT, 'services/combat-service/src/config/glossary-skill-config.json');
const GLOSSARY_VIEW = path.join(ROOT, 'frontend/src/views/GlossaryForgeCrystalView.vue');
const SKILLS_EDITOR = path.join(ROOT, 'frontend/src/components/SkillsEditor.vue');

const TAG = 'dual_slot';

function loadSkills() {
  return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8')).skills || {};
}
function clone(o) {
  return JSON.parse(JSON.stringify(o));
}
function hasTag(entry) {
  return Array.isArray(entry && entry.tags) && entry.tags.includes(TAG);
}
function declaredSlots(entry) {
  const n = Number(entry && entry.cost && entry.cost.slots);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}
/** 去注释后的源码（只看真实代码，避免被说明文字误导） */
function codeOnly(src) {
  return src
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

// ───────────────── 检查函数（纯函数，可对造错副本复用） ─────────────────

/** [1] 凡声明双槽的条目，必须有 tag 标记 */
function checkTagPresent(skills) {
  for (const [key, entry] of Object.entries(skills)) {
    const slots = declaredSlots(entry);
    const dual = entry && entry.dual_slot === true;
    const nameSaysDual = /（双槽）|\(双槽\)/.test(String((entry && entry.name) || '')) || /双槽/.test(key);
    if (slots > 1 || dual || nameSaysDual) {
      assert.ok(
        hasTag(entry),
        `「${key}」声明了双槽（slots=${slots}, dual_slot=${dual}），却没有 tags:['${TAG}'] 标记`
      );
    }
  }
}

/** [2] 打了 tag 的条目，数值必须齐（三元一致，不许只有标记） */
function checkTagConsistent(skills) {
  let tagged = 0;
  for (const [key, entry] of Object.entries(skills)) {
    if (!hasTag(entry)) continue;
    tagged++;
    assert.equal(entry.dual_slot, true, `「${key}」有 tag 但 dual_slot 不为 true —— 三元不一致`);
    assert.equal(declaredSlots(entry), 2, `「${key}」有 tag 但 cost.slots 不为 2 —— 装配界面会按错误的槽数算`);
  }
  assert.ok(tagged > 0, '配置里一条带 dual_slot tag 的词条都没有，本门禁失去意义（防假绿）');
}

/** [3] 槽位判定必须留在装配界面，且顺序为 cost.slots → dual_slot → tags */
function checkEditorOrder() {
  const src = codeOnly(fs.readFileSync(SKILLS_EDITOR, 'utf-8'));
  const fn = src.slice(src.indexOf('const skillSlots'));
  assert.ok(fn.length > 0, 'SkillsEditor 里找不到 skillSlots 判定函数');
  const iSlots = fn.indexOf('cost.slots');
  const iDual = fn.indexOf('dual_slot === true');
  const iTag = fn.indexOf(`tags.includes('${TAG}')`);
  assert.ok(iSlots >= 0 && iDual >= 0, 'skillSlots 必须同时读 cost.slots 与 dual_slot');
  assert.ok(iTag >= 0, `skillSlots 必须把 tags:['${TAG}'] 纳入兜底判定（否则 tag 是死标记）`);
  assert.ok(iSlots < iDual && iDual < iTag, '判定顺序必须是 cost.slots → dual_slot → tags（数值优先，标记兜底）');
}

/** [4] 词条库界面不得出现槽位判定（裁决的边界） */
function checkGlossaryViewClean() {
  const src = codeOnly(fs.readFileSync(GLOSSARY_VIEW, 'utf-8'));
  const hits = [];
  for (const pat of [/\bdual_slot\b/, /cost\.slots/, /skillSlots/, /glossarySlotsOf/]) {
    if (pat.test(src)) hits.push(pat.source);
  }
  assert.deepEqual(hits, [], `词条库界面出现了槽位判定代码（${hits.join(', ')}）—— 双槽逻辑只许留在装配界面`);
}

// ───────────────── 断言 ─────────────────

test('[1] 凡声明双槽的词条都带 dual_slot 标记', () => {
  const skills = loadSkills();
  checkTagPresent(skills);

  const broken = clone(skills);
  delete broken['补给_双槽'].tags;
  assert.throws(() => checkTagPresent(broken), /却没有 tags:\['dual_slot'\] 标记/, '摘掉标记必须被拦');
});

test('[2] 打了标记的条目，dual_slot / cost.slots 必须与标记一致', () => {
  const skills = loadSkills();
  checkTagConsistent(skills);

  const broken = clone(skills);
  broken['侦察'].cost.slots = 1;
  assert.throws(() => checkTagConsistent(broken), /按错误的槽数算/, '标记与槽数矛盾必须被拦');

  const broken2 = clone(skills);
  delete broken2['侦察'].tags;
  delete broken2['补给_双槽'].tags;
  assert.throws(() => checkTagConsistent(broken2), /失去意义/, '全部摘标导致门禁空转必须被拦');
});

test('[3] 装配界面判定顺序为 cost.slots → dual_slot → tags', () => {
  checkEditorOrder();
});

test('[4] 词条库界面零槽位判定（双槽逻辑不上词条库）', () => {
  checkGlossaryViewClean();
});

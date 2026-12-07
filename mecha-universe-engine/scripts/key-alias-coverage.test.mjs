/**
 * key-alias-coverage.test.mjs — 词条键名权威映射层的唯一门禁
 * ------------------------------------------------------------------
 * 背景：设计文档 `设计资料/词条设计-2026-12-07.md` 附录 A 用英文标识（counter / block / …），
 * 运行时配置仍以中文键为主。2026-12-07 施工新增「映射层」：每条目加 canonical_key + aliases，
 * 主键与 name 一律不动（引擎有多处按中文名逐字匹配，见 coverageDefense.cjs:15）。
 *
 * 本门禁有 5 条断言（a–e）。每条都配「故意造错必须被拦」的自证：
 * 先把配置克隆一份、定向造错，再断言同一个检查函数必须抛错。
 * 若某条检查「怎么改都绿」，说明门禁恒真 → 本身失败。
 *
 * 运行：node --test scripts/key-alias-coverage.test.mjs
 * 出口：串联在根 package.json 的 test:glossary（range-sanity 之后）
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RESOLVER_PATH = path.resolve(__dirname, '../services/combat-service/src/services/combatCore/skillKeyResolver.cjs');
const CONFIG_PATH = path.resolve(__dirname, '../services/combat-service/src/config/glossary-skill-config.json');

const {
  resolveSkillKey,
  getCanonicalKey,
  explainSkillKey,
  listDeclaredInputs,
  skillTable,
  KEY_RESOLUTION_PRIORITY,
} = require(RESOLVER_PATH);

/** 设计文档附录 A 的 28 个英文标识（顺序与文档一致）★ M61：删 moon_supply（月面补给退场） */
const DOC_KEYS = Object.freeze([
  'counter', 'block', 'reach', 'supply', 'sweep', 'throw', 'steady', 'snipe', 'damage_assist',
  'guard', 'impede', 'recon', 'execute', 'duel', 'plunder', 'focused_shot', 'reattack', 'assist',
  'airdrop', 'formation_defense', 'fire_cover', 'fog_system', 'reinforce',
  'conceal', 'sneak_attack', 'full_armor', 'coating', 'transform',
]);

/**
 * 设计标识 → 运行时主键 的**契约表**（固化，任何漂移都必须改这里并说明理由）。
 * 注意 3 处文档与旧配置不同名：plunder/snatch、focused_shot/focused_fire、reattack/reactivate；
 * 另有 1 处「一名两用」已按语义拆开：supply→补给_双槽（近战治疗）。
 * ★ M61：moon_supply→补给（月面阵营）一对随月面补给退场而删除——它触发于「自己回合开始时、
 *   所在格为月面地形」，属地形规则而非可施放词条。裸「补给」自此不再指向任何条目。
 */
const EXPECTED_OWNER = Object.freeze({
  counter: '反击',
  block: 'block',
  reach: '长柄',
  supply: '补给_双槽',
  sweep: 'sweep',
  throw: 'throw',
  steady: '稳定',
  snipe: '狙击',
  damage_assist: '助攻',
  guard: '守护',
  impede: '阻碍',
  recon: '侦察',
  execute: 'execute',
  duel: 'duel',
  plunder: 'snatch',
  focused_shot: 'focused_fire',
  reattack: 'reactivate',
  assist: '援助',
  airdrop: '空投',
  formation_defense: '联防',
  fire_cover: '火力覆盖',
  fog_system: '迷雾系统',
  reinforce: '增援',
  conceal: '隐匿',
  sneak_attack: '奇袭',
  full_armor: '全覆式装甲',
  coating: '抗性涂层',
  transform: '变形',
});

/**
 * 允许 canonical_key = null 的条目登记表（**每项必须写理由**，禁止无理由豁免）。
 *
 * 2026-12-07 M49-B 起为 7 条（36 − 29 = 7）；★ M50 起 5 条（34 − 29）；★ M52 起 4 条（33 − 29，抗性退场）。
 *
 * ★ M49-B（用户裁决「遇到中英双份就删掉、以文档为准」）执行结果：
 *   - 7 组「设计档案 / 运行实现」双份已合并：中文侧的档案（说明 / 射程文案 / 结算条件 /
 *     还缺哪个引擎能力）整份收进英文条目的 `design_record.source_snapshot`，中文键随之删除。
 *     中文名改由 name 层解析回英文实现条目（见 MERGED_NAME_OWNER）。
 *   - M50 补完最后 2 组（投掷 / 专注射击）：按《词条设计-2026-12-07》4.2 / 6.4
 *     取消掷骰分支、把效果写成单一状态后并入英文条目，双骰子模型问题随之消失。
 *     投掷 → throw、专注射击（现名「专注」）→ focused_fire，见 MERGED_NAME_OWNER。
 */
const EXEMPT_NULL_CANONICAL = Object.freeze([
  { key: 'demo_skill_x', reason: '编辑器示例占位条目，非设计词条' },
  // ★ M57：sweep_precise / sweep_area 已随「扫射取消掷骰」整体退场（快照存 _meta.retired_skills），
  //   不再是 skills 里的条目，故从豁免表移除 —— 留着会被「过期豁免」判死。
  { key: 'lucky', reason: '设计文档「幸运并入空投」：无独立英文标识，语义归 airdrop（正文待并入，见 S3）' },
]);

/**
 * ★ M49-B 验收单：7 组已合并的中文名必须**唯一**解析回英文实现条目。
 *
 * 为什么这条必须常驻门禁：引擎与前端有大量位置按**中文名**点技能（单位技能槽、
 * SURPRISE_REACTION_SKILL_KEYS、意图对账表）。中文键删掉后，中文名只能靠 name 层解析。
 * 一旦某条 name 写错或被别名劫持，用户点「格挡」就会解析不到 —— 直接功能失效。
 */
const MERGED_NAME_OWNER = Object.freeze({
  投掷: 'throw',
  专注射击: 'focused_fire',
  专注: 'focused_fire',
  格挡: 'block',
  斩杀: 'execute',
  决斗: 'duel',
  抢夺: 'snatch',
  扫射: 'sweep',
  幸运: 'lucky',
  再动: 'reactivate',
});

// ───────────────────────────── 公共工具 ─────────────────────────────
function loadConfig() {
  return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
}

function clone(cfg) {
  return JSON.parse(JSON.stringify(cfg));
}

function entries(cfg) {
  return Object.entries(skillTable(cfg));
}

// ───────────────────────────── 检查函数（纯函数，可对造错副本复用） ─────────────────────────────

/** (a) 文档 29 个英文标识全部能解析到一条真实条目，且归属与契约表一致（双向可逆） */
function checkDocKeysResolve(cfg) {
  const skills = skillTable(cfg);
  assert.deepEqual(DOC_KEYS.slice().sort(), [...new Set(DOC_KEYS)].sort(), 'DOC_KEYS 自身不得有重复');
  assert.equal(DOC_KEYS.length, 28, 'DOC_KEYS 必须正好 28 条');
  for (const docKey of DOC_KEYS) {
    const key = resolveSkillKey(docKey, cfg);
    assert.ok(key, `[a] 设计标识「${docKey}」解析不到任何条目（配置里既无该 canonical_key，也无同名条目）`);
    assert.ok(skills[key], `[a] 设计标识「${docKey}」解析到不存在的主键「${key}」`);
    assert.equal(
      key,
      EXPECTED_OWNER[docKey],
      `[a] 设计标识「${docKey}」应归属主键「${EXPECTED_OWNER[docKey]}」，实际解析到「${key}」`
    );
    assert.equal(
      getCanonicalKey(key, cfg),
      docKey,
      `[a] 反向不可逆：主键「${key}」的 canonical_key 应为「${docKey}」，实际为「${getCanonicalKey(key, cfg)}」`
    );
  }
}

/** (b) 非 null 的 canonical_key 互不重复 */
function checkCanonicalUnique(cfg) {
  const seen = new Map();
  for (const [key, entry] of entries(cfg)) {
    const c = entry && entry.canonical_key;
    if (c == null) continue;
    assert.equal(typeof c, 'string', `[b] 「${key}」的 canonical_key 必须是字符串或 null，实际 ${typeof c}`);
    if (seen.has(c)) {
      throw new Error(`[b] canonical_key「${c}」被「${seen.get(c)}」与「${key}」同时占用（应唯一）`);
    }
    seen.set(c, key);
  }
  assert.equal(seen.size, DOC_KEYS.length, `[b] 非 null 的 canonical_key 必须正好 ${DOC_KEYS.length} 个，实际 ${seen.size}`);
}

/** (c) 除登记豁免外，每条条目都必须有 canonical_key（且豁免表不得过期/虚设） */
function checkCanonicalCoverage(cfg) {
  const skills = skillTable(cfg);
  const exempt = new Map(EXEMPT_NULL_CANONICAL.map((e) => [e.key, e.reason]));
  assert.equal(exempt.size, EXEMPT_NULL_CANONICAL.length, '[c] 豁免表自身有重复登记');

  for (const { key, reason } of EXEMPT_NULL_CANONICAL) {
    assert.ok(reason && reason.trim().length >= 6, `[c] 豁免条目「${key}」必须写明理由`);
    assert.ok(skills[key], `[c] 豁免表登记了不存在的条目「${key}」（过期豁免）`);
  }

  for (const [key, entry] of entries(cfg)) {
    const hasCanonical = entry && typeof entry.canonical_key === 'string' && entry.canonical_key.trim() !== '';
    if (hasCanonical) {
      assert.ok(!exempt.has(key), `[c] 「${key}」已被豁免却仍写了 canonical_key「${entry.canonical_key}」（豁免与数据矛盾）`);
      continue;
    }
    assert.ok(
      entry && entry.canonical_key === null,
      `[c] 「${key}」缺 canonical_key 字段（必须显式写 null 或英文标识，禁止省略）`
    );
    assert.ok(
      exempt.has(key),
      `[c] 「${key}」canonical_key 为 null 却没有登记进 EXEMPT_NULL_CANONICAL（要么补映射，要么登记理由）`
    );
  }

  // 34 + 29：条目总数封闭，防止「新增条目悄悄绕过映射层」
  // ★ M49-B：43 → 36，豁免表 14 → 7；★ M50：36 → 34，7 → 5；★ M52：34 → 33，5 → 4；
  // ★ M57：33 → 31，豁免表 4 → 2（sweep_precise / sweep_area 退场，仅余 demo_skill_x / lucky）。
  // ★ M61：31 → 30，设计词条 29 → 28（月面补给退场）；豁免表仍 2 条不变。
  assert.equal(
    entries(cfg).length,
    DOC_KEYS.length + EXEMPT_NULL_CANONICAL.length,
    `[c] 条目数必须 = 28（设计词条）+ ${EXEMPT_NULL_CANONICAL.length}（登记豁免），实际 ${entries(cfg).length}`
  );
}

/** (d) aliases 的每个字符串都解析回该条目自身（防别名指向别人 / 防劫持他人主键） */
function checkAliasesSelfResolve(cfg) {
  let aliasStrings = 0;
  for (const [key, entry] of entries(cfg)) {
    assert.ok(Array.isArray(entry && entry.aliases), `[d] 「${key}」缺 aliases 数组字段`);
    const canon = entry.canonical_key;
    // 结构要求①：无 canonical 的条目必须保留自身旧键，便于反查（不许空 aliases 蒙混）
    if (canon == null) {
      assert.ok(
        entry.aliases.length > 0,
        `[d] 「${key}」canonical_key 为 null，aliases 必须保留自身旧键（当前为空数组）`
      );
    }
    // 结构要求②：canonical 与主键不同名时，canonical 必须出现在 aliases 里（文档口径可正查）
    if (typeof canon === 'string' && canon !== key) {
      assert.ok(
        entry.aliases.includes(canon),
        `[d] 「${key}」的 canonical_key「${canon}」未出现在 aliases 中`
      );
    }
    for (const alias of entry.aliases) {
      assert.equal(typeof alias, 'string', `[d] 「${key}」的 aliases 含非字符串项`);
      assert.ok(alias.trim() !== '', `[d] 「${key}」的 aliases 含空字符串`);
      const resolved = resolveSkillKey(alias, cfg);
      assert.equal(
        resolved,
        key,
        `[d] 别名「${alias}」属于「${key}」，却解析到「${resolved}」（别名指向别人 / 被更高层劫持）`
      );
      aliasStrings += 1;
    }
  }
  assert.ok(aliasStrings >= EXEMPT_NULL_CANONICAL.length, `[d] aliases 总字符串数异常（${aliasStrings}），疑似被清空`);
}

/** (e) 全库无歧义：任何被声明过的输入都必须唯一解析（或按显式优先级唯一） */
function checkNoAmbiguity(cfg) {
  assert.deepEqual(
    KEY_RESOLUTION_PRIORITY,
    ['primary_key', 'canonical_key', 'name', 'aliases'],
    '[e] 解析优先级顺序被改动（必须 主键 > canonical_key > name > aliases）'
  );

  const declared = listDeclaredInputs(cfg);
  assert.ok(declared.length >= entries(cfg).length, '[e] 声明输入枚举异常（少于条目数）');

  const ambiguous = [];
  for (const { input } of declared) {
    let info;
    try {
      info = explainSkillKey(input, cfg);
    } catch (e) {
      ambiguous.push(`${input}: ${e.message}`);
      continue;
    }
    if (!info.key) {
      ambiguous.push(`${input}: 命中 ${info.candidates.length} 条（${info.candidates.join('、')}）无唯一解`);
    }
  }
  assert.deepEqual(ambiguous, [], `[e] 存在无唯一解的输入：\n  ${ambiguous.join('\n  ')}`);

  // ★ M49-B：7 组中文键已删（档案并入英文条目），跨层碰撞消失，中文名只能靠 name 层唯一解析。
  //   逐条验收：解析不到 = 用户按中文名点技能失效；解析错 = 点错词条。两种都必须拦。
  //   （投掷 / 专注射击 仍各自有独立中文条目待 S3，不在此表内。）
  const skills = skillTable(cfg);
  for (const [zh, owner] of Object.entries(MERGED_NAME_OWNER)) {
    assert.equal(
      resolveSkillKey(zh, cfg),
      owner,
      `[e] 中文名「${zh}」必须唯一解析到「${owner}」（中文键删除后，中文入口全靠 name 层）`
    );
    assert.ok(
      !skills[zh],
      `[e] 「${zh}」作为独立条目仍然存在 —— 中文键必须删除，否则同名双份复活`
    );
  }

  // ★ M61：月面补给（moon_supply，运行时键名曾为「补给」）已退场，裸「补给」自此**不指向任何条目**。
  //   这里从「必须唯一归月面阵营」翻转为「必须解析不到」——否则说明退场没退干净，
  //   或者近战那条把裸名劫持走了（两者都是错，但错法不同，所以分开断言）。
  assert.ok(!resolveSkillKey('补给', cfg), '[e] 月面补给已退场，裸「补给」不得再解析到任何条目');
  assert.equal(resolveSkillKey('补给（双槽）', cfg), '补给_双槽', '[e] 「补给（双槽）」必须唯一归近战治疗条目');
  assert.equal(getCanonicalKey('补给_双槽', cfg), 'supply', '[e] 「补给_双槽」的 canonical 必须是 supply');
  assert.ok(!resolveSkillKey('moon_supply', cfg), '[e] moon_supply 已退场，英文标识不得再解析到条目');
  for (const [key, entry] of entries(cfg)) {
    if (key === '补给_双槽') continue;
    assert.ok(
      !(Array.isArray(entry.aliases) && entry.aliases.includes('补给')),
      `[e] 「${key}」的 aliases 劫持了裸字符串「补给」（月面补给已退场，裸名不该属于任何人）`
    );
  }
}

// ───────────────────────────── 断言 a ─────────────────────────────
test('a · 设计文档 29 个英文标识全部可解析到真实条目，且与契约表逐条一致', () => {
  const cfg = loadConfig();
  checkDocKeysResolve(cfg);

  // 自证：把「阻碍」的 canonical_key 改坏 → 必红
  const broken = clone(cfg);
  broken.skills['阻碍'].canonical_key = 'impeding';
  assert.throws(() => checkDocKeysResolve(broken), /反向不可逆.*阻碍|设计标识「impede」/, '把 canonical_key 写错必须被拦');

  // 自证：删掉「侦察」的 canonical_key 与其 aliases → 必红
  const broken2 = clone(cfg);
  broken2.skills['侦察'].canonical_key = null;
  broken2.skills['侦察'].aliases = ['侦察'];
  assert.throws(() => checkDocKeysResolve(broken2), /设计标识「recon」/, '删掉 canonical_key 必须被拦');
});

// ───────────────────────────── 断言 b ─────────────────────────────
test('b · 非 null 的 canonical_key 互不重复', () => {
  const cfg = loadConfig();
  checkCanonicalUnique(cfg);

  // 自证：把「阻碍」也指到 guard → 与「守护」撞车，必红
  const broken = clone(cfg);
  broken.skills['阻碍'].canonical_key = 'guard';
  broken.skills['阻碍'].aliases = ['guard', 'blockade'];
  assert.throws(() => checkCanonicalUnique(broken), /被「守护」与「阻碍」同时占用/, 'canonical_key 撞车必须被拦');
});

// ───────────────────────────── 断言 c ─────────────────────────────
test('c · 除登记豁免外每条条目必须有 canonical_key，且豁免表不虚设', () => {
  const cfg = loadConfig();
  checkCanonicalCoverage(cfg);

  // 自证 1：新增一条未登记的 null 条目 → 必红
  const broken = clone(cfg);
  broken.skills['新词条_未映射'] = { entryType: 'skill', name: '新词条', canonical_key: null, aliases: ['新词条_未映射'] };
  assert.throws(() => checkCanonicalCoverage(broken), /新词条_未映射.*没有登记|条目数必须 = 29/, '新增条目绕过映射层必须被拦');

  // 自证 2：省略 canonical_key 字段（不写 null）→ 必红
  const broken2 = clone(cfg);
  delete broken2.skills['demo_skill_x'].canonical_key; // ★ M52：抗性已退场，改用仍在豁免表内的示例条目
  assert.throws(() => checkCanonicalCoverage(broken2), /缺 canonical_key 字段/, '省略字段必须被拦');

  // 自证 3：豁免表登记了不存在的条目（过期豁免）→ 必红
  const broken3 = clone(cfg);
  delete broken3.skills['demo_skill_x'];
  assert.throws(() => checkCanonicalCoverage(broken3), /豁免表登记了不存在的条目/, '过期豁免必须被拦');
});

// ───────────────────────────── 断言 d ─────────────────────────────
test('d · aliases 每个字符串都解析回该条目自身', () => {
  const cfg = loadConfig();
  checkAliasesSelfResolve(cfg);

  // 自证 1：造一条冒名条目，把 block（英文实现条目的主键）塞进它的 aliases → 必红
  // ★ M49-B：原版是往「格挡」中文键里塞 block；该键已合并删除，改为现场造冒名条目，语义不变。
  const broken = clone(cfg);
  broken.skills['冒名条目'] = { entryType: 'skill', name: '冒名条目', canonical_key: null, aliases: ['冒名条目', 'block'] };
  assert.throws(() => checkAliasesSelfResolve(broken), /别名「block」属于「冒名条目」，却解析到「block」/, '别名指向别人必须被拦');

  // 自证 2：把别人真实的主键名塞进本条 aliases → 必红（别名指向别人）
  // ★ M61：原样本是「把裸『补给』塞进补给_双槽的 aliases」。月面补给退场后裸「补给」无主，
  //   补给_双槽加上它只会解析到自己，构不成「指向别人」，自证随之失效。
  //   改用「增援」这个真实条目名——它仍被别人占着，塞进来必须被拦。
  const broken2 = clone(cfg);
  broken2.skills['补给_双槽'].aliases = ['补给（双槽）', 'supply', '增援'];
  assert.throws(() => checkAliasesSelfResolve(broken2), /别名「增援」属于「补给_双槽」，却解析到「增援」/, '别名指向别人必须被拦（真实条目名样本）');

  // 自证 3：canonical 与主键不同名却没写进 aliases → 必红
  const broken3 = clone(cfg);
  broken3.skills['snatch'].aliases = [];
  assert.throws(() => checkAliasesSelfResolve(broken3), /canonical_key「plunder」未出现在 aliases/, '缺 canonical 别名必须被拦');
});

// ───────────────────────────── 断言 e ─────────────────────────────
test('e · 全库无歧义（同层多条必抛错；跨层碰撞按显式优先级唯一化）', () => {
  const cfg = loadConfig();
  checkNoAmbiguity(cfg);

  // 自证 1：同一个新别名挂到两条条目上（同层冲突）→ 解析器必须抛错、门禁必须红
  const broken = clone(cfg);
  broken.skills['稳定'].aliases = ['稳定', '测试撞名'];
  broken.skills['狙击'].aliases = ['狙击', '测试撞名'];
  assert.throws(() => resolveSkillKey('测试撞名', broken), /命中 2 条词条/, '同层别名撞车必须抛错');
  assert.throws(() => checkNoAmbiguity(broken), /无唯一解/, '同层歧义必须被门禁拦下');

  // 自证 2：两条条目写同一个 name（且该名字不是任何主键）→ 必红
  const broken2 = clone(cfg);
  broken2.skills['稳定'].name = '稳定测试撞名';
  broken2.skills['狙击'].name = '稳定测试撞名';
  assert.throws(() => checkNoAmbiguity(broken2), /无唯一解/, 'name 同层撞车必须被门禁拦下');

  // 自证 3：裸中文名被两条条目同时霸占 → 必红
  // ★ M61：原样本是「把裸『补给』塞进增援的 aliases」。月面补给退场后裸「补给」不再指向任何人，
  //   单方写入已无歧义（那是允许的），所以换成「两条同时写」——守的仍是同一条底线：
  //   裸名要么无主，要么唯一，绝不能被多方分掉。
  const broken3 = clone(cfg);
  broken3.skills['增援'].aliases = ['增援', '补给'];
  broken3.skills['联防'].aliases = ['联防', '补给'];
  assert.throws(() => checkNoAmbiguity(broken3), /无唯一解|命中 2 条/, '裸名被两条同时霸占必须被拦');
});

// ───────────────────────────── 附：可读性快照（非断言，便于对账） ─────────────────────────────
test('附 · 打印 30 条 key → canonical_key → aliases 对账表', () => {
  const cfg = loadConfig();
  const rows = entries(cfg).map(([key, e]) => `${key} → ${e.canonical_key === null ? '(null)' : e.canonical_key} → [${(e.aliases || []).join(', ')}]`);
  console.log(`\n[对账表] 共 ${rows.length} 条\n${rows.join('\n')}\n`);
  // ★ M49-B：43 → 36；★ M50：36 → 34；★ M52：34 → 33（抗性按文档 7.4 退场）；
  // ★ M57：33 → 31（扫射按文档 4.1 取消掷骰，sweep_precise / sweep_area 退场）。
  assert.equal(rows.length, 30, '条目数应为 30');
});

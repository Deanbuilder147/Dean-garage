/**
 * isolatedConfig.cjs — 测试配置隔离（T-13，2026-12-01）
 *
 * 用法：在 require `configLoader.cjs` **之前**引入本模块：
 *   require('../../../test/helpers/isolatedConfig.cjs');   // combatCore 下的测试
 *   const configLoader = require('./configLoader.cjs');
 *
 * 作用：
 *   1. 把生产主配置复制到临时副本（保证测试看到的词条与生产一致）；
 *   2. 设置 GLOSSARY_CONFIG_PATH 指向该副本，使 saveGlossaryConfig 只写副本；
 *   3. 进程退出时删除副本。
 *
 * 为什么需要：atomRegistry.gateway / atomRegistry.integration / triggerSpawn 三个测试
 * 采用「getGlossaryConfig() 读合并视图 → 注入临时词条 → saveGlossaryConfig 写回」模式，
 * 会把主配置 + 导入桥共 43 条整体固化写回生产主配置（实测一次写入 1758 行）。
 *
 * 注意：导入桥（glossary-entries-import.json）仍为只读，不在本模块处理；
 * 写操作只落在临时副本上，生产主配置与生产导入文件均不会被修改。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const PROD_CONFIG = path.resolve(__dirname, '../../src/config/glossary-skill-config.json');
const tmp = path.join(os.tmpdir(), `glossary-test-${process.pid}-${Date.now()}.json`);

fs.copyFileSync(PROD_CONFIG, tmp);
process.env.GLOSSARY_CONFIG_PATH = tmp;

process.on('exit', () => { try { fs.unlinkSync(tmp); } catch (_) { /* 忽略清理失败 */ } });

module.exports = { tmpConfigPath: tmp, prodConfigPath: PROD_CONFIG };

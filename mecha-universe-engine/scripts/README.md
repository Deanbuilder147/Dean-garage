# scripts 说明

本目录为**一次性验证 / 迁移脚本**，非生产代码、不参与构建。
⚠ 脚本内多用 `__dirname` 相对路径引用 `../services/...`，**请勿随意移动目录**，否则路径失效。

## 清单

## 分类
- verify-*.cjs：阶段性验证脚本（跑法：`node scripts/verify-xxx.cjs`）。
- migrate-*.cjs：数据迁移脚本（**执行前务必备份**）。

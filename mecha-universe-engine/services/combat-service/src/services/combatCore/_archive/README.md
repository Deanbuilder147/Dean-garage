# 归档区（_archive）

存放**已停用但暂不删除**的代码，保留作史料/回退参考。
⚠ 本目录文件**不参与构建、不被运行时引用**；内部相对 require 可能已失效，属预期。

## 清单
- `tagCompatibilityAdapter.cjs`：技能→词条兼容适配器。全局引用数 0，从未接线到运行时。
- `skillToTagConverter.cjs`：技能转词条转换器。仅被上述适配器引用；二者均已被 `tagCompiler.cjs` 取代。

## 取代关系
`六段树 → tagCompiler.cjs → tag 配置`（2026-09-21 上线）已覆盖这两个文件的设计目标，
且改用可配置映射表（ATOM_OP_MAP / IF_ATOM_MAP），无需硬编码转换。

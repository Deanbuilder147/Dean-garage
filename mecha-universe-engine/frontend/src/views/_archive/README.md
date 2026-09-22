# 归档视图（_archive）

⚠ 本目录文件**不参与构建、不挂路由、不被运行时引用**；内部 import 可能已失效，属预期。
仅作史料与回退参考，勿直接引用。

## 清单

- `GlossaryStudio.vue`（2583 行）：旧版六段编辑器，原挂 `/glossary-studio-v2`。
- `GlossaryHubNew.vue`（2585 行）：旧「左/中/右栏」布局中枢，早已不挂任何路由。

## 为何归档（而非合并）

用户于 2026-09-22 确认：**正确的词条库入口是 `GlossaryForgeCrystalView.vue`**。

| 路由 | 指向 |
|---|---|
| `/glossary-studio` | **GlossaryForgeCrystalView**（导航与主页入口均指向此处） |
| `/glossary-forge-crystal` | 同上 |
| `/glossary-studio-v2` | 已改为 **redirect → `/glossary-studio`**（保留以免旧书签/外链 404） |
| `/glossary` | GlossaryView（应急回退页，明确标注"暂不维护"） |

这两个文件原为**近乎逐字重复**（2583 / 2585 行，接口调用行号一致），
双维护负担大且**均已无导航入口**，故归档而非合并——合并一个已废弃的旧布局没有价值。

## 若需回退

把文件移回 `frontend/src/views/`，并在 `main.js` 恢复：
`{ path: '/glossary-studio-v2', component: () => import('./views/GlossaryStudio.vue'), meta: { requiresAuth: true } }`

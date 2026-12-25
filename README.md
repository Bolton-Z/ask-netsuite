# Ask NetSuite (v1.0)

> 将 **Ask Oracle** 级 Redwood 对话式 ERP AI 体验带入 **NetSuite Classic UI**（专为暂无法使用 NetSuite Next 的中国区及存量客户打造）。
>
> Bring the **Ask Oracle**-inspired Redwood conversational AI experience into **NetSuite Classic UI** — powered by native **`N/llm`** plus an Admin-configurable **Multi-Provider External LLM API window**.

---

## 核心特性 / Key Features

- **100% 标准 NetSuite SDF ACP (`ACCOUNTCUSTOMIZATION`)**
  - 零外部 NPM 运行时依赖、零外部 CDN（字体 / 图表 / ZIP 打包全部纯原生零依赖，适配内网与企业合规网络）。
  - 最小化 `manifest.xml`（仅依赖 `SERVERSIDESCRIPTING` 与 `CUSTOMRECORDS`），无任何 `Available Without Login` 公网暴露。
- **双轨大模型引擎：`N/llm` + 外部大模型 API 配置窗口**
  - 默认采用 NetSuite 原生 `N/llm`（OCI 托管 **Cohere Command A**，中国区合规风险最低），内置 `responseFormat` 互斥保护、2-Step Vision（`COHERE_COMMAND_VISION` → 主模型）与并发限制自动回退。
  - 管理员可在 **管理配置 → 1. 模型与外部 API 配置** 窗口一键选用预设并配置：**DeepSeek**、**阿里云百炼 / 通义千问 (Qwen)**、**火山方舟 / 豆包**、**智谱 GLM**、**OpenAI**、**Anthropic Claude**、**Google Gemini** 或自定义 OpenAI 兼容网关（生产强制 `custsecret_*` API Secret）。
- **面向四大角色的闭环能力（12 个内置中英双语 Skills）**
  - **财务 (Finance)**：逾期应收账龄分析（AI Canvas + SOP 引用）、月结关账检查、应付账款付款优先级。
  - **业务 (Sales)**：客户 360 洞察、对话创建 Sales Order 草稿、Sales Order → Invoice 单据转换审批。
  - **仓库 (Warehouse)**：负库存 / 低库存预警看板、Sales Order → Item Fulfillment 安全 `transform` 发货草稿、待发货订单追踪。
  - **管理员 (Admin Studio)**：对话预演并保存 Saved Search（Dry-run 5 条样本）、生成 SuiteScript 2.1 草稿、生成标准可下载 **SDF XML ZIP 变更包**（自定义字段 / 工作流 / 脚本 / 自定义记录）、自定义表单安全合并指引与原 XML 补丁器、脚本 ERROR 日志诊断。
- **Redwood 三栏工作台 + Classic UI 侧滑抽屉**
  - 左栏会话历史（搜索 / 置顶 / 删除）+ 角色预设 Skills + 自定义指令；中栏安全 Markdown 对话流 + 两阶段审批卡（Before/After Diff）+ SDF 变更包预览下载 + 可折叠「查看依据 / Show Explanation」溯源；右栏 **AI Canvas**（KPI 卡片、纯 SVG 柱/线/环形图、可排序表格、UTF-8 BOM CSV 导出、打印/PDF）。
  - 记录页右下角悬浮 **Ask NetSuite** 按钮（快捷键 `Ctrl/Cmd+Shift+K`），零入侵懒加载同源 iframe 抽屉。
- **方案 A 底座 + 预留方案 B / C 扩展口**
  - **方案 B（Chrome 扩展壳）**：提供 `rl_askns_api.js` RESTlet（5,000 Governance、`apiVersion: "1.0"`）与 `?mode=drawer` 同源 `postMessage` 协议。
  - **方案 C（外部 SDF Sidecar）**：提供标准化 SDF 变更包 JSON 契约与仅限 `SANDBOX` 触发的 Webhook 审批流。

---

## 架构概览 / Architecture

```text
Ask NetSuite (SDF ACP)
├── src/manifest.xml & src/deploy.xml        # Minimal ACP project manifest
├── src/Objects/                             # 10 Custom Records (USEPERMISSIONLIST) + 5 Script XMLs
├── src/FileCabinet/SuiteScripts/AskNetSuite/
│   ├── entrypoints/                         # Workbench SL, API SL, RESTlet, Portlet, UE Drawer
│   ├── core/                                # agent_kernel, api_router, llm_gateway, llm_adapters_ext,
│   │                                        # config_service, sql_guard, kb_service, canvas_builder,
│   │                                        # action_manager, sdf_generator, session_store, skill_manager, i18n
│   ├── tools/                               # tool_registry, tool_analytics, tool_records, tool_admin, tool_navigation
│   └── web/                                 # Zero-CDN Redwood SPA, SVG charts, Pure-JS ZIP packager
└── simulator/                               # Zero-dep local sandbox running the exact unmodified SS2.1 modules
    ├── amd-loader.js                        # SuiteScript 2.1 top-level define() loader
    ├── mock-ns-modules.js                   # High-fidelity N/* mocks (governance, SuiteQL, transform)
    ├── seed-data.js                         # Bilingual CN/HK ERP seed data (5 personas, 16 transactions)
    ├── mock-llm-engine.js                   # Deterministic tool-calling mock LLM
    ├── sync-https-worker.js                 # Live outbound fetch worker for external LLM keys
    └── server.js                            # Interactive web simulator server (port 3456)
```

---

## 快速体验本地仿真沙箱 / Quick Start

无需 NetSuite 账号或安装任何 npm 依赖（仅需 Node.js >= 22）：

```bash
# 1. 启动本地交互式仿真沙箱
npm run simulate
# 打开 http://localhost:3456          -> Redwood 三栏工作台（顶部可切换 5 类模拟角色）
# 打开 http://localhost:3456/record-demo  -> 模拟 Classic UI 销售订单页 (SO-2026-1001) + UE 侧滑抽屉
# 打开 http://localhost:3456/portlet-demo -> 模拟首页 Dashboard Portlet

# 2. 运行全部单元测试与 E2E 测试
npm test

# 3. 运行零依赖 SDF 结构与安全校验（含 Zero-CDN、CLOBTEXT、无公网端点检查）
npm run validate-sdf
```

> **提示**：在本地仿真器中，打开「管理配置 → 1. 模型与外部 API 配置」，可选择 **DeepSeek / 阿里云百炼 / OpenAI / Claude / Gemini** 预设并填入临时 API Key（`sk-test` 等测试值会走模拟响应；真实 Key 会通过本地 fetch worker 直连实测）。

---

## 部署到真实 NetSuite 账号

详见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。

## V1 安全与范围边界

- V1 **暂不包含**：`inventorydetail`（序列号/批次/库位子记录）写入，以及单据作废/关闭/删除（Void/Close/Delete）。
- 生产环境强制使用 `custsecret_*` API Secret，绝不回显或明文存储 API Key。
- 未配置角色政策默认 **Fail-Closed** 拒绝访问。
- 自定义表单禁止残缺 `<entryForm>` / `<transactionForm>` 覆盖，提供安全合并指引与原 XML 补丁器。

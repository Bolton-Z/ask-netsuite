# Ask NetSuite 设计文档（v1.0）

## 1. 产品意图与背景
由于 NetSuite Next 及内置 **Ask Oracle** 目前未覆盖中国区客户，**Ask NetSuite** 旨在将对标 Ask Oracle 的对话式 ERP AI 助手，以**零外部服务器、标准 NetSuite ACP（Account Customization Project）**形式嵌入 **NetSuite Classic UI**，服务所有 NetSuite 客户的财务、业务、库管与管理员角色。

- **大模型后端**：默认采用 NetSuite 原生 **`N/llm`**（2026.2 起全球可用，默认 OCI 托管的 Cohere Command A + Vision，规避中国区 OpenAI 属地条款），同时在管理员界面提供 **外部大模型 API 配置窗口**（通过 `N/https` 接入 DeepSeek、阿里云百炼/通义千问、火山方舟/豆包、智谱 GLM、OpenAI、Claude、Gemini 或企业私有 OpenAI 兼容网关）。
- **交付物与代码仓库**：GitHub 仓库 `Bolton-Z/ask-netsuite`（本地路径 `/home/antigravity/ask-netsuite`），同步交付：
  1. **100% 标准的 NetSuite SDF（ACP）项目**（全量 SuiteScript 2.1 模块、前端 SPA、10 个 Custom Record / 5 个 Script & Deployment XML、自动化测试与部署指南）；
  2. **本地交互式仿真运行时（Local Sandbox Simulator）**：直接加载同一套未修改的 SuiteScript 2.1 代码与前端 SPA，对接高保真中英文模拟 ERP 数据，支持免 Key 智能模拟和真实外部 API 联调。

## 2. 目标、非目标与底线（Anti-Goals）

### 目标（Goals）
1. **对标 Ask Oracle 的 Classic UI 体验**：Redwood 风格三栏工作台 Suitelet（会话历史置顶/分组/搜索 + 对话流/Markdown/引用/查看解释/快捷选项/审批卡 + 可折叠 AI Canvas 分析画布：KPI 卡、柱/线/饼图、排序表格、CSV 导出、打印 PDF、多版本快照）、首页 Dashboard Portlet、以及单据页右下角悬浮抽屉（User Event 注入，自动挂载当前单据上下文）。
2. **V1 全能力闭环**：
   - **自然语言查数与分析**：动态 Schema 发现 + 只读 SuiteQL + Saved Search 查询与新建保存 + AI Canvas 图表。
   - **受保护单据读写（两阶段确认）**：支持 `salesorder`、`purchaseorder`、`invoice`、`vendorbill`、`itemfulfillment`、`inventorytransfer`、`journalentry`、`customer`、`vendor`、`item`、`supportcase`、`customrecord_*` 的独立新建、核心单据转换（`SO→发货单`、`SO→发票`、`PO→供应商账单`）以及表头与常规商品/费用明细行编辑。
   - **知识库 RAG 与多模态**：File Cabinet 文档带引用检索问答 + 图片解析（Vision）+ 文本/CSV/原生 PDF 提取。
   - **管理员工具箱**：生成 SuiteScript 2.1 代码并经确认保存至 File Cabinet；生成自定义字段、新建工作流、脚本部署、自定义记录的标准 SDF XML 变更包（一键下载 ZIP）；提供表单/存量对象修改指南及“上传原 XML 打补丁”模式；查看脚本错误日志辅助诊断。
   - **角色预置 Skills 与个性化**：内置财务、业务、库管、管理员 4 类 12 套预置 Skill，支持自定义 Skill CRUD 与个人 Custom Instructions（4,000 字符内）。
3. **多模型配置与路由**：原生 `N/llm` 默认开箱即用 + 管理员可视化配置外部 API、测试连通性、设置主模型 / Vision 模型 / 故障回退模型。
4. **面向演进的标准扩展口**：预留方案 B（Chrome 悬浮插件壳）版本化 JSON API 与 `mode=drawer` + `postMessage` 协议；预留方案 C（外部 SDF 自动部署 Sidecar）标准清单与强制 `SANDBOX_ONLY` Webhook 接口。
5. **中英双语 & 国内网络友好**：中文优先、自动跟随 NetSuite 用户语言偏好；全部 JS/CSS 打包在 File Cabinet，**零境外 CDN 依赖**。

### 非目标（Non-Goals）
- V1 不包含仓库 `inventorydetail`（库位/批次/序列号子记录）写入，不包含不可逆的作废（Void）、关闭（Close）与删除（Delete）操作。
- V1 不开发 Chrome 浏览器扩展本身与外部 SDF Sidecar 容器本身（仅固化协议与配置入口）。
- 不实现浏览器端真 SSE 逐字流式（NetSuite Suitelet 缓冲完整响应）。
- 不支持 `.docx`/`.xlsx`/`.pptx` 文件解析，不引入外部向量数据库。

### 底线（Anti-Goals）
- 严禁以 Administrator 身份代替业务用户执行查数或写单（必须 `Execute As Current Role`）。
- 严禁跳过人工预览与确认直接新建/修改单据、保存 Saved Search 或写入脚本文件。
- 严禁将外部大模型 API Key 明文下发给浏览器或打印到执行日志。
- 严禁默认路由至 OpenAI 端点。
- 严禁因 Governance 耗尽、`N/llm` 5 并发上限或长 Prompt 工具调用异常导致白屏报错（必须有熔断与降级兜底）。

## 3. 平台硬约束
- **SuiteScript 2.1 顶层 `define()`**：所有部署到 NetSuite 的 `.js` 必须使用顶层 AMD `define([...], (...) => { ... })` 与 `@NApiVersion 2.1`（不得包 UMD `if` 壳）。
- **最小依赖基线**：`manifest.xml` 仅声明 `SERVERSIDESCRIPTING` 与 `CUSTOMRECORDS`，运行时通过 `runtime.isFeatureInEffect()` 动态适配 OneWorld/Inventory/PO/Support。
- **Governance 与并发**：Suitelet 1,000 units/次、RESTlet 5,000 units/次；`N/llm.generateText` 消耗 100 units、`embed`/`reRank` 50 units、`N/https.post` 10 units；`N/llm` 并发上限 5 个生成 + 5 个向量化；默认超时 30s；`ociConfig` 已废弃，余额通过 `llm.getRemainingUsage()` 查询。
- **模型能力约束**：`COHERE_COMMAND` 支持 RAG 与 Tools 但不支持图片且 `responseFormat` 与 `documents`/`tools` 互斥；`COHERE_COMMAND_VISION` 仅支持图片（采用“先 Vision 提取图文 → 再回流主模型”两步管线）。

## 4. 选定架构方案与 5 项工程决策
采用 **「方案 A（纯 NetSuite ACP）为核心底座 + 预留方案 B/C 标准扩展口 + 多模型 API 配置窗口 + 本地交互式仿真运行时」**。

1. **权限隔离与密钥安全**：生产环境外部 LLM API 强制使用 NetSuite 原生 API Secret（`custsecret_*` + `https.createSecureString`）；原始 API Key 仅在本地仿真运行时允许填入测试。10 张自定义记录均采用 `USEPERMISSIONLIST`，零 `Available Without Login` 公网免登口。
2. **全客户最小依赖基线**：`manifest.xml` 不强依赖 `SUBSIDIARIES`/`INVENTORY`/`PURCHASEORDERS`/`SUPPORT`。
3. **自定义表单与存量元数据修改**：新建独立对象生成完整可直接部署的 SDF XML；表单/存量对象默认输出指南与 `suitecloud object:import` 合并步骤（`isAutoDeployable: false`），并支持上传原 XML 生成补丁与 Diff。
4. **未配置角色 Fail-Closed**：管理员默认可用，未授权自定义角色默认拒绝（可开启「允许所有内部角色只读试用」开关方便 Sandbox 演示）；Role Policy 通过 `skill_categories` 映射预置 Skills。
5. **知识库隔离与附件边界**：KB 文档支持按 `role_scope_json` 过滤；对话附件支持图片（PNG/JPG/WEBP ≤2MB）、纯文本/CSV/JSON/XML/JS（≤200KB）及原生 `N/documentCapture` `.pdf` 提取。

## 5. 自定义记录与数据模型（10 张）
1. `customrecord_askns_settings`（全局设置）
2. `customrecord_askns_llm_config`（多模型配置）
3. `customrecord_askns_role_policy`（角色权限策略）
4. `customrecord_askns_session`（会话）
5. `customrecord_askns_message`（消息与 Canvas 快照）
6. `customrecord_askns_pending_act`（受保护待审批写操作）
7. `customrecord_askns_skill`（预置与自定义 Skills）
8. `customrecord_askns_user_pref`（用户个性化指令，≤4,000 字符）
9. `customrecord_askns_kb_doc`（知识库文档索引）
10. `customrecord_askns_audit_log`（不可篡改审计日志）

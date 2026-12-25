# Ask NetSuite (v1.0) — NetSuite SDF ACP 部署与安全配置指南

本文档说明如何将 Ask NetSuite 部署到您的 NetSuite **Sandbox / Production** 账号（`ACCOUNTCUSTOMIZATION` 账户自定义项目），并完成角色权限、外部大模型 API Secret (`custsecret_*`)、抽屉部署扩展以及方案 B / C 扩展口配置。

---

## 1. 环境前提与最小依赖清单

- **NetSuite 版本**：2024.2 / 2025.x / 2026.x（推荐开启 `N/llm` 功能的环境）。
- **已启用功能（`src/manifest.xml` 最小依赖）**：
  - `SERVERSIDESCRIPTING`（SuiteScript 2.1）
  - `CUSTOMRECORDS`（10 个自定义记录）
- **可选增强功能**：
  - `DOCUMENTCAPTURE`：启用后支持 PDF 附件原生解析（`N/documentCapture`）。未启用时自动优雅降级，提示转为图片或 TXT/CSV。
  - `SUBSIDIARIES`（OneWorld）：`discover_schema` 会自动动态检测。
- **中国区合规提醒**：
  - Ask NetSuite 默认将主模型设为 **`N/llm` + Cohere Command A**（OCI 托管，无 OpenAI 属地限制风险），同时提供 **管理配置 → 模型与外部 API 配置** 窗口，可按需接入中国境内合规备案模型（DeepSeek、阿里云百炼 / 通义千问 Qwen、火山方舟 / 豆包、智谱 GLM）或私有网关。
  - 依据 Oracle Supplemental Terms，若使用 `N/llm` 中的 OpenAI 系列或外部 OpenAI API，请确保业务与用户所在地区符合其服务条款。

---

## 2. 使用 SuiteCloud CLI 部署 ACP 项目

```bash
# 1. 安装 SuiteCloud CLI（若本地尚未安装）
npm install -g @oracle/suitecloud-cli

# 2. 在仓库根目录配置目标账号认证（推荐 OAuth2 / TBA，先部署至 Sandbox）
suitecloud account:setup

# 3. 本地结构校验（零依赖）
npm run validate-sdf

# 4. NetSuite 账号端 SDF 校验
suitecloud project:validate

# 5. 部署 ACP 到目标账号
suitecloud project:deploy
```

部署完成后将创建：
- **File Cabinet**：`/SuiteScripts/AskNetSuite/{entrypoints,core,tools,web}/`
- **10 个自定义记录**（全部采用 `<accesstype>USEPERMISSIONLIST</accesstype>` 严格权限管控）
- **5 个脚本对象**（无任何 `Available Without Login` 公网暴露，无 `EXECUTEASROLE` 提权）：
  1. `customscript_askns_sl_workbench`（Suitelet 工作台与侧滑抽屉 UI）
  2. `customscript_askns_sl_api`（Suitelet 内部 JSON API）
  3. `customscript_askns_rl_api`（RESTlet API，5,000 Governance，预留方案 B 扩展口）
  4. `customscript_askns_pt_portlet`（Dashboard 首页快捷 Portlet）
  5. `customscript_askns_ue_drawer`（Classic UI 悬浮抽屉，默认部署在通用核心记录 `CUSTOMER`、`VENDOR`、`INVOICE`、`JOURNALENTRY`）

---

## 3. 初始化默认数据与角色权限矩阵

1. 使用 **Administrator** 打开：`Customization → Scripting → Scripts → Ask NetSuite Workbench → Deployments → URL`。
2. 首次打开时，系统会自动幂等初始化（或在「管理配置 → 4. Skills 与扩展设置」点击 **一键初始化默认配置**）：
   - `N/llm` Cohere Command A（默认主模型）与 Cohere Command A Vision（视觉模型）
   - 12 个中英双语角色预设 Skills（财务 / 销售 / 仓库 / 管理员各 3 个）
   - 示例角色权限策略与示例知识库记录
3. **Custom Record 权限配置（`USEPERMISSIONLIST`）**：
   因为所有 10 个自定义记录均采用 `USEPERMISSIONLIST`，请在各业务角色（如财务经理、业务销售、仓库主管）的 **Permissions → Custom Record** 下授予对应权限：

| 自定义记录 Script ID | 业务角色建议权限 | 管理员 |
| --- | --- | --- |
| `customrecord_askns_settings` | View | Full |
| `customrecord_askns_llm_config` | View（仅返回脱敏元信息） | Full |
| `customrecord_askns_role_policy` | View | Full |
| `customrecord_askns_user_pref` | Create / Edit（仅本人） | Full |
| `customrecord_askns_kb_doc` | View | Full |
| `customrecord_askns_audit_log` | Create（写入日志） | Full |
| `customrecord_askns_pending_act` | Create / Edit（本人两阶段审批） | Full |
| `customrecord_askns_skill` | Create / Edit（个人 Skill） | Full |
| `customrecord_askns_session` | Create / Edit / Delete（本人会话） | Full |
| `customrecord_askns_message` | Create / View（本人消息） | Full |

> **Fail-Closed 安全默认**：未在 `customrecord_askns_role_policy` 中显式配置的自定义角色默认**拒绝访问**。如需先开放全员只读试用，可在管理员控制台「2. 角色权限策略」中开启 **允许未配置角色只读试用**。

---

## 4. 配置外部大模型 API Secret (`custsecret_*`)

生产环境（非本地仿真器）**严禁明文保存 API Key**，强制通过 NetSuite API Secrets 托管：

1. 进入：`Setup → Company → Setup Tasks → API Secrets → Create New`。
2. 填写：
   - **Name**：如 `DeepSeek API Key`
   - **ID**：`custsecret_deepseek_key`（必须以 `custsecret_` 开头）
   - **Password**：填入真实 API Key
   - **Restrictions**：允许访问 Ask NetSuite 的脚本（`customscript_askns_sl_api`、`customscript_askns_rl_api`）
3. 打开 **Ask NetSuite → 管理配置 → 1. 模型与外部 API 配置**：
   - 从下拉框选择预设模板（`DeepSeek`、`阿里云百炼 / Qwen`、`火山方舟 / 豆包`、`智谱 GLM`、`OpenAI`、`Anthropic Claude`、`Google Gemini` 或 `自定义私有网关`）。
   - 填入对应的 `NetSuite Secret ID`（如 `custsecret_deepseek_key`），点击 **测试连接** 验证后再 **保存通道**。
   - 可在「全局路由与配额保护」中单独指定：默认主模型、视觉识图模型、并发/故障回退模型。

---

## 5. 可选：将 Classic UI 侧滑抽屉扩展到更多单据类型

默认 ACP 仅对 `CUSTOMER`、`VENDOR`、`INVOICE`、`JOURNALENTRY` 部署 `ue_askns_drawer.js` 以兼容未启用全部模块的账号。若您的账号已启用销售订单 / 采购订单，请：

1. 在 NetSuite UI 打开 `customscript_askns_ue_drawer` 新增 Deployment，选择 `SALESORDER`、`PURCHASEORDER`、`VENDORBILL` 等记录类型；
2. 同步在 Ask NetSuite「管理配置 → 4. Skills 与扩展设置」的 **允许挂载抽屉的记录类型** 中确认包含对应 recordType。

---

## 6. 方案 B / C 扩展口契约

### 方案 B：Chrome 浏览器扩展 / 外部前端壳
- 调用 `customscript_askns_rl_api`（RESTlet，5,000 Governance 额度）发送 `{ action, payload, context }` JSON 请求（版本标识 `apiVersion: "1.0"`）。
- 可通过同源 iframe 嵌入 `sl_askns_workbench.js?mode=drawer`，通过 `window.postMessage` 交互：
  - 子页就绪发送：`{ type: "ASKNS_READY" }`
  - 宿主推送上下文：`{ type: "ASKNS_SET_CONTEXT", context: { recordType, recordId, tranId } }`
  - 宿主一键提问：`{ type: "ASKNS_OPEN_PROMPT", prompt, context }`

### 方案 C：外部 SDF Sidecar 自动部署（仅限 SANDBOX）
- 在「管理配置 → 4. Skills 与扩展设置」填入 HTTPS Webhook URL 与 `custsecret_*`。
- Ask NetSuite 会对 `isAutoDeployable: true` 的变更包（自定义字段、Workflow、Script 等）发起带人工审批卡的 `POST` 推送：
  - Body：`{ mode: "validate" | "deploy", envType: "SANDBOX", pack: { title, isAutoDeployable, files: [...] } }`
- **硬保护**：非 `SANDBOX` 环境（如 `PRODUCTION`）与非管理员调用将被后端强制拦截 (`SANDBOX_ONLY`)；自定义表单（`CUSTOM_FORM`）永远标记 `isAutoDeployable: false`，只能走安全合并指引或 XML 补丁器。

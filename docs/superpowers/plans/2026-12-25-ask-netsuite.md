# Ask NetSuite Implementation Plan (v1.0)

**Goal:** Build Ask NetSuite (v1.0) as a 100% deployable NetSuite SDF ACP SuiteApp (`N/llm` + Multi-Provider External LLM APIs) paired with a zero-dependency Local Interactive Sandbox Simulator sharing the exact same SuiteScript 2.1 backend and zero-CDN Redwood SPA.

**Spec:** `docs/superpowers/specs/2026-12-25-ask-netsuite-design.md`

## Tasks
1. GitHub repo setup (`Bolton-Z/ask-netsuite`), SDF base (`manifest.xml`, `deploy.xml`, `package.json`, `suitecloud.config.js`), `scripts/validate-sdf.js`, `simulator/amd-loader.js`, `simulator/seed-data.js`, `simulator/mock-ns-modules.js`, `tests/01-harness.test.js`.
2. `core/i18n.js`, `core/config_service.js`, `tests/02-config.test.js`.
3. `core/llm_adapters_ext.js`, `core/llm_gateway.js`, `tests/03-llm-gateway.test.js`.
4. `core/sql_guard.js`, `core/kb_service.js`, `core/canvas_builder.js`, `tools/tool_analytics.js`, `tools/tool_navigation.js`, `tests/04-analytics-kb-canvas.test.js`.
5. `core/action_manager.js`, `tools/tool_records.js`, `tests/05-protected-actions.test.js`.
6. `core/sdf_generator.js`, `tools/tool_admin.js`, `tests/06-admin-sdf.test.js`.
7. `core/skill_manager.js`, `core/session_store.js`, `tools/tool_registry.js`, `core/agent_kernel.js`, `core/api_router.js`, `tests/07-kernel-and-router.test.js`.
8. `entrypoints/*.js` (Workbench Suitelet, API Suitelet, RESTlet, Portlet, User Event Drawer), 10 Custom Record XMLs, 5 Script/Deployment XMLs, `tests/08-entrypoints-and-sdf.test.js`.
9. Zero-CDN Redwood SPA (`web/askns-styles.css`, `web/askns-charts.js`, `web/askns-zip.js`, `web/askns-app.html`, `web/askns-app.js`), `tests/09-web-utilities.test.js`.
10. `simulator/mock-llm-engine.js`, `simulator/server.js`, `docs/DEPLOYMENT.md`, `README.md`, `tests/10-simulator-e2e.test.js`.
11. Live browser visual verification, fix any issues, push `main` to `https://github.com/Bolton-Z/ask-netsuite`.

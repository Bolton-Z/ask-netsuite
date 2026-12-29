# NetSuite 财务分析与月结关账官方实战手册（Finance Analyst Playbook）

> 提炼自 Oracle 官方 `oracle/netsuite-suitecloud-sdk` 的 `netsuite-finance-analyst` 与 `suiteskills-finance` Runbook（含 `RB-FIN-027` 信用管理）。

## 1. 差异分析（Actuals vs Budget / Prior Period）
- **优先工具**：调用 `get_financial_variance(mode='prior_period' | 'budget')`，避免手写易错的多表 CTE。
- **过账口径**：只统计已过账且未作废的交易（`t.posting = 'T' AND t.void = 'F'`），利润表科目范围为 `accttype IN ('Income', 'OthIncome', 'COGS', 'Expense', 'OthExpense')`。
- **正负号准则（GL Normal Balance）**：
  - 收入类（`Income` / `OthIncome`）：SuiteQL `SUM(tl.netamount)` 为贷方负数，对外展示须取反（正数代表收入），`实际 - 对比 > 0` 为**有利（Favorable）**。
  - 成本费用类（`COGS` / `Expense` / `OthExpense`）：`SUM(tl.netamount)` 为借方正数，`实际 - 对比 < 0` 为**有利（Favorable）**。
- **预算回退机制**：当账号未配置所选期间的 `budget` 表或返回 0 行时，应明确提示用户并自动切换至**实际 vs 上期（Actuals vs Prior Period）**。

## 2. 未关账期间与多子公司口径警示
- **未关账初步值（Preliminary — Open Period）**：只要查询区间覆盖了 `accountingperiod.closed = 'F'` 的未关账期间，必须在结论中明确标注“数据为未关账初步值，可能会随月结调整变化”。
- **未抵消汇总（Pre-Elimination Aggregate）**：在 OneWorld 多子公司环境下，若未指定具体 `subsidiaryId`，SuiteQL 跨子公司汇总（排除 `sub.iselimination = 'T'` 后）必须标注为“未抵消汇总”，不可直接等同于法定合并报表（Consolidated Statements）。

## 3. 月结关账必查项（Period Close Readiness）
执行 `get_period_close_status` 依次核查以下 5 项：
1. **未关闭会计期间**：检查 `closed = 'F'` 的月度期间及锁定状态（`alllocked` / `arlocked` / `aplocked`）。
2. **待审批日记账**：排查 `Journal` 中仍处于 Pending Approval 的凭证。
3. **待开票/待收票订单**：核对 `SalesOrd` / `PurchOrd` 的 Pending Billing 状态，避免跨期漏确认。
4. **未过账凭证（Unposted Transactions）**：检查 `posting = 'F' AND void = 'F'` 的核心财务单据。
5. **公司间抵消分录（Elimination Entries）**：在 OneWorld 环境下排查 `subsidiary.iselimination = 'T'` 相关分录，确认公司间往来对账一致。

## 4. 客户信用敞口与冻结管理（RB-FIN-027）
- **优先工具**：调用 `get_credit_exposure(onlyExceptions=true)`。
- **总敞口公式**：`total_exposure = balance（应收余额） + unbilledorders（未开票订单）`。
- **风险分级**：
  - `HOLD`：已触发信用冻结（`oncredithold = 'T'`）。
  - `OVER_LIMIT`：总敞口超过信用额度（`over_limit_amount > 0`）。
  - `HIGH_UTIL`：额度使用率 >= 80%，需提前预警。
  - `OVERDUE`：存在逾期余额（`overduebalance > 0`）。
  - `NORMAL`：正常区间。
- **数据诚实原则**：严禁把缺失/未知数值填补为 `0`；查询结果为空不代表绝对不存在，应说明过滤条件与账号权限范围。

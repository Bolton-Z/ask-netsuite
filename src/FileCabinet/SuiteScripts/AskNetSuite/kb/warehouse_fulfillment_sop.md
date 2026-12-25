# 仓库发货与负库存排查 SOP
1. 所有负库存（quantityonhand < 0）必须在当日关账前完成入库补录或库存调整（Inventory Adjustment）。
2. 低于安全库存（reorderpoint）的 SKU，由仓库主管在次日 10:00 前提报采购申请或触发跨仓调拨（上海主仓 -> 深圳分仓）。
3. 发货必须由 Sales Order 通过单据转换（Transform）生成 Item Fulfillment，禁止手工绕过订单出库。

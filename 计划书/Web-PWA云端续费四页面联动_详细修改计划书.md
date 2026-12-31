# NDJC 云端续费四页面状态联动实施计划

> 执行规则：按轮次先写回归测试、验证失败、最小实现、验证通过再提交 main；不逐轮请求确认。以本计划正文的业务规格为准。

**Goal:** Web History、Admin 商家记录、Admin 支付处理与 PWA 云端续费使用同一个真实付款及权益到账事实；未付款不报续期失败，已完成的历史订单不锁入口。
**Architecture:** Web 的 `web_stripe_orders` 记录交易，app-cloud-us 的 `cloud_renewal_applications` 记录实际权益及撤销，`stores` 为到期时间来源。在 Web 服务端构建只读续期摘要，两个入口使用同一服务端判定，不改变现有支付套餐、试用期、删库规则、预约 Stripe 押金或登录权限。
**Tech Stack:** Next.js、TypeScript、Supabase、PayPal REST v2、Node test、PGlite、Playwright。
**Spec:** 本文下方业务规格。初始 main：Web `46b0974d8c29a6a2f2c4f1f73d7fadcd19d11c8d`；PWA `2f75d61855793cf746e34dae012f789942dbece5`。

## 业务规格与边界
- History：生成成功 Completed、失败 Failed；成功保留原有下载、续费入口（云已删除等原有禁用规则仍有效），生成失败两按钮常显禁用；有效付款且自动续期最终失败时只在云状态右侧显示 Renewal failed；取消、未付款、退款完成及已解决订单不显示异常；删除底部诊断容器。第五个容器 Last renewal 为最近实际到账且未撤销的续期记录（applied_at + renew_id 对应天数，无有效记录显示 —）。
- Admin 商家记录：现有五容器保持，增第六容器「最近一次续期」；使用同样的有效到账记录，商家续费次数、金额按有效订单统计；云到期、删除时间读取 stores。其他运营统计、筛选/排序不改 UI。
- Admin 支付：仅付款已确认且自动续期流程有最终结果的续费订单显示支付条；未付款/取消/自动续期尚未结束不显示。已到账两按钮常显禁用；已付款且最终未到账、可安全补发或退款的订单两个按钮可点击。执行任一项时均禁用，完成后均禁用；失败但确认无副作用可恢复；未知结果不重试扣款/退款。手动处理中及退款处理中保留已出现的记录。外部退款/撤销仍同步。历史生成付费订单原规则保留。
- History 失败判定与 Admin 手动续期资格共用同一个服务器状态函数：有已验证付款凭据、自动重试已结束、无实际有效到账、未退款/撤销；若出现迟到扣款且已关闭权益或不可靠支付结果，进入安全诊断，不误发权益，退款操作按已有安全条件。云查询失败显示待核实/加载失败，不把缺读当未到账。History 不阻止进入续费页，服务端避免重复扣款。
- PWA/ Web 续费页共享服务端 quote/status 事实及到期时间；本地 pending 只缓存恢复链接，不作为跨设备支付状态依据。未付款安全恢复原订单或新订单；已付款处理中、最终失败分别显示对应状态及客服指引；手动续期/退款后重读并清理已结束的 checkout；PayPal 链接仅针对可恢复的真实订单。不给已确认收款但未到账的订单重复扣款。
- Sandbox/Live 共享现有两个数据库，但新增 PayPal 续费订单环境标识（服务端决定，不能由浏览器设置），保留旧数据且仅有证据时归属；错误环境不可查询、扣款或退款。在正确模式验证的 webhook 才更新对应订单。现有生产 Live、本地 Sandbox；不更改 Live webhook、账号或密钥，不用真实资金测试；共享库的沙盒仅限经明确配置的测试商户。
- 000001 两笔已退款记录保留；另外两笔未确认款、不存在本地扣款尝试的旧订单保留审计，只在确认正确环境和未扣款/安全关闭证据后按原有关闭流程处理；000002 未扣款已关闭不需改数据。禁止根据跨环境 404 推断未付款，禁止改试用期限、人工伪造支付凭据。
- 尽量复用现有组件、API、权限、锁、事务及 RPC。无关代码禁止修改，UI 与业务逻辑分离；桌面/手机保持原有布局节奏，五/六列适配窄屏。
- 先验证代码和 migration 在隔离测试库，迁移与发布兼容；确认生产 schema 与记录，应用必要的增量迁移并验证。不要直接更新真实订单作为测试。

## 当前代码及证据
- `app/api/build-list/route.ts` 按 updated_at 获取续费订单，`app/history/page.tsx` 显示任意 compensation_note 和异常状态，并把部分异常变成不可进入续费入口。
- `app/api/admin/business/route.ts` + `lib/admin/businessTypes.ts` + `components/admin/AdminBusinessDashboard.tsx` 当前按 processed 订单统计，云端 stores 读取到期日，不读续期凭据。
- `app/api/admin/orders/route.ts` 已查询 cloud_renewal_applications、holds、reversal locks；`lib/payments/adminOrders.ts`、`adminOrderActions.ts`、`orderSafety.ts`、`components/admin/AdminOrdersPanel.tsx` 现有资格、按钮、确认对话框可复用；`refundService.ts` 与 `lib/stripe/compensation.ts` 是实际操作边界。
- `app/api/cloud-renewal-status/route.ts`、`app/api/merchant-cloud-renewal/route.ts`、`app/renew-cloud/page.tsx` 是 Web/PWA 查询与支付入口；PWA `cloudRenewalApi.ts`、`useCloudRenewal.ts`、`contracts/showcase-ui/cloudRenewal.ts`、`showcaseCloudRenewalScreen.tsx` 分离数据逻辑与 UI。
- `lib/paypal/client.ts` 全局 PAYPAL_MODE；`lib/paypal/cloudRenewalCheckout.ts`、`completeOrder.ts`、`app/api/paypal/webhook/route.ts`、`lib/payments/renewalPaymentRecovery.ts`、`refundProvider.ts`、`externalRefund.ts`、`paymentReversal.ts` 涉及服务端实际支付环境操作；`lib/stripe/orders.ts` 调用 ndjc_reserve_renew_checkout_v2，数据库已有商户级 advisory lock、capture claim、跨库 holds。
- Supabase 只读检查：Web 项目 qpuoxnztbjoslbckacns 的 web_stripe_orders 无支付环境列；app-cloud-us zcqsbepgztabcoykufoc 已有 cloud_renewal_applications.applied_at, renew_id, reversed_at、stores.service_end_at，复用无需复制权益表。
- 基线 CI 已有失败：Web 最近 Web verification 52692133370（浏览器 98 passed、2 failed，integration skipped）；PWA main run 52915990393（接受测试类型检查缺声明及图片类型错误、其他预约等用例失败）。记录并隔离，不将无关失败归因本改动，不为使绿扩大范围；相关测试必须通过，未取得测试证据不提交业务改动 main。当前执行环境不能直接克隆 GitHub（网络/TLS 错误），使用 GitHub connector 与仓库既有 PR CI 验证，若无法获得测试结果不得声称完成。

## Review Focus
- 旧无付款证据异常在较新退款/成功订单之后更新；不得误显示或阻塞入口。
- 支付已到账、云权益已发放但 Web 补写失败：不得假报未到账或重复发放。
- 云查询失败与确认没有权益凭据的区别；不可将未知当失败。
- 退款完成/撤销、重复回调、操作竞态及跨环境 404；不得凭历史状态改到期日。
- 移动端重新进入/清本地缓存、不同 Web/PWA origin、不同身份及多笔订单；真实后台摘要仍相同，禁止跨账户读取。

## 第1轮：只读事实与 History/Admin 商家记录
**Files:** 新增 `lib/payments/renewalPresentation.ts`、`tests/renewal-presentation.test.cjs`；修改 `app/api/build-list/route.ts`、`lib/build/types.ts`、`app/history/page.tsx`、`app/api/admin/business/route.ts`、`lib/admin/businessTypes.ts`、`components/admin/AdminBusinessDashboard.tsx`、`tests/integration/build-history.spec.ts`、`tests/integration/renewal-plan-dashboard.spec.ts`。
**Interface:** `RenewalOrderEvidence` 包含 id/store_id/status/paid_at/capture ID/compensation_status/退款及撤销标记；`RenewalReceiptEvidence` 包含 order_id/store_id/renew_id/applied_at/reversed_at；`renewalPresentation(order, receipt, evidenceKnown)` 产生 unpaid/processing/failed/applied/refunded/unknown 与操作资格；`summarizeRenewals(orders, receipts, evidenceKnown)` 按 store 返回 `lastRenewal: {appliedAt, days}|null`、`renewalFailed`、有效订单及统计。读取由服务端批量分页，权限沿用，严格按 order_id + store_id 关联。
- [ ] RED: 单测覆盖未付款旧 review、已成功且 receipt 准确、已退款/reversed、失败已支付无 receipt、处理中、读取失败；跨多笔以 applied_at 而非 updated_at 选最新有效。
- [ ] GREEN: 共享纯函数与读取辅助；History 跳过原补偿文案/锁定逻辑，成功 5 信息容器、失败按钮禁用；Admin 商家 6 信息容器，统计众项与到账事实一致。
- [ ] API+Playwright 验证：History 同商户多笔旧 review/退款和正常到账、标签消失，按钮正确，账户隔离、分页、320/390/768/1280；Admin 商家数据与 History 对照；已退款不算有效且无有效 —。
- [ ] `npm run test:unit`、`npm run build`、`npm run test:integration -- tests/integration/build-history.spec.ts tests/integration/renewal-plan-dashboard.spec.ts` 通过；相关浏览器 tests 通过；提交 Web main。

## 第2轮：Admin 终态列表及互斥操作
**Files:** `lib/payments/adminOrders.ts`、`adminOrderActions.ts`、`orderSafety.ts`、`app/api/admin/orders/route.ts`、`app/api/admin/orders/{retry,refund}/route.ts`、`lib/stripe/compensation.ts`、`lib/payments/refundService.ts`、`components/admin/AdminOrdersPanel.tsx`；tests/admin-order-actions.test.cjs、tests/browser/admin-payment-processing.spec.ts、tests/integration/admin-renewal-actions.spec.ts。
**Interface:** 同第1轮状态判定；复用现有 `getAdminOrderActions`，针对续费最终失败且支付/到账证据真实时 canRenew/canRefund；已到账两者 false；late capture 等安全例外保留。
- [ ] RED: 未付/自动重试记录无支付条；已付款最终失败双按钮，已成功/已退款双禁用；手动确认后两按钮互斥; API 对未付款/重试中/已成功拒绝手动提交。
- [ ] GREEN: 查询、计数、筛选一致，不混入普通 unpaid；保留已出现的手动处理中与退款记录；UI 常显按钮；服务端现有 CAS/锁及权益实际查询共同保证互斥；失败未产生结果恢复，否则安全保留诊断/补写。不能仅改 UI 禁用。
- [ ] Playwright 从支付失败场景执行真实应用 API（隔离模拟 PayPal + cloud），两条分支分别手动续期/退款并检查 History/商家记录；重复请求、双操作竞态、跨账号拒绝；运行 unit/payment SQL、build、payment browser、admin-renewal integration 后提交 Web main。

## 第3轮：支付环境与支付状态 API
**Files:** Web supabase/migrations 增量（现有 reserve v2 保留兼容、versioned reserve 接收服务端 environment），`lib/stripe/orders.ts`、`lib/paypal/{client,cloudRenewalCheckout,completeOrder,merchantCloudRenewal,webCloudRenewalStatus}.ts`、`lib/payments/{renewalPaymentRecovery,refundProvider,refundService,externalRefund,paymentReversal,recovery}.ts`、`app/api/paypal/webhook/route.ts`、`app/api/cloud-renewal-status/route.ts`、`app/api/merchant-cloud-renewal/route.ts`，现有 SQL/integration renewal fixtures。
**Interface:** payment_environment: sandbox/live/null（遗留），服务端按 PAYPAL_MODE 确认并保存；新 quote/status 增加只读 `renewalFailed`、实际 checkout/processing/paid status 与 lastRenewal（保留旧字段滚动发布）；未知状态不报已付；正确环境的已验证证据可归属旧订单，错误环境绝不请求 capture/refund。
- [ ] RED tests: 不同模式下旧订单不能被复用、错误 env 不调用 PayPal、sandbox webhook 不通过 live 验签、无 capture 的历史未付款不锁入口；正确模式、已确认付款、退款/撤销、同一商户竞态均安全。
- [ ] GREEN: 增量 migration 经 PGlite/隔离 SQL 测试，版本化 reservation/capture 保护；生产 migration 只增加兼容字段/RPC/约束，安全审查和确认实际数据后应用、只读核验；环境标记不默认猜测历史订单。API quote 通过认证查实际服务及订单结果，恢复链接仅针对真实安全未付款状态。
- [ ] Web 单测、payment SQL、integration renewal-payment、payment browser、build 验证，确认配置、两模式；提交 Web main。沙盒 webhook 配置如需独立可达 URL，仅用户已有环境授权范围内配置；未验证前记作环境验收项。

## 第4轮：Web/PWA 续费页及端到端联动
**Files:** Web `app/renew-cloud/page.tsx`；PWA `src/features/feature-showcase-web/{cloudRenewalApi,cloudRenewalDomain}.ts`、`view-model/useCloudRenewal.ts`、`src/contracts/showcase-ui/cloudRenewal.ts`、`src/ui-packs/ui-pack-clean-neutral-web/admin/showcaseCloudRenewalScreen.tsx`；PWA tests/e2e/cloud-renewal*.spec.ts、tests/integration/cloudRenewal*.test.cjs；Web tests/browser/cloud-renewal.spec.ts、tests/integration/renewal-payment.spec.ts。保持 UI pack 无操作逻辑。
- [ ] RED: 本地有/无旧 pending 的设备均读同一服务器状态；未付款取消不显示已收款；失败联系支持；手动补发/退款刷新清理已结束 checkout；有效可继续付款，已收款不重复付款。
- [ ] GREEN: quote/status 由 Web 统一真实状态，PWA 本地 pending 仅恢复有效订单链接；终态清理、错误环境不可恢复旧链接；适配滚动发布与移动端；Web 续费同口径。
- [ ] 测试两个仓库全链路：桌面/移动 Playwright，选择 30/90/180 套餐、未付款退出重进、支付成功到账、强制重试耗尽、Admin 手动续期或退款、History/商家记录 Last renewal、PWA 不同 origin 缓存不同仍一致、失败恢复、刷新、权限及重复请求。使用现有 fixture 和 isolated provider；禁止创建真实支付。PWA typecheck、validate、相关 integration 和 Playwright tests，通过后提交对应 main；完整 CI 的现存无关失败单列。
- [ ] 最终验证 GitHub main 实际 SHA、Vercel 部署（仅只读）、两 Supabase schema 和 000001/000002 交易与云权益记录；测试结果区分 fixture Playwright 与真实 Sandbox/Live（未发生真实扣款不得声称真实支付通过）。将结果及手动验收步骤记录到计划。


## 实施与验收记录（2026-12-31）
- 第1轮 Web main `29cad957812b4d93e2c3248c4a1d537e296539d3`，CI [52974497333](https://github.com/why459097630/niandongjicheng/actions/runs/52974497333)：28 单元、23 支付 SQL、70 浏览器、70 集成，全部通过。完整 Web CI 仍是基线 98 通过、2 失败。
- 第2轮 Web main `868a49f5235db1a3adf5e998d528c93ca109f7a9`，CI [52975230047](https://github.com/why459097630/niandongjicheng/actions/runs/52975230047)：29 单元、23 支付 SQL、70 浏览器、72 集成，全部通过。实际权限与退款/补发并发保护已保留。
- 第3轮 Web main `22f79580e0b624825b11ff60856127c340f5f933`，CI [52975832712](https://github.com/why459097630/niandongjicheng/actions/runs/52975832712)：29 单元、24 支付 SQL、70 浏览器、74 集成，全部通过。生产 Web Supabase 已应用 `20261231135043_renewal_payment_environment`，核对 64 条订单原样保留，历史 environment 全部 NULL，RPC 仅 service_role 可执行。App Cloud schema 无需改动。未设置历史订单环境、未修改旧订单金额/权益、未发起真实付款或退款。
- 实际数据库复核：store_000001 有 2 笔已退款、2 笔已关闭无付款证据的历史待审、1 笔取消；store_000002 有 1 笔取消未付款，两店未撤销续期凭据均为 0，均仍 active，云端到期 UTC 分别 2027-01-02 05:06:07 和 2027-01-10 02:46:02。界面应显示试用期，最近有效续期为 —，原支付诊断不面向用户显示。
- 仍需实地验证：Sandbox Webhook 指向独立可达 HTTPS 的本地 Sandbox Web；Live Webhook 指向正式 Web。未获得可达 Sandbox 隧道前不宣称真实 Sandbox 回调已通过。两环境共用云端数据，不跨环境使用 PayPal 凭据。

### 第4轮与验收
- Web 业务版本 `2aa980d9adecce27c41fc82d8487632922d2e685`，CI [52976239051](https://github.com/why459097630/niandongjicheng/actions/runs/52976239051)：29 单元、24 支付 SQL、70 浏览器、76 集成，全部通过。包含 Web/PWA API 同口径、旧未付关闭、真实已付失败、退款清除后再次续费。
- PWA main `e5ad5e41de2b81c8057c4016a5b96dbc3e0f6833`，CI [52976267025](https://github.com/why459097630/ndjc-pwa/actions/runs/52976267025)：typecheck、template validate、生产 build、9 项 integration、32 项 desktop/mobile Playwright 全通过。覆盖缓存价格、套餐/到期、归属校验、真实失败阻止重复付款、旧无扣款本地链接自动清理、无本地链接同样识别服务器已付失败。
- 完整 CI 仍有基线缺陷：Web admin-chat-flow 桌面/移动两项失败；PWA acceptance-types 的 push-worker harness 声明缺失、tenant-catalog-images 的 HTMLElement 类型错误。按链路隔离要求未改这些无关文件。测试为隔离的模拟支付/数据库链路，不等同于真实 PayPal 扣款回调测试。
- 验收：线上 History 检查 000001/000002 均不出现原待审或取消文案，下载/云续费入口可点，Last renewal 显示 —；Admin 商家记录试用及上次续期 —；Admin 支付处理不出现未付款旧条，已退款条人工按钮禁用。更新 PWA 后在 000001 云端续费打开并等待查询，旧未付链接自动清理，套餐可选；如仍有已确认付款待处理，界面提示且禁止重复支付。专用测试商户 Sandbox 支付成功、实际到期刷新、测试退款等按隔离环境验证，不在 Live 创建测试付款。
- 生产 migration 编号已与仓库文件 `20261231135043_renewal_payment_environment.sql` 对齐；文件名校正后再次通过 CI [52976459006](https://github.com/why459097630/niandongjicheng/actions/runs/52976459006)，业务与 SQL 内容不变。测试通过的版本 `a6d28d20f6044c2f6752177f32c2d3ce0665a6a3`。

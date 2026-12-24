# 支付处理与验收

## 运行方式

支付处理页只展示处理中的、待人工核对的和退款相关订单。正常完成的续费仍在原有业务记录中查看。统计覆盖全部匹配记录，列表由服务端分页。

PayPal 和历史 Stripe 订单按支付标记识别。未知平台禁止自动退款。退款只允许已付款、权益尚未发放的异常订单。退款结果按平台状态及金额、币种核对。结果不明时保留处理中，使用相同请求编号在六小时内重试。超过窗口且没有退款编号的记录需要人工在支付平台核对。

续费退款前在 App Cloud 锁定该订单，防止并发发放权益。退款确认后释放续费占用。保护记录保留，避免旧回调再次发放。若退款失败或结果不明，管理员应先核对支付平台与云端记录。不要直接删除保护记录或重复退款。

## 部署顺序

1. 在 App Cloud 执行 `supabase/app-cloud-migrations/20261224061931_cloud_renewal_refund_guard.sql`。
2. 在 Web Supabase 执行 `supabase/migrations/20261224060626_payment_processing_safety.sql`。
3. 为 Web Vercel 的生产环境设置 `PAYMENT_WORKER_SECRET`，并在 Web Supabase Vault 中用相同值创建 `ndjc_payment_worker_secret`。使用随机强密码，不要提交到 Git。
4. 部署 Web 后，在 Web Supabase 执行 `supabase/migrations/20261224061416_schedule_payment_recovery.sql`。任务每五分钟调用受保护的恢复接口。Vercel 原有每日任务保留作为补充。

## 验收

- 执行 `npm run test:payments:sql`，验证续费退款互斥和权限。
- 执行 `npm run build` 后运行 `npm run test:payments:e2e`，覆盖桌面与手机的筛选、重试、退款确认、状态查询及错误提示。测试使用模拟支付响应。
- 在管理后台打开支付处理，核对金额、平台、商家、状态和详情。退款前确认原因，检查处理中与已退款状态。
- 在 Supabase Cron 查看 `ndjc-payment-recovery` 的运行记录，在 pg_net 响应中检查 HTTP 状态。若返回 401，核对生产环境和 Vault 的密钥是否一致，并确认 Web 已重新部署。

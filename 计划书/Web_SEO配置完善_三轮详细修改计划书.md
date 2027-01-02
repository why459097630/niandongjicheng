# Web SEO 配置完善计划

## 范围和依据

基于 main 的 Next.js 16 App Router。首页和 Builder 有公开说明，保留索引资格。History、Admin、续费、生成、结果及下载页不进入搜索结果。Checkout 仅重定向至 Builder。统一公开站点为 https://www.thinkitdoneapp.com。

仅修改 SEO 元数据、必要的页面服务端包装、首页少量业务文案、爬虫配置和测试。保留现有 UI 样式与交互。支付、认证、数据库、生成及 Supabase 表结构和数据均不在本次变更范围内。noindex 不提供访问控制。

## 第 1 轮　公开地址与索引边界

- 建立共享站点地址和公开路由列表，供 sitemap、robots 和 canonical 使用。
- 根布局配置 metadataBase 和默认描述。首页、Builder、隐私、条款、退款、信任页分别设置 canonical。
- 通过服务端布局为客户端流程页设置 noindex；保留既有页面和操作。保留 API 的爬虫限制。让搜索引擎能读取流程页的 noindex。
- Sitemap 只列公开可索引地址，移除虚假的每次构建修改时间。
- 验证路由清单和 TypeScript，测试通过后提交 main。

## 第 2 轮　首页与分享信息

- 优化首页标题、描述、业务介绍和 H1，保持布局与样式。
- 将首页客户端交互保留在独立组件，由服务端页面提供元数据和准确的 SoftwareApplication 结构化数据。复用现有品牌图标配置分享信息。
- Builder 与法律页面保留独立标题和描述。避免加入未经证实的评分或承诺。
- 验证构建及页面元数据，测试通过后提交 main。

## 第 3 轮　端到端验收

- 增加 Playwright 桌面及移动端测试，检查首页标题、H1、结构化数据、公开页 canonical、sitemap、robots 和流程页 noindex。
- 模拟访问首页、进入 Builder、返回及打开政策页面，检查现有导航。
- 运行相关单元测试、构建和 Playwright。记录实际结果及环境限制，提交测试和验收说明至 main。
- 部署后在 Search Console 验证域名、提交 sitemap 并检查 URL。搜索展示由搜索引擎决定。

## 执行与验收记录

- TypeScript 检查通过，生产构建通过。构建使用本地测试用 Supabase 配置。
- 单元测试 30 项通过。SEO Playwright 桌面和移动端共 6 项通过。
- 浏览器测试覆盖公开页 canonical 和分享元数据、流程页 noindex、站点地图、robots、Checkout 跳转、首页至 Builder 和隐私政策导航。
- 本次未修改 Supabase 数据或数据库结构。测试未向真实支付或商户数据发起操作。

## 上线验收

1. 打开 https://www.thinkitdoneapp.com ，检查浏览器标题和首页展示，点击 Enter Builder。
2. 打开 https://www.thinkitdoneapp.com/robots.txt 和 https://www.thinkitdoneapp.com/sitemap.xml ，确认地图仅包含首页、Builder 和四个公开政策页面。
3. 查看首页源代码中的 canonical、description 和 JSON-LD。查看 History 或续费页源代码中的 noindex。
4. 在 Google Search Console 验证域名后提交 sitemap.xml，使用网址检查确认 Google 看到的页面。实际收录和搜索展示由 Google 决定。

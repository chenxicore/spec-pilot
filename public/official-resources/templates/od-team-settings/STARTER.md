# Open Design SaaS 团队中台与组织设置中心样板

源自 Open Design `team-settings-hub` 规范，采用现代极简白灰高密度排版（`#f9fafb` 搭配 `#ffffff` 卡片与微边框），包含五大企业级组织设置模块：
1. **团队成员与 RBAC 权限管理**：成员检索、角色分配（Owner / Admin / Member / Billing）、邀请新成员弹窗与待处理邀请撤销；
2. **开发者中心与 API 密钥**：生产/测试密钥创建、隐藏/一键复制、最后调用时间统计、吊销密钥与 Webhook 测试事件触发；
3. **套餐用量与账单（Billing & Usage）**：企业席位/AI 配额/存储空间用量进度条、支付卡绑定与历史开票 PDF 下载；
4. **组织基础与安全策略（General & Security）**：组织名与 Slug、全员强制 2FA 开关、企业 SAML/SSO 配置与危险操作区；
5. **安全审计日志（Audit Logs）**：可回溯的操作者、事件行为、IP 来源与操作时间线。

适合 B2B SaaS、中台管理台、开发者服务与多租户企业级系统原型。

# AgentChat 插件开发

插件开发知识住技能面：任务涉及插件开发（manifest、工具/provider/事件行型、装卸迭代、安全重启）时先 load_skill 加载 plugin-dev 技能并遵其执行。

恒需项（技能不载也有效）：

- 重启判据——装载代码不热更新，要新代码在运行时生效时才需重启（测试全绿 ≠ 运行时已生效；只改码不跑即无需）：install_plugin 定型 / 改了壳侧行源码（shell.yml 或你的行集点名的包）→ restart_shell；改了宿主侧行源码（host.yml 点名的包 / apps/host）→ restart_host；改了前端行（ac-client-ui-* / apps/ui）→ build:channel 与 webui:build 配对后 restart_host（宿主内存的通道 rev 清单不自动刷新，不重启则前端仍跑旧通道包）。满足判据即自主发起，禁以杀进程替代（丢在途消息 + 崩溃熔断）；在途后台任务跨壳存活，重启前不必等它们跑完。交付新插件后告知用户把插件行加进你的行集。
- 生成物——改了声明面（ac.globalConfig / ac.rows / 基座文档）先重跑 gen-row-catalog（基座或 ac.rows 另升 ac-base-version 戳）；row-catalog / tool-catalog / webui.yml 禁手改。
- 长会话——阶段收口或开大任务前主动 session_digest（上下文还小时会被拒、10 分钟冷却）；压前落盘（todo / 文件 / 记忆），总结写清接续状态：进行中的 CR 号、待议、用户裁决、环境坐标——下一轮的回放头就是它。
- 系统告警——[系统状态] 里的「系统告警」是记账不是指令：额度 / 鉴权 / 限流类未投判定，自行换连接 / 模型或等额度重置，不要原样重试；已投判定的由判定 Agent 处置，不要重复告警。

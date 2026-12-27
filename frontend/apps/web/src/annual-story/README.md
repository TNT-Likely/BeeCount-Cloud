# 沉浸版年度报告

播放器与统计模块固定到 [BeeCount-Year f901678](https://github.com/TNT-Likely/BeeCount-Year/tree/f901678f3c0d837bfba16d08038b706628fcfebd)。在该提交运行 python3 bundle.py，将 dist/player.html 复制到本目录，dist/annual_story.py 复制到仓库的 src/annual_story.py。先核对 SHA256SUMS，再同步更新测试中的摘要。不要复制独立个人年报或演示页面。

播放器模板的 SHA-256 为 6cdd1b6e9535a765bde9cfe719bce1d8fbc29de83285e6a52a610e531bc900b4。Vite 仅在打开沉浸版时加载播放器代码块，邀请卡只加载 orbit.jpg 封面。现有 Dockerfile 已将整个网页构建目录与后端源码复制进镜像，无须外部下载、额外令牌。升级时按常规流程迁移数据库至 0030_annual_reminders。统计接口按当前用户的账本访问权限读取，使用浏览器时区、账本周期和本位币。沙盒只接收本次年度汇总，不保留浏览器存储权限。

跨年邀请仅在账本结账后的 31 个自然日内触发。邀请入口传入 `invited: true` 直达第一笔，手动入口从片头开始。宿主在收到播放器就绪信号后才将完整年度记为已读。账户级提醒只同步年份、展示时间和偏好，未绑定 Cloud 时使用本地偏好。

读取汇总和初始化沙盒期间保持深色加载层。收到当前播放器窗口的首帧消息后才展示内容。Cloud 内嵌默认静音，配乐可由用户主动开启。

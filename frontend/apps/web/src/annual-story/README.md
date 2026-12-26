# 沉浸版年度报告

播放器与统计模块固定到 [BeeCount-Year 74824e5](https://github.com/TNT-Likely/BeeCount-Year/tree/74824e5ef5058bc050323e1f35c2d0b2b91273f9)。在该提交运行 python3 bundle.py，将 dist/player.html 复制到本目录，dist/annual_story.py 复制到仓库的 src/annual_story.py。先核对 SHA256SUMS，再同步更新测试中的摘要。不要复制独立个人年报或演示页面。

播放器模板的 SHA-256 为 89472c7f141d35c87525fdfb6a86bca059a0ee4ba035379222bdcfe245313032。Vite 仅在选择沉浸版并点击年份后加载对应代码块。现有 Dockerfile 已将整个网页构建目录与后端源码复制进镜像，无须外部下载、额外令牌或新的部署步骤。统计接口按当前用户的账本访问权限读取，使用浏览器时区、账本周期和本位币。沙盒只接收本次年度汇总，不保留浏览器存储权限。

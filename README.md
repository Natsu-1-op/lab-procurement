# 课题组采购与送测（开发中）

这是一个独立的零构建静态网页原型，使用 Firebase Realtime Database。先不要部署到现有项目：数据库规则为公开读写，数据库中的账号口令、申请和日志均可被任意知道数据库地址的人读取或修改；登录及界面权限不能构成真实安全边界。

## 本地运行

1. 建立独立的 Firebase Realtime Database，区域选择新加坡；不要覆盖其他应用的数据。
2. 将 `config/firebase-env.example.js` 复制为 `config/firebase-env.js`，填写该项目的 Web 配置。
3. 按需要调整 `seed.json` 中管理员的姓名；使用 Firebase 控制台向空数据库导入该文件。第一次选择管理员姓名时设置口令。
4. 数据库规则示例见 `database.rules.json`，它允许公开读取和修改所有数据，需理解风险才可使用。
5. 在本目录运行 `python3 -m http.server 8000`，访问 `http://localhost:8000`。本地 `lib/` 内为 Firebase SDK 8.10.1。

系统尚需端到端测试和功能补齐，当前不是可投入使用的最终版本。尤其备份的浏览器下载无法由网页可靠验证是否保存，恢复前须人工确认。

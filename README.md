# wd-bm-learning — 保密知识刷题网站

基于《2026年题库》（123 题：填空 30 / 判断 30 / 单选 30 / 多选 30 / 简答 3）的可互动刷题网站，Vue 3 实现，纯静态零构建，部署 GitHub Pages。

## 功能

- **顺序练习**：按题型刷题，即时判分 + 正确答案展示；填空题点击候选词填入空位（可撤回）
- **模拟考试**：随机抽 30 题（填空 8 / 判断 7 / 单选 8 / 多选 7），计时，答题卡，交卷评分 + 错题回顾
- **错题本**：答错自动入库，一键错题重练，答对自动移出
- **记忆复习（间隔重复）**：每题作答后自评"记住了/没记住"，调度间隔 1→3→7→14→30 天；答错的题立即到期；首页显示"今日到期复习"队列
- **统计**：总题数、已练、正确率、错题数、各题型正确率
- **数据持久化**：学习记录存 localStorage，刷新不丢

## 使用

浏览器直接打开 `index.html` 即可（本地预览：`python3 -m http.server` 后访问 `http://localhost:8000`）。

## 部署 GitHub Pages

1. 代码在仓库根目录，`.nojekyll` 已就位
2. push 到 `main` 分支
3. GitHub 仓库 Settings → Pages → Source: Deploy from a branch，branch `main`，folder `/ (root)`
4. 站点地址：`https://xuwenkeke.github.io/wd-bm-learning/`

## 文件

| 文件 | 说明 |
|---|---|
| `index.html` | Vue 应用模板（五个页面区块） |
| `style.css` | 响应式卡片式 UI |
| `questions.js` | 题库数据（123 题，纯数据） |
| `app.js` | Vue 应用逻辑（练习/考试/错题/记忆调度） |

# 从夯到拉排行榜（Hang-to-La Tier List）

一个为 LunaBox 打造的游戏库梯队排行榜插件：把游戏库里的游戏按「夯 / 顶级 / 人上人 / NPC / 拉完了」五个档位拖拽排名，支持多榜单、自定义梯队、待排池筛选、JSON/CSV 备份恢复与本地持久化。

> A tier-list plugin for LunaBox that lets you rank your game library by dragging and dropping cards across customizable tiers.

## 功能特性

- **拖拽排名**：按住任意游戏卡片拖动，浮卡跟随光标移动，目标梯队高亮，松手即落入对应梯队与位置；也支持点击卡片后选择梯队快速评级。
- **多榜单**：可新建、重命名、切换、清空榜单，方便按年份、类型或心情分别维护多份排行榜。
- **自定义梯队**：修改梯队名称与底色，支持一键恢复默认的「从夯到拉」五档配置。
- **卡片显示设置**：小 / 中 / 大三档卡片尺寸；可切换是否在封面下方显示游戏名称，长标题自动限制行数避免遮挡封面。
- **待排游戏库**：未上榜游戏集中展示，支持按名称 / 开发商搜索，按游戏状态筛选，按最近入库、名称、评分、最近游玩排序，并支持分页。
- **备份与恢复**：导出当前榜单为 JSON 备份或 CSV 表格，支持自定义导出目录并调起系统文件夹选择器；也可粘贴 JSON 覆盖恢复。
- **与游戏库联动**：
  - 在游戏详情页新增「从夯到拉评级」标签页；
  - 在游戏操作菜单中注册「从夯到拉：快速评级」动作；
  - 新入库的游戏会自动出现在待排池中。
- **本地持久化**：排名数据同步写入插件存储与 SQLite 快照，重启 LunaBox 后自动恢复；兼容旧版本状态并自动补齐默认字段。
- **多语言界面**：内置简体中文、繁體中文、English、日本語四套文案。
- **性能细节**：拖拽时只重绘浮卡而非整页；待排池与大列表按布局模型做落点命中计算。

## 环境要求

- Node.js 18+（建议使用 LTS 版本）
- npm 9+
- 已安装并可运行的 LunaBox 桌面端
- 插件基于 LunaBox Plugin API 1，使用 `lunabox` 提供的 JSX 运行时与 SDK

## 快速开始

```bash
# 1. 安装依赖
npm install

# 2. 类型检查与构建（生成 main.js）
npm run typecheck
npm run build

# 3. 以开发模式附着到正在运行的 LunaBox，并打开插件预览
npm run dev
```

开发会话启动后，修改 `src/` 下的源码会重新构建并让插件页面自动刷新；结束时在终端按 `Ctrl + C` 或在另一终端执行：

```bash
npx lunabox-plugin ui stop
```

常用脚本：

| 命令 | 说明 |
| --- | --- |
| `npm run typecheck` | 运行 TypeScript 严格类型检查（不输出文件） |
| `npm run build` | 使用 `lunabox-plugin build` 打包生成 `main.js` |
| `npm run dev` | 连接本机 LunaBox 并加载开发预览 |
| `npm run doctor` | 运行 `lunabox-plugin doctor --strict --market` 清单与市场规范检查 |
| `npm run pack` | 构建并打包插件发布包 |
| `npm run release` | 压缩构建并打包发布包 |

## 项目结构

```text
.
├── plugin.json              # LunaBox 插件清单（id、版本、入口、图标、多语言名称/描述）
├── package.json             # 依赖与构建 / 开发脚本
├── tsconfig.json            # TypeScript 配置（JSX 使用 lunabox 运行时）
├── assets/
│   └── icon.svg             # 插件图标
├── locales/                 # 多语言文案（zh-CN / zh-TW / en-US / ja-JP）
└── src/
    ├── index.tsx            # 插件入口：注册侧边栏页面、详情页标签页与快速评级动作
    ├── TierBoardPage.tsx    # 主页面：工具栏、梯队行、待排池、弹窗、拖拽与导出逻辑
    ├── GameChip.tsx         # 游戏卡片与拖拽手势（阈值、空闲判定、浮卡视觉）
    ├── store.ts             # 状态管理、游戏库同步、存储与 SQLite 持久化
    └── types.ts             # 榜单、梯队、缓存与持久化类型定义
```

构建产物 `main.js` 与依赖目录 `node_modules/` 不入库，克隆后按上文执行 `npm install && npm run build` 即可。

## 交互与实现说明

- **拖拽手势**：卡片通过 `onPan` 累计位移驱动浮卡；`GameChip.tsx` 内的 `IDLE_RELEASE_MS` 用于在宿主未派发外部松手事件时判定松手（当前为 420ms）。拖拽期间只更新独立的 `DragMotion` 订阅，避免整页重渲染造成浮卡滞后。
- **落点命中**：`TierBoardPage.tsx` 中的 `buildGeometry` 会按当前卡片尺寸估算梯队换行与待排池网格位置，将指针坐标映射为目标梯队及插入下标；调整卡片尺寸或行间距时请同步维护相关常量。
- **视图稳定性**：拖拽过程中不会改变任何行的尺寸，避免目标行插入标线导致页面重排。
- **坐标换算**：部分 Windows 缩放环境下宿主上报的 `onPan` 增量与布局 DIP 存在比例差，`PAN_SCALE` 用于将位移换算到布局坐标系；如在其他平台发现浮卡与光标不同步，可在该处校准。
- **数据存储**：状态保存在 `ctx.storage` 的 `hang-to-la-tierlist:state:v1`，并写入 SQLite 表 `hang_to_la_tierlist_state`；导出自定义目录记忆在 `hang-to-la-tierlist:exportDir`。

## 参与贡献

欢迎提交 Issue 与 Pull Request，一起完善这个插件：

1. Fork 本仓库并创建特性分支：`git checkout -b feat/your-feature`
2. 保持现有代码风格，尽量使用 TypeScript 严格类型，不引入不必要的新依赖
3. 提交前至少运行：

   ```bash
   npm run typecheck
   npm run build
   npm run doctor
   ```

4. 在 Pull Request 中说明改动内容、测试方式与界面截图（如涉及 UI 调整）
5. 一次 PR 尽量只聚焦一个功能或问题，便于审查与回滚

### 适合上手的方向

- 更多布局与主题：紧凑列表模式、自定义背景、暗色 / 亮色主题细节优化
- 榜单能力：梯队增删排序、批量移动、CSV 导入、榜单模板与统计
- 交互体验：键盘快捷键、右键菜单、拖拽自动滚动、无障碍标签
- 跨平台验证：在 macOS / Linux 上验证文件夹选择器与拖拽手感
- 工程质量：补充单元测试、类型收紧、拆分主页面组件

## 许可证

本项目采用 [MIT License](./LICENSE) 开源。

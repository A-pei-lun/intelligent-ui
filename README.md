简体中文 | [English](README.en.md)

# Intelligent UI 交互视图

Intelligent UI 是基于 `dsh-ui-v1` 的多宿主 Monorepo。交互视图用声明式数据描述卡片、图表、拓扑和表单，用户可以拖动滑块重算预算、筛选和排序台账，或从卡片发起续问。

| 包 | 职责 |
| --- | --- |
| [`@a-pei-lun/intelligent-ui-core`](./packages/core/package.json) | 零宿主依赖的核心引擎，提供协议目录 1.5.0、安全预检、提示词构造、18 种纯 React 交互组件、图表与拓扑排版以及本地持久化 |
| [`@a-pei-lun/dsh-intelligent-ui`](./packages/dsh/README.md) | 面向 DeepSeek Harness（DSH `>=0.2.3-alpha.1 <0.3.0`）的自包含内联插件 |

仓库为 Codex 等其他 AI 编程宿主预留了独立适配包的位置，相关适配属于后续计划。

以下截图来自 DSH 插件。

![深色主题下的容量与成本预算](./packages/dsh/docs/assets/dashboard-dark.png)
*容量与成本预算。流量倍率拖到 1.5 后，费用、吞吐和柱状图同步更新。*

![深色主题下的发布拓扑和节点表](./packages/dsh/docs/assets/diagram-dark.png)
*发布拓扑。正交箭头连接入口网关和灰度集群，节点表和边表列出对应关系。*

![浅色主题下的容量台账](./packages/dsh/docs/assets/datatable-light.png)
*容量台账。通过下拉框、复选框和页签切换视图，在表里筛选华东资源并按月费升序排列。*

![浅色主题下的中文插件详情与设置](./packages/dsh/docs/assets/plugin-settings-light.png)
*插件详情与设置。可切换自动触发、暂停注入，也可自定义手动触发口令。*

## 安装

需要 **DSH `>=0.2.3-alpha.1 <0.3.0`** 和 **Node `^24.22.3 || >=26.13.1`**。

v0.1.1 发布后，推荐直接安装 [GitHub Release](https://github.com/A-pei-lun/intelligent-ui/releases/tag/v0.1.1) 的预构建自包含包，安装时无需编译源码。

```sh
dsh plugin add https://github.com/A-pei-lun/intelligent-ui/releases/download/v0.1.1/a-pei-lun-dsh-intelligent-ui-0.1.1.tgz
```

也可以先下载，再从本地安装。把示例路径换成文件的实际位置。

```sh
dsh plugin add ./a-pei-lun-dsh-intelligent-ui-0.1.1.tgz
```

需要从 Git 安装源码时，可用 DSH/pnpm 的 `path:` 子目录语法指向 `packages/dsh`。源码安装需要构建工具链。如果 pnpm 提示 Git 依赖的 `prepare` 脚本未获批准，可在目标 profile 的 `pnpm-workspace.yaml` 中用 `allowBuilds` 授权 pnpm 打印的准确条目，再重试。

```sh
dsh plugin add 'git+https://github.com/A-pei-lun/intelligent-ui.git#path:/packages/dsh'
```

npm 发布后可按包名安装。

```sh
dsh plugin add @a-pei-lun/dsh-intelligent-ui
```

使用指定 profile 时，把 `--profile <名称>` 放在 `dsh plugin` 和 `add` 之间。

## 触发与配置

- **Manual（默认）**。在要生成视图的消息里加上 `请用交互视图`，例如「请用交互视图，比较这两套部署的成本」。触发口令可在插件设置中修改。
- **Auto**。打开「开启自动触发」并保存后，助手会判断后续请求何时适合使用交互视图。保存会热切换模式。
- **暂停提示词注入**。暂停为后续请求提供视图指令。关闭暂停会恢复之前的触发模式，已有视图仍可操作。
- **清除本地交互视图状态**。在插件设置中一键清除当前浏览器保存的控件值、所选页签和表格偏好。

## 18 种内置组件

| 类别 | 组件 | 用途 |
| --- | --- | --- |
| 布局 | `Surface`、`Section`、`Stack`、`Grid` | 组织卡片、分区、纵向堆叠和响应式列布局 |
| 文本与指标 | `Text`、`Metric`、`Note` | 展示说明、带单位的数值和提示 |
| 交互控件 | `Slider`、`Select`、`Checkbox`、`Tabs` | 调整数值、选择选项、切换开关值和页签 |
| 图表与数据 | `Comparison`、`DataTable`、`BarChart`、`LineChart`、`Timeline`、`Diagram` | 比较方案、排序筛选、展示分类、趋势、进度与拓扑 |
| 动作续问 | `ActionButton` | 预览并确认从视图发起的续问 |

## 安全与隐私

- 视图经过严格的声明式校验，只渲染内置组件，拒绝注入任意 HTML、SVG 或脚本。拓扑和图表的图形由插件生成。
- 仅处理符合协议的顶层 `dsh-ui-v1` 围栏。引用、教程代码块等示例保留原样，校验失败的视图会显示提示并保留源文本。
- 控件联动在浏览器内完成，联动过程不发网络请求。交互状态仅保存在当前浏览器的 IndexedDB。
- `ActionButton` 先预览续问。只有你确认后才发送，输入框里的草稿原样保留。

## 卸载

```sh
dsh plugin remove @a-pei-lun/dsh-intelligent-ui
```

卸载前若改过设置，建议先恢复默认并保存。默认设置为口令触发、注入未暂停、口令 `请用交互视图`。DSH 卸载时会保留 profile `cordis.patch.yml` 中已有的用户覆盖，重启或运行 `--dump-config` 时可能出现一条非致命的 `patch: entry "intelligent-ui" not found` 提示。已卸载时，从该 profile 的 `cordis.patch.yml` 中手动删除 `id: intelligent-ui` 条目即可消除提示。

## 本地开发

```sh
pnpm install
pnpm run build
pnpm run typecheck
pnpm run test
pnpm run pack:dsh
```

## 协议与致谢

[MIT License](LICENSE)，Copyright (c) 2026 A-pei-lun。

这是面向 DeepSeek Harness 构建的独立第三方社区插件，与 DeepSeek 官方项目无隶属关系。感谢 `@openuidev/lang-core` 提供声明式语言基础。

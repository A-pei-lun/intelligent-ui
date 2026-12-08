简体中文 | [English](README.en.md)

# Intelligent UI 交互视图

在 DeepSeek Harness（DSH）对话里，用声明式视图展示可直接操作的数据卡片、图表、拓扑与表单。拖动滑块就能重算预算，用筛选和排序查看台账，也可以从卡片发起续问。

![深色主题下的容量与成本预算](./docs/assets/dashboard-dark.png)
*容量与成本预算。流量倍率拖到 1.5 后，费用、吞吐和柱状图同步更新。*

![深色主题下的发布拓扑和节点表](./docs/assets/diagram-dark.png)
*发布拓扑。正交箭头连接入口网关和灰度集群，节点表和边表列出对应关系。*

![浅色主题下的容量台账](./docs/assets/datatable-light.png)
*容量台账。通过下拉框、复选框和页签切换视图，在表里筛选华东资源并按月费升序排列。*

![浅色主题下的中文插件详情与设置](./docs/assets/plugin-settings-light.png)
*插件详情与设置。可切换自动触发、暂停注入，也可自定义手动触发口令。*

## 安装

需要 **DSH `>=0.2.3-alpha.1 <0.3.0`** 和 **Node `>=24.22.3`**。当前包的 Node `engines` 为 `^24.22.3 || >=26.13.1`，请按该范围选版本。

从 GitHub 仓库安装：

```sh
dsh plugin add https://github.com/A-pei-lun/intelligent-ui
```

如果 pnpm 提示 Git 依赖的 `prepare` 脚本未获批准，可在目标 profile 的 `pnpm-workspace.yaml` 中用 `allowBuilds` 授权 pnpm 打印的准确条目，再重试。

从 [GitHub Releases](https://github.com/A-pei-lun/intelligent-ui/releases) 下载完整 `.tgz` 插件包后，从本地安装（将文件路径换成实际位置）：

```sh
dsh plugin add ./a-pei-lun-dsh-intelligent-ui-0.1.0.tgz
```

npm 发布后可按包名安装：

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
pnpm run typecheck
pnpm run test
pnpm run build
pnpm pack
```

## 协议与致谢

[MIT License](LICENSE)，Copyright (c) 2026 A-pei-lun。

这是面向 DeepSeek Harness 构建的独立第三方社区插件，与 DeepSeek 官方项目无隶属关系。感谢 `@openuidev/lang-core` 提供声明式语言基础。

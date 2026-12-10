[简体中文](README.md) | English

# Intelligent UI

Intelligent UI is a multi-host monorepo for declarative `dsh-ui-v1` views. Users can drag a slider to recalculate a budget, filter and sort an inventory, or start a follow-up from a card.

| Package | Role |
| --- | --- |
| [`@a-pei-lun/intelligent-ui-core`](./packages/core/package.json) | Host-agnostic engine with catalog 1.5.0, safety preflight, prompt construction, 18 pure React components, chart and topology layout, and local persistence |
| [`@a-pei-lun/dsh-intelligent-ui`](./packages/dsh/README.en.md) | Self-contained inline plugin for DeepSeek Harness (DSH `>=0.2.3-alpha.1 <0.3.0`) |

The repository leaves room for separate adapters for Codex and other AI coding hosts. Those adapters are planned.

The screenshots below show the DSH plugin.

![Capacity and cost budget in dark mode](./packages/dsh/docs/assets/dashboard-dark.png)
*Capacity and cost budget. Dragging the traffic multiplier to 1.5 updates cost, throughput, and the bar chart together.*

![Rollout topology and node table in dark mode](./packages/dsh/docs/assets/diagram-dark.png)
*Rollout topology. A right-angle arrow links the gateway to the canary cluster. The node and edge tables describe the connection.*

![Capacity inventory in light mode](./packages/dsh/docs/assets/datatable-light.png)
*Capacity inventory. Select, checkbox, and tab controls share the card with a table filtered to East China and sorted by monthly cost.*

![Chinese plugin details and settings in light mode](./packages/dsh/docs/assets/plugin-settings-light.png)
*Plugin details and settings. Switch to Auto, pause injection, or customize the manual trigger phrase.*

## Installation

Requires **DSH `>=0.2.3-alpha.1 <0.3.0`** and **Node `^24.22.3 || >=26.13.1`**.

Once v0.1.1 is published, install the prebuilt, self-contained package from the [GitHub Release](https://github.com/A-pei-lun/intelligent-ui/releases/tag/v0.1.1). Installation requires no compilation.

```sh
dsh plugin add https://github.com/A-pei-lun/intelligent-ui/releases/download/v0.1.1/a-pei-lun-dsh-intelligent-ui-0.1.1.tgz
```

You can also download the tarball first and install it locally. Replace the example path with the actual location.

```sh
dsh plugin add ./a-pei-lun-dsh-intelligent-ui-0.1.1.tgz
```

For a Git source install, use the DSH/pnpm `path:` syntax to select `packages/dsh`. A source install requires the build toolchain. If pnpm blocks the Git dependency's `prepare` script, approve the exact entry it prints under `allowBuilds` in the target profile's `pnpm-workspace.yaml`, then retry.

```sh
dsh plugin add 'git+https://github.com/A-pei-lun/intelligent-ui.git#path:/packages/dsh'
```

Once the package is published to npm, you can install it by name.

```sh
dsh plugin add @a-pei-lun/dsh-intelligent-ui
```

To target a specific profile, put `--profile <name>` between `dsh plugin` and `add`.

## Trigger modes and settings

- **Manual (default).** Include `请用交互视图` in a message to request a view, for example `请用交互视图，比较这两套部署的成本` to compare deployment costs. You can customize the phrase in the plugin settings.
- **Auto.** Turn on automatic triggering and save. The assistant will decide when to use a view for subsequent requests. Saving applies the new mode immediately.
- **Pause injection.** Pause view instructions for subsequent requests. Turn off the pause to restore the previous trigger mode. Existing views remain interactive.
- **Clear local interactive view state.** Use the plugin settings to clear saved control values, selected tabs, and table preferences from the current browser.

## 18 built-in components

| Category | Components | What they do |
| --- | --- | --- |
| Layout | `Surface`, `Section`, `Stack`, `Grid` | Organize cards, sections, vertical stacks, and responsive columns |
| Text and metrics | `Text`, `Metric`, `Note` | Show prose, numbers with units, and callouts |
| Controls | `Slider`, `Select`, `Checkbox`, `Tabs` | Adjust values, choose options, toggle values, and switch tabs |
| Charts and data | `Comparison`, `DataTable`, `BarChart`, `LineChart`, `Timeline`, `Diagram` | Compare plans, sort and filter records, and show categories, trends, stages, and topology |
| Follow-up actions | `ActionButton` | Preview and confirm a follow-up from a view |

## Security and privacy

- Strict declarative validation allows only built-in components and rejects arbitrary HTML, SVG, and script injection. The plugin draws the chart and diagram graphics itself.
- Only top-level `dsh-ui-v1` fences that meet the protocol can render as views. Quoted and tutorial examples stay as written. Failed validation shows a message and preserves the source.
- Linked control updates run in the browser without network requests. Interaction state stays in the current browser's IndexedDB.
- `ActionButton` previews the follow-up and sends it only after you confirm. It preserves any draft in the composer.

## Uninstallation

```sh
dsh plugin remove @a-pei-lun/dsh-intelligent-ui
```

If you changed any settings, restore the defaults and save before uninstalling. The defaults are Manual mode, injection active, and `请用交互视图` as the trigger phrase. DSH keeps custom overrides in the profile's `cordis.patch.yml` after uninstalling. This can produce a non-fatal `patch: entry "intelligent-ui" not found` message on restart or when running `--dump-config`. If you already uninstalled the plugin, remove the `id: intelligent-ui` entry from the profile's `cordis.patch.yml` to clear the message.

## Local development

```sh
pnpm install
pnpm run build
pnpm run typecheck
pnpm run test
pnpm run pack:dsh
```

## License and credits

[MIT License](LICENSE), Copyright (c) 2026 A-pei-lun.

This independent, third-party community plugin is built for DeepSeek Harness and is unaffiliated with the official DeepSeek project. Thanks to `@openuidev/lang-core` for the declarative language foundation.

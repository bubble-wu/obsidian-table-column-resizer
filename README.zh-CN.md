[English](README.md) | 简体中文

# Obsidian 表格列宽拖拽插件(Table Column Resizer)

一款 Obsidian 插件:拖拽表格边线即可调整 Markdown 表格的列宽——不需要代码块,不需要迁移,笔记保持纯 Markdown。

**下载：** [在 Obsidian 中打开](https://obsidian.md/plugins?id=table-column-resizer) · [最新 Release](https://github.com/bubble-wu/obsidian-table-column-resizer/releases/latest)（`main.js`、`manifest.json`、`styles.css`）

![在实时预览和阅读视图中拖拽调整表格列宽](screenshots/demo.gif)

**作者**:[bubble](https://github.com/bubble-wu)

## 为什么选择本插件

你的笔记保持**标准 Markdown 管道表格**。不会向笔记中嵌入任何东西——没有 `table` 代码块、文件里没有隐藏标记、没有锁定。随时禁用插件,表格在任何地方仍是完全合法的 Markdown。

| | Table Column Resizer | Better Tables | Advanced Tables |
|---|---|---|---|
| 支持标准 Markdown 表格 | ✅ | ❌ 需要 `table` 代码块 | ✅ |
| 拖拽调整列宽 | ✅ | ✅ | ❌ |
| 列宽重启后保留 | ✅ | ✅ | — |
| 笔记保持可移植的纯 Markdown | ✅ | 宽度存储在代码块内的隐藏注释中 | ✅ |

[Advanced Tables](https://github.com/tgrosinger/advanced-tables-obsidian) 是极好的互补:它专注于表格编辑与导航,而本插件负责视觉上的列宽。

## 功能

- **拖拽调整**:抓住表头行中的列边线拖拽
- **鼠标与触控**:基于 Pointer Events,鼠标、触控、手写笔均可
- **持久保存**:列宽按表格保存,重启后自动恢复
- **阅读视图与实时预览**:两种模式都可以拖拽列宽。在其中一种模式里保存的列宽,会在另一种模式中显示
- **自定义限制**:可设置最小和最大列宽
- **主题友好**:样式仅作用于拖拽手柄,不与主题冲突

## 安装

从官方插件目录安装(推荐):打开 <https://obsidian.md/plugins?id=table-column-resizer> 并点击 **Open in Obsidian**;或在 Obsidian 中进入 设置 → 第三方插件 → 浏览,搜索 "Table Column Resizer"。

更新已从目录安装的插件:进入 设置 → 第三方插件 → 当前插件,点击 **检查更新**(Check for updates)。若有可用更新,点击 Table Column Resizer 旁边的 **更新**(Update),或点击 **全部更新**(Update all) 以更新所有插件。

或手动安装:

1. 从 [最新 release](https://github.com/bubble-wu/obsidian-table-column-resizer/releases/latest) 下载 `main.js`、`manifest.json` 和 `styles.css` 这三个资源文件。**Source code (zip)** 和 **Source code (tar.gz)** 不是构建好的插件。
2. 将它们复制到仓库的 `.obsidian/plugins/table-column-resizer/`
3. 重新加载 Obsidian,然后在 设置 → 第三方插件 中启用本插件

### 开发

```bash
git clone https://github.com/bubble-wu/obsidian-table-column-resizer.git
cd obsidian-table-column-resizer
npm install
npm run build   # 产出 main.js
```

问题反馈、测试与拉取请求见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 使用

1. 在笔记中添加一个 Markdown 表格:
   ```markdown
   | 姓名 | 年龄 | 城市 | 描述 |
   |------|-----|------|-------------|
   | 张三 | 25  | 北京 | 软件开发者 |
   | 李四 | 30  | 上海 | 产品经理 |
   ```
2. 在阅读视图(`Cmd/Ctrl + E`)或实时预览中打开笔记
3. 拖拽表头单元格的右缘(最后一列除外)来调整该列宽度。使用鼠标时,悬停在表头单元格上会显示手柄;使用触控或手写笔时,按住同一条边拖拽。在实时预览中,拖拽已渲染表格上的手柄。点击单元格仍然会进入编辑;表格显示为 Markdown 源码时手柄会隐藏,再次渲染后恢复
4. 结束拖拽时保存列宽,下次在任一模式中渲染该表格时自动恢复

## 设置

| 设置项 | 默认值 | 说明 |
|---------|---------|-------------|
| Enable column resizing | 开 | 无需禁用插件即可开关拖拽 |
| Minimum column width | 50px | 允许的最小列宽 |
| Maximum column width | 500px | 允许的最大列宽 |

列宽以「笔记路径 + 单元格文本」为键。用来对齐管道符的空格,以及分隔行里的短横线,都不计入这个键。编辑某个单元格会保留该表格的列宽;另一张表格不会沿用它的列宽。旧版本插件保存的列宽仍然有效。

打开列宽调整后,已经在阅读视图或实时预览中打开的表格会立刻恢复拖拽手柄和已保存的列宽。关闭后会立刻移除这些手柄。

最小列宽和最大列宽都必须是正整数像素。最小值不能大于最大值:如果把其中一项设得越过另一项,另一项会调整到相同的数值。

## 已知限制

- 最后一列没有拖拽手柄,不能直接调整宽度
- 同一笔记中渲染文本完全相同的表格会共享已保存的列宽
- 不支持合并单元格(`colspan` / `rowspan`)。列宽按单元格索引施加(每一行里该位置上的单元格),而不是按视觉上的列位置

## 许可证

MIT — 见 [LICENSE](LICENSE)。

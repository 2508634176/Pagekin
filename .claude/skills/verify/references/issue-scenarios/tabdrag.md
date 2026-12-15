## 内容区标签拖动排序（#1214）

场景在 `scripts/redesign/tabdrag-scenarios.mjs`。

| 名称 | 检查 | 截图停在 | 对应 |
|---|---|---|---|
| `tabdrag-reorder` | 打开设定、蓝图和几章正文，按住没激活的「设定」往右拖过两个标签：标签条上没有盖着拖窗口的区域；松手前顺序不变、「设定」已激活并跟着指针、越过的两个标签已让位；松手后顺序更新、全部归位，标签菜单按新顺序；焦点在「设定」上按 Ctrl+Shift+PageDown、PageUp，右移一位再移回，焦点留在它上面 | 拖动前（`tabdrag-before`）、松手前（`tabdrag-during`）、松手后（`tabdrag-after`） | #1214 |

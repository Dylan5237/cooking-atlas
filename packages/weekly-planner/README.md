# @cooking-atlas/weekly-planner

`planWeek(input)` 从周一开始补齐七天，生成草稿和合并采购预览。`replanWeek(input, previous, affectedDates)` 重算指定的未锁定日期，保留同一家庭和周次的计划 ID、状态与合规日程，版本加一。

- 未设置的餐次为晚餐，份数使用家庭默认值。工作日每道菜限 30 分钟，周末限 60 分钟，显式上限优先。素食与纯素主题进入饮食校验，快手、有鱼等主题参与排序。
- `presentMemberNames` 指定当日用餐成员，省略时按全员用餐处理。全家限制始终生效，固定日按已保存的名单校验。
- 每天的第一道菜为主菜。菜单兼顾相邻日期的主菜角色，优先让荤菜、素菜、汤和主食整周不重复。菜谱不足时先允许间隔超过三个自然日的重复，仍不足时允许三天内重复，每次重复均给出提示。合规点菜与锁定菜单保留，重复时也会提示。
- 采购预览按每道菜的原配方份数和当日计划份数换算。食材名提示只影响推荐排序和采购备注，匹配项仍保留完整待购数量。预览 ID 按清单顺序生成。

## 接入

- **Family Agent** 将已确认的硬限制纳入 `profile.restrictions`。口味词放入 `profile.tastes`，确认喜欢或不喜欢的菜谱 ID 分别放入 `favoriteRecipeIds` 和 `dislikedRecipeIds`。有近期实际制作次数时可传 `recentRecipeFrequency`，`recentRecipeIds` 继续支持仅知道近期做过的情况。
- **API** 传入家庭图鉴和目标日期的完整 `DayRequest`。确认当日时按当前图鉴再次校验，并按 `WeeklyDay.items` 构建当日菜谱与采购快照。局部重排会移除固定日中已缺失或无法通过饮食校验的菜谱，接口应持久化这些变化和警告。
- **UX** 使用每日状态、`warnings` 和 `note` 展示结果。出现 `empty` 时可显示原因并允许调整时间或重新选菜。`stats.plannedDays` 包含有菜的锁定日，`estimatedCookMinutes` 是所有菜谱耗时的合计。

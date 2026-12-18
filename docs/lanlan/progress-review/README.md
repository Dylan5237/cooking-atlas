> **12 月 18 日新版** 请先看[移动端实屏与性能复审](mobile/README.md)。下文保留 12 月 16 日历史记录。

# 兰兰餐厅 · V1.0 阶段审阅

2026 年 12 月 16 日，20 时 22 分（北京时间）冻结本组画面。当前处在第二轮走查后的整改阶段。**双人晚餐主流程已经跑通，仍有 4 个 P1 问题等待整改和原岗复验。** 这组材料保留当时的问题现场，后续结果见[持续更新的交付记录](../delivery.md)。

- 截图来自开发分支 [`6327463`](https://github.com/Dylan5237/cooking-atlas/commit/63274637835676fc501d76ebafdf6bc466bf3341) 的实际生产构建。此时两人 HTTPS 体验站运行 `850cce9`。新代码会在复验后单独部署。
- [阶段汇报和功能核对](status.md) · [两轮独立走查与当前整改清单](review.md) · [开发 PR #14](https://github.com/Dylan5237/cooking-atlas/pull/14)
- 首次使用请从单独交付的入口打开。**私人网址、二维码、开店码、测试账号和登录态均不随仓库发布。** 两人初始化步骤见[使用和维护说明](status.md#两个人如何开始)。

## 30 张移动端实屏

点击图片可查看原始 PNG。请先看两人的首页，再顺着点单和接单往下读。两人在同一张餐单上先后操作。主厨用上汤娃娃菜替换空心菜后，品鉴官看到回复。主厨勾选家里已有鸡蛋，品鉴官同时把娃娃菜标成已买，清单还剩三项。

本次用隔离餐厅的两个浏览器身份登录。小禾与阿梨为虚构昵称。店里有 15 道菜、13 张菜品照片和 9 顿合成历史。日记和评价截图展示此前那顿清蒸鲈鱼。空店只用于拍第一次进入。没有修改页面结构、用图稿替代页面或把这批内容放进体验店。

### 开店和登录

| 第一次进入，尚未开店 | 已开店，只可登录或凭邀请加入 | 个人中心与两人席位 |
|:---:|:---:|:---:|
| [![第一次进入，尚未开店](screens/01-welcome.png)](screens/01-welcome.png) | [![已开店，只可登录或凭邀请加入](screens/02-login.png)](screens/02-login.png) | [![个人中心与两人席位](screens/21-profile.png)](screens/21-profile.png) |

### 同一家店，两种身份

| 餐厅首页，全部 15 道菜 | 品鉴官的收藏，已选一道 | 主厨首页，右上可录菜 |
|:---:|:---:|:---:|
| [![餐厅首页，全部 15 道菜](screens/03-restaurant.png)](screens/03-restaurant.png) | [![品鉴官的收藏，已选一道](screens/07-taster.png)](screens/07-taster.png) | [![主厨首页，右上可录菜](screens/04-chef.png)](screens/04-chef.png) |

### 家庭料理图鉴

| 目录模式，按分类和用时查找 | 刚拍完照，准备上架洋葱滑蛋 | 洋葱炒鸡蛋，最近一次手记 |
|:---:|:---:|:---:|
| [![目录模式，按分类和用时查找](screens/05-atlas.png)](screens/05-atlas.png) | [![刚拍完照，准备上架洋葱滑蛋](screens/06-new.png)](screens/06-new.png) | [![洋葱炒鸡蛋，最近一次手记](screens/08-recipe.png)](screens/08-recipe.png) |

### 看图和算热量

| 竖拍鲈鱼，完整显示鱼身 | 洋葱炒鸡蛋，逐项计算和均分 | 鲈鱼缺数据，只汇总了配料 |
|:---:|:---:|:---:|
| [![竖拍鲈鱼，完整显示鱼身](screens/23-vertical.png)](screens/23-vertical.png) | [![洋葱炒鸡蛋，逐项计算和均分](screens/09-energy.png)](screens/09-energy.png) | [![鲈鱼缺数据，只汇总了配料](screens/24-partial.png)](screens/24-partial.png) |

### 外部 AI 的实际返回

| 输入现有食材，整桌限时 30 分钟 | 再次搭配，28 分钟，注明未计入项 | 同一次结果，向下查看两道菜 |
|:---:|:---:|:---:|
| [![输入现有食材，整桌限时 30 分钟](screens/10-ai-input.png)](screens/10-ai-input.png) | [![再次搭配，28 分钟，注明未计入项](screens/12-ai-result.png)](screens/12-ai-result.png) | [![同一次结果，向下查看两道菜](screens/12-ai-list.png)](screens/12-ai-list.png) |

### 点菜和接单

| 核对两道菜、晚餐和到家时间 | 品鉴官看到待接单和撤回入口 | 主厨收到同一张餐单 |
|:---:|:---:|:---:|
| [![核对两道菜、晚餐和到家时间](screens/11-order.png)](screens/11-order.png) | [![品鉴官看到待接单和撤回入口](screens/13-pending.png)](screens/13-pending.png) | [![主厨收到同一张餐单](screens/14-incoming.png)](screens/14-incoming.png) |

### 没买到空心菜之后

| 主厨改为上汤娃娃菜，写明原因 | 品鉴官看到换菜和回复 | 两人勾选后，还差三样 |
|:---:|:---:|:---:|
| [![主厨改为上汤娃娃菜，写明原因](screens/15-adjust.png)](screens/15-adjust.png) | [![品鉴官看到换菜和回复](screens/16-table.png)](screens/16-table.png) | [![两人勾选后，还差三样](screens/17-shopping.png)](screens/17-shopping.png) |

### 进厨房和餐后

| 做饭模式，带出上一次手记 | 同一页下半段，核对食材和步骤 | 此前一餐的五星、想再吃和实拍 |
|:---:|:---:|:---:|
| [![做饭模式，带出上一次手记](screens/18-cook.png)](screens/18-cook.png) | [![同一页下半段，核对食材和步骤](screens/18-steps.png)](screens/18-steps.png) | [![此前一餐的五星、想再吃和实拍](screens/22-memory.png)](screens/22-memory.png) |

### 共同生活的记录

| 日记，已有九顿历史 | 同一道菜下的两条不同记录 | 想学的新菜，砂锅海鲜粥 |
|:---:|:---:|:---:|
| [![日记，已有九顿历史](screens/19-journal.png)](screens/19-journal.png) | [![同一道菜下的两条不同记录](screens/19-memories.png)](screens/19-memories.png) | [![想学的新菜，砂锅海鲜粥](screens/20-wishes.png)](screens/20-wishes.png) |

### 审阅时别漏看的细节

| 第一次搭配，20 分钟的两道菜 | 320 宽，选菜后整体缩小 | 320 宽，编辑摘要向右溢出 |
|:---:|:---:|:---:|
| [![第一次搭配，20 分钟的两道菜](screens/12-ai.png)](screens/12-ai.png) | [![320 宽，选菜后整体缩小](screens/25-narrow.png)](screens/25-narrow.png) | [![320 宽，编辑摘要向右溢出](screens/26-edit.png)](screens/26-edit.png) |

## 阅读口径和照片出处

实拍使用 ego-browser 的 Chromium 手机视口，常规视口为 393 × 852，最后两张设为 320 × 690。前 28 张输出为 393 × 852 像素。选菜后布局撑宽，最后两张实际保存为 351 × 757 像素，正好记录了待修问题。页面可能在滚动中间，底部仍可继续滑动。截图保留原始滚动位置、提示和截断。它们能说明这一构建的实际渲染，不能替代 iPhone、Android 或微信真机结论。

- 外部 AI 两次使用相同的合成条件。第一次搭配洋葱炒鸡蛋和蒜蓉空心菜，第二次搭配洋葱炒鸡蛋和上汤娃娃菜。两次都只用了店内菜。实际订单由品鉴官手动递交，主厨手动调整。
- 菜谱份数可预览。餐厅固定两人，采购与确认快照按两人计算。鲈鱼样本记录了整鱼重量，未按可食鱼肉净重换算。页面显示的 15 千卡只计入葱、姜等已知项，不能当成整道鱼的热量。这个误读风险仍在整改。
- 实拍样片取自 [HowToCook 的固定版本](https://github.com/Anduin2017/HowToCook/tree/d9766cbec47531dd500a3b4585a2d89115606c2e)，可查阅该版本的[项目许可](https://github.com/Anduin2017/HowToCook/blob/d9766cbec47531dd500a3b4585a2d89115606c2e/LICENSE)。截图使用公开样片作为演示图，配方和记录是独立构造的测试数据。该项目的原始照片不随产品安装。

可逐张比对样片来源。[蒜蓉空心菜](https://github.com/Anduin2017/HowToCook/blob/d9766cbec47531dd500a3b4585a2d89115606c2e/dishes/vegetable_dish/%E8%92%9C%E8%93%89%E7%A9%BA%E5%BF%83%E8%8F%9C/1.JPG)、[糖醋排骨](https://github.com/Anduin2017/HowToCook/blob/d9766cbec47531dd500a3b4585a2d89115606c2e/dishes/meat_dish/%E7%B3%96%E9%86%8B%E6%8E%92%E9%AA%A8/2.jpeg)、[玉米排骨汤](https://github.com/Anduin2017/HowToCook/blob/d9766cbec47531dd500a3b4585a2d89115606c2e/dishes/soup/%E7%8E%89%E7%B1%B3%E6%8E%92%E9%AA%A8%E6%B1%A4/%E7%8E%89%E7%B1%B3%E6%8E%92%E9%AA%A8%E6%B1%A4.jpeg)、[红烧肉](https://github.com/Anduin2017/HowToCook/blob/d9766cbec47531dd500a3b4585a2d89115606c2e/dishes/meat_dish/%E7%BA%A2%E7%83%A7%E8%82%89/000.jpg)、[清蒸鲈鱼](https://github.com/Anduin2017/HowToCook/blob/d9766cbec47531dd500a3b4585a2d89115606c2e/dishes/aquatic/%E6%B8%85%E8%92%B8%E9%B2%88%E9%B1%BC/%E6%B8%85%E8%92%B8%E9%B2%88%E9%B1%BC.jpg)、[洋葱炒鸡蛋](https://github.com/Anduin2017/HowToCook/blob/d9766cbec47531dd500a3b4585a2d89115606c2e/dishes/vegetable_dish/%E6%B4%8B%E8%91%B1%E7%82%92%E9%B8%A1%E8%9B%8B/1.jpeg)、[宫保鸡丁](https://github.com/Anduin2017/HowToCook/blob/d9766cbec47531dd500a3b4585a2d89115606c2e/dishes/meat_dish/%E5%AE%AB%E4%BF%9D%E9%B8%A1%E4%B8%81/%E5%AE%AB%E4%BF%9D%E9%B8%A1%E4%B8%81.jpg)、[荷兰豆炒腊肠](https://github.com/Anduin2017/HowToCook/blob/d9766cbec47531dd500a3b4585a2d89115606c2e/dishes/meat_dish/%E8%8D%B7%E5%85%B0%E8%B1%86%E7%82%92%E8%85%8A%E8%82%A0/1.png)、[鸡蛋羹](https://github.com/Anduin2017/HowToCook/blob/d9766cbec47531dd500a3b4585a2d89115606c2e/dishes/vegetable_dish/%E9%B8%A1%E8%9B%8B%E7%BE%B9/%E5%BE%AE%E6%B3%A2%E7%82%89%E9%B8%A1%E8%9B%8B%E7%BE%B9.jpg)、[西红柿鸡蛋挂面](https://github.com/Anduin2017/HowToCook/blob/d9766cbec47531dd500a3b4585a2d89115606c2e/dishes/staple/%E8%A5%BF%E7%BA%A2%E6%9F%BF%E9%B8%A1%E8%9B%8B%E6%8C%82%E9%9D%A2/food.jpg)、[银耳莲子粥](https://github.com/Anduin2017/HowToCook/blob/d9766cbec47531dd500a3b4585a2d89115606c2e/dishes/soup/%E9%93%B6%E8%80%B3%E8%8E%B2%E5%AD%90%E7%B2%A5/%E9%93%B6%E8%80%B3%E8%8E%B2%E5%AD%90%E7%B2%A5.png)、[香菇滑鸡](https://github.com/Anduin2017/HowToCook/blob/d9766cbec47531dd500a3b4585a2d89115606c2e/dishes/meat_dish/%E9%A6%99%E8%8F%87%E6%BB%91%E9%B8%A1/%E9%A6%99%E8%8F%87%E6%BB%91%E9%B8%A1.jpg)、[上汤娃娃菜](https://github.com/Anduin2017/HowToCook/blob/d9766cbec47531dd500a3b4585a2d89115606c2e/dishes/vegetable_dish/%E4%B8%8A%E6%B1%A4%E5%A8%83%E5%A8%83%E8%8F%9C/%E4%B8%8A%E6%B1%A4%E5%A8%83%E5%A8%83%E8%8F%9C.png)。

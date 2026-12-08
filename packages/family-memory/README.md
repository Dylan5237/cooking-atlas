# @cooking-atlas/family-memory

家庭饮食记忆编译器：把只追加的 `FoodEvent` 编译成可查询的 `FamilyFact` 和给模型的 `MemoryBrief`。

纯 TypeScript，无数据库、无网络、无模型调用。对应《Cooking Atlas 冠军级产品演进方案》§6.1 与 §7.4。

## 用法

```ts
import {compileFamilyMemory, renderMemoryBrief} from '@cooking-atlas/family-memory'

const {brief, facts, pendingConfirmations} = compileFamilyMemory({
  spaceId: 'family-demo',
  events,
  facts: confirmedFacts,
  profile: {defaultServings: 4, restrictions: [{memberName: '小满', ingredient: '花生', type: 'allergy', severity: 'strict'}]},
  pantry: [{name: '番茄', quantity: 2, unit: '个', confidence: 0.9}],
  now: '2026-12-08T12:00:00.000Z',
})

const promptBlock = renderMemoryBrief(brief) // ≤ tokenBudget，默认 800
```

## 安全不变量

- **硬约束只来自用户确认或家庭档案。** 模型/事件推测的过敏、忌口只进入 `pendingConfirmations`，不会进入 `hardConstraints`。
- **确认不能被推测降级。** 已确认的硬约束不会被后来一条未确认事件覆盖；只有新的用户确认（包括确认取消）可以改变。
- **预算裁剪不裁硬约束。** token 超预算时先裁软偏好、近期、库存和待确认；硬约束始终保留，并标记 `overBudget`。
- **软偏好可解释、可过期、可撤回。** 每条软偏好带 `evidenceEventIds`、置信度和过期时间；`retracted` 事实仍保留审计记录但不参与简报。
- **同一食材的喜好冲突保守处理。** 时间相同时选择「不喜欢」，避免把可能反感的菜推给用户。
- **未知不猜。** 没有数量/时间的库存保留 `null`，不做算术推断。

## 测试

```bash
npx vitest run packages/family-memory
```

覆盖：换菜/评分推导、硬约束确认与撤回、过期与撤回、token 预算、库存合并、冲突处理、输入顺序确定性、非法事件。

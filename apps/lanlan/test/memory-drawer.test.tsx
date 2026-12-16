// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { MemoryEditorDrawer } from '../src/components/MemoryEditorDrawer'
import { useApp } from '../src/state/AppContext'
import type { Meal, Person, State } from '../contract'

vi.mock('../src/state/AppContext', () => ({ useApp: vi.fn() }))

const meal: Meal = {
  id: 'dinner', date: '2026-12-16', slot: 'dinner', by: 'taster', note: '', reply: '',
  status: 'completed', version: 5, requestedIds: ['soup'], dishIds: ['soup', 'rice'],
  snapshots: [{ id: 'soup', title: '排骨汤', photo: null }, { id: 'rice', title: '米饭', photo: null }],
  shopping: [], memories: [], createdAt: '', updatedAt: '', completedAt: '2026-12-16T12:00:00Z',
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  localStorage.clear()
})

test.each(['chef', 'taster'] as const)('%s 在同一页面打开、关闭、重开餐后记事并按菜保存', async role => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const me: Person = { id: role, role, name: role, avatar: null }
  const state: State = {
    id: 'home', me, name: '兰兰餐厅', hours: '', members: [me],
    pantry: [], dishes: [], meals: [meal], wishes: [], favorites: {}, revision: 12,
    invite: null, ai: { text: false, vision: false },
  }
  const executeCommand = vi.fn().mockResolvedValue({ ok: true, state })
  vi.mocked(useApp).mockReturnValue({
    state, executeCommand, isCommandBusy: () => false,
  } as unknown as ReturnType<typeof useApp>)

  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const render = (target: { mealId: string; dishId?: string } | null) =>
    act(async () => root.render(<MemoryEditorDrawer target={target} onClose={() => {}} />))
  try {
    // App 常驻挂载抽屉。必须从空 target 更新，同一组件实例才会触发 Hook 顺序回归。
    await render(null)
    expect(host.querySelector('[role=dialog]')).toBeNull()
    await render({ mealId: meal.id })
    expect(host.querySelector('[role=dialog]')?.textContent).toContain('排骨汤')
    await render(null)
    await render({ mealId: meal.id, dishId: 'rice' })
    expect(host.querySelector('input[type=file]')).not.toBeNull()
    const tab = (label: string) => [...host.querySelectorAll('button[aria-pressed]')]
      .find(el => el.textContent?.includes(label)) as HTMLButtonElement
    await act(async () => tab('排骨汤').click())
    // 同步到另一端的更新时，不应把正在写的菜又切回刚进来的那道。
    state.meals = [{ ...meal }]
    await render({ mealId: meal.id, dishId: 'rice' })
    expect(tab('排骨汤').getAttribute('aria-pressed')).toBe('true')
    await act(async () => tab('米饭').click())
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="4 分"]')!.click())
    const save = [...host.querySelectorAll('button')].find(el => el.textContent?.includes('保存这道'))
    expect(save).toBeDefined()
    await act(async () => save!.click())
    expect(executeCommand).toHaveBeenCalledTimes(1)
    expect(executeCommand.mock.calls[0][0]).toMatchObject({
      type: 'memory', id: meal.id, version: meal.version, dishId: 'rice', rating: 4,
    })
    await render(null)
    expect(document.body.style.overflow).toBe('')
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})

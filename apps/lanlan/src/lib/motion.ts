export const motionTokens = {
  seconds: {
    instant: 0.1,
    fast: 0.16,
    normal: 0.24,
    moderate: 0.32,
    slow: 0.42,
  },
  ease: {
    standard: [0.2, 0.8, 0.2, 1],
    enter: [0.16, 1, 0.3, 1],
    exit: [0.4, 0, 1, 1],
    linear: [0, 0, 1, 1],
  },
  springs: {
    'tap-press': {
      type: 'spring',
      stiffness: 520,
      damping: 32,
      mass: 0.8,
      usage: '主按钮、圆形加号与复选框按压回弹',
    },
    'sheet-snap': {
      type: 'spring',
      stiffness: 360,
      damping: 34,
      mass: 1,
      usage: '底抽屉展开与吸附',
    },
    'mascot-bob': {
      type: 'spring',
      stiffness: 220,
      damping: 18,
      mass: 1,
      usage: '双碗角色轻晃与微星星闪烁进场',
    },
    'pill-switch': {
      type: 'spring',
      stiffness: 420,
      damping: 30,
      mass: 0.9,
      usage: '分类胶囊激活态共享layoutId滑块切换',
    },
  },
  reduced: {
    duration: 0.12,
    ease: 'linear',
  },
} as const

export const picnicSprings = {
  tapPress: { type: 'spring' as const, stiffness: 520, damping: 32, mass: 0.8 },
  sheetSnap: { type: 'spring' as const, stiffness: 360, damping: 34, mass: 1 },
  mascotBob: { type: 'spring' as const, stiffness: 220, damping: 18, mass: 1 },
  pillSwitch: { type: 'spring' as const, stiffness: 420, damping: 30, mass: 0.9 },
}

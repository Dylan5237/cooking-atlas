import type { Ingredient } from '../../contract'

function item(name: string, quantity: number | null = null, unit = '适量'): Ingredient {
  return { name, quantity, unit }
}

export const healthyRecipes = [
  {
    title: '番茄牛肉豆腐汤', image: '/healthy/beef.webp', source: 'https://cookidoo.es/recipes/recipe/es/r921442',
    ingredients: [
      item('牛肉片', 300, 'g'), item('嫩豆腐', 1, '盒'), item('番茄', 3, '个'), item('金针菇', 1, '把'),
      item('葱'), item('姜'), item('食用油', null, '少许'), item('盐'), item('白胡椒'), item('生抽', null, '少许'),
    ],
    steps: [
      '番茄切块，嫩豆腐切块，金针菇去根撕散。葱切葱花，姜切片。',
      '锅中放少许油，下姜片和番茄炒出汁，加水煮开。',
      '下豆腐和金针菇煮 3 分钟，再下牛肉片烫熟。',
      '加盐、白胡椒和少许生抽调味，撒葱花。',
    ],
  },
  {
    title: '蒜蓉虾仁西兰花', image: '/healthy/shrimp.webp', source: 'https://recipe.rakuten.co.jp/recipe/1620028135/',
    ingredients: [
      item('虾仁', 400, 'g'), item('西兰花', 1, '大颗'), item('蒜末', null, '多一点'),
      item('料酒'), item('白胡椒'), item('食用油', null, '少许'), item('生抽'), item('蚝油', null, '少许'),
    ],
    steps: [
      '西兰花切小朵。虾仁用料酒、白胡椒抓匀。',
      '少油煎虾仁，变色后盛出。',
      '蒜末爆香，下西兰花翻炒，加少量水焖 1 分钟。',
      '虾仁回锅，加生抽和少许蚝油，炒匀至熟。',
    ],
  },
  {
    title: '减脂版宫保鸡丁', image: '/healthy/chicken.webp', source: 'https://www.meishiu.com/Caipu/chuancai/1758.html',
    ingredients: [
      item('鸡胸肉', 400, 'g'), item('黄瓜', 1, '根'), item('胡萝卜', 1, '根'), item('花生', 1, '小把'),
      item('干辣椒'), item('花椒'), item('生抽'), item('料酒'), item('淀粉'), item('食用油', null, '少许'), item('醋'), item('代糖'),
    ],
    steps: [
      '鸡胸肉切丁，用生抽、料酒、淀粉抓匀。黄瓜和胡萝卜切丁。',
      '少油滑炒鸡丁至熟，下黄瓜丁、胡萝卜丁、干辣椒和花椒翻炒。',
      '用生抽、醋和代糖调汁，倒入锅中大火收汁，撒花生。',
    ],
  },
  {
    title: '清蒸鲈鱼', image: '/healthy/bass.webp', source: 'https://k.sina.com.cn/article_6499459229_18365e09d00100og0g.html',
    ingredients: [
      item('鲈鱼', 1, '条（约600g）'), item('姜'), item('葱'), item('蒸鱼豉油', 2, '汤匙'),
      item('料酒'), item('食用油', null, '少许'),
    ],
    steps: [
      '鱼身划刀，塞入姜葱，淋料酒。',
      '水开后上锅蒸 8–10 分钟，蒸熟后倒掉盘中腥水。',
      '铺上新葱丝，浇少许热油，再淋蒸鱼豉油。',
    ],
  },
  {
    title: '上汤娃娃菜', image: '/healthy/cabbage.webp', source: 'https://icook.tw/recipes/394862',
    ingredients: [
      item('娃娃菜', 2, '颗'), item('皮蛋', 1, '个'), item('蒜末'), item('火腿或午餐肉', null, '少许'),
      item('食用油', null, '少许'), item('盐'), item('白胡椒'),
    ],
    steps: [
      '娃娃菜切瓣，皮蛋切碎，火腿或午餐肉切丁。',
      '少油炒香蒜末和皮蛋碎，加入肉丁，加水煮开。',
      '下娃娃菜煮软，加盐和白胡椒调味。',
    ],
  },
  {
    title: '凉拌黄瓜木耳', image: '/healthy/cucumber.webp', source: 'https://www.douguo.com/cookbook/2301727.html',
    ingredients: [
      item('黄瓜', 2, '根'), item('干木耳', 1, '小把'), item('蒜末'), item('小米辣'),
      item('生抽'), item('醋'), item('代糖'), item('香油', null, '几滴（可选）'),
    ],
    steps: [
      '干木耳泡发，焯熟后沥干。黄瓜拍碎切段。',
      '黄瓜和木耳加生抽、醋、代糖、蒜末和小米辣拌匀。',
      '喜欢香油的话，最后滴几滴即可。',
    ],
  },
]

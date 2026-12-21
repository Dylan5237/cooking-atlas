import { defineConfig, type Plugin } from 'vite'

function ionicPureAnnotationsPlugin(): Plugin {
  return {
    name: 'lanlan-ionic-pure-annotations',
    enforce: 'pre',
    apply: 'build',
    transform(code, id) {
      if (!/[\\/]@ionic[\\/]react[\\/]dist[\\/]index\.js$/.test(id)) return null
      const patched = code.replace(
        /^(const (?:IonPage|IonNavInner|IonNav|IonRouterOutlet|IonTabBar) = )((?:createForwardRef|createReactComponent)\()/gm,
        '$1/*#__PURE__*/ $2',
      )
      if (patched === code) return null
      return { code: patched, map: null }
    },
  }
}

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  plugins: [
    ionicPureAnnotationsPlugin(),
    {
      name: 'lanlan-menu-preload',
      apply: 'build',
      transformIndexHtml(html, { bundle }) {
        // Start fetching the menu alongside the entry without executing it before login.
        const menu = Object.values(bundle ?? {}).find(item => item.type === 'chunk' && item.name === 'DiningRoom')
        if (!menu || menu.type !== 'chunk') return []
        // The inline loading screen can paint before the full stylesheet arrives.
        const sheet = html.match(/<link rel="stylesheet"[^>]*href="\/assets\/index-[^"]+\.css"[^>]*>/)?.[0]
        if (sheet) html = html.replace(sheet, '').replace('</body>', sheet + '\n  </body>')
        return { html, tags: [
          { tag: 'link', attrs: { rel: 'modulepreload', href: '/' + menu.fileName, crossorigin: '', fetchpriority: 'low' } },
          ...Array.from(menu.viteMetadata?.importedCss ?? [], file => ({
            tag: 'link', attrs: { rel: 'preload', as: 'style', href: '/' + file, crossorigin: '', fetchpriority: 'low' },
          })),
        ] }
      },
    },
  ],
  build: {
    rollupOptions: {
      // 登录后各页面沿用服务端 DiningRoom 哈希资源的预压缩和缓存策略。
      output: {
        chunkFileNames: chunk => chunk.name === 'DiningRoom'
          ? 'assets/[name]-[hash].js'
          : 'assets/DiningRoom-[name]-[hash].js',
        assetFileNames: asset => (asset.names ?? [asset.name ?? '']).some(name => name.endsWith('.css') && !['index.css', 'DiningRoom.css'].includes(name))
          ? 'assets/DiningRoom-[name]-[hash][extname]'
          : 'assets/[name]-[hash][extname]',
      },
      treeshake: {
        moduleSideEffects: id => !/[\\/]@ionic[\\/]core[\\/]components[\\/]ion-/.test(id),
      },
    },
  },
})

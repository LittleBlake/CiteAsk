import { build } from 'vite'
import { readFile } from 'node:fs/promises'

const config = { configFile: false, build: { target: 'chrome116' } }
await build({
  ...config,
  build: {
    ...config.build,
    rollupOptions: { input: ['popup.html', 'options.html'] },
  },
})

// MV3 静态 content script 是经典脚本。每个入口自包含，不依赖运行时加载远程代码。
for (const [name, format] of [['content', 'iife'], ['stream', 'iife'], ['background', 'es']]) {
  await build({
    configFile: false,
    publicDir: false,
    build: {
      ...config.build,
      emptyOutDir: false,
      lib: { entry: 'src/' + name + '/index.ts', name: 'CiteAsk', formats: [format], fileName: () => name + '.js' },
      rollupOptions: { output: { inlineDynamicImports: true } },
    },
  })
}

const manifest = JSON.parse(await readFile('dist/manifest.json', 'utf8'))
const pkg = JSON.parse(await readFile('package.json', 'utf8'))
if (pkg.version !== manifest.version) throw Error('清单与 package.json 版本不一致')

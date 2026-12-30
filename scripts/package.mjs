import { readdir, readFile, writeFile } from 'node:fs/promises'
import { zipSync } from 'fflate'

const entries = {}
for (const file of await readdir('dist', { recursive: true, withFileTypes: true })) {
  if (file.isFile()) {
    const name = (file.parentPath + '/' + file.name).replaceAll('\\', '/').slice(5)
    entries[name] = await readFile('dist/' + name)
  }
}
const { version } = JSON.parse(entries['manifest.json'])
const output = 'CiteAsk-' + version + '.zip'
await writeFile(output, zipSync(entries, { level: 9 }))
console.log(output)

import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'

const read = (path) => readFileSync(new URL('../src-tauri/' + path, import.meta.url), 'utf8')
const json = (path) => JSON.parse(read(path))
const declaration = read('src/main.rs').match(/tauri::generate_handler!\[([\s\S]*?)\]/)[1]
const registered = declaration.split(',').map(s => s.trim().split('::').at(-1)).filter(Boolean)
const manifest = read('build.rs').match(/AppManifest::new\(\)\.commands\(&\[([\s\S]*?)\]\)/)[1]
const declared = [...manifest.matchAll(/"([a-z_]+)"/g)].map(m => m[1])
const allow = (command) => 'allow-' + command.replaceAll('_', '-')
const quick = ['hide_quick_entry', 'quick_entry_submit', 'quick_entry_appearance', 'quick_entry_search', 'quick_entry_edit', 'quick_entry_expand']
const mainCapability = json('capabilities/default.json')
const quickCapability = json('capabilities/quick-entry.json')

test('build declares every registered command as an application ACL permission', () => {
  assert.equal(new Set(registered).size, registered.length)
  assert.equal(new Set(declared).size, declared.length)
  assert.deepEqual([...declared].sort(), [...registered].sort())
  assert.ok(read('build.rs').includes('tauri_build::try_build('))
})

test('only local main and quick-entry capabilities are selected', () => {
  const config = json('tauri.conf.json')
  assert.deepEqual(config.app.security.capabilities, ['default', 'quick-entry'])
  assert.deepEqual(config.app.windows.map(w => w.label).sort(), ['main','quick-entry'])
  assert.deepEqual(readdirSync(new URL('../src-tauri/capabilities/', import.meta.url)).sort(), ['default.json','quick-entry.json'])
  for (const [cap, label] of [[mainCapability, 'main'], [quickCapability, 'quick-entry']]) {
    assert.deepEqual(cap.windows, [label])
    assert.equal(cap.webviews, undefined)
    assert.equal(cap.remote, undefined)
    assert.notEqual(cap.local, false)
  }
})

test('main retains all non-quick commands; quick entry can only search, edit, submit, resize itself, hide, read presentation and listen', () => {
  assert.deepEqual([...mainCapability.permissions].sort(), declared.filter(c => !quick.includes(c)).map(allow).sort())
  assert.deepEqual([...quickCapability.permissions].sort(),
    [...quick.map(allow), 'core:event:allow-listen','core:event:allow-unlisten'].sort())
  for (const command of declared) {
    assert.equal(quickCapability.permissions.includes(allow(command)), quick.includes(command), command)
  }
})

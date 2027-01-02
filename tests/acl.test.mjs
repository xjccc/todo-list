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
const sharedEntry = ['read_smart_prefs', 'recognize_entry', 'drag_window', 'open_task_link']
const quick = ['hide_quick_entry', 'quick_link_preview', 'quick_check_chrome', 'quick_listen_links', 'quick_open_automation_settings', 'quick_entry_submit', 'quick_yunxiao_preview', 'quick_yunxiao_start', 'quick_entry_appearance', 'quick_entry_search', 'quick_entry_edit', 'quick_entry_expand']
const reminder = ['reminder_check', 'reminder_current', 'reminder_dismiss', 'play_due_effect']
const effect = ['effect_current', 'effect_finished', 'effect_cue']
const effectCapability = json('capabilities/effect.json')
const reminderCapability = json('capabilities/reminder.json')
const mainCapability = json('capabilities/default.json')
const quickCapability = json('capabilities/quick-entry.json')

test('build declares every registered command as an application ACL permission', () => {
  assert.equal(new Set(registered).size, registered.length)
  assert.equal(new Set(declared).size, declared.length)
  assert.deepEqual([...declared].sort(), [...registered].sort())
  assert.ok(read('build.rs').includes('tauri_build::try_build('))
})

test('only the four local desktop windows have capabilities', () => {
  const config = json('tauri.conf.json')
  assert.deepEqual(config.app.security.capabilities, ['default', 'quick-entry', 'reminder', 'effect'])
  assert.deepEqual(config.app.windows.map(w => w.label).sort(), ['effect','main','quick-entry','reminder'])
  assert.deepEqual(readdirSync(new URL('../src-tauri/capabilities/', import.meta.url)).sort(), ['default.json','effect.json','quick-entry.json','reminder.json'])
  for (const [cap, label] of [[mainCapability, 'main'], [quickCapability, 'quick-entry'], [reminderCapability, 'reminder'], [effectCapability,'effect']]) {
    assert.deepEqual(cap.windows, [label])
    assert.equal(cap.webviews, undefined)
    assert.equal(cap.remote, undefined)
    assert.notEqual(cap.local, false)
  }
})

test('each secondary window has only its own commands and event subscriptions', () => {
  assert.deepEqual([...mainCapability.permissions].sort(), declared.filter(c => !quick.includes(c) && !reminder.includes(c) && !effect.includes(c)).map(allow).sort())
  assert.deepEqual([...quickCapability.permissions].sort(),
    [...sharedEntry.map(allow), ...quick.map(allow), 'core:event:allow-listen','core:event:allow-unlisten'].sort())
  assert.deepEqual([...reminderCapability.permissions].sort(),
    [...reminder.map(allow), 'core:event:allow-listen','core:event:allow-unlisten'].sort())
  assert.deepEqual([...effectCapability.permissions].sort(),
    [...effect.map(allow), 'core:event:allow-listen','core:event:allow-unlisten'].sort())
  for (const command of declared) {
    assert.equal(effectCapability.permissions.includes(allow(command)), effect.includes(command), command)
    assert.equal(reminderCapability.permissions.includes(allow(command)), reminder.includes(command), command)
    assert.equal(quickCapability.permissions.includes(allow(command)), quick.includes(command) || sharedEntry.includes(command), command)
  }
})

test('only the main window can show quick entry, use the main Yunxiao commands, configure plugins or preview local session candidates', () => {
  for (const command of ['show_quick_entry', 'read_paste_worklog', 'set_paste_worklog', 'main_yunxiao_preview', 'main_yunxiao_start', 'automation_plugins', 'automation_set_plugins', 'automation_results', 'automation_history_preview', 'automation_history_delete', 'automation_resume', 'automation_login', 'automation_image_support', 'session_candidates', 'browser_reference_take', 'browser_suggest', 'browser_task_status', 'browser_task_cancel']) {
    assert.ok(registered.includes(command))
    assert.ok(mainCapability.permissions.includes(allow(command)))
    for (const secondary of [quickCapability, reminderCapability, effectCapability])
      assert.ok(!secondary.permissions.includes(allow(command)))
  }
})

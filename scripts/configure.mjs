/**
 * Add the locally built plugin to OpenCode's global config.
 *
 * Called by install.sh with PROMPT_RECALL_DIR set. Edits only:
 *   - opencode.json: adds the install directory to the `plugins` array
 *   - cli.json: moves session.rename off ctrl+r, when it is still the default
 *
 * Each file is backed up before it is changed; re-running is a no-op.
 */

import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const installDir = process.env.PROMPT_RECALL_DIR
if (!installDir) {
  console.error("PROMPT_RECALL_DIR is required")
  process.exit(1)
}

const configDir =
  process.env.PROMPT_RECALL_CONFIG_DIR ||
  path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "opencode")
const skipKeybind = process.env.PROMPT_RECALL_DISABLE_KEYBIND === "1"

fs.mkdirSync(configDir, { recursive: true })

function stamp() {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "")
}

function backup(file) {
  const copy = `${file}.bak-${stamp()}`
  fs.copyFileSync(file, copy)
  return copy
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"))
}

function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n")
}

function manualOpenCode(message) {
  console.log(`\n! ${message}`)
  console.log(`  Add this entry to the "plugins" array in ${path.join(configDir, "opencode.json")}:`)
  console.log(`    ${JSON.stringify(installDir)}`)
}

function updateOpenCode() {
  const json = path.join(configDir, "opencode.json")
  const jsonc = path.join(configDir, "opencode.jsonc")

  if (!fs.existsSync(json)) {
    if (fs.existsSync(jsonc)) {
      manualOpenCode(`${jsonc} exists; this installer only edits opencode.json`)
      return false
    }
    writeJson(json, {
      $schema: "https://opencode.ai/config.json",
      plugins: [installDir],
    })
    console.log(`Created ${json} with the plugin entry`)
    return true
  }

  let value
  try {
    value = readJson(json)
  } catch (error) {
    manualOpenCode(`could not parse ${json}: ${error.message}`)
    return false
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    manualOpenCode(`${json} is not a JSON object`)
    return false
  }

  const plugins = value.plugins === undefined ? [] : value.plugins
  if (!Array.isArray(plugins)) {
    manualOpenCode(`"plugins" in ${json} is not an array`)
    return false
  }
  const listed = plugins.some(
    (entry) =>
      entry === installDir ||
      (typeof entry === "object" && entry !== null && entry.package === installDir),
  )
  if (listed) {
    console.log(`${json} already lists the plugin`)
    return true
  }

  const copy = backup(json)
  value.plugins = [...plugins, installDir]
  writeJson(json, value)
  console.log(`Added the plugin to ${json} (backup: ${path.basename(copy)})`)
  return true
}

function updateCli() {
  if (skipKeybind) {
    console.log("Skipped the TUI rename keybind (PROMPT_RECALL_DISABLE_KEYBIND=1)")
    return
  }

  const cli = path.join(configDir, "cli.json")
  if (!fs.existsSync(cli)) {
    writeJson(cli, {
      $schema: "https://opencode.ai/v2/cli.json",
      keybinds: { "session.rename": "ctrl+shift+r" },
    })
    console.log(`Created ${cli} with session.rename on ctrl+shift+r`)
    return
  }

  let value
  try {
    value = readJson(cli)
  } catch (error) {
    console.log(`\n! Could not parse ${cli}: ${error.message}`)
    console.log('  To free ctrl+r in the TUI, set "keybinds": { "session.rename": "ctrl+shift+r" }.')
    return
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return
  const keybinds = value.keybinds === undefined ? {} : value.keybinds
  if (typeof keybinds !== "object" || keybinds === null || Array.isArray(keybinds)) return

  const current = keybinds["session.rename"]
  if (current === "ctrl+shift+r") {
    console.log(`${cli} already moves session.rename to ctrl+shift+r`)
    return
  }
  if (current !== undefined && current !== "ctrl+r") {
    console.log(`Left the custom session.rename binding in ${cli} alone`)
    return
  }

  const copy = backup(cli)
  value.keybinds = { ...keybinds, "session.rename": "ctrl+shift+r" }
  writeJson(cli, value)
  console.log(`Moved session.rename to ctrl+shift+r in ${cli} (backup: ${path.basename(copy)})`)
}

const configured = updateOpenCode()
updateCli()
if (!configured) {
  console.log("\nThe plugin is built, but its opencode.json entry still needs to be added manually.")
  process.exit(1)
}
console.log("\nRestart OpenCode (or reload its config) and verify with: opencode plugin list")

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const driver = new URL('./driver/', import.meta.url)
const run = promisify(execFile)

function installedBrowsers() {
  if (process.platform === 'win32') {
    const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]
    return roots
      .filter(Boolean)
      .flatMap(root => [
        join(root, 'Google/Chrome/Application/chrome.exe'),
        join(root, 'Microsoft/Edge/Application/msedge.exe'),
      ])
  }
  if (process.platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ]
  }
  return ['/opt/google/chrome/chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']
}

export async function launchBrowser(config, signal) {
  const { chromium } = await import(new URL('index.mjs', driver).href)
  const configured = config.executablePath || process.env.DSH_BROWSER_EXECUTABLE
  const cached = chromium.executablePath()
  let executablePath = configured || [...installedBrowsers(), cached].find(path => existsSync(path))
  if (configured && !existsSync(configured)) throw Error('Chrome executable not found: ' + configured)
  if (!executablePath) {
    if (config.autoInstall === false) throw Error('Install Chromium or configure executablePath.')
    await run(process.execPath, [fileURLToPath(new URL('cli.js', driver)), 'install', 'chromium', '--no-shell'], {
      windowsHide: true,
      timeout: 900000,
      signal,
      maxBuffer: 8 * 1024 * 1024,
    }).catch(() => {
      throw Error('Chromium download failed. Check the network or configure executablePath.')
    })
    executablePath = cached
  }
  signal.throwIfAborted()
  const env = {}
  for (const key of [
    'HOME',
    'USERPROFILE',
    'LOCALAPPDATA',
    'APPDATA',
    'PATH',
    'SystemRoot',
    'TEMP',
    'TMP',
    'TMPDIR',
    'LANG',
    'LC_ALL',
    'XDG_RUNTIME_DIR',
  ]) {
    if (process.env[key]) env[key] = process.env[key]
  }
  try {
    return await chromium.launch({
      executablePath,
      headless: true,
      chromiumSandbox: true,
      env,
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
    })
  } catch (error) {
    const missing = error.message.match(/error while loading shared libraries:[^\n]+/)
    if (missing) throw Error(missing[0])
    if (/sandbox|namespace/i.test(error.message))
      throw Error('Chromium sandbox unavailable. Check the host user and user namespace permissions.')
    throw Error('Chromium failed to start. Check executablePath and the system browser libraries.')
  }
}

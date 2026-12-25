/**
 * Compile the screen capture helper of the running platform into `native/bin` and run its self-test.
 *
 *   node packages/livechat/native/build.mjs
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { HELPER_DIR, HELPERS } from './helpers.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))
const SOURCES = { win32: ['capture.cpp'], darwin: ['capture.m', 'control.m'] }

/** Universal binary; macOS before 14 starts it and is told that the system picker is unavailable. */
function compileMac(out) {
  mkdirSync(out, { recursive: true })
  const file = join(out, HELPERS.darwin)
  const frameworks = ['AppKit', 'Carbon', 'CoreImage', 'CoreMedia', 'CoreVideo', 'ImageIO', 'ScreenCaptureKit'].flatMap(name => ['-framework', name])
  execFileSync('xcrun', [
    'clang', '-fobjc-arc', '-O2', '-Wall', '-arch', 'arm64', '-arch', 'x86_64', '-mmacosx-version-min=12.3',
    ...SOURCES.darwin.map(name => join(here, name)), ...frameworks, '-o', file,
  ], { stdio: 'inherit' })
  return file
}

function compileWindows(out) {
  const programs = process.env['ProgramFiles(x86)']
  const vswhere = join(programs, 'Microsoft Visual Studio/Installer/vswhere.exe')
  const install = execFileSync(vswhere, [
    '-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
    '-property', 'installationPath', '-utf8',
  ], { encoding: 'utf8' }).trim()
  if (!install) throw new Error('MSVC x64 build tools required')
  const version = readFileSync(join(install, 'VC/Auxiliary/Build/Microsoft.VCToolsVersion.default.txt'), 'utf8').trim()
  const vc = join(install, 'VC/Tools/MSVC', version)
  const sdk = join(programs, 'Windows Kits/10')
  const kit = readdirSync(join(sdk, 'Include')).filter(v => existsSync(join(sdk, 'Include', v, 'cppwinrt/winrt/Windows.Graphics.Capture.h')))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0]
  if (!kit) throw new Error('Windows SDK with C++/WinRT required')
  const include = ['ucrt', 'shared', 'um', 'winrt', 'cppwinrt'].map(name => '/I' + join(sdk, 'Include', kit, name))
  const libs = ['ucrt', 'um'].map(name => '/LIBPATH:' + join(sdk, 'Lib', kit, name, 'x64'))
  mkdirSync(out, { recursive: true })
  const file = join(out, HELPERS.win32)
  execFileSync(join(vc, 'bin/Hostx64/x64/cl.exe'), [
    '/nologo', '/std:c++20', '/EHsc', '/utf-8', '/MT', '/O2', '/permissive-', '/DUNICODE', '/D_UNICODE',
    '/I' + join(vc, 'include'), ...include, join(here, 'capture.cpp'), '/Fe' + file, '/link',
    '/SUBSYSTEM:WINDOWS', '/LIBPATH:' + join(vc, 'lib/x64'), ...libs, 'windowsapp.lib', 'd3d11.lib', 'user32.lib',
  ], { cwd: out, stdio: 'inherit' })
  return file
}

/** The self-test writes one record: a little-endian byte count and a JPEG. */
function selfTest(file) {
  const { status, stdout, error } = spawnSync(file, ['--self-test'])
  if (error) throw error
  // A build server may lack the system's picker.
  if (status === 3) {
    console.warn(`${file} --self-test: screen capture is unavailable on this system`)
    return
  }
  const valid = status === 0 && stdout.length > 8 && stdout.readUInt32LE(0) === stdout.length - 4
    && stdout.readUInt16BE(4) === 0xffd8 && stdout.readUInt16BE(stdout.length - 2) === 0xffd9
  if (!valid) throw new Error(`${file} --self-test failed with status ${String(status)}`)
}

/** Compile the helper of the running platform; undefined on a platform without one. */
export function compileHelper() {
  const compile = { win32: compileWindows, darwin: compileMac }[process.platform]
  if (compile === undefined) return undefined
  const file = compile(HELPER_DIR)
  selfTest(file)
  return file
}

/** Compile the helper of the running platform when it is absent or older than its source. */
export function refreshHelper() {
  if (HELPERS[process.platform] === undefined) return undefined
  const file = join(HELPER_DIR, HELPERS[process.platform])
  const changed = Math.max(...SOURCES[process.platform].map(name => statSync(join(here, name)).mtimeMs))
  return existsSync(file) && statSync(file).mtimeMs >= changed ? file : compileHelper()
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = compileHelper()
  if (file === undefined) {
    console.error(`No screen capture helper for ${process.platform}`)
    process.exit(1)
  }
  console.log(file)
}

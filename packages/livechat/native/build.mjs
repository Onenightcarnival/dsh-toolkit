import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { basename, delimiter, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
/** Capture helper of each desktop platform; the host starts it by this name. */
const BINARIES = { win32: 'dsh-screen-win32-x64.exe', darwin: 'dsh-screen-darwin' }

/** Universal binary; macOS before 14 starts it and is told that the system picker is unavailable. */
function compileMac(out) {
  mkdirSync(out, { recursive: true })
  const file = join(out, BINARIES.darwin)
  const frameworks = ['AppKit', 'CoreImage', 'CoreMedia', 'CoreVideo', 'ImageIO', 'ScreenCaptureKit'].flatMap(name => ['-framework', name])
  execFileSync('xcrun', [
    'clang', '-fobjc-arc', '-O2', '-Wall', '-Werror', '-arch', 'arm64', '-arch', 'x86_64', '-mmacosx-version-min=12.3',
    join(here, 'capture.m'), ...frameworks, '-o', file,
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
  const file = join(out, BINARIES.win32)
  execFileSync(join(vc, 'bin/Hostx64/x64/cl.exe'), [
    '/nologo', '/std:c++20', '/EHsc', '/utf-8', '/MT', '/O2', '/permissive-', '/DUNICODE', '/D_UNICODE',
    '/I' + join(vc, 'include'), ...include, join(here, 'capture.cpp'), '/Fe' + file, '/link',
    '/SUBSYSTEM:WINDOWS', '/LIBPATH:' + join(vc, 'lib/x64'), ...libs, 'windowsapp.lib', 'd3d11.lib', 'user32.lib',
  ], { cwd: out, stdio: 'inherit' })
  return file
}

/** The helper of the running platform; undefined on a platform without one. */
function compile(out) {
  return { win32: compileWindows, darwin: compileMac }[process.platform]?.(out)
}

/**
 * Put the capture helpers next to the host build: the ones `DSH_SCREEN_BINARY` lists, separated as in `PATH`,
 * or else the one compiled for the running platform.
 */
export function buildCapture(dir) {
  const listed = (process.env.DSH_SCREEN_BINARY ?? '').split(delimiter).filter(Boolean).map(file => resolve(file))
  for (const file of listed) {
    if (!Object.values(BINARIES).includes(basename(file))) throw new Error(`DSH_SCREEN_BINARY names an unknown helper: ${basename(file)}`)
  }
  const sources = listed.length > 0 ? listed : [compile(join(dir, 'dist/native'))].filter(file => file !== undefined)
  for (const source of sources) copyFileSync(source, join(dir, 'lib', basename(source)))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) compile(join(here, '../dist/native'))

import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const binary = 'dsh-screen-win32-x64.exe'

function compile(out) {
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
  const file = join(out, binary)
  execFileSync(join(vc, 'bin/Hostx64/x64/cl.exe'), [
    '/nologo', '/std:c++20', '/EHsc', '/utf-8', '/MT', '/O2', '/permissive-', '/DUNICODE', '/D_UNICODE',
    '/I' + join(vc, 'include'), ...include, join(here, 'capture.cpp'), '/Fe' + file, '/link',
    '/SUBSYSTEM:WINDOWS', '/LIBPATH:' + join(vc, 'lib/x64'), ...libs, 'windowsapp.lib', 'd3d11.lib', 'user32.lib',
  ], { cwd: out, stdio: 'inherit' })
  return file
}

export function buildCapture(dir) {
  const source = process.env.DSH_SCREEN_BINARY
    ? resolve(process.env.DSH_SCREEN_BINARY)
    : process.platform === 'win32' ? compile(join(dir, 'dist/native')) : undefined
  if (source) copyFileSync(source, join(dir, 'lib', binary))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) compile(join(here, '../dist/native'))

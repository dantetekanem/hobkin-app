import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'

const guestFolder = join(homedir(), 'Virtual Machines/Hobkin QA/Test Mac.bundle')
const files = ['Disk.img', 'AuxiliaryStorage', 'HardwareModel', 'MachineIdentifier', 'NetworkAddress']

/** Never auto-restore, share a directory with the guest or take over a running machine. */
export function requireGuest(guest = guestFolder) {
  for (const name of files) {
    const path = join(guest, name)
    const info = lstatSync(path, { throwIfNoEntry: false })
    if (!info) throw Error(`Missing ${path}. Prepare the test Mac first.`)
    if (!info.isFile() || info.nlink !== 1 || realpathSync(path) !== path) throw Error(`Refusing a link or special file: ${path}`)
  }
  const check = spawnSync('/usr/sbin/lsof', ['-t', join(guest, 'Disk.img'), join(guest, 'AuxiliaryStorage')], { encoding: 'utf8' })
  if (check.error || check.status !== 1 || check.stdout || check.stderr) {
    throw Error('Cannot confirm that Test Mac is shut down. Shut down the guest before running QA.')
  }
}

const plist = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>${body}</dict></plist>`

/** A dedicated viewer is built alongside each disc. The ordinary launcher and clean restore point stay untouched. */
export function openTestMac(
  { folder, dmg, sha256 }: { folder: string; dmg: string; sha256: string },
  run: (command: string, args: string[]) => string,
) {
  const media = join(folder, 'Hobkin QA.iso')
  const input = join(folder, 'disc')
  mkdirSync(input, { mode: 0o700 })
  try {
    const copy = join(input, basename(dmg))
    copyFileSync(dmg, copy)
    if (createHash('sha256').update(readFileSync(copy)).digest('hex') !== sha256) throw Error('The installer changed after verification.')
    run('hdiutil', ['makehybrid', '-quiet', '-iso', '-hfs', '-default-volume-name', 'Hobkin QA', '-o', media, input])
    chmodSync(media, 0o400)
  } finally {
    rmSync(input, { recursive: true })
  }
  const viewer = join(folder, 'Hobkin Test Mac.app')
  const contents = join(viewer, 'Contents')
  const binary = join(contents, 'MacOS/TestMac')
  mkdirSync(join(contents, 'MacOS'), { recursive: true })
  writeFileSync(join(contents, 'Info.plist'), plist(`
    <key>CFBundleExecutable</key><string>TestMac</string>
    <key>CFBundleName</key><string>Hobkin Test Mac</string>
    <key>CFBundleIdentifier</key><string>local.hobkin.qa.InstallerMac</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleVersion</key><string>1</string>
    <key>NSPrincipalClass</key><string>NSApplication</string>`))
  const entitlements = join(folder, 'virtualization.plist')
  writeFileSync(entitlements, plist('<key>com.apple.security.virtualization</key><true/>'))
  run('xcrun', ['swiftc', '-swift-version', '6', '-parse-as-library', join(import.meta.dirname, 'TestMac.swift'), '-o', binary])
  run('codesign', ['--force', '-s', '-', '--entitlements', entitlements, viewer])
  run('codesign', ['--verify', '--strict', '--deep', viewer])
  rmSync(entitlements)
  requireGuest()
  const log = join(folder, 'viewer.log')
  writeFileSync(log, '', { flag: 'wx', mode: 0o600 })
  run('open', ['-g', '--stdout', log, '--stderr', log, viewer])
  console.log('Opening Test Mac. In the guest, open Finder → Hobkin QA and double-click the DMG.')
}

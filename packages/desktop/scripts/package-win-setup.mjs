import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { repo, version } from './stage.mjs';

const {
  values: { out: outArg, 'dry-run': dryRun },
} = parseArgs({
  options: {
    out: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
  },
});

if (!dryRun && process.platform !== 'win32')
  throw Error('Run on Windows (e.g. GitHub Actions windows-latest) or pass --dry-run');

const outDir = resolve(outArg || join(repo, 'packages/desktop/release'));
mkdirSync(outDir, { recursive: true });
const exeName = `SpecPilot-Setup-${version}-Windows-x64.exe`;
const exePath = join(outDir, exeName);
const shaPath = `${exePath}.sha256`;

function findMakensis() {
  for (const candidate of [
    'makensis',
    'C:\\Program Files (x86)\\NSIS\\makensis.exe',
    'C:\\Program Files\\NSIS\\makensis.exe',
  ]) {
    if (candidate.includes('\\') && !existsSync(candidate)) continue;
    const probe = spawnSync(candidate, ['/VERSION'], { encoding: 'utf8' });
    if (probe.status === 0) return candidate;
  }
  throw Error('NSIS makensis not found. Install NSIS or run on windows-latest.');
}

function nsisEscape(p) {
  return p.replaceAll('"', '$\\"');
}

export function renderNsi({ sourceDir, outputExe, appVersion }) {
  const src = nsisEscape(sourceDir);
  const out = nsisEscape(outputExe);
  const uninstallKey = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\SpecPilot';
  return `!include "MUI2.nsh"
Unicode True
Name "SpecPilot ${appVersion}"
OutFile "${out}"
InstallDir "$LOCALAPPDATA\\Programs\\SpecPilot"
InstallDirRegKey HKCU "${uninstallKey}" "InstallLocation"
RequestExecutionLevel user
SetCompressor /SOLID lzma

!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\\SpecPilot.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Launch SpecPilot"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

Section "SpecPilot"
  SetOutPath "$INSTDIR"
  ; Gracefully stop any running SpecPilot thin client before replacing binaries.
  nsExec::ExecToLog 'taskkill /IM SpecPilot.exe /T'
  Sleep 800
  nsExec::ExecToLog 'taskkill /F /IM SpecPilot.exe /T'
  Sleep 400

  File /r "${src}\\*.*"

  CreateDirectory "$SMPROGRAMS\\SpecPilot"
  CreateShortcut "$SMPROGRAMS\\SpecPilot\\SpecPilot.lnk" "$INSTDIR\\SpecPilot.exe"
  CreateShortcut "$DESKTOP\\SpecPilot.lnk" "$INSTDIR\\SpecPilot.exe"

  WriteUninstaller "$INSTDIR\\Uninstall.exe"
  WriteRegStr HKCU "${uninstallKey}" "DisplayName" "SpecPilot"
  WriteRegStr HKCU "${uninstallKey}" "DisplayVersion" "${appVersion}"
  WriteRegStr HKCU "${uninstallKey}" "Publisher" "SpecPilot"
  WriteRegStr HKCU "${uninstallKey}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${uninstallKey}" "UninstallString" '"$INSTDIR\\Uninstall.exe"'
  WriteRegDWORD HKCU "${uninstallKey}" "NoModify" 1
  WriteRegDWORD HKCU "${uninstallKey}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  nsExec::ExecToLog 'taskkill /F /IM SpecPilot.exe /T'
  Sleep 400
  Delete "$DESKTOP\\SpecPilot.lnk"
  Delete "$SMPROGRAMS\\SpecPilot\\SpecPilot.lnk"
  RMDir "$SMPROGRAMS\\SpecPilot"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "${uninstallKey}"
SectionEnd
`;
}

const work = mkdtempSync(join(tmpdir(), 'specpilot-win-setup-'));
try {
  const stageRoot = join(work, 'staged');
  const scriptPath = join(work, 'installer.nsi');
  if (dryRun) {
    const sampleNsi = renderNsi({
      sourceDir: join(stageRoot, `specpilot-win-thin-v${version}-x64`),
      outputExe: exePath,
      appVersion: version,
    });
    writeFileSync(scriptPath, sampleNsi, 'utf8');
    console.log({ dryRun: true, version, exeName, nsiBytes: Buffer.byteLength(sampleNsi) });
  } else {
    execFileSync(
      process.execPath,
      [join(repo, 'packages/desktop/scripts/package-thin.mjs'), '--target', 'win-thin'],
      {
        cwd: repo,
        stdio: 'inherit',
        env: { ...process.env, SPECPILOT_OUT: stageRoot },
      },
    );
    const sourceDir = join(stageRoot, `specpilot-win-thin-v${version}-x64`);
    if (!existsSync(join(sourceDir, 'SpecPilot.exe')))
      throw Error('Missing staged SpecPilot.exe at ' + sourceDir);
    writeFileSync(
      scriptPath,
      renderNsi({ sourceDir, outputExe: exePath, appVersion: version }),
      'utf8',
    );
    const makensis = findMakensis();
    execFileSync(makensis, ['/V2', scriptPath], { stdio: 'inherit' });
    if (!existsSync(exePath)) throw Error('Installer output missing: ' + exePath);
    const digest = createHash('sha256').update(readFileSync(exePath)).digest('hex');
    writeFileSync(shaPath, `${digest}  ${exeName}\n`, 'utf8');
    console.log({ exePath, shaPath, sha256: digest });
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

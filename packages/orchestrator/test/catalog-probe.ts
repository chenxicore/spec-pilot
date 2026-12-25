import { writeFileSync, realpathSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { findExecutable } from '@specpilot/core-runtime';
import assert from 'node:assert/strict';

// Never allow a dependency on a global npm, credentials or a public registry.
export function offlineCatalog(base: string) {
  const cli =
    '#!' +
    process.execPath +
    '\n' +
    `if(process.argv[2]==='--version'){console.log("1.2.3");process.exit(0)}
 console.log("HOSTED_READY",process.cwd(),process.argv.slice(2).join(" "));
 require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 if(line==="write"){require("node:fs").writeFileSync("hosted.txt","PTY_FILE_OK");console.log("PTY_WRITE_OK")}
 if(line==="pwd")console.log("DIR:",process.cwd());
 });`;
  const npm = join(base, 'npm');
  writeFileSync(
    npm,
    '#!' +
      process.execPath +
      '\n' +
      `const fs=require('node:fs');
 if(!/^install -g @google\\/gemini-cli(@latest)?$/.test(process.argv.slice(2).join(" ")))process.exit(2);
 if(process.env.npm_config_userconfig!==process.cwd()+"/empty")process.exit(3);
 console.log("OFFLINE",process.argv.slice(2).join(" "));
 console.log('sk-'+'a'.repeat(38));
 if(fs.existsSync(__dirname+"/hold"))setTimeout(()=>process.exit(4),60000);
 else setTimeout(()=>fs.writeFileSync(__dirname+"/gemini",${JSON.stringify(cli)},{mode:0o700}),700);`,
    { mode: 0o700 },
  );
  const env = [base, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(delimiter);
  const old = process.env.PATH;
  try {
    process.env.PATH = env;
    assert.equal(findExecutable('npm'), realpathSync(npm));
    assert.equal(findExecutable('gemini'), undefined);
  } finally {
    process.env.PATH = old;
  }
  return env;
}

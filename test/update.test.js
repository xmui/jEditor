// Updating the Windows app, read from the source: what the installer does
// about a jEditor that's still running (installer/jEditor.iss), and what
// jEditor does before it starts one (src/). The real thing runs on Windows in
// CI: scripts/install-test.ps1 (a stuck jEditor) and scripts/smoke-test.ps1
// (nothing left running once it closes).
//
//   node test/update.test.js

const fs = require('fs');
const path = require('path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
let failed = 0;
const check = (name, ok, detail = '') => {
    console.log(`${ok ? '  ok  ' : 'FAIL  '}${name}${ok || !detail ? '' : ': ' + detail}`);
    if (!ok) failed++;
};
// Steps in this order, each there
const inOrder = (text, steps) => {
    let at = -1;
    for (const s of steps) {
        const next = text.indexOf(s, at + 1);
        if (next < 0) return `no "${s}" after the step before it`;
        at = next;
    }
    return '';
};

console.log('update: the installer');
const iss = read('installer/jEditor.iss');
const code = iss.slice(iss.indexOf('[Code]')).replace(/^\s*\/\/.*$/gm, '');
const routine = (name) => (new RegExp(`^(?:function|procedure) ${name}\\b[\\s\\S]*?^end;`, 'm').exec(code) || [''])[0];
const prepare = routine('PrepareToInstall');
let why = inOrder(prepare, ['WaitForFiles(Dir, 10)', 'CloseJEditor(Dir, False)', 'WaitForFiles(Dir, 110)', 'CloseJEditor(Dir, True)', 'WaitForFiles(Dir, 10)', 'MoveAside(', 'Result := \'Another']);
check('it waits a minute, asking first, then ends jEditor, then moves its files aside, before giving up', !why, why);
check('it never ends a process\'s children (the setup is jEditor\'s)', !/taskkill[^\n]*\/T\b|'[^'\n]*\/T\b[^'\n]*'/i.test(code));
check('only jEditors running from its own folder are ended', /CompareText\(Copy\(Path, 1, Length\(Dir\) \+ 1\), Dir \+ '\\'\) = 0 then\s+TaskKill/.test(routine('CloseJEditor')));
check('a quiet update isn\'t given up on before that (InitializeSetup)', /Result := WizardSilent or/.test(routine('InitializeSetup')));
why = inOrder(routine('DeinitializeSetup'), ['if Installed then exit', 'RestoreAside', 'Relaunch()', '--update-failed']);
check('one that fails puts the files back and opens jEditor to say so', !why, why);
check('it stays a per-user install, with no admin', /^PrivilegesRequired=lowest$/m.test(iss));
check('other programs on its files are closed; Windows opens nothing again itself', /^CloseApplications=force$/m.test(iss) && /^RestartApplications=no$/m.test(iss));

console.log('update: jEditor');
const main = read('src/MainForm.cs');
const install = main.slice(main.indexOf('case "installUpdate":'));
why = inOrder(install, ['DownloadAsync', 'AppWindows.Working', 'AppWindows.MayCloseAsync()', 'Quit.OthersAsync()', 'Updater.Install(', 'Finish(0)']);
check('every window and every other jEditor is settled before the setup starts', !why, why);
why = inOrder(read('src/AppWindows.cs'), ['void CloseAll(', 'CloseNow()', 'Quit.Within(']);
check('closing every window has a time limit', !why, why);
why = inOrder(read('src/Program.cs'), ['AppWindows.Run(', 'Quit.Now(']);
check('jEditor ends its own process once its windows are closed', !why, why);

console.log(failed ? `\n${failed} update check(s) failed` : '\nAll update checks passed');
process.exit(failed ? 1 : 0);

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ManagedToolBoundary } from '../packages/piagent-core/managed/tool-boundary.mjs';
import { TsDiagnostics } from '../packages/piagent-core/managed/ts-diagnostics.mjs';
import { languageDiagnostics } from '../packages/piagent-core/managed/language-diagnostics.mjs';
import { piSdkRoot } from './helpers/pi-sdk.mjs';

// Go, Python and Java errors of a file right after the agent changes it.
const sdkRoot = piSdkRoot();
const has = (command, args) => spawnSync(command, args, { stdio: 'ignore' }).status === 0;
const sandbox = process.platform === 'darwin' && fs.existsSync(sdkRoot);
const folder = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'managed-lang-')));
const put = (base, file, text) => { fs.mkdirSync(path.dirname(path.join(base, file)), { recursive: true }); fs.writeFileSync(path.join(base, file), text); };

test('Go: a compile error and the caller a change broke are reported from the sandbox', { skip: !sandbox || !has('go', ['version']), timeout: 180000 }, async () => {
  const base = folder(), boundary = new ManagedToolBoundary({ cwd: base, sdkRoot, protectedRoots: [], proxyPorts: [] }), diagnostics = new TsDiagnostics(boundary, { timeout: 90000 });
  try {
    put(base, 'svc/go.mod', 'module example.com/svc\n\ngo 1.21\n');
    put(base, 'svc/price/price.go', 'package price\n\nfunc Total(a int) int { return a }\n');
    put(base, 'svc/price/use.go', 'package price\n\nvar Sum = Total(1)\n');
    assert.equal(await diagnostics.check('svc/price/price.go'), '');
    put(base, 'svc/price/price.go', 'package price\n\nfunc Total(a, b int) int { return a + c }\n');
    const note = await diagnostics.check('svc/price/price.go');
    assert.match(note, /^\n\[go vet\] \d error\(s\) in /);
    assert.match(note, /svc\/price\/(price\.go:3:\d+ undefined: c|use\.go:3:\d+ not enough arguments)/);
    // A dependency this machine does not have is not the edit's error.
    put(base, 'svc/price/price.go', 'package price\n\nimport _ "example.org/nowhere/lib"\n\nfunc Total(a int) int { return a }\n');
    assert.equal(await diagnostics.check('svc/price/price.go'), '');
  } finally { diagnostics.dispose(); await boundary.dispose(); fs.rmSync(base, { recursive: true, force: true }); }
});

test('Python: a syntax error is reported, a correct file is not', { skip: !sandbox || !has('python3', ['--version']), timeout: 120000 }, async () => {
  const base = folder(), boundary = new ManagedToolBoundary({ cwd: base, sdkRoot, protectedRoots: [], proxyPorts: [] }), diagnostics = new TsDiagnostics(boundary, { timeout: 60000 });
  try {
    put(base, 'app.py', 'def total(a):\n    return a\n');
    assert.equal(await diagnostics.check('app.py'), '');
    put(base, 'app.py', 'def total(a)\n    return a\n');
    assert.match(await diagnostics.check('app.py'), /^\n\[python\] 1 error\(s\) in app\.py after this change:\napp\.py:1:\d+ /);
    assert.equal(fs.existsSync(path.join(base, '__pycache__')), false, 'the check leaves nothing in the project');
  } finally { diagnostics.dispose(); await boundary.dispose(); fs.rmSync(base, { recursive: true, force: true }); }
});

test("Python: the project's own ruff reports undefined names", { skip: process.platform === 'win32' }, () => {
  const base = folder();
  try {
    put(base, 'app.py', 'print(totl)\n'); put(base, '.venv/bin/ruff', "#!/bin/sh\necho 'app.py:1:7: F821 Undefined name `totl`'\nexit 1\n");
    fs.chmodSync(path.join(base, '.venv/bin/ruff'), 0o755);
    assert.deepEqual(languageDiagnostics(base, path.join(base, 'app.py')), { tool: 'ruff', diagnostics: [{ file: 'app.py', line: 1, column: 7, message: 'F821 Undefined name `totl`' }] });
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('Java: a syntax error is reported; an unknown type is left to the build', { skip: !has('javac', ['-version']), timeout: 120000 }, () => {
  const base = folder();
  try {
    put(base, 'src/A.java', 'package a;\nimport org.nowhere.B;\nclass A { B b; int f() { return 1; } }\n');
    assert.deepEqual(languageDiagnostics(base, path.join(base, 'src/A.java')).diagnostics, []);
    put(base, 'src/A.java', 'package a;\nclass A {\n  int f() { return 1 }\n}\n');
    const { tool, diagnostics } = languageDiagnostics(base, path.join(base, 'src/A.java'));
    assert.equal(tool, 'javac, syntax only'); assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0].line, 3); assert.match(diagnostics[0].message, /';' expected/);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

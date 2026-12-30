// Go, Python and Java errors right after a change, beside TypeScript's
// (ts-diagnostics-server.mjs runs both, inside the command sandbox, without
// network). Each language uses what the project or the machine already has and
// stays quiet when that is missing: a dependency that is not downloaded or a
// missing toolchain is not the edit's error.
//   Go      go vet on the file's package, tests included: compile errors and
//           wrong format calls (vet's other findings may be older than the edit).
//   Python  the project's own ruff (errors only), else the syntax.
//   Java    the syntax only: types need the build's class path, which the
//           repository checks at the end of the turn have.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const LANGUAGE_EXTENSIONS = new Set(['.go', '.py', '.java']);
const TIMEOUT = 25_000;
const inside = (root, file) => { const relative = path.relative(root, file); return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative)); };
function run(command, args, options = {}) {
  try { return { ok: true, output: execFileSync(command, args, { encoding: 'utf8', timeout: TIMEOUT, maxBuffer: 8 << 20, stdio: ['ignore', 'pipe', 'pipe'], ...options }) }; }
  catch (error) { return { ok: false, missing: error.code === 'ENOENT', output: `${error.stdout ?? ''}\n${error.stderr ?? ''}` }; }
}
// The nearest folder up to the project that holds one of `names`.
function above(cwd, file, names) {
  for (let dir = path.dirname(file); inside(cwd, dir); dir = path.dirname(dir)) {
    for (const name of names) if (fs.existsSync(path.join(dir, name))) return { dir, name };
    if (dir === cwd) break;
  }
  return null;
}
// "file:line:column: message" lines, relative to `base`.
function located(output, base, cwd) {
  const found = [];
  for (const line of output.split('\n')) {
    const match = /^(?:vet: )?(.+?):(\d+):(\d+):? (.*)$/.exec(line.trim());
    if (match) found.push({ file: path.relative(cwd, path.resolve(base, match[1])), line: Number(match[2]), column: Number(match[3]), message: match[4].slice(0, 400) });
  }
  return found;
}

function go(cwd, file) {
  const module = above(cwd, file, ['go.mod']);
  if (!module) return { reason: 'no-module' };
  const target = `./${path.relative(module.dir, path.dirname(file))}`;
  const { ok, missing, output } = run('go', ['vet', '-printf', target], { cwd: module.dir });
  if (ok || missing) return { tool: 'go vet', diagnostics: [] };
  // An import that is not on this machine hides the real errors behind it.
  if (/no required module provides|cannot find module|missing go\.sum entry|dial tcp|module lookup disabled|toolchain not available/.test(output)) return { reason: 'dependencies-missing' };
  return { tool: 'go vet', diagnostics: located(output, module.dir, cwd) };
}

function python(cwd, file) {
  const environment = above(cwd, file, ['.venv/bin/ruff', 'venv/bin/ruff']);
  if (environment) {
    const { output } = run(path.join(environment.dir, environment.name), ['check', '--no-cache', '--no-fix', '--output-format', 'concise', '--select', 'E9,F63,F7,F82', file], { cwd: environment.dir });
    return { tool: 'ruff', diagnostics: located(output, environment.dir, cwd) };
  }
  const own = above(cwd, file, ['.venv/bin/python', 'venv/bin/python']);
  const script = 'import sys\ntry: compile(open(sys.argv[1], "rb").read(), sys.argv[1], "exec", dont_inherit=True)\nexcept SyntaxError as e: print("%s:%d:%d: %s" % (sys.argv[1], e.lineno or 1, e.offset or 1, e.msg))';
  const { output } = run(own ? path.join(own.dir, own.name) : 'python3', ['-I', '-W', 'ignore', '-c', script, file], { cwd });
  return { tool: 'python', diagnostics: located(output, cwd, cwd) };
}

const JAVA = `import javax.tools.*; import java.util.*; import java.nio.file.*; import com.sun.source.util.JavacTask;
public class PiagentSyntax { public static void main(String[] a) throws Exception {
  JavaCompiler c = ToolProvider.getSystemJavaCompiler(); if (c == null) return;
  DiagnosticCollector<JavaFileObject> d = new DiagnosticCollector<>();
  StandardJavaFileManager m = c.getStandardFileManager(d, null, null);
  ((JavacTask) c.getTask(null, m, d, List.of("-proc:none"), null, m.getJavaFileObjects(a[0]))).parse().forEach(u -> {});
  for (Diagnostic<?> x : d.getDiagnostics()) if (x.getKind() == Diagnostic.Kind.ERROR)
    System.out.println(a[0] + ":" + x.getLineNumber() + ":" + x.getColumnNumber() + ": " + x.getMessage(Locale.ENGLISH).replace('\\n', ' '));
} }`;
let javaSource = null;
function java(cwd, file) {
  if (!javaSource || !fs.existsSync(javaSource)) {
    javaSource = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'piagent-java-')), 'PiagentSyntax.java');
    fs.writeFileSync(javaSource, JAVA);
  }
  const command = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin/java') : 'java';
  const { ok, output } = run(command, ['-Xshare:auto', '-XX:TieredStopAtLevel=1', javaSource, file], { cwd });
  return ok ? { tool: 'javac, syntax only', diagnostics: located(output, cwd, cwd) } : { reason: 'no-jdk' };
}

const CHECKS = { '.go': go, '.py': python, '.java': java };
// The errors of one file; an error elsewhere in its package (a caller the
// change broke) names its own file.
export const languageDiagnostics = (cwd, file) => CHECKS[path.extname(file)](cwd, file);

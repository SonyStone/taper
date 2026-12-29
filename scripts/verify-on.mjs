import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Runs `pnpm verify` on another machine, on exactly the files of this checkout: uncommitted and new ones too, without
 * ignored ones. Arguments go to `pnpm verify`; the exit code is its own.
 *
 *   TAPER_VERIFY_HOST=user@host PAINT_E2E_WORKERS=4 pnpm verify:on change
 *
 * `PAINT_E2E_WORKERS` sets how many browsers run tests at once there, one by default. The host needs SSH access without
 * a prompt, git, Node, pnpm and, for browser tests, Chrome and a graphics card. Each checkout keeps one of its own
 * there, in `~/.cache/taper-verify`, with its installed packages; every run overwrites it. Logs come back into
 * `apps/studio/test-results/remote`.
 *
 * With Bubblewrap (`bwrap`) on the host, the checks run in a network of their own that holds only the loopback. Chrome
 * drops the requests of a loading page with `ERR_NETWORK_CHANGED` whenever a network interface of the machine comes or
 * goes, as with every container another project starts there.
 */
const root = resolve(fileURLToPath(import.meta.url), '../..');
const host = process.env.TAPER_VERIFY_HOST;
if (!host) {
  console.error('Set TAPER_VERIFY_HOST to the SSH address of the machine to run on, such as user@host.');
  process.exit(1);
}

const args = process.argv.slice(2);
const workers = process.env.PAINT_E2E_WORKERS ?? '1';
const unsafe = [...args, workers].find((argument) => !/^[\w./=:,@-]+$/.test(argument));
if (unsafe !== undefined) {
  console.error(`Cannot pass ${JSON.stringify(unsafe)} to a remote shell.`);
  process.exit(1);
}

const directory = `.cache/taper-verify/${root.replace(/[^\w-]+/g, '-').replace(/^-/, '')}`;
const head = git('rev-parse', 'HEAD');
const files = snapshot(head);
ssh(`git init -q ${directory}`);
const base = git('rev-parse', 'main');
git('push', '-q', '--force', `${host}:${directory}`, `${files}:refs/verify/files`, `${head}:refs/verify/head`, `${base}:refs/verify/main`);

// The files of the snapshot over the commit it was made on, so that the affected checks see the same changes there.
const status = run(
  [
    `cd ${directory}`,
    'git checkout -q -f --detach refs/verify/files',
    'git clean -q -f -d',
    'git update-ref refs/heads/main refs/verify/main',
    'git reset -q refs/verify/head',
    'pnpm install --frozen-lockfile --silent',
    'if command -v bwrap >/dev/null; then own="bwrap --dev-bind / / --unshare-net --die-with-parent"; else echo "No bwrap: a change of network can fail browser tests."; fi',
    `PAINT_E2E_WORKERS=${workers} $own pnpm -s verify ${args.join(' ')}`
  ].join(' && ')
);
const results = join(root, 'apps/studio/test-results/remote');
rmSync(results, { recursive: true, force: true });
spawnSync('scp', ['-q', '-r', `${host}:${directory}/apps/studio/test-results`, results], { stdio: 'inherit' });
console.log(`Logs: ${results}`);
process.exitCode = status;

/** A commit of every file git does not ignore, on `parent`, that leaves the index and the branch alone. */
function snapshot(parent) {
  const temporary = mkdtempSync(join(tmpdir(), 'taper-verify-'));
  try {
    const index = join(temporary, 'index');
    copyFileSync(resolve(root, git('rev-parse', '--git-path', 'index')), index);
    const env = { ...process.env, GIT_INDEX_FILE: index };
    git.call({ env }, 'add', '-A');
    const tree = git.call({ env }, 'write-tree');
    return git('commit-tree', tree, '-p', parent, '-m', 'Files to verify');
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

function git(...command) {
  return execFileSync('git', command, { cwd: root, encoding: 'utf8', env: this?.env ?? process.env }).trim();
}

/** Runs `command` in a login shell there, where Node and pnpm are on the path; returns its exit code. */
function run(command) {
  const { status } = spawnSync('ssh', ['-o', 'BatchMode=yes', host, `bash -lc '${command}'`], { stdio: 'inherit' });
  return status ?? 1;
}

function ssh(command) {
  if (run(command) !== 0) {
    throw new Error(`${host} could not run: ${command}`);
  }
}

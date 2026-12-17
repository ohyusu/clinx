// Invoked once by the bounded execution bridge. No enumeration, installation or arbitrary shell scripts.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { bytesHash, digest, ensure, Fault } from '../identity.js';
import { Workload, readTrace, verifyInventory } from './protocol.js';
import { readBounded } from '../evidence.js';

let started = false;
async function collect() {
  const job = Workload.parse(JSON.parse(readFileSync(0, 'utf8')));
  const { plan } = job;
  ensure(
    bytesHash(await readBounded(plan.adb, 128 * 1024 * 1024)) === job.adbHash,
    'DRIFT',
    'ADB executable changed',
  );
  const deadline = Date.now() + plan.timeoutMs;
  function adb(...args: string[]) {
    const budget = deadline - Date.now();
    ensure(budget > 0, 'TIMEOUT', 'ADB observation budget exhausted');
    const result = spawnSync(
      plan.adb,
      ['-H', '127.0.0.1', '-P', '5037', '-s', plan.serial, ...args],
      {
        shell: false,
        timeout: budget,
        killSignal: 'SIGKILL',
        maxBuffer: 1024 * 1024,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          HOME: process.env.HOME,
          PATH: process.env.PATH,
          TMPDIR: process.env.TMPDIR,
          LANG: 'C',
        },
      },
    );
    ensure(!result.error && result.status === 0, 'ADB_FAILED', 'ADB operation did not complete');
    return result.stdout.trim();
  }
  function installed(packageName: string) {
    const paths = adb('shell', 'pm', 'path', '--user', '0', packageName);
    const path = /^package:(\/data\/app\/[A-Za-z0-9_.=~+\/-]+\/base\.apk)$/.exec(paths)?.[1];
    ensure(
      path && !path.split('/').includes('..'),
      'PACKAGE_UNAVAILABLE',
      'One readable base APK is required',
    );
    const checksum = adb('shell', 'sha256sum', path);
    const sha = checksum.slice(0, 64);
    ensure(
      /^[a-f0-9]{64}$/.test(sha) && checksum.slice(64).trim() === path,
      'DIGEST_UNAVAILABLE',
      'Cannot verify APK bytes',
    );
    return { sha, pathHash: bytesHash(path) };
  }
  function snapshot() {
    ensure(
      adb('get-state') === 'device' && adb('get-serialno') === plan.serial,
      'WRONG_DEVICE',
      'Requested Android device unavailable',
    );
    const fingerprint = adb('shell', 'getprop', 'ro.build.fingerprint');
    const fingerprintHash = bytesHash(fingerprint);
    ensure(fingerprint.length > 0, 'WRONG_DEVICE', 'Device image identity unavailable');
    const emulator =
      adb('shell', 'getprop', 'ro.kernel.qemu') === '1' ||
      adb('shell', 'getprop', 'ro.boot.qemu') === '1' ||
      /^emulator-/i.test(plan.serial) ||
      /sdk_gphone|emulator/i.test(fingerprint);
    if (plan.kind === 'hardware') {
      ensure(!emulator, 'WRONG_DEVICE', 'Emulator indicators conflict with hardware enrollment');
      verifyInventory(job, fingerprintHash);
    } else ensure(emulator, 'WRONG_DEVICE', 'Emulator identity not confirmed');
    const boot = adb('shell', 'cat', '/proc/sys/kernel/random/boot_id');
    ensure(/^[0-9a-f-]{36}$/.test(boot), 'UNKNOWN_BOOT', 'Cannot pin Android boot identity');
    const application = installed(plan.app),
      tests = installed(plan.testApp);
    ensure(
      application.sha === job.apk && tests.sha === plan.testApk,
      'WRONG_BUILD',
      'Application or test APK differs from the reviewed target',
    );
    const binding =
      'instrumentation:' + plan.testApp + '/' + plan.runner + ' (target=' + plan.app + ')';
    ensure(
      adb('shell', 'pm', 'list', 'instrumentation', plan.app).split(/\r?\n/).includes(binding),
      'WRONG_TEST',
      'Instrumentation target differs',
    );
    return { fingerprintHash, instance: digest({ boot, application, tests }) };
  }
  const before = snapshot();
  const run = randomUUID();
  started = true;
  const raw = adb(
    'shell',
    'am',
    'instrument',
    '--user',
    '0',
    '-w',
    '-r',
    '-e',
    'class',
    plan.testClass,
    '-e',
    'clinxRun',
    run,
    '-e',
    'clinxCheck',
    plan.check,
    plan.testApp + '/' + plan.runner,
  );
  const trace = readTrace(raw);
  const after = snapshot();
  ensure(
    digest(before) === digest(after),
    'DRIFT',
    'Device, boot, image or application changed during the run',
  );
  return {
    ...after,
    run,
    trace,
    kind: plan.kind,
    deviceHash: bytesHash(plan.serial),
    apk: job.apk,
    testApk: plan.testApk,
    reportHash: bytesHash(raw),
    reportedAt: Date.now(),
  };
}
try {
  process.stdout.write(JSON.stringify(await collect()));
} catch (error) {
  process.stderr.write(
    error instanceof Fault
      ? error.message
      : 'Android observation incomplete. Inspect the device and test runner.',
  );
  // Only a failed preflight is known to have skipped instrumentation.
  process.exitCode = started ? 1 : 75;
}

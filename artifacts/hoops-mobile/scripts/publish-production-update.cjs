const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const {
  MOBILE_ROOT,
  parseReleaseOptions,
  appConfigForOtaRuntime,
  prepareProductionUpdate,
} = require('./production-update-guard.cjs');

function withTemporaryOtaRuntime(configPath, runtimeVersion, run) {
  const original = fs.readFileSync(configPath, 'utf8');
  const originalConfig = JSON.parse(original);
  const otaConfig = appConfigForOtaRuntime(originalConfig, runtimeVersion);
  let restored = false;
  const restore = () => {
    if (restored) return;
    fs.writeFileSync(configPath, original);
    restored = true;
  };
  const onExit = () => restore();
  const onSignal = (signal) => {
    restore();
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };

  process.once('exit', onExit);
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    fs.writeFileSync(configPath, `${JSON.stringify(otaConfig, null, 2)}\n`);
    return run();
  } finally {
    restore();
    process.removeListener('exit', onExit);
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
  }
}

async function main({
  prepare = prepareProductionUpdate,
  spawn = spawnSync,
  dryRun = false,
  runtimeVersion,
  platform = 'all',
  configPath = path.join(MOBILE_ROOT, 'app.json'),
} = {}) {
  try {
    const { env, runtimeVersion: targetRuntime } = await prepare({ runtimeVersion });
    if (dryRun) {
      console.log('Guard only: nothing published.');
      return 0;
    }
    console.log(`Sending to: ${platform === 'all' ? 'Android and iPhone' : platform === 'android' ? 'Android only' : 'iPhone only'}.`);
    console.log(`Temporarily targeting OTA runtime ${targetRuntime}; restoring native build runtime afterward.`);
    const result = withTemporaryOtaRuntime(configPath, targetRuntime, () => spawn(
      'pnpm',
      [
        'dlx',
        'eas-cli@latest',
        'update',
        '--channel',
        'production',
        '--environment',
        'production',
        '--platform',
        platform,
        '--message',
        process.env.MESSAGE || 'production release',
      ],
      {
        cwd: MOBILE_ROOT,
        env,
        stdio: 'inherit',
      },
    ));
    return result.status ?? 1;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}
if (require.main === module) {
  try {
    main(parseReleaseOptions(process.argv.slice(2))).then(code => { process.exitCode = code; });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
module.exports = { main, withTemporaryOtaRuntime };
const { spawnSync } = require('node:child_process');
const { MOBILE_ROOT, prepareProductionUpdate } = require('./production-update-guard.cjs');

async function main({ prepare = prepareProductionUpdate, spawn = spawnSync, dryRun = false } = {}) {
  try {
    const { env } = await prepare();
    if (dryRun) {
      console.log('Guard only: nothing published.');
      return 0;
    }
    const result = spawn(
  'pnpm',
  [
    'dlx',
    'eas-cli@latest',
    'update',
    '--channel',
    'production',
    '--environment',
    'production',
    '--message',
    process.env.MESSAGE || 'production release',
  ],
  {
    cwd: MOBILE_ROOT,
    env,
    stdio: 'inherit',
  },
);
    return result.status ?? 1;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}
if (require.main === module) {
  main({ dryRun: process.argv.includes('--dry-run') }).then(code => { process.exitCode = code; });
}
module.exports = { main };
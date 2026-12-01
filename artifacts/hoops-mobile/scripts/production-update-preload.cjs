// Loaded only by the guarded release's Node subprocesses, never by the app.
// EAS re-fetches remote variables before exporting. Validate that final child
// environment too, rather than trusting only our earlier network snapshot.
const fs = require('node:fs');
const path = require('node:path');
const { MOBILE_ROOT, REQUIRED, KEY, RUNTIME_ENV, assertProductionEnvironment } = require('./production-update-guard.cjs');
assertProductionEnvironment(process.env, JSON.parse(fs.readFileSync(path.join(MOBILE_ROOT, 'app.json'), 'utf8')));
if (process.env.EXPO_NO_DOTENV !== '1') throw new Error('Production guard stopped: dotenv must remain disabled.');
const original = process.env;
const locked = Object.fromEntries([...Object.keys(REQUIRED), KEY, RUNTIME_ENV, 'EXPO_NO_DOTENV', 'NODE_OPTIONS'].map(name => [name, original[name]]));
// Also inspect explicit subprocess env objects. EAS passes its re-fetched
// variables as extraEnv to the exporter rather than necessarily mutating env.
const childProcess = require('node:child_process');
for (const operation of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'fork']) {
  const run = childProcess[operation];
  childProcess[operation] = function (...args) {
    const options = args.find(arg => arg && typeof arg === 'object' && !Array.isArray(arg) && arg.env);
    if (options && (KEY in options.env || /(?:^|[/\\])(?:node|expo|pnpm|npm|yarn|bun)(?:\.exe)?$/.test(String(args[0])))) {
      assertProductionEnvironment(options.env, JSON.parse(fs.readFileSync(path.join(MOBILE_ROOT, 'app.json'), 'utf8')));
      if (options.env.EXPO_NO_DOTENV !== '1' || options.env.NODE_OPTIONS !== locked.NODE_OPTIONS) {
        throw new Error('Production guard stopped: exporter tried to disable dotenv isolation or the subprocess guard.');
      }
    }
    return run.apply(this, args);
  };
}
require('node:module').syncBuiltinESMExports();
process.env = new Proxy(original, {
  set(target, name, value) {
    if (Object.hasOwn(locked, name) && String(value) !== locked[name]) {
      throw new Error(`Production guard stopped: a subprocess tried to override ${String(name)} after validation.`);
    }
    return Reflect.set(target, name, value);
  },
  deleteProperty(target, name) {
    if (Object.hasOwn(locked, name)) throw new Error(`Production guard stopped: cannot remove ${String(name)} after validation.`);
    return Reflect.deleteProperty(target, name);
  },
});

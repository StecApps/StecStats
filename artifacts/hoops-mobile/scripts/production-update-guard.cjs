const fs = require('node:fs');
const path = require('node:path');
const { decodePublishableKeyHost } = require('./check-local-ios-release-env.js');

const MOBILE_ROOT = path.resolve(__dirname, '..');
const LEGACY_RUNTIME = '1.0.0-daily-20260966';
const RUNTIME_ENV = 'HOOPS_OTA_TARGET_RUNTIME';
const EXPECTED_HOST = 'clerk.stecstats.stecco.org';
const REQUIRED = {
  APP_ENV: 'production',
  EXPO_PUBLIC_DOMAIN: 'stecstats.com',
  EXPO_PUBLIC_CLERK_PROXY_URL: 'https://stecstats.com/api/__clerk',
};
const KEY = 'EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY';

function keyKind(value) {
  return typeof value === 'string' && value.startsWith('pk_live_') ? 'pk_live'
    : typeof value === 'string' && value.startsWith('pk_test_') ? 'pk_test' : 'missing/invalid';
}

function nativeRuntimeForApp(app) {
  const buildNumber = app?.expo?.ios?.buildNumber;
  return typeof buildNumber === 'string' && buildNumber
    ? `1.0.0-daily-${buildNumber}`
    : null;
}

function resolveReleaseRuntime(app, requestedRuntime) {
  const nativeRuntime = nativeRuntimeForApp(app);
  if (!nativeRuntime || app?.expo?.runtimeVersion !== nativeRuntime) {
    throw new Error(
      'Production guard stopped: app runtimeVersion must match its iOS build number.',
    );
  }
  const targetRuntime = requestedRuntime || nativeRuntime;
  if (targetRuntime !== nativeRuntime && targetRuntime !== LEGACY_RUNTIME) {
    throw new Error(
      `Production guard stopped: unsupported OTA runtime ${targetRuntime}. Default is ${nativeRuntime}; ${LEGACY_RUNTIME} is available only when explicitly selected.`,
    );
  }
  return targetRuntime;
}

function assertProductionEnvironment(env, app) {
  const invalid = Object.entries(REQUIRED)
    .filter(([name, expected]) => env[name] !== expected).map(([name]) => name);
  if (keyKind(env[KEY]) !== 'pk_live' || decodePublishableKeyHost(env[KEY]) !== EXPECTED_HOST) invalid.push(KEY);
  const targetRuntime = env[RUNTIME_ENV];
  const nativeRuntime = nativeRuntimeForApp(app);
  const runtimeMatchesConfig = typeof targetRuntime === 'string'
    && app?.expo?.runtimeVersion === targetRuntime
    && (targetRuntime === nativeRuntime || targetRuntime === LEGACY_RUNTIME);
  if (!runtimeMatchesConfig) invalid.push('runtimeVersion');
  if (invalid.length) {
    throw new Error(`Production guard stopped: invalid ${invalid.join(', ')}. Required: APP_ENV=production, domain=stecstats.com, Clerk proxy=https://stecstats.com/api/__clerk, pk_live for ${EXPECTED_HOST}, and ${RUNTIME_ENV} matching app.json runtimeVersion. No key values are logged.`);
  }
}

function appConfigForOtaRuntime(app, runtimeVersion) {
  const targetRuntime = resolveReleaseRuntime(app, runtimeVersion);
  return {
    ...app,
    expo: {
      ...app.expo,
      runtimeVersion: targetRuntime,
    },
  };
}

function parseReleaseOptions(args = []) {
  let runtimeVersion;
  let platform;
  let dryRun = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }
    // Both phones share one runtime, so an update meant for Google Play would
    // also reach the build Apple is reviewing unless the platform is named.
    if (arg === '--platform' || arg.startsWith('--platform=')) {
      const value = arg === '--platform' ? args[index + 1] : arg.slice('--platform='.length);
      if (platform || !['android', 'ios', 'all'].includes(value)) {
        throw new Error('Production guard stopped: --platform must be android, ios or all and may be used once.');
      }
      platform = value;
      if (arg === '--platform') index += 1;
      continue;
    }
    if (arg === '--runtime') {
      if (runtimeVersion || !args[index + 1] || args[index + 1].startsWith('--')) {
        throw new Error('Production guard stopped: --runtime requires one runtime value and may be used once.');
      }
      runtimeVersion = args[index + 1];
      index += 1;
      continue;
    }
    if (arg.startsWith('--runtime=')) {
      if (runtimeVersion || !arg.slice('--runtime='.length)) {
        throw new Error('Production guard stopped: --runtime requires one runtime value and may be used once.');
      }
      runtimeVersion = arg.slice('--runtime='.length);
      continue;
    }
    throw new Error(`Production guard stopped: unsupported option ${arg}.`);
  }
  return { runtimeVersion, dryRun, ...(platform ? { platform } : {}) };
}

function walkSourceFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    if (entry.name === 'node_modules' || entry.name === '.git') return [];
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return walkSourceFiles(file);
    return /\.(?:[cm]?js|tsx?)$/.test(entry.name) ? [file] : [];
  });
}

/**
 * Refuse OTA preparation if Daily-local native recorder calls escape the
 * optional-capability wrapper. Old installed binaries must keep using Daily's
 * existing cloud recording when the new native constant is absent.
 */
function assertLiveLocalRecordingOtaSafety(mobileRoot = MOBILE_ROOT) {
  const facadePath = path.join(mobileRoot, 'modules/hoops-camera/src/index.ts');
  const adapterPath = path.join(mobileRoot, 'lib/liveLocalRecordingCapability.ts');
  const facade = fs.readFileSync(facadePath, 'utf8');
  const adapter = fs.readFileSync(adapterPath, 'utf8');
  const requiredFacadeTokens = [
    'supportsDailyLocalRecording',
    'nativeModule?.supportsDailyLocalRecording === true',
    'getHoopsCameraWebRTCNativeModule() !== null',
  ];
  const missingFacadeTokens = requiredFacadeTokens.filter(token => !facade.includes(token));
  const requiredAdapterTokens = [
    "LIVE_LOCAL_COPY_OTA_FALLBACK = 'daily-cloud-fallback-v1'",
    'if (!isDailyLocalCopySupported())',
    'reason: \'native-capability-missing\'',
    'startHoopsCameraDailyLocalCopyRecordingAsync(muted)',
  ];
  const missingAdapterTokens = requiredAdapterTokens.filter(token => !adapter.includes(token));
  if (missingFacadeTokens.length || missingAdapterTokens.length) {
    throw new Error(
      'Production guard stopped: Daily local-copy OTA capability fallback is missing or incomplete.',
    );
  }

  const guardedFiles = new Set([facadePath, adapterPath]);
  const unguardedUses = walkSourceFiles(path.join(mobileRoot, 'app'))
    .concat(walkSourceFiles(path.join(mobileRoot, 'lib')))
    .filter(file => !guardedFiles.has(file))
    .filter(file => /startHoopsCameraDailyLocalCopyRecordingAsync|stopHoopsCameraDailyLocalCopyRecordingAsync/.test(
      fs.readFileSync(file, 'utf8'),
    ));
  if (unguardedUses.length) {
    throw new Error(
      `Production guard stopped: unguarded Daily local-copy native calls found in ${unguardedUses.map(file => path.relative(mobileRoot, file)).join(', ')}.`,
    );
  }
  return true;
}

// Matches EAS's production-environment loader: nonempty remote values override
// the inherited process, which already contains build.production.env.
function resolveProductionEnvironment({ shell, eas, app, variables, runtimeVersion }) {
  const otaApp = appConfigForOtaRuntime(app, runtimeVersion);
  const targetRuntime = otaApp.expo.runtimeVersion;
  const profile = eas?.build?.production;
  if (profile?.environment !== 'production' || profile?.channel !== 'production' || !profile?.env) {
    throw new Error('Production guard stopped: build.production must select the production environment and channel.');
  }
  const remote = Object.fromEntries(variables.filter(row => row.name && row.value).map(row => [row.name, row.value]));
  const keyRow = variables.findLast(row => row.name === KEY && row.value);
  if (!keyRow || keyRow.type === 'FILE' || keyRow.visibility === 'SECRET') {
    throw new Error(`Production guard stopped: EAS production must supply a readable ${KEY} (plain text or sensitive, not a secret/file). The Replit/shell key is never a fallback.`);
  }
  if (remote.NODE_OPTIONS) {
    throw new Error('Production guard stopped: remove NODE_OPTIONS from EAS production settings before proceeding; it could bypass the child-process guard.');
  }
  const env = {
    ...shell,
    ...profile.env,
    ...remote,
    EXPO_NO_DOTENV: '1',
    [RUNTIME_ENV]: targetRuntime,
  };
  // The committed app config remains aligned to the next native build. For this
  // release only, EAS exports with a temporary app-config runtime matching the
  // currently installed production binaries.
  assertProductionEnvironment(env, otaApp);
  // This preload also validates the actual environment of the export subprocess,
  // after EAS fetches its own remote snapshot. A remote change fails closed.
  env.NODE_OPTIONS = `--require ${JSON.stringify(path.join(__dirname, 'production-update-preload.cjs'))}`;
  const sources = Object.fromEntries([...Object.keys(REQUIRED), KEY].map(name =>
    [name, remote[name] ? `EAS production (${variables.findLast(row => row.name === name)?.scope || 'project/account'})` : 'eas.json build.production.env']));
  return { env, sources, runtimeVersion: targetRuntime };
}

async function readProductionVariables(projectId, token, fetchImpl = fetch) {
  if (!token) throw new Error('Production guard stopped: EXPO_TOKEN is required to read EAS production settings. No release was attempted.');
  let response;
  try {
    response = await fetchImpl('https://api.expo.dev/graphql', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: `query ProductionUpdateEnvironment($appId: String!, $environment: EnvironmentVariableEnvironment) {
          app { byId(appId: $appId) {
            id environmentVariablesIncludingSensitive(environment: $environment) {
              name value visibility type scope
            }
          } }
        }`,
        variables: { appId: projectId, environment: 'PRODUCTION' },
      }),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new Error('Production guard stopped: unable to read EAS production settings (network/timeout). No shell fallback.');
  }
  if (!response.ok) throw new Error(`Production guard stopped: EAS settings request returned HTTP ${response.status}.`);
  let body;
  try { body = await response.json(); } catch {
    throw new Error('Production guard stopped: EAS returned an invalid settings document.');
  }
  const rows = body?.data?.app?.byId?.environmentVariablesIncludingSensitive;
  if (body.errors?.length || !Array.isArray(rows)) {
    throw new Error('Production guard stopped: EAS rejected the settings query. Check token access to this Expo project. No shell fallback.');
  }
  return rows;
}

async function verifyProductionProxy(env, fetchImpl = fetch) {
  let response;
  try {
    response = await fetchImpl(`${env.EXPO_PUBLIC_CLERK_PROXY_URL}/v1/environment`, {
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new Error('Production guard stopped: Clerk proxy /v1/environment timed out or was unreachable.');
  }
  if (!response.ok) throw new Error(`Production guard stopped: Clerk proxy /v1/environment returned HTTP ${response.status}.`);
  let body;
  try { body = await response.json(); } catch { /* handled below without logging response contents */ }
  if (!body?.auth_config || typeof body.auth_config !== 'object') {
    throw new Error('Production guard stopped: Clerk proxy did not return a Clerk environment document.');
  }
}

function findDotenvFiles(root = MOBILE_ROOT) {
  const names = ['.env.production.local', '.env.local', '.env.production', '.env'];
  return [root, path.resolve(root, '../..')].flatMap(directory =>
    names.map(name => path.join(directory, name)).filter(file => fs.existsSync(file)));
}

async function prepareProductionUpdate({
  shell = process.env, fetchImpl = fetch,
  readVariables = readProductionVariables, probe = verifyProductionProxy,
  validateNativeSafety = assertLiveLocalRecordingOtaSafety,
  runtimeVersion,
  log = console.log,
} = {}) {
  validateNativeSafety();
  let eas, app;
  try {
    eas = JSON.parse(fs.readFileSync(path.join(MOBILE_ROOT, 'eas.json'), 'utf8'));
    app = JSON.parse(fs.readFileSync(path.join(MOBILE_ROOT, 'app.json'), 'utf8'));
  } catch {
    throw new Error('Production guard stopped: cannot read/parse mobile app.json or eas.json.');
  }
  const projectId = app.expo?.extra?.eas?.projectId;
  if (!projectId) throw new Error('Production guard stopped: Expo project ID is missing.');
  const variables = await readVariables(projectId, shell.EXPO_TOKEN, fetchImpl);
  const resolved = resolveProductionEnvironment({ shell, eas, app, variables, runtimeVersion });
  log(`Inherited Clerk key: ${keyKind(shell[KEY])} (ignored; EAS production is required).`);
  for (const [name, expected] of Object.entries(REQUIRED)) {
    log(`Inherited ${name}: ${!shell[name] ? 'unset' : shell[name] === expected ? 'production' : 'non-production'} (production settings take precedence).`);
  }
  for (const name of [...Object.keys(REQUIRED), KEY]) {
    log(`${name}: valid${name === KEY ? ' pk_live' : ''}; source: ${resolved.sources[name]}.`);
  }
  log(`OTA target runtime: ${resolved.runtimeVersion}. Native app config stays on its build runtime. Dotenv loading disabled; ${findDotenvFiles().length} local dotenv file(s) ignored.`);
  await probe(resolved.env, fetchImpl);
  log('Production guard passed; Clerk proxy responded. This check does not prove sign-in works on a device.');
  return resolved;
}

if (require.main === module) {
  // This entry point is ALWAYS guard-only. It cannot publish or start a build.
  try {
    const options = parseReleaseOptions(process.argv.slice(2));
    prepareProductionUpdate({ runtimeVersion: options.runtimeVersion })
      .then(() => console.log('Guard only: nothing published.'))
      .catch(error => {
        console.error(error.message);
        process.exitCode = 1;
      });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = {
  MOBILE_ROOT, LEGACY_RUNTIME, RUNTIME_ENV, REQUIRED, KEY, keyKind,
  nativeRuntimeForApp, resolveReleaseRuntime, parseReleaseOptions,
  appConfigForOtaRuntime,
  assertProductionEnvironment, assertLiveLocalRecordingOtaSafety, resolveProductionEnvironment,
  readProductionVariables, verifyProductionProxy, findDotenvFiles, prepareProductionUpdate,
};

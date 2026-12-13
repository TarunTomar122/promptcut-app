/**
 * Build the app people install: `pnpm --filter @promptcut/desktop release` (`--arch=x64` for Intel Macs, default this
 * Mac's; `--unsigned` for a local try;
 * `--preview` for "Promptcut Preview", an app of its own to try a build in).
 * `--discard-stage` frees the temporary copies after packing, before making the DMG and ZIP.
 *
 * Promptcut builds use product.json. It ships without an update feed. Its `desktop.dodo` and `desktop.updatesUrl` (the
 * license and the release server, src/licensing.mjs and src/updates.mjs) go in with it; release-publish.mjs
 * builds with this and uploads the result.
 *
 *   1. the window's page (shell/: Studio's editor with the chat beside it) and Studio's editor on its own (the
 *      `promptcut` package's UI) are built (the chat's `@promptcut/shared` is bundled into the page);
 *   2. a stage folder gets the app's own files and a plain npm install of what it needs at run time: the `promptcut`
 *      package as `npm pack` makes it (what npm would publish), the agents' ACP adapters
 *      and the updater. Optional dependencies are left out: the adapters would bring the makers' own Claude Code and
 *      Codex programs (200–330 MB each), and the app uses the person's own installation instead (src/agents.mjs).
 *      The staged `promptcut` package gets the build's product.json;
 *   2b. the programs the app needs that are not node modules, for the platform and chip built for, in the app's
 *      resources (runtime/; src/main.mjs puts them to use): ffmpeg and ffprobe with their license (src/ffmpeg-runtime.mjs),
 *      the headless browser Studio and `promptcut` draw pages in (Playwright's, the revision the staged
 *      playwright-core takes), and the Node the app's own Node programs run on (scripts/bundled-node.mjs,
 *      src/node-runtime.mjs). People never download any of them: on a slow or blocked connection the first start used
 *      to fail there;
 *   3. electron-builder makes the .dmg (to download) and the .zip (for updates), with Electron's RunAsNode fuse off
 *      (no program on the computer can run code as Promptcut, so none can use what the person let Promptcut use: the
 *      microphone, the camera), signed with the Developer ID
 *      PROMPTCUT_SIGN_IDENTITY ("Name (TEAMID)") and notarized (APPLE_TEAM_ID, the `promptcut-notary` keychain profile or
 *      PROMPTCUT_NOTARY_PROFILE), with the update feed written in (none without one). Without PROMPTCUT_SIGN_IDENTITY
 *      and APPLE_TEAM_ID the build is unsigned, as with --unsigned.
 *
 *   4. the .dmg is signed and notarized too, so the download itself opens without a warning.
 *
 * Output: .release/<arch>/out (git-ignored). Nothing is uploaded: official builds are published by the project's
 * release pipeline.
 */
import { appEnv } from 'promptcut/kernel/brand-compat';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fetchNode, nodeSignedByItsMakers } from './bundled-node.mjs';
import { buildWhisper } from './build-whisper.mjs';
import { NODE_ENTRIES, nodeProgramFiles, unpackPatterns } from './node-programs.mjs';
import { lockedOverrides, versionsOffLock } from './locked-versions.mjs';
import { USAGE, strictTransport } from './mac-info.mjs';
import { FLAVORS } from '../src/flavor.mjs';

const require = createRequire(import.meta.url);
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = resolve(desktop, '../..');
const notices = ['LICENSE', 'THIRD_PARTY_NOTICES.md'];
/* the `promptcut` package (Studio, the CLI), where node finds it */
const protocol = dirname(require.resolve('promptcut/package.json'));
const asked = process.argv.find((a) => a.startsWith('--arch='))?.slice('--arch='.length);
const arch = asked === 'x64' || asked === 'arm64' ? asked : process.arch === 'arm64' ? 'arm64' : 'x64';
if (process.argv.includes('--platform=win')) throw new Error('Promptcut packages are built for macOS.');
const work = join(desktop, '.release', arch);
const stage = join(work, 'app');
const out = join(work, 'out');
/* the Developer ID ("Name (TEAMID)") and its team, from the environment (the release pipeline's secrets) */
const IDENTITY = appEnv.PROMPTCUT_SIGN_IDENTITY?.trim() || '';
const TEAM_ID = process.env.APPLE_TEAM_ID?.trim() || '';
const unsigned = process.argv.includes('--unsigned') || (!IDENTITY || !TEAM_ID);
if (unsigned && !process.argv.includes('--unsigned')) {
  console.warn('PROMPTCUT_SIGN_IDENTITY and APPLE_TEAM_ID are not set: building an unsigned app (not notarized). Official builds are signed by the release pipeline.');
}

/* this build's product: its update feed (see the header) */
if (process.argv.includes('--official')) throw new Error('Use the Promptcut build configuration for releases.');
/* --preview: "Promptcut Preview", to try a build apart from an installed Promptcut: its own name and bundle, data
   folder, Studio home, port and projects (src/flavor.mjs `preview`, from the package's `promptcutFlavor`); no updates */
const preview = process.argv.includes('--preview');
const { productName: NAME, bundleId: appId } = preview ? FLAVORS.preview : FLAVORS.release;
const productFile = join(protocol, 'product.json');
const product = JSON.parse(readFileSync(productFile, 'utf8'));
const updates = typeof product.desktop?.updates === 'string' ? product.desktop.updates.trim().replace(/\/+$/, '') : '';
/** Where the packaged app looks for updates (the release's files are uploaded there), or null: it never looks. */
export const FEED = updates ? `${updates}/mac/${arch}` : null;
const NOTARY_PROFILE = appEnv.PROMPTCUT_NOTARY_PROFILE || 'promptcut-notary';

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', ...opts });
const pkg = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8'));

/* 1. the window's page, and Studio's editor for the package */
const vite = join(dirname(require.resolve('vite/package.json')), 'bin', 'vite.js');
run(process.execPath, [vite, 'build', '--config', 'shell/vite.config.ts', '--logLevel', 'warn'], { cwd: desktop });
/* the old assets stay: a Studio already running from this checkout keeps loading the pages it has open */
run(process.execPath, [vite, 'build', '--config', 'studio/ui/vite.config.ts', '--emptyOutDir=false', '--logLevel', 'warn'], { cwd: protocol });

/* 2. the stage */
rmSync(work, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
cpSync(join(desktop, 'src'), join(stage, 'src'), { recursive: true, filter: (from) => !from.endsWith('.test.mjs') });
cpSync(join(desktop, 'shell/dist'), join(stage, 'shell/dist'), { recursive: true });
for (const file of notices) cpSync(join(root, file), join(stage, file));
const pack = (dir) => execFileSync('npm', ['pack', '--ignore-scripts', '--pack-destination', work, '--silent'], { cwd: dir, encoding: 'utf8' }).trim().split('\n').pop();
/* the plugins that come with Promptcut go in the package's own folder while it is packed (the release packs with
   --ignore-scripts, so the package's prepack does not), then away again */
run(process.execPath, [join(protocol, 'scripts/bundle-plugins.mjs')], { cwd: protocol });
let packed;
try { packed = pack(protocol); } finally { run(process.execPath, [join(protocol, 'scripts/bundle-plugins.mjs'), '--clean'], { cwd: protocol }); }
const dependencies = { ...pkg.dependencies, promptcut: `file:../${packed}` };
/* npm takes the versions pnpm's lockfile has (locked-versions.mjs): what the tests ran with, not the latest */
const lockedTree = JSON.parse(execFileSync('pnpm', ['list', '--prod', '--depth', 'Infinity', '--json'], { cwd: desktop, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }))[0];
writeFileSync(join(stage, 'package.json'), `${JSON.stringify({
  name: 'promptcut-desktop',
  productName: NAME,
  ...(preview ? { promptcutFlavor: 'preview' } : {}),
  version: pkg.version,
  description: pkg.description,
  author: 'Promptcut',
  license: 'MIT',
  private: true,
  type: 'module',
  main: 'src/main.mjs',
  dependencies,
  overrides: lockedOverrides(lockedTree, pkg.dependencies),
}, null, 2)}\n`);
run('npm', ['install', '--omit=dev', '--omit=optional', '--no-audit', '--no-fund', '--no-package-lock', '--loglevel=error'], { cwd: stage });
const offLock = versionsOffLock(lockedTree, join(stage, 'node_modules'));
if (offLock.length) {
  throw new Error(`The installer's packages are not the lockfile's:\n${offLock.map((p) => `  ${p.name} ${p.version} (locked: ${p.locked.join(', ')})`).join('\n')}`);
}
/* the build's product file */
cpSync(productFile, join(stage, 'node_modules/promptcut/product.json'));

/* 2b. ffmpeg, Whisper, the headless browser and Node, for the platform and chip built for */
const runtime = join(work, 'runtime');
if (arch === 'arm64') {
  for (const script of ['release-camera.sh', 'release-master.sh', 'build-export.sh']) {
    run('/bin/bash', [join(protocol, 'native', script), join(runtime, 'camera'), arch]);
  }
}
const { ffmpegDownloadable, fetchFfmpeg } = await import(pathToFileURL(join(desktop, 'src/ffmpeg-runtime.mjs')).href);
const platform = 'darwin';
if (ffmpegDownloadable(platform, arch)) await fetchFfmpeg(join(runtime, 'ffmpeg'), { platform, arch, license: true });
else console.warn(`No ffmpeg build for ${platform}-${arch}: this app downloads none either; people install their own.`);
cpSync(buildWhisper(arch), join(runtime, 'whisper'), { recursive: true });
run(process.execPath, [join(stage, 'node_modules/playwright-core/cli.js'), 'install', 'chromium-headless-shell'], {
  env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: join(runtime, 'ms-playwright'), PLAYWRIGHT_HOST_PLATFORM_OVERRIDE: arch === 'arm64' ? 'mac15-arm64' : 'mac15' },
});
// Playwright's install bookkeeping points back to this machine's
// node_modules. The packaged browser only needs its executable and data.
rmSync(join(runtime, 'ms-playwright', '.links'), { recursive: true, force: true });
const node = await fetchNode(join(runtime, 'node'), { platform, arch });
if (!nodeSignedByItsMakers(node)) throw new Error(`${node} is not the Node the Node.js Foundation signed.`);
/* what that Node runs, which it reads only outside the archive */
const unpacked = nodeProgramFiles(stage, NODE_ENTRIES);

/* 3. the app */
const builder = require('electron-builder');
const electronVersion = require('electron/package.json').version;
const env = unsigned ? { CSC_IDENTITY_AUTO_DISCOVERY: 'false' } : { APPLE_KEYCHAIN_PROFILE: NOTARY_PROFILE, APPLE_TEAM_ID: TEAM_ID };
Object.assign(process.env, env);
await builder.build({
  projectDir: stage,
  publish: 'never',
  mac: ['dmg', 'zip'],
  [arch]: true,
  config: {
    /* a Mac app: its system connections encrypted but to this computer, after electron-builder opened them to any
       (mac-info.mjs), then its Node signed apart (signNode); both before the app is signed */
    afterPack: (context) => {
      strictTransport(join(context.appOutDir, `${NAME}.app`, 'Contents/Info.plist'));
      if (!unsigned) signNode(context);
      // Only one target architecture per invocation. Once the application is
      // assembled, its dependencies and runtime no longer need staging copies.
      if (process.argv.includes('--discard-stage')) {
        rmSync(join(stage, 'node_modules'), { recursive: true, force: true });
        rmSync(runtime, { recursive: true, force: true });
        if (/^[\w.-]+\.tgz$/.test(packed)) rmSync(join(work, packed), { force: true });
      }
    },
    /* unsigned on a Mac: signed ad hoc, whole, before the .dmg and .zip are made. Electron's fuses are written into
       its framework after the linker signed it, and an Apple chip kills a program whose pages no longer match its
       signature ("Code Signature Invalid") the moment it starts */
    afterSign: unsigned ? (context) => adHocSign(context) : undefined,
    appId,
    productName: NAME,
    copyright: 'Copyright © 2026 Promptcut contributors',
    electronVersion,
    asar: true,
    /* what the app's own Node runs (2b): the CLI the agents run, the agents' adapters, Promptcut's own agent, what Studio
       starts, and every package they need. The rest (the main process's own code, the updater) stays in the archive */
    asarUnpack: unpackPatterns(unpacked),
    files: ['src/**/*', 'shell/dist/**/*', 'package.json', 'node_modules/**/*', ...notices],
    /* the programs from 2b run as files of their own beside the archive */
    extraResources: [{ from: runtime, to: 'runtime' }],
    directories: { output: out, buildResources: join(desktop, 'build') },
    electronFuses: {
      /* the app never runs as Node: its Node programs have a Node of their own (2b, src/node-runtime.mjs) */
      runAsNode: false,
      enableCookieEncryption: true,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
      enableEmbeddedAsarIntegrityValidation: true,
      onlyLoadAppFromAsar: true,
    },
    /* one feed folder for both channels: the app reads latest(-mac).yml, or beta(-mac).yml when Beta Updates is on
       (src/update-channel.mjs); publishing puts this build's feed under either name. An update downloads only the
       blocks that changed, one range a request (the downloads answer one range at a time) */
    publish: FEED ? [{ provider: 'generic', url: FEED, channel: 'latest', useMultipleRangeRequest: false }] : null,
    mac: {
      category: 'public.app-category.video',
      icon: join(desktop, 'build/icon.icns'),
      minimumSystemVersion: '13.0',
      /* the .zip the updater downloads; the .dmg has its own name (dmg.artifactName) */
      artifactName: `${NAME.replace(' ', '-')}-\${version}-\${arch}-mac.\${ext}`,
      hardenedRuntime: true,
      gatekeeperAssess: false,
      entitlements: join(desktop, 'build/entitlements.mac.plist'),
      entitlementsInherit: join(desktop, 'build/entitlements.mac.plist'),
      /* the app's Node is signed apart, with less (signNode) */
      signIgnore: ['/Contents/Resources/runtime/node/node$'],
      /* what macOS says when the app first asks for the microphone, the camera, and what it does not use (mac-info.mjs) */
      extendInfo: { ...USAGE },
      ...(unsigned ? { identity: null } : { identity: IDENTITY, notarize: true }),
    },
    /* the downloads keep one name from version to version: the website links the latest release's by it */
    dmg: { title: NAME, artifactName: `${NAME.replace(' ', '-')}-\${arch}.\${ext}` },
  },
});

if (!unsigned && FEED) {
  const app = join(out, arch === 'arm64' ? 'mac-arm64' : 'mac', `${NAME}.app`);
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
  run('/usr/bin/xcrun', ['stapler', 'validate', app]);
  /* 4. the download */
  const dmg = join(out, `${NAME.replace(' ', '-')}-${arch}.dmg`);
  run('/usr/bin/codesign', ['--sign', `Developer ID Application: ${IDENTITY}`, '--timestamp', dmg]);
  run('/usr/bin/xcrun', ['notarytool', 'submit', dmg, '--keychain-profile', NOTARY_PROFILE, '--wait']);
  run('/usr/bin/xcrun', ['stapler', 'staple', dmg]);
  run('/usr/sbin/spctl', ['-a', '-t', 'open', '--context', 'context:primary-signature', '-v', dmg]);
  /* signing and stapling changed the .dmg: the feed lists it as it is now (the updater itself takes the .zip) */
  const bytes = readFileSync(dmg);
  const sha512 = createHash('sha512').update(bytes).digest('base64');
  const feed = join(out, 'latest-mac.yml');
  const name = basename(dmg);
  writeFileSync(feed, readFileSync(feed, 'utf8').replace(new RegExp(`(- url: ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n\\s+sha512: )\\S+(\\n\\s+size: )\\d+`), `$1${sha512}$2${bytes.length}`));
  if (!readFileSync(feed, 'utf8').includes(sha512)) throw new Error('the feed does not list the signed .dmg');
}
console.log(`\n${readdirSync(out).filter((f) => /\.(dmg|zip|yml)$/.test(f)).map((f) => join(out, f)).join('\n')}`);
console.log(`feed: ${FEED ?? 'none (a build of this source: it never looks for updates)'}`);
if (FEED && !existsSync(join(out, 'latest-mac.yml'))) process.exitCode = 1;

/**
 * The app's Node, signed as Promptcut's before electron-builder signs the rest (which leaves it be: mac.signIgnore),
 * with only what Node needs (build/entitlements.node.plist): not the app's camera and microphone, which every other
 * program in the app is signed with. @param {{ appOutDir: string }} context
 */
function signNode(context) {
  const program = join(context.appOutDir, `${NAME}.app`, 'Contents/Resources/runtime/node/node');
  execFileSync('/usr/bin/codesign', ['--force', '--sign', `Developer ID Application: ${IDENTITY}`, '--options', 'runtime', '--timestamp',
    '--identifier', `${appId}.node`, '--entitlements', join(desktop, 'build/entitlements.node.plist'), program], { stdio: 'inherit' });
}

/** An unsigned Mac app signed ad hoc (no identity), all of it, so it starts. @param {{ appOutDir: string }} context */
function adHocSign(context) {
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', join(context.appOutDir, `${NAME}.app`)], { stdio: 'inherit' });
}

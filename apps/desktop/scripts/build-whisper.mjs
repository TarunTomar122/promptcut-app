import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { availableParallelism, homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const TAG = 'v1.8.3';
const SOURCE = `https://github.com/ggml-org/whisper.cpp/archive/refs/tags/${TAG}.tar.gz`;
const SHA256 = '870ba21409cdf66697dc4db15ebdb13bc67037d76c7cc63756c81471d8f1731a';
const CACHE = process.env.PROMPTCUT_WHISPER_CACHE || join(homedir(), 'Library', 'Caches', 'Promptcut', 'whisper.cpp');

// Bump the suffix when the build flags change.
export const whisperCacheDir = (arch = process.arch) => join(CACHE, `${TAG}-${arch}-2`);

function verify(dir, arch) {
  const cli = join(dir, 'whisper-cli');
  accessSync(cli, constants.X_OK);
  accessSync(join(dir, 'LICENSE'), constants.R_OK);
  execFileSync('lipo', [cli, '-verify_arch', arch]);
  const deps = execFileSync('otool', ['-L', cli], { encoding: 'utf8' }).trimEnd().split('\n').slice(1);
  if (deps.length === 0 || deps.some((dep) => !/^\s*\/(System\/Library\/Frameworks|usr\/lib)\//.test(dep))) {
    throw new Error(`Unexpected Whisper dependencies:\n${deps.join('\n')}`);
  }
  const layout = execFileSync('otool', ['-l', cli], { encoding: 'utf8' });
  if (!layout.includes('sectname __ggml_metallib')) throw new Error('Whisper is missing the embedded Metal library.');
}

export function buildWhisper(arch = process.arch) {
  if (process.platform !== 'darwin' || !['arm64', 'x64'].includes(arch)) {
    throw new Error('Build whisper-cli on macOS for arm64 or x64.');
  }
  const dir = whisperCacheDir(arch);
  const target = arch === 'x64' ? 'x86_64' : arch;
  if (!existsSync(dir)) {
    mkdirSync(CACHE, { recursive: true });
    const work = mkdtempSync(join(CACHE, 'build-'));
    const run = (command, args) => execFileSync(command, args, { stdio: 'inherit' });
    try {
      const archive = join(work, 'source.tar.gz');
      run('curl', ['--fail', '--silent', '--show-error', '--location', '--retry', '2', '--max-time', '120', '-o', archive, SOURCE]);
      if (createHash('sha256').update(readFileSync(archive)).digest('hex') !== SHA256) {
        throw new Error('Whisper source checksum mismatch.');
      }
      const source = join(work, 'source');
      mkdirSync(source);
      run('tar', ['-xzf', archive, '--strip-components', '1', '-C', source]);
      const build = join(work, 'build');
      run('cmake', ['-S', source, '-B', build, '-DCMAKE_BUILD_TYPE=Release',
        // ggml assertions use __FILE__. Keep the builder's home and cache
        // paths out of the shipped binary, including when a path has spaces.
        ...['C', 'CXX', 'OBJC', 'OBJCXX'].map(lang => `-DCMAKE_${lang}_FLAGS=-ffile-prefix-map="${work}"=.`),
        `-DCMAKE_OSX_ARCHITECTURES=${target}`, '-DCMAKE_OSX_DEPLOYMENT_TARGET=13.0',
        '-DBUILD_SHARED_LIBS=OFF', '-DGGML_NATIVE=OFF', '-DGGML_OPENMP=OFF',
        // The ggml BLAS backend uses Accelerate symbols added in macOS 13.3.
        '-DGGML_BLAS=OFF',
        '-DGGML_METAL=ON', '-DGGML_METAL_EMBED_LIBRARY=ON',
        '-DWHISPER_BUILD_TESTS=OFF', '-DWHISPER_BUILD_SERVER=OFF']);
      run('cmake', ['--build', build, '--target', 'whisper-cli', '--parallel', String(Math.min(8, availableParallelism()))]);
      const staged = join(work, 'runtime');
      mkdirSync(staged);
      copyFileSync(join(build, 'bin', 'whisper-cli'), join(staged, 'whisper-cli'));
      copyFileSync(join(source, 'LICENSE'), join(staged, 'LICENSE'));
      verify(staged, target);
      if (readFileSync(join(staged, 'whisper-cli')).includes(work)) {
        throw new Error('Whisper still contains its local build path.');
      }
      try { renameSync(staged, dir); }
      catch (error) {
        if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error;
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
  verify(dir, target);
  return dir;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const arch = process.argv.find((arg) => arg.startsWith('--arch='))?.slice('--arch='.length);
  console.log(join(buildWhisper(arch), 'whisper-cli'));
}

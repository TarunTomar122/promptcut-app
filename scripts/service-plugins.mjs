#!/usr/bin/env node
// @ts-check
/**
 * `node scripts/service-plugins.mjs [--write]`: Promptcut's own services' plugins, `plugins/<id>/plugin.json`, each
 * declaring what its code says (`plugins/<id>/<id>.mjs`): what it makes and with which models, how its key is used and
 * its own pages (packages/promptcut/src/service-manifest.mjs). What people read of it is the manifest's own: its name and
 * what it is in each language, its website, the service it is shown with and whether it comes with Promptcut (first
 * taken from Studio's words, then kept and written there).
 *
 * Without --write it says which manifests differ from their code and exits 1 (e2e's service-plugins test holds them
 * together); --write writes them, keeping what each has of its own.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PLUGINS = join(ROOT, 'plugins');
const WORDS = join(ROOT, 'packages', 'promptcut', 'studio', 'ui', 'src', 'i18n');

/** Promptcut's own services, in the order Settings lists them (after them, the kernel's two: Promptcut, Local services). */
export const OFFICIAL_SERVICES = Object.freeze(/** @type {string[]} */ ([]));
const LANGUAGES = /** @type {const} */ (['en']);
const TABLES = /** @type {const} */ ({ en: ['en.ts', 'en'] });

/** Each language's words, as Studio has them. */
async function studioWords() {
  /** @type {Record<string, any>} */
  const out = {};
  for (const lang of LANGUAGES) {
    const [file, name] = TABLES[lang];
    out[lang] = (await import(pathToFileURL(join(WORDS, file)).href))[name];
  }
  return out;
}

/**
 * What a service's code says of it, as its manifest's `service` declares it.
 * @param {any} p its Provider (packages/promptcut/studio/server/providers/contract.mjs)
 */
export function declaredOf(p) {
  const models = Object.fromEntries(Object.entries(p.models ?? {}).map(([verb, list]) => [verb,
    (/** @type {any[]} */ (list ?? [])).map((m) => ({ id: m.id, name: m.name, ...(m.dialogue ? { dialogue: true } : {}) }))]));
  const { hosts = [], ...rest } = p.key ?? {};
  return {
    name: p.name,
    verbs: [...p.verbs],
    models,
    key: { env: p.env, hosts: [...hosts], ...rest },
    ...(p.keyless ? { keyless: true } : {}),
    links: { keys: p.keysUrl, billing: p.billingUrl, ...(p.pricingUrl ? { pricing: p.pricingUrl } : {}) },
  };
}

/** The part of a manifest's `service` its code says: the rest is the manifest's own. */
export const codePart = (/** @type {any} */ service) => {
  const { site: _site, group: _group, comesWith: _comes, ...code } = service ?? {};
  return code;
};

/**
 * The plugin.json of an official service: what its code says, and what the manifest has of its own (or, the first
 * time, what Studio's words said).
 * @param {any} p @param {number} order @param {any} has @param {Record<string, any>} words
 */
export function manifestOf(p, order, has, words) {
  const own = has?.extensions?.['dev.promptcut'] ?? {};
  const title = own.title ?? Object.fromEntries(LANGUAGES.map((lang) => [lang, words[lang]?.providerNames?.[p.id] ?? p.name]));
  const summary = own.summary ?? Object.fromEntries(LANGUAGES.map((lang) => [lang, words[lang]?.settings?.providers?.about?.[p.id] ?? words.en.settings.providers.about[p.id]]));
  const was = own.service ?? {};
  const { site, group, comesWith } = was;
  return {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
    name: p.id,
    description: has?.description ?? summary.en,
    author: has?.author ?? { name: 'Promptcut', url: 'https://promptcut.pro' },
    homepage: has?.homepage ?? 'https://promptcut.pro',
    license: 'MIT',
    extensions: {
      'dev.promptcut': {
        order,
        title,
        summary,
        about: own.about ?? `${p.name}, with the person's own key`,
        on: false,
        ...(own.ship === false ? { ship: false } : {}),
        service: { ...declaredOf(p), ...(site ? { site } : {}), ...(group ? { group } : {}), ...(comesWith ? { comesWith: true } : {}) },
      },
    },
  };
}

/** Each official service: its plugin.json as its code and its own words say it, and as its folder has it. */
export async function servicePlugins(dir = PLUGINS) {
  if (!OFFICIAL_SERVICES.length) return [];
  const words = await studioWords();
  return Promise.all(OFFICIAL_SERVICES.map(async (id, i) => {
    const provider = (await import(pathToFileURL(join(dir, id, `${id}.mjs`)).href)).default;
    const file = join(dir, id, 'plugin.json');
    const has = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
    return { id, file, provider, want: manifestOf(provider, 100 + i + 1, has, words), has };
  }));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const write = process.argv.includes('--write');
  const differ = (await servicePlugins()).filter((p) => !isDeepStrictEqual(p.want, p.has));
  for (const p of differ) {
    if (write) writeFileSync(p.file, `${JSON.stringify(p.want, null, 2)}\n`);
    console.log(`${write ? 'wrote' : 'differs from its code'}: plugins/${p.id}/plugin.json`);
  }
  if (!write && differ.length) { console.log('Write them with: node scripts/service-plugins.mjs --write'); process.exit(1); }
}

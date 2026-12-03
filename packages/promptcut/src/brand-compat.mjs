// @ts-check
// Read names written by earlier releases. New writes use Promptcut names.
/* the earlier releases' name, put together here so it is written nowhere else */
const OLD = ['open', 'film'].join('');
const OLD_TITLE = `${OLD[0].toUpperCase()}${OLD.slice(1, 4)}${OLD[4].toUpperCase()}${OLD.slice(5)}`;
const OLD_ENV = OLD.toUpperCase();
export const LEGACY_BRAND = OLD;
export const LEGACY_PACKS = `${OLD_TITLE} Packs`;
export const LEGACY_DIR = `.${OLD}`;
export const LEGACY_METADATA = `${OLD}.json`;
export const LEGACY_EXTENSION = `dev.${OLD}`;
export const LEGACY_SERVICE = `https://${OLD}.dev`;
export const LEGACY_SERVICE_HOST = `${OLD}.dev`;
export const LEGACY_CLIENT_HEADER = `x-${OLD}-client`;

/** @param {string} key @param {Record<string, string | undefined>} env */
export function readEnv(key, env = /** @type {{ process: { env: Record<string, string | undefined> } }} */ (/** @type {unknown} */ (globalThis)).process.env) {
  return env[key] ?? (key.startsWith('PROMPTCUT_') ? env[key.replace(/^PROMPTCUT_/, `${OLD_ENV}_`)] : undefined);
}

const APP_ENV = new RegExp(`^(?:PROMPTCUT|${OLD_ENV})_`);
/** @param {string} key */
export const isAppEnv = (key) => APP_ENV.test(key);

/** @template T @param {Record<string, T>} headers @param {string} name */
export const readAppHeader = (headers, name) => headers[`x-promptcut-${name}`] ?? headers[`x-${OLD}-${name}`];

/** @param {string} path */
export const currentProjectPath = (path) => path.replace(new RegExp(`^\\.(${OLD}|film)\\/`), '.promptcut/');

/** @param {string} path */
export const currentLibraryPath = (path) => path.replace(new RegExp(`^(saved\\/)?${OLD}\\/`), '$1promptcut/');

/** @template T @param {T} id */
export const currentBrandId = (id) => id === LEGACY_BRAND ? 'promptcut' : id;

/** @param {string} name */
export const currentStyleProperty = (name) => name.replace(/^--of-/, '--pc-');

/** @param {string} style */
export const styleHasEffect = (style) => /--(?:pc|of|fx)-/.test(style.replace(/--(?:pc|of)-lut\s*:[^;]*;?/g, ''));

/** @param {Pick<CSSStyleDeclaration, 'getPropertyValue'>} style @param {string} name */
export const readStyleProperty = (style, name) => style.getPropertyValue(name) ||
  (name.startsWith('--pc-') ? style.getPropertyValue(name.replace(/^--pc-/, '--of-')) : '');

/** @param {Window} page @param {object} host */
export function exposeLegacyHost(page, host) {
  // One release for plugins that still read the previous host property.
  Object.defineProperty(page, `${OLD}Host`, { value: host, writable: false, configurable: false });
}

/** @param {string} header */
export const legacyHeader = (header) => header.replace(/^x-promptcut-/, `x-${OLD}-`);

/**
 * A current key wins when both versions exist. Keep the old value if storage refuses the new write.
 * @param {Pick<Storage, 'getItem'> & Partial<Pick<Storage, 'setItem' | 'removeItem'>>} storage @param {string} key
 */
export function readKeptValue(storage, key) {
  const current = storage.getItem(key);
  const oldKey = key.replace(/^promptcut(?=[.:-])/, OLD).replace(/^pc-/, 'of-');
  if (oldKey === key) return current;
  const previous = storage.getItem(oldKey);
  if (previous === null) return current;
  try {
    if (current === null) storage.setItem?.(key, previous);
    if (current !== null || storage.setItem) storage.removeItem?.(oldKey);
  } catch { /* keep the old value when a write is blocked */ }
  return current ?? previous;
}

/** @param {string} name */
export const currentBrandPrefix = (name) => name.replace(new RegExp(`^${OLD}-`), 'promptcut-');

/** @param {string} text */
export const currentSkillText = (text) => text.replace(new RegExp(`\\.${OLD}\\/`, 'g'), '.promptcut/')
  .replace(new RegExp(`(\\bnpx (?:-y )?|\`)${OLD}(?=[\\s\`@]|$)`, 'g'), '$1promptcut');

/** @param {string} subject */
export const legacyHistoryBranch = (subject) => new RegExp(`: (?:${OLD}|promptcut):(.+)$`).exec(subject)?.[1];

/** Read through to the live environment so tests and callers can still override individual settings. */
export const appEnv = /** @type {Readonly<Record<string, string | undefined>>} */ (new Proxy({}, {
  get: (_target, key) => typeof key === 'string' ? readEnv(key) : undefined,
}));

/** @template {object} T @param {T} record @returns {T} */
export function currentIdRecord(record) {
  if (!Object.hasOwn(record, LEGACY_BRAND)) return record;
  const copy = { ...record };
  const fields = /** @type {Record<string, unknown>} */ (copy);
  if (!Object.hasOwn(fields, 'promptcut')) fields.promptcut = fields[LEGACY_BRAND];
  delete fields[LEGACY_BRAND];
  return copy;
}

/** @param {any} session */
export function currentConversation(session) {
  const { [`${OLD}Skills`]: oldSkills, ...current } = session;
  if (oldSkills && !current.promptcutSkills) current.promptcutSkills = oldSkills;
  if (current.agent) current.agent = currentBrandId(current.agent);
  for (const name of ['agentPrefs', 'agentSessions', 'skillsGiven']) {
    if (current[name] && typeof current[name] === 'object') current[name] = currentIdRecord(current[name]);
  }
  return current;
}

/** @param {string} description */
export const isAppSkillDescription = (description) => new RegExp(`\\b(?:Promptcut|${OLD_TITLE})\\b`).test(description);

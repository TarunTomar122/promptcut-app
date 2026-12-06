import { fileURLToPath } from 'node:url';

// Exercise these adapters against the test servers even though Promptcut ships without them.
process.env.PROMPTCUT_PLUGINS = fileURLToPath(new URL('../../../plugins/', import.meta.url));

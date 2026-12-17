import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { defineConfig } from 'wxt';
import react from '@vitejs/plugin-react-swc';
import tailwindcss from 'tailwindcss';
import autoprefixer from 'autoprefixer';
import { permissionLists } from './src/ui/manifest-permissions';

// The autorun build (fixtures/autorun.mjs) keeps the optional permissions required, unless it is asked to build with the
// product's lists (WXT_PRODUCT_PERMISSIONS), to check the features without them.
const autorun = !!process.env.WXT_AUTORUN_URL;
const productPermissions = !autorun || !!process.env.WXT_PRODUCT_PERMISSIONS;
// Developer builds (`pnpm build:dev`, `pnpm dev`, autorun) include the test extension, the test panel and the Claude Code
// bridge (src/dev/index.ts). The store build (`pnpm build`, `pnpm zip`) leaves them out.
const argv = process.argv.join(' ');
const devBuild = autorun || !!process.env.WREN_DEV || /--mode[ =]dev\b/.test(argv) || !/\b(build|zip)\b/.test(argv);
// The public half of Wren's key: it fixes the extension's ID (okiknbnfochclokbgelcljdnakffnhpg) wherever dist/ is
// loaded from, so OAuth redirect addresses (https://<id>.chromiumapp.org/…) and the companion's allowed origin never
// change. Not secret. The Chrome Web Store refuses a manifest with a key and gives its own ID: `pnpm zip` leaves it out.
const EXTENSION_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA7gK17uQpLVkaXzcVRDS30Vey57aaM162cF7/jLKb3niFpsWFxMrERNwc9kgK4b8yn2PLux4g4Ved3KMXtyP5c6nRFXZyEdR2GNJOpsVpGJ6Oyk7TF5CLWIwpS41RS34OwSAtEanCo6ad4TP9GcSLp1RzgvPsQ2PO0dskaCKUBPtsUWsTf8NizC+gF9Gk5VEQf8pcbayhtj1tLdfqH3hXNyX3FpotTojnKplYmT7SNSmms0LBUa/QVtiknx2t4gOUcWBHdsRMvf56g+Dw7YyaNIKuE/TkZXwEjsE8ybdhVqsg9PqRjw0/FLGFBYHy0CIsCjOIEzUMecZ9zR+tohT4TwIDAQAB';
const storeUpload = /\bzip\b/.test(argv);

export default defineConfig({
  imports: false,
  // Unattended development builds (fixtures/autorun.mjs) go elsewhere, so dist/ stays a normal build.
  outDir:
    process.env.WREN_OUT_DIR ||
    (!autorun ? 'dist' : productPermissions ? '.output/autorun-product' : '.output/autorun'),
  outDirTemplate: '',
  alias: {
    '@src': 'src',
    '@dev-entry': devBuild ? 'src/dev/index.ts' : 'src/dev/none.ts',
  },
  // The test panel is a developer page: the store build has no entrypoint for it.
  filterEntrypoints: devBuild
    ? undefined
    : ['background', 'sidepanel', 'options', 'welcome', 'permission', 'offscreen', 'sandbox'],
  manifest: {
    // The name, description and the strings Chrome shows itself follow Chrome's language (public/_locales).
    ...(storeUpload ? {} : { key: EXTENSION_KEY }),
    name: '__MSG_extName__',
    description: '__MSG_extDescription__',
    default_locale: 'en',
    minimum_chrome_version: '125',
    host_permissions: ['<all_urls>'],
    // Code mode runs the agent's programs in this page: a manifest sandbox has no extension APIs and may use eval.
    sandbox: { pages: ['sandbox.html'] },
    ...permissionLists(productPermissions ? 'product' : 'autorun'),
    action: {
      default_icon: { 16: 'icon-16.png', 32: 'icon-32.png', 48: 'icon-48.png' },
      default_title: '__MSG_actionTitle__',
    },
    icons: { 16: 'icon-16.png', 32: 'icon-32.png', 48: 'icon-48.png', 128: 'icon-128.png' },
    commands: {
      'open-panel': { suggested_key: { default: 'Alt+Shift+N' }, description: '__MSG_commandOpenPanel__' },
      ...(devBuild ? { 'open-test-panel': { description: 'Open the browser control test panel (developers)' } } : {}),
    },
  },
  // `pnpm zip` packs dist/ into dist-zip/, outside the folder Chrome loads.
  zip: {
    artifactTemplate: '../dist-zip/{{name}}-{{version}}.zip',
    exclude: ['**/*.map'],
  },
  hooks: {
    'zip:extension:start': () => mkdir('dist-zip', { recursive: true }).then(() => {}),
    'config:resolved': wxt => {
      // WXT 0.21.4 still installs Unimport's Vite plugin with imports: false; clear its presets.
      wxt.config.imports.presets = [];
      wxt.config.imports.imports = [];
    },
    'build:manifestGenerated': (_wxt, manifest) => {
      if (manifest.background) (manifest.background as { type?: string }).type = 'module';
      // No panel by default: the worker enables it per tab with a path.
      delete (manifest as { side_panel?: unknown }).side_panel;
    },
  },
  vite: env => ({
    plugins: [
      react(),
      {
        // The MCP SDK's default schema validator (Ajv) is replaced by a stub: connectors pass their own validator.
        name: 'mcp-ajv-stub',
        enforce: 'pre',
        resolveId(source, importer) {
          if (source.endsWith('validation/ajv-provider.js') && importer?.includes('@modelcontextprotocol'))
            return resolve(import.meta.dirname, 'src/customize/ajv-stub.ts');
          return null;
        },
      },
    ],
    resolve: {
      alias: {
        // puppeteer-core 25 imports @puppeteer/browsers for the `channel` option, which is never used here.
        '@puppeteer/browsers': resolve(import.meta.dirname, 'src/browser-control/host/puppeteer-browsers-stub.ts'),
      },
      conditions: ['browser', 'module', 'import', 'default'],
      mainFields: ['browser', 'module', 'main'],
    },
    css: {
      postcss: {
        plugins: [tailwindcss({ config: resolve(import.meta.dirname, 'tailwind.config.ts') }), autoprefixer()],
      },
    },
    build: {
      sourcemap: env.mode === 'development',
      minify: env.mode === 'production',
    },
  }),
});

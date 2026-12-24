import { build } from 'vite';

if (Number(process.versions.node.split('.')[0]) !== 24) {
  throw new Error('Build the sign-in app with Node 24 LTS on PATH.');
}
await build();
// The Editor's own script: one plain file that runs before Sveltia, beside the files copy-editor puts there.
await build({
  configFile: false, publicDir: false,
  build: {
    outDir: 'public/editor', emptyOutDir: false, copyPublicDir: false, minify: true,
    lib: { entry: 'login/editor/boot.ts', formats: ['iife'], name: 'editorBoot', fileName: () => 'boot.js' }
  }
});

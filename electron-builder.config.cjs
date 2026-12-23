// signed and notarised if the Apple secrets are set, ad-hoc if not
const path = require('node:path');

const signed = Boolean(process.env.APPLE_TEAM_ID);
const arch = ['arm64', 'x64'];

module.exports = {
  appId: 'io.github.nightlatch',
  productName: 'NightLatch',
  publish: null,
  files: ['app/**', 'core/**', 'public/**', 'package.json', 'LICENSE'],
  electronLanguages: ['en'],
  forceCodeSigning: signed,
  mac: {
    category: 'public.app-category.utilities',
    icon: 'app/icon.png',
    ...(signed ? { hardenedRuntime: true, notarize: true } : { identity: '-', hardenedRuntime: false }),
    // no version number, so the latest/download links stay the same.
    // small l on purpose, older copies look for this exact name when they update
    artifactName: 'Nightlatch-${arch}.${ext}',
    target: [{ target: 'dmg', arch }, { target: 'zip', arch }],
  },
  dmg: {
    artifactName: 'NightLatch-${arch}.${ext}',
    window: { width: 560, height: signed ? 340 : 440 },
    contents: [
      { x: 150, y: 150 },
      { x: 410, y: 150, type: 'link', path: '/Applications' },
      ...(signed ? [] : [{ x: 280, y: 310, type: 'file', path: path.join(__dirname, 'scripts', 'If it will not open.txt') }]),
    ],
  },
  electronFuses: {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    resetAdHocDarwinSignature: !signed && process.platform === 'darwin',
  },
};

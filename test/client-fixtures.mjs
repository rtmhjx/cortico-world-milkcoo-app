import { existsSync } from 'node:fs';

// Optional, checksum-locked templates from the public 0.6.0-beta.1 package.
export const companion = new URL('../client/CooDock-0.6.0-beta.1-companion-debug.apk', import.meta.url);
export const workbench = new URL('../client/CooDock-0.6.0-beta.1-workbench-debug.apk', import.meta.url);
export const iosSource = new URL('../client/MilkCoo-iOS-0.2.2-source.zip', import.meta.url);
export const iosUnsigned = new URL('../client/MilkCoo-unsigned-0.2.2.ipa', import.meta.url);

export function needsClients(...templates) {
  const missing = templates.filter(url => !existsSync(url)).map(url => url.pathname.split('/').at(-1));
  return { skip: missing.length ? 'Optional client assets missing: ' + missing.join(', ') : false };
}

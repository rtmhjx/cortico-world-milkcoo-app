import { existsSync } from 'node:fs';

import { clientTemplates } from '../src/client-templates.mjs';
import release from '../client/android.json' with { type: 'json' };

const clients = clientTemplates();
export const companion = clients.companion?.path ?? new URL('../client/' + release.companion.file, import.meta.url);
export const workbench = clients.workbench?.path ?? new URL('../client/' + release.workbench.file, import.meta.url);
export const iosSource = new URL('../client/MilkCoo-iOS-0.2.2-source.zip', import.meta.url);
export const iosUnsigned = new URL('../client/MilkCoo-unsigned-0.2.2.ipa', import.meta.url);

export function needsClients(...templates) {
  const missing = templates.filter(url => !existsSync(url)).map(url => url.pathname.split('/').at(-1));
  return { skip: missing.length ? 'Optional client assets missing: ' + missing.join(', ') : false };
}

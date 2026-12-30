import { lstatSync, readFileSync } from 'node:fs';
import { MobileError } from './store.mjs';

// Optional local files stay outside the package. Keep metadata only and
// check it again on download, before printing any connection information.
export function clientTemplates(root = new URL('../client/', import.meta.url)) {
  function asset(file) {
    const path = new URL(file, root);
    try {
      const stat = lstatSync(path);
      if (stat.isFile() && stat.size > 0 && stat.size <= 128 * 1024 * 1024) return { path, size: stat.size };
    } catch { /* optional asset */ }
    return null;
  }
  function apk(variant, suffix, label) {
    const file = asset(`CooDock-0.6.0-beta.1-${variant}-debug.apk`);
    return file && { ...file, variant, label: 'CooDock ' + label + ' v71',
      route: `/_coo/install${suffix}.apk`, filename: 'CooDock' + suffix };
  }
  const companion = apk('companion', '', 'Companion');
  const workbench = apk('workbench', '-workbench', 'Workbench');
  return { companion, workbench, android: [companion, workbench].filter(Boolean),
    ipa: !!asset('MilkCoo-unsigned-0.2.2.ipa'), iosSource: !!asset('MilkCoo-iOS-0.2.2-source.zip') };
}

export function readTemplate(entry) {
  if (entry) {
    try {
      const stat = lstatSync(entry.path);
      if (stat.isFile() && stat.size === entry.size) return readFileSync(entry.path);
    } catch { /* template removed or no longer readable */ }
  }
  throw new MobileError('APP_NOT_AVAILABLE', 503);
}

function reachableOrigin(endpoint) {
  try {
    const address = new URL(endpoint);
    if (address.protocol !== 'http:' || address.username || address.password || address.pathname !== '/' ||
        address.search || address.hash || /^(?:127\.|localhost$|0\.0\.0\.0$|\[::1?\]$)/i.test(address.hostname)) return '';
    return address.origin;
  } catch { return ''; }
}

export function devicePanel(html, clients, endpoint) {
  const words = {
    download: '下载安卓 APK', missing: '未载入安卓模板。已安装的客户端可以手动直连。',
    manual: '选择「添加设备 → 手动直连」，填写手机可访问的地址和当前实例的接入密钥，再保存并切换。',
    legacy: '旧版包含统计服务地址，只返回首回执。请检查本地模板的来源和版本。',
  };
  const address = reachableOrigin(endpoint);
  const buttons = clients.android.map(app => `<a class="action" href="${app.route}">${words.download} · ${app.label}</a>`);
  if (!buttons.length) buttons.push(`<p>${words.missing}</p>`);
  if (clients.android.length) buttons.push(`<p>${words.legacy}</p>`);
  buttons.push(`<p>${words.manual}</p>`);
  if (address) buttons.push(`<p><code>${address}</code></p>`);
  const visible = { relay: clients.android.length > 0, ipa: clients.ipa, iosSource: clients.iosSource };
  return html.replace(/<!--if:(relay|ipa|iosSource)-->([\s\S]*?)<!--end-->/g, (_, name, body) => visible[name] ? body : '')
    .replace('<!--android-->', () => buttons.join('\n'));
}

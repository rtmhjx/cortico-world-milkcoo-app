import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { open } from 'node:fs/promises';
import release from '../client/android.json' with { type: 'json' };
import { MobileError } from './store.mjs';

// Previous public templates are optional local inputs. Never accept a personalized APK.
const legacy = {
  companion: { file: 'CooDock-0.6.0-beta.1-companion-debug.apk', bytes: 15968322,
    sha256: 'ecb82a431eb7977e7ba3e18da8956b1558c1e86e3cf1a358ffe77239efb5f0e5' },
  workbench: { file: 'CooDock-0.6.0-beta.1-workbench-debug.apk', bytes: 84315525,
    sha256: 'f7f5d9631e577b0caf51458ea71f08950735be692be755c5fcb25ae172c0d46c' },
};

function edition(variant, versionCode) {
  return `${variant === 'workbench' ? 'Workbench' : 'Companion'} v${versionCode}`;
}

// Keep APK contents out of memory until the owner requests a download.
export function clientTemplates(root = new URL('../client/', import.meta.url)) {
  function asset(file) {
    const path = new URL(file, root);
    try {
      const stat = lstatSync(path);
      if (stat.isFile() && stat.size > 0 && stat.size <= 128 * 1024 * 1024) return { path, size: stat.size };
    } catch { /* optional asset */ }
    return null;
  }
  function apk(variant, suffix) {
    const current = release[variant];
    const primary = asset(current.file);
    const spec = primary ? current : legacy[variant];
    const file = primary ?? asset(spec.file);
    if (!file || file.size !== spec.bytes) return null;
    const versionCode = primary ? release.versionCode : 71;
    return { ...file, variant, versionCode, sha256: spec.sha256,
      label: `CooDock ${edition(variant, versionCode)}`, route: `/_coo/install${suffix}.apk`, filename: 'CooDock' + suffix };
  }
  const companion = apk('companion', '');
  const workbench = apk('workbench', '-workbench');
  return { companion, workbench, android: [companion, workbench].filter(Boolean),
    ipa: !!asset('MilkCoo-unsigned-0.2.2.ipa'), iosSource: !!asset('MilkCoo-iOS-0.2.2-source.zip') };
}

// Verify the exact bytes being printed, including when a file changed after startup.
export async function readTemplate(entry) {
  if (entry) {
    try {
      const handle = await open(entry.path, 'r');
      try {
        const stat = await handle.stat();
        if (stat.isFile() && stat.size === entry.size) {
          const bytes = await handle.readFile();
          if (createHash('sha256').update(bytes).digest('hex') === entry.sha256) return bytes;
        }
      } finally { await handle.close(); }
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

const downloadIcon = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/></svg>';

function downloadButton(app) {
  const full = app.variant === 'workbench';
  const title = full ? '下载工作台版' : '下载轻量版';
  const size = (app.size / 1048576).toFixed(1);
  return `<a class="download${full ? ' full' : ''}" href="${app.route}" aria-label="${title} · 安卓 APK · ${app.label} · ${size} MiB">
    <span><b>${title}</b><small>${edition(app.variant, app.versionCode)} · ${size} MiB</small></span>${downloadIcon}</a>`;
}

export function devicePanel(html, clients, endpoint) {
  const { android } = clients;
  const address = reachableOrigin(endpoint);
  const content = [];
  if (!address) {
    content.push('<p class="warning">还没有可用于手机直连的地址。请在 World 设置中核对监听范围和「手机访问的地址」，重启后再生成直连包。</p>');
  }
  if (android.length) {
    const roles = android.map(app => app.variant === 'workbench'
      ? '工作台版支持本地运行（ARM64）' : '轻量版连电脑');
    content.push(`<p>${roles.join('，')}。</p>`,
      `<div class="grid downloads">${android.map(downloadButton).join('')}</div>`,
      '<p>专属 APK 含这台主机的连接信息，请只安装在自己的手机上。</p>');
    if (android.some(app => app.versionCode === 71)) {
      content.push('<p class="warning">v71 含旧版统计服务地址，只返回首回执。请先核对版本。</p>');
    }
  } else content.push('<p>未载入安卓模板。已安装的客户端可以手动直连。</p>');
  if (android.filter(app => app.versionCode === release.versionCode).length < 2) {
    content.push(`<div class="links"><a href="${release.releaseUrl}" target="_blank" rel="noopener noreferrer">从 GitHub 下载 v${release.versionCode} 通用 APK ↗</a></div>`);
  }
  content.push(`<div class="manual"><p>已有客户端可选「添加设备 → 手动直连」，填写地址和接入密钥。</p>${address ? `<code>${address}</code>` : ''}</div>`);
  const visible = { relay: android.length > 0, ipa: clients.ipa, iosSource: clients.iosSource };
  return html.replace(/<!--if:(relay|ipa|iosSource)-->([\s\S]*?)<!--end-->/g, (_, name, body) => visible[name] ? body : '')
    .replace('<!--android-->', () => content.join('\n'));
}

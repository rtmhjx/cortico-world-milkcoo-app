const source = 'https://github.com/rtmhjx/cortico-world-milkcoo-app/tree/v6.0.0';

async function mount(ctx) {
  const { ui } = ctx;
  const card = ui.sheet({ title: '奶coo · 手机连接', en: 'ANDROID' });
  const status = ui.msgline('正在核对服务状态…');
  const steps = document.createElement('ol');
  for (const text of [
    '下载公版安装包，在手机上安装奶coo。',
    '在自己的 HTTPS 域名下反代本机文字通道。在手机里填写域名，不要填写电脑的管理地址。',
    '准备好手机后再生成配对码。新的配对成功后，原有手机会断开。',
  ]) {
    const step = document.createElement('li');
    step.textContent = text;
    steps.append(step);
  }
  const message = ui.msgline('');
  message.setAttribute('aria-live', 'polite');
  const result = document.createElement('output');
  result.style.cssText = 'font:600 2em monospace;letter-spacing:.12em;display:block;margin:12px 0';
  const row = ui.rowbar();
  const link = document.createElement('a');
  link.href = source;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = '连接说明与对应源码';
  let expires = 0;
  const reset = () => { result.textContent = ''; expires = 0; };
  function action(title, task) {
    const button = ui.button(title, { size: 'sm', onClick: async () => {
      for (const element of row.querySelectorAll('button')) element.disabled = true;
      try { await task(); }
      catch { message.textContent = '操作未完成，请检查 World 是否已启用。'; }
      finally { for (const element of row.querySelectorAll('button')) element.disabled = false; }
    } });
    row.append(button);
  }
  action('下载 Android 101', async () => {
    const file = await ctx.invokeBinary('download');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file);
    a.download = 'MilkCoo-0.6.0-beta.31-public.apk';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  });
  action('生成配对码', async () => {
    reset();
    const ticket = await ctx.invoke('pair');
    result.textContent = ticket.code.slice(0, 4) + ' ' + ticket.code.slice(4);
    expires = Date.now() + ticket.expiresIn * 1000;
    message.textContent = '两分钟内有效，仅用一次。请勿转发。';
  });
  action('撤销配对', async () => {
    if (!window.confirm('断开当前手机，并作废未使用的配对码？')) return;
    await ctx.invoke('revoke');
    reset();
    message.textContent = '连接已撤销。';
  });
  ctx.interval(() => {
    if (expires && Date.now() >= expires) {
      reset();
      message.textContent = '配对码已过期。如未完成连接，请重新生成。';
    }
  }, 1000);
  card.body.append(status, steps, row, result, message, link);
  ctx.root.append(card.el);
  try {
    const state = await ctx.invoke('status');
    status.textContent = state.active ? '本机文字通道已启动 · 端口 ' + state.port : '启用此 World 即可配对。';
  } catch { status.textContent = '请检查服务状态。'; }
}

export default { panels: { phone: { mount } } };

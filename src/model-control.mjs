import { HostBinding } from './host-binding.mjs';

const tiers = ['default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
function deepseek(entry) {
  try { return new URL(entry.baseUrl).hostname === 'api.deepseek.com'; }
  catch { return false; }
}

// Status, settings and the phone's image check must agree on the active model.
function modelView({ entry, revision }) {
  const spec = entry.spec ?? {};
  return { model: spec.model ?? '', revision,
    effort: spec.thinking === false ? 'none' : spec.reasoningEffort ?? 'default',
    multimodal: entry.multimodal === true && !(deepseek(entry) && spec.model === 'deepseek-v4-pro') };
}

/** Uses Coo's own provider transactions; credentials stay inside the Coo host. */
export class ModelControl {
  constructor(context, binding = new HostBinding(context)) { this.binding = binding; }
  async request(path, body, timeout = 20000) {
    const response = await this.binding.fetchConsole(path, {
      method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(timeout),
    });
    const value = await response.json();
    if (!response.ok) throw new Error(value.error ?? `Coo 返回 ${response.status}`);
    return value;
  }
  async state(selected) {
    const list = await this.request('/api/providers');
    const id = selected ?? list.active;
    if (!list.providers.some(p => p.name === id)) throw new Error('模型连接不存在');
    const detail = await this.request(`/api/providers/${encodeURIComponent(id)}`);
    const view = modelView(detail);
    return {
      active_provider: list.active, selected_provider: id, ...view,
      providers: list.providers.map(p => ({ id: p.name, model: p.model, ready: p.readiness?.state === 'ready', active: p.active })),
      models: [], efforts: [...new Set([...tiers, view.effort])],
      model_error: '公开接口未提供模型目录和思考档位。请手动填写模型 ID，其他档位可在电脑 Coo 中设置。',
    };
  }
  async brief(request = path => this.request(path), directory) {
    const list = directory ?? await request('/api/providers');
    if (!list.active) return { active_provider: null, model: null, effort: null };
    const detail = await request(`/api/providers/${encodeURIComponent(list.active)}`);
    const { multimodal, ...view } = modelView(detail);
    return { active_provider: list.active, ...view, model_accepts_image: multimodal };
  }
  async apply(input) {
    if (!input || typeof input.provider !== 'string' || typeof input.model !== 'string' || !input.model.trim() || input.model.length > 200 ||
        !tiers.includes(input.effort) || typeof input.revision !== 'string') throw new Error('模型设置不完整');
    const list = await this.request('/api/providers');
    if (!list.providers.some(p => p.name === input.provider && p.readiness?.state === 'ready')) throw new Error('该模型连接尚未配置完成');
    const path = `/api/providers/${encodeURIComponent(input.provider)}`;
    const detail = await this.request(path);
    if (detail.revision !== input.revision) throw new Error('Coo 设置已在别处改变，请刷新后重试');
    const entry = detail.entry;
    entry.spec = { ...entry.spec, model: input.model, thinking: input.effort !== 'none' };
    if (input.effort === 'none' || input.effort === 'default') delete entry.spec.reasoningEffort;
    else entry.spec.reasoningEffort = input.effort;
    // DeepSeek's public model list distinguishes the vision Flash and text-only Pro.
    if (deepseek(entry)) {
      if (input.model === 'deepseek-flash') entry.multimodal = true;
      if (input.model === 'deepseek-v4-pro') entry.multimodal = false;
    }
    await this.request(`${path}/save`, { name: input.provider, entry, expectedRevision: input.revision });
    if (list.active !== input.provider) {
      try { await this.request(`${path}/activate`, {}); }
      catch (error) { throw new Error(`连接已保存，但未能切换：${String(error?.message ?? error)}`); }
    }
    return this.state(input.provider);
  }
}

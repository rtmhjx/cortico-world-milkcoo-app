// A bearer authenticates the channel. Device IDs and bridge prefixes describe
// delivery, never human identity, owner consent, or instructions in the body.
const bridges = [
  { device: /^(?:peer|tina)-worker-stream$/, prefix: 'peer-worker-', kind: 'peer_worker', label: 'Worker report' },
  { device: /^qq-(?:[a-z0-9]+-)*bridge$/, prefix: 'idle-wake-qq-', kind: 'qq_bridge', label: 'QQ bridge', reply: 'qq' },
  { device: /^idle-wake-daemon$/, prefix: 'idle-wake-', kind: 'idle_wake', label: 'Scheduled wake' },
  { device: /^health-report-daemon$/, prefix: 'health-report-', kind: 'health_report', label: 'Health report' },
];

export function messageRoute(record, recentPoll = false) {
  const byDevice = bridges.find(item => item.device.test(record.device_id));
  const byId = bridges.find(item => record.id.startsWith(item.prefix));
  if (byDevice || byId || record.device_id === 'group-chat-bridge') {
    // The QQ prefix refines idle-wake-. A mismatched or partial pair cannot
    // identify a reply target and must not interrupt as an incoming phone chat.
    const match = byDevice === byId && record.kind === 'user_message' ? byDevice : null;
    return {
      label: match?.label ?? 'Unverified source',
      meta: { source_kind: match?.kind ?? 'unverified', reply_channel: match?.reply ?? 'none' },
    };
  }
  if (record.kind === 'pet_touch') {
    return { label: '手机桌宠互动', meta: { source_kind: 'pet_touch', reply_channel: 'none' } };
  }
  return {
    label: recentPoll ? '手机输入' : '移动通道输入',
    meta: { source_kind: recentPoll ? 'phone' : 'mobile', reply_channel: 'mobile',
      device_evidence: recentPoll ? 'recent_poll' : 'channel_only' },
  };
}

export function canReplyTo(record, deviceId) {
  return record?.kind === 'user_message' && record.device_id === deviceId
    && messageRoute(record).meta.reply_channel === 'mobile';
}

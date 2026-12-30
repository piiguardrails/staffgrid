window.VirtualDeskAPI = (() => {
  async function request(url, options = {}) {
    const token = localStorage.getItem('vd_token');
    const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await fetch(url, { ...options, headers });
    if (res.status === 401 && !url.includes('/api/auth/')) {
      window.location.href = '/login';
      throw new Error('Authentication required');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok && data.success === undefined) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  async function streamChat(payload, onEvent) {
    const token = localStorage.getItem('vd_token');
    const headers = { 'Content-Type': 'application/json', Accept: 'text/event-stream' };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await fetch('/api/chat/stream', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    if (!res.ok || !res.body) {
      const data = await request('/api/chat', { method: 'POST', body: JSON.stringify(payload) });
      onEvent?.('fallback', data);
      return data;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() || '';
      for (const block of blocks) {
        const lines = block.split('\n');
        let event = 'message';
        let dataStr = '';
        for (const line of lines) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
        }
        if (dataStr) {
          try { onEvent?.(event, JSON.parse(dataStr)); } catch {}
        }
      }
    }
  }

  return {
    health: () => request('/health'),
    getVoiceHealth: () => request('/api/voice/health'),
    prewarmVoice: () => request('/api/voice/prewarm', { method: 'POST' }),
    getEmployees: () => request('/api/org/employees'),
    saveEmployee: (emp) => request('/api/org/employee', { method: 'POST', body: JSON.stringify(emp) }),
    updateCapabilities: (id, payload) =>
      request(`/api/org/employee/${encodeURIComponent(id)}/capabilities`, {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    uploadEmployeePhoto: (id, photo) =>
      request(`/api/org/employee/${encodeURIComponent(id)}/photo`, {
        method: 'POST',
        body: JSON.stringify({ photo }),
      }),
    deleteEmployee: (id) => request(`/api/org/employee/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    getKbDocs: () => request('/api/kb/docs'),
    saveKbDoc: (doc) => request('/api/kb/doc', { method: 'POST', body: JSON.stringify(doc) }),
    deleteKbDoc: (id) => request(`/api/kb/doc/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    getTools: () => request('/api/tools'),
    getCommitments: () => request('/api/commitments'),
    getCommitmentAlerts: (since) =>
      request(`/api/commitments/alerts${since ? `?since=${encodeURIComponent(since)}` : ''}`),
    runCommitment: (id) => request(`/api/commitments/${encodeURIComponent(id)}/run`, { method: 'POST' }),
    cancelCommitment: (id) => request(`/api/commitments/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
    endMeeting: (roomId) => request(`/api/meetings/${encodeURIComponent(roomId)}/end`, { method: 'POST' }),
    getOutbox: () => request('/api/outbox'),
    sendOutboxEmail: (id) => request(`/api/outbox/${encodeURIComponent(id)}/send`, { method: 'POST' }),
    cancelOutboxEmail: (id) => request(`/api/outbox/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
    getReports: () => request('/api/reports'),
    getMcpServers: () => request('/api/mcp/servers'),
    saveMcpServer: (s) => request('/api/mcp/servers', { method: 'POST', body: JSON.stringify(s) }),
    deleteMcpServer: (id) => request(`/api/mcp/servers/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    getAuditLogs: () => request('/api/audit'),
    getGuardrailStatus: (check = true) => request(`/api/guardrails/status?check=${check ? 'true' : 'false'}`),
    saveGuardrailConfig: (cfg) => request('/api/guardrails/config', { method: 'POST', body: JSON.stringify(cfg) }),
    testGuardrailStudio: () => request('/api/guardrails/studio/test', { method: 'POST' }),
    testGuardrailMask: (text) => request('/api/guardrails/test', { method: 'POST', body: JSON.stringify({ text }) }),
    sendChat: (payload) => request('/api/chat', { method: 'POST', body: JSON.stringify(payload) }),
    streamChat,
    createRoom: (room) => request('/api/meetings/room', { method: 'POST', body: JSON.stringify(room) }),
    appendTranscript: (roomId, turn) =>
      request(`/api/meetings/room/${encodeURIComponent(roomId)}/transcript`, {
        method: 'POST',
        body: JSON.stringify(turn),
      }),
    addRoomAction: (roomId, item) =>
      request(`/api/meetings/room/${encodeURIComponent(roomId)}/action`, {
        method: 'POST',
        body: JSON.stringify(item),
      }),
    hireCandidate: (candidateId, reqId) =>
      request('/api/hr/hire', { method: 'POST', body: JSON.stringify({ candidateId, reqId }) }),
    approveCapEx: (capexId) =>
      request('/api/finance/approve-capex', { method: 'POST', body: JSON.stringify({ capexId }) }),
    getMemoryStats: () => request('/api/memory/stats'),
    synthesizeTts: (payload) => request('/api/voice/fast-tts', { method: 'POST', body: JSON.stringify(payload) }),
    login: (username, password) =>
      request('/api/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) }),
  };
})();

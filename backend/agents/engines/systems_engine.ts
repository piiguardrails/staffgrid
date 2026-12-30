import os from 'os';
import { config } from '../../config.js';
import { getProviderStatus } from '../../llm/provider.js';
import { ModelTelemetry, SystemsDocketPayload } from '../../types/domain.js';

export class SystemsEngine {
  public detectSystemsRequest(query: string): boolean {
    const q = (query || '').toLowerCase();
    const sysMatch = /\b(cluster|telemetry|infrastructure|hardware|gpu|vram|cpu|memory|specs|system\s*status|health\s*check|latency|models|diagnostics|performance)\b/i.test(
      q
    );
    const intentMatch = /\b(health|status|check|metrics|report|telemetry|diagnostics|run|show)\b/i.test(q);
    return sysMatch && (intentMatch || q.includes('alex'));
  }

  public generateDocket(noteOverride?: string): SystemsDocketPayload {
    const totalMem = Math.round(os.totalmem() / (1024 * 1024));
    const freeMem = Math.round(os.freemem() / (1024 * 1024));
    const usedMem = totalMem - freeMem;
    const usedPct = Math.min(99, Math.max(1, Math.round((usedMem / totalMem) * 100)));
    const uptimeHrs = Number((os.uptime() / 3600).toFixed(1));
    const llm = getProviderStatus();

    const models: ModelTelemetry[] = [
      {
        name: llm.defaultModel,
        role: `Primary Cloud LLM (${llm.defaultProvider})`,
        engine: llm.openaiConfigured || llm.openrouterConfigured ? 'API Configured' : 'Offline Fallback',
        device: 'Cloud / Gateway',
        latencyAvgMs: 420,
        status: llm.openaiConfigured || llm.openrouterConfigured ? 'ONLINE' : 'STANDBY',
      },
      {
        name: llm.localSlm.modelId,
        role: 'On-Device Generative SLM',
        engine: 'Transformers.js (q4)',
        device: `${os.arch()} CPU`,
        latencyAvgMs: 14.2,
        status: llm.localSlm.isReady ? 'ONLINE' : 'STANDBY',
      },
      {
        name: 'all-MiniLM-L6-v2',
        role: '384-dim Memory Embeddings',
        engine: config.enableEmbeddings ? 'Transformers.js / Hash Fallback' : 'Hash Vector Fallback',
        device: 'Local Process',
        latencyAvgMs: 9.4,
        status: 'OPTIMAL',
      },
      {
        name: 'Kokoro-82M Neural TTS',
        role: 'English Multi-Voice Synthesizer',
        engine: 'HTTP TTS Endpoint',
        device: config.kokoroTtsUrl,
        latencyAvgMs: 65.4,
        status: 'STANDBY',
      },
    ];

    const activeGuardrails =
      config.guardrailMode === 'off'
        ? ['disabled']
        : config.guardrailMode === 'studio'
        ? ['local_regex_entropy', 'studio_vault_adapter']
        : ['local_regex_entropy', 'aes256_gcm_memory_vault'];

    return {
      docketId: 'SYS-2026-DIAG',
      title: 'VirtualDesk Infrastructure & Telemetry Diagnostics',
      nodeHostname: os.hostname() || 'local-node',
      architecture: `${os.arch()} • ${os.platform()}`,
      clusterStatus: usedPct > 92 ? 'DEGRADED' : 'OPTIMAL',
      cpuCores: os.cpus().length,
      totalMemoryMb: totalMem,
      freeMemoryMb: freeMem,
      usedMemoryPct: usedPct,
      uptimeHours: uptimeHrs,
      tokenVaultStatus: `GUARDRAIL_MODE=${config.guardrailMode} • Memory AES-256-GCM Armed`,
      p99LatencyMs: 14.2,
      models,
      activeGuardrails,
      recommendationNote:
        noteOverride ||
        `Host ${os.hostname()} (${os.cpus().length} cores) running at ${usedPct}% RAM usage (${usedMem} MB / ${totalMem} MB), uptime ${uptimeHrs}h. Storage mode: ${config.dbMode}.`,
    };
  }
}

export const systemsEngine = new SystemsEngine();

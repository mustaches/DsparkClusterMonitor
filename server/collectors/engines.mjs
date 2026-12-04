/**
 * 三种推理引擎的指标映射表。
 *
 * 每种引擎暴露的 Prometheus counter 名不同，这里统一归一化为：
 *   prompt     → 预填充 / 输入 token 计数器（累计值）
 *   generation → 输出 token 计数器（累计值）
 *
 * 速率由 EngineSampler 对相邻两次采样求差分得到。
 *
 * 已知限制：
 * - vLLM / SGLang / llama.cpp 都不单独区分「预填充」与「提示输入」，
 *   两者来自同一 counter，归一化后 prefill 与 input 速率相等（前端
 *   显示的「均值/峰值」不受影响）。
 * - 不同版本指标名可能变化，连不上或取不到指标时采集器降级为离线，
 *   不会中断其他引擎的采集。
 */
export const ENGINE_COLLECTORS = {
  vllm: {
    defaultPort: 8000,
    metricsPath: '/metrics',
    counters: {
      prompt: 'vllm:prompt_tokens_total',
      generation: 'vllm:generation_tokens_total',
    },
  },
  sglang: {
    defaultPort: 30000,
    metricsPath: '/metrics',
    counters: {
      prompt: 'sglang:prompt_tokens_total',
      generation: 'sglang:generation_tokens_total',
    },
  },
  llamacpp: {
    defaultPort: 8080,
    metricsPath: '/metrics',
    counters: {
      prompt: 'llamacpp:prompt_tokens_total',
      generation: 'llamacpp:tokens_predicted_total',
    },
  },
};

/** @param {string} type @returns {object|null} */
export function getEngineCollector(type) {
  return ENGINE_COLLECTORS[type] ?? null;
}

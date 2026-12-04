/**
 * 极简 Prometheus 文本格式（text exposition format）解析器。
 * 只提取采集器需要的内容：指标名 → 样本数组 [{ labels, value }]。
 * 注释行（# HELP / # TYPE）与无法解析的行直接跳过。
 */

/** @param {string} text @returns {Map<string, Array<{ labels: string, value: number }>>} */
export function parsePrometheusText(text) {
  const samples = new Map();
  for (const line of text.split('\n')) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    const m = s.match(/^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{([^}]*)\})?\s+([-+0-9.eEnaif]+)/);
    if (!m) continue;
    const value = Number(m[3]);
    if (!Number.isFinite(value)) continue;
    if (!samples.has(m[1])) samples.set(m[1], []);
    samples.get(m[1]).push({ labels: m[2] ?? '', value });
  }
  return samples;
}

/**
 * 取某个 counter 指标的所有样本之和（引擎按 label 分片暴露时直接汇总）。
 * 指标不存在时返回 null（区别于 0：表示引擎未暴露该指标）。
 */
export function counterSum(samples, name) {
  const arr = samples.get(name);
  if (!arr || arr.length === 0) return null;
  return arr.reduce((a, s) => a + s.value, 0);
}

/**
 * 按 label 正则筛选样本，返回数值数组。
 * 例：selectWhere(s, 'node_cpu_seconds_total', /mode="idle"/)
 */
export function selectWhere(samples, name, labelRe = null) {
  const arr = samples.get(name);
  if (!arr) return [];
  return (labelRe ? arr.filter((s) => labelRe.test(s.labels)) : arr).map((s) => s.value);
}

/** selectWhere 的求和便捷版；无样本返回 null */
export function sumWhere(samples, name, labelRe = null) {
  const vals = selectWhere(samples, name, labelRe);
  return vals.length === 0 ? null : vals.reduce((a, v) => a + v, 0);
}

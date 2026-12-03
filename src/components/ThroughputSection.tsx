import { useSim } from '../hooks/useSim';
import { StreamingChart } from './StreamingChart';
import { IconBolt, IconArrowIn, IconArrowOut } from './icons';

export function ThroughputSection() {
  const s = useSim();
  return (
    <div className="charts-col">
      <StreamingChart
        title={<><IconBolt size={14} />预填充吞吐</>}
        legend="Prefill · 全部运行中模型合计"
        unit="tok/s"
        color="#22c55e"
        glow="rgba(34,197,94,0.22)"
        history={s.history}
        pick={(x) => x.prefill}
      />
      <StreamingChart
        title={<><IconArrowIn size={14} />输入吞吐</>}
        legend="Prompt Input · 全部运行中模型合计"
        unit="tok/s"
        color="#38bdf8"
        glow="rgba(56,189,248,0.20)"
        history={s.history}
        pick={(x) => x.input}
      />
      <StreamingChart
        title={<><IconArrowOut size={14} />输出吞吐</>}
        legend="Decode Output · 全部运行中模型合计"
        unit="tok/s"
        color="#a78bfa"
        glow="rgba(167,139,250,0.20)"
        history={s.history}
        pick={(x) => x.output}
      />
    </div>
  );
}

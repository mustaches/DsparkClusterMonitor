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
        color="#76b900"
        glow="rgba(118,185,0,0.16)"
        history={s.history}
        pick={(x) => x.prefill}
      />
      <StreamingChart
        title={<><IconArrowIn size={14} />输入吞吐</>}
        legend="Prompt Input · 全部运行中模型合计"
        unit="tok/s"
        color="#e8e8e8"
        glow="rgba(232,232,232,0.10)"
        history={s.history}
        pick={(x) => x.input}
      />
      <StreamingChart
        title={<><IconArrowOut size={14} />输出吞吐</>}
        legend="Decode Output · 全部运行中模型合计"
        unit="tok/s"
        color="#8b8f94"
        glow="rgba(139,143,148,0.10)"
        history={s.history}
        pick={(x) => x.output}
      />
    </div>
  );
}

import { TopBar } from './components/TopBar';
import { ClusterPower } from './components/ClusterPower';
import { ModelControl } from './components/ModelControl';
import { ThroughputSection } from './components/ThroughputSection';
import { NodeGrid } from './components/NodeGrid';
import { EventLog } from './components/EventLog';
import { ProcessList } from './components/ProcessList';

export default function App() {
  return (
    <div className="app">
      <TopBar />
      <main className="layout">
        <div className="side">
          <ClusterPower />
          <ModelControl />
          <EventLog />
        </div>
        <ThroughputSection />
        <NodeGrid />
        <ProcessList />
      </main>
    </div>
  );
}

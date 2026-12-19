import {
  Activity,
  Braces,
  Container,
  Layers,
  Terminal,
} from 'lucide-react';
import type { WorkbenchView } from '../state.js';

interface ActivityBarProps {
  activeView: WorkbenchView;
  drawerOpen: boolean;
  onSelectView: (view: WorkbenchView) => void;
}

const ITEMS: Array<{
  id: WorkbenchView;
  label: string;
  title: string;
  Icon: typeof Layers;
}> = [
  { id: 'services', label: 'Services', title: 'Services Explorer', Icon: Layers },
  { id: 'explorer', label: 'Explorer', title: 'Smithy API Explorer', Icon: Braces },
  { id: 'traffic', label: 'Traffic', title: 'Traffic Inspector', Icon: Activity },
  { id: 'cli', label: 'CLI', title: 'AWS CLI Console', Icon: Terminal },
  { id: 'docker', label: 'Docker', title: 'Emulator & Docker Manager', Icon: Container },
];

export function ActivityBar({ activeView, drawerOpen, onSelectView }: ActivityBarProps) {
  return (
    <nav className="ec-activity-bar" aria-label="Workbench navigation">
      {ITEMS.map(({ id, label, title, Icon }) => {
        const isActive = id === 'services' ? activeView === 'services' && drawerOpen : activeView === id;
        return (
          <button
            key={id}
            type="button"
            className={`ec-activity-btn${isActive ? ' is-active' : ''}`}
            title={title}
            aria-label={title}
            aria-pressed={isActive}
            onClick={() => onSelectView(id)}
          >
            <Icon size={18} strokeWidth={1.75} />
            <span className="ec-activity-label">{label}</span>
          </button>
        );
      })}
    </nav>
  );
}

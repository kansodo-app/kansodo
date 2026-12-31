import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import type { ComponentProps } from 'react';
import WorkspaceSwitcher from '../features/workspaces/WorkspaceSwitcher';
import type { SidebarPreferences, SidebarView, TaskCounts } from '../shared/contracts';
import { orderedSidebarViews } from '../shared/sidebarViews';
import Brand from './Brand';

interface Props {
  collapsed: boolean;
  setCollapsed: (collapsed: boolean) => void;
  switcher: Omit<ComponentProps<typeof WorkspaceSwitcher>, 'onOpen'>;
  preferences: SidebarPreferences;
  viewCounts: Partial<TaskCounts>;
  activeView?: SidebarView;
  onNavigate: (view: SidebarView) => void;
}

export default function AppSidebar({
  collapsed,
  setCollapsed,
  switcher,
  preferences,
  viewCounts,
  activeView,
  onNavigate,
}: Props) {
  const navigationViews = orderedSidebarViews(preferences.sidebar_order);
  return (
    <aside className="sidebar">
      <Brand />
      <button
        className="icon-button sidebar-toggle"
        aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        aria-expanded={!collapsed}
        aria-controls="task-views"
        onClick={() => setCollapsed(!collapsed)}
      >
        {collapsed ? <PanelLeftOpen size={20} /> : <PanelLeftClose size={20} />}
      </button>
      <WorkspaceSwitcher {...switcher} onOpen={() => setCollapsed(false)} />
      <nav id="task-views" className="main-nav" aria-label="Task views">
        {navigationViews.map(({ view: target, label, count, Icon }) => {
          if (preferences.hidden_sidebar_views.includes(target)) return null;
          const selected = target === activeView;
          const badge =
            target !== 'analytics' && !preferences.hidden_task_counts.includes(target)
              ? viewCounts[count]
              : undefined;
          return (
            <button
              key={target}
              title={label}
              aria-label={badge == null ? label : `${label} ${badge}`}
              className={selected ? 'nav-item selected' : 'nav-item'}
              aria-current={selected ? 'page' : undefined}
              onClick={() => onNavigate(target)}
            >
              <Icon size={19} />
              <span>{label}</span>{' '}
              {badge != null && <span className="badge nav-count">{badge}</span>}
            </button>
          );
        })}
      </nav>
    </aside>
  );
}

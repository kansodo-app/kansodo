import type { SidebarView } from './contracts';
import {
  CalendarCheck,
  CalendarDays,
  ChartNoAxesCombined,
  CircleCheck,
  ClockAlert,
  ListTodo as TaskListIcon,
} from 'lucide-react';

export const sidebarViews = [
  { view: 'all', label: 'My tasks', count: 'active', Icon: TaskListIcon },
  { view: 'today', label: 'Today', count: 'due_today', Icon: CalendarCheck },
  { view: 'upcoming', label: 'Upcoming', count: 'upcoming', Icon: CalendarDays },
  { view: 'overdue', label: 'Overdue', count: 'overdue', Icon: ClockAlert },
  { view: 'completed', label: 'Completed', count: 'completed', Icon: CircleCheck },
  { view: 'analytics', label: 'Analytics', count: null, Icon: ChartNoAxesCombined },
] as const;

export function orderedSidebarViews(order: SidebarView[]) {
  return order.map((id) => sidebarViews.find(({ view }) => view === id)!);
}

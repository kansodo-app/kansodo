export const priorityLabels = { low: 'Low', medium: 'Medium', high: 'High' };
export type Priority = keyof typeof priorityLabels;
export const prioritiesDescending = (Object.keys(priorityLabels) as Priority[]).reverse();

export const sortLabels = { newest: 'Newest first', due: 'Due date', priority: 'Priority' };

export type OverdueBehavior = 'skip' | 'catch_up' | 'auto_skip';

export interface Recurrence {
  overdue?: OverdueBehavior;
  use_working_days?: boolean;
  months?: number[];
  days_before_end?: number | null;
  frequency: 'day' | 'week' | 'month' | 'year';
  interval: number;
  mode: 'fixed' | 'completion';
  weekdays: number[];
  last_day: boolean;
  monthly_weekday?: {
    position: number;
    weekday: number | 'weekday' | 'workday';
    working_days?: number[] | null;
  } | null;
  month_days?: number[];
  until: string | null;
  remaining: number | null;
}

export interface TagInput {
  name: string;
  color: WorkspaceColor;
}
export interface Tag extends TagInput {
  id: string;
  task_count: number;
}
export type TaggedTask = Pick<
  Task,
  'id' | 'title' | 'description' | 'completed' | 'paused' | 'due_date' | 'due_time'
> & { workspace: string };

export type AllDayReminder = { days_before: number; time: string };
export type Reminder = number | AllDayReminder | null;

export interface Task {
  reminder?: Reminder;
  reminder_at?: string;
  snoozed_until?: string;
  snooze_available?: boolean;
  tag_ids?: string[];
  paused?: boolean;
  resume_on?: string | null;
  recurrence?: Recurrence | null;
  scheduled_date?: string | null;
  final_occurrence?: boolean;
  series_time?: string;
  overdue?: boolean;
  due_time?: string | null;
  anchor_day?: number | null;
  id: string;
  workspace_id: string;
  title: string;
  description: string;
  completed: boolean;
  priority: Priority;
  due_date: string | null;
  created_at: string;
  updated_at: string;
}
export type TaskInput = Pick<
  Task,
  | 'title'
  | 'description'
  | 'priority'
  | 'due_date'
  | 'due_time'
  | 'recurrence'
  | 'tag_ids'
  | 'reminder'
> & { scope?: 'one' | 'future' };

export interface TaskCounts {
  all: number;
  open: number;
  active: number;
  paused: number;
  completed: number;
  upcoming: number;
  overdue: number;
  due_today: number;
}

export interface TaskSummary {
  counts: TaskCounts;
  refresh_after?: number;
}

export interface TaskPage extends TaskSummary {
  items: Task[];
  total: number;
  page: number;
  page_size: number;
}

export interface TaskFilters {
  tag_ids?: string[];
  tag_match?: 'any' | 'all' | 'untagged';
  priority?: Priority[];
  due?: 'today' | 'tomorrow' | 'week' | 'month' | 'none' | 'custom';
  due_from?: string;
  due_to?: string;
  task_type?: 'one_time' | 'recurring';
  series_status?: 'active' | 'paused' | 'ending' | 'final';
  frequency?: Recurrence['frequency'];
}

export type TaskStatusFilter = 'all' | 'open' | 'active' | 'paused' | 'completed';

export interface TaskListOptions extends TaskFilters {
  workspace_id?: string;
  page?: number;
  page_size?: number;
  view?: Preferences['default_view'];
  status?: TaskStatusFilter;
  query?: string;
  sort?: Preferences['default_sort'];
  today?: string;
}

export interface AccountProfile {
  first_name: string;
  last_name: string;
  email: string;
}

export const weekDays = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
] as const;

export const taskViews = ['all', 'today', 'upcoming', 'overdue', 'completed'] as const;
export type TaskView = (typeof taskViews)[number];
export type SidebarView = TaskView | 'analytics';

export interface Preferences {
  email_reminders: boolean;
  email_workspace: boolean;
  email_priority: boolean;
  email_tags: boolean;
  email_description: boolean;
  default_timed_reminder: number | null;
  default_all_day_reminder: AllDayReminder | null;
  default_workspace_id: string | null;
  theme: 'light' | 'dark' | 'system';
  default_view: TaskView;
  default_sort: keyof typeof sortLabels;
  default_priority: Priority;
  default_overdue: OverdueBehavior;
  working_days: number[];
  timezone: string;
  week_starts_on: (typeof weekDays)[number];
  time_format: '12h' | '24h';
  date_format: 'MMM D, YYYY' | 'MM/DD/YYYY' | 'DD/MM/YYYY' | 'YYYY-MM-DD';
  list_density: 'comfortable' | 'compact';
  show_tags: boolean;
  show_description_preview: boolean;
  sidebar_order: SidebarView[];
  hidden_sidebar_views: SidebarView[];
  hidden_task_counts: TaskView[];
}

export type SidebarPreferences = Pick<
  Preferences,
  'sidebar_order' | 'hidden_sidebar_views' | 'hidden_task_counts'
>;

export const defaultPreferences: Preferences = {
  email_reminders: true,
  email_workspace: true,
  email_priority: true,
  email_tags: false,
  email_description: false,
  default_timed_reminder: null,
  default_all_day_reminder: null,
  default_workspace_id: null,
  theme: 'light',
  default_view: 'all',
  default_sort: 'newest',
  default_priority: 'medium',
  default_overdue: 'skip',
  working_days: [0, 1, 2, 3, 4],
  timezone: 'UTC',
  week_starts_on: 'sunday',
  time_format: '24h',
  date_format: 'MMM D, YYYY',
  list_density: 'comfortable',
  show_tags: true,
  show_description_preview: true,
  sidebar_order: [...taskViews, 'analytics'],
  hidden_sidebar_views: [],
  hidden_task_counts: [],
};

export type AccountLimits = Record<
  'workspaces' | 'tasks' | 'tags' | 'tokens',
  { used: number; limit: number }
>;

export interface AccountSession {
  id: string;
  browser: string;
  device: string;
  ip_address: string;
  started: string;
  last_access: string;
  current: boolean;
}

export interface TaskExport {
  tags: Omit<Tag, 'task_count'>[];
  version: number;
  exported_at: string;
  tasks: (Task & {
    future_values?: Partial<
      Pick<
        Task,
        'workspace_id' | 'priority' | 'title' | 'description' | 'tag_ids' | 'due_time' | 'reminder'
      >
    >;
  })[];
  workspaces: Omit<Workspace, 'open_count'>[];
}

export const workspaceColors = [
  'sage',
  'terracotta',
  'sand',
  'lavender',
  'slate',
  'ocean',
  'rose',
  'peach',
  'mint',
  'plum',
  'marigold',
  'teal',
  'indigo',
] as const;
export type WorkspaceColor = (typeof workspaceColors)[number];
export type WorkspaceIconName =
  | 'folder'
  | 'briefcase'
  | 'home'
  | 'book'
  | 'code'
  | 'heart'
  | 'fitness'
  | 'travel'
  | 'goals'
  | 'ideas'
  | 'music'
  | 'camera'
  | 'coffee'
  | 'nature'
  | 'shopping'
  | 'art';
export interface Workspace {
  id: string;
  name: string;
  color: WorkspaceColor;
  icon: WorkspaceIconName;
  is_default: boolean;
  open_count: number;
}
export type WorkspaceInput = Pick<Workspace, 'name' | 'color' | 'icon'>;

export const historyPageSize = 25;

export interface CompletionPage {
  total: number;
  items: {
    id: string | null;
    title: string | null;
    occurred_at: string;
    workspace_id: string | null;
  }[];
}

export type Snapshot = Pick<Task, 'priority' | 'due_date' | 'workspace_id' | 'completed'> & {
  created: string;
  paused: boolean;
  due_at?: string;
};
export const analyticsCounters = ['created', 'completed', 'dated', 'on_time', 'seconds'] as const;
export type Counts = Record<(typeof analyticsCounters)[number], number>;
export type Daily = Counts & { day: string };
export interface SeriesHistoryPage {
  total: number;
  items: {
    kind: string;
    occurred_at: string;
    due_date: string | null;
    previous_due: string | null;
    due_time?: string | null;
    previous_due_time?: string | null;
  }[];
}

export interface SeriesPerformance {
  id: string;
  title: string | null;
  state: 'active' | 'paused' | 'history';
  completed: number;
  skipped: number;
  missed: number;
  generated: number;
  paused: number;
  resumed: number;
  schedule_changed: number;
  stopped: number;
  on_time: number;
  streak: number;
  longest: number;
}

export type Forecast = Pick<Snapshot, 'workspace_id' | 'priority' | 'due_date'>;

export interface Report {
  recurring?: {
    series: SeriesPerformance[];
    forecast: Forecast[];
  };
  days: Daily[];
  hours?: { start: string; created: number; completed: number }[];
  tasks: Snapshot[];
  timezone: string;
}

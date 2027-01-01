import { useRef, useState } from 'react';
import type { ComponentProps } from 'react';
import QuickTaskEditor, { type QuickEdit } from '../../features/tasks/QuickTaskEditor';
import TaskDeleteDialog from '../../features/tasks/TaskDeleteDialog';
import TaskEditor from '../../features/tasks/TaskEditor';
import type TaskPage from '../../features/tasks/TaskPage';
import { useTaskActions } from '../../features/tasks/useTaskActions';
import { useTaskPage } from '../../features/tasks/useTaskPage';
import type { useWorkspaces } from '../../features/workspaces/useWorkspaces';
import { api, changedFields } from '../../shared/api';
import type {
  TaskFilters,
  Task,
  TaskCounts,
  TaskDraft,
  TaskUpdate,
  Workspace,
} from '../../shared/contracts';
import { actionError } from '../../shared/errors';
import type { useAppNavigation } from './useAppNavigation';
import type { useAppPreferences } from './useAppPreferences';
import type { useNotifications } from './useNotifications';

interface Options {
  authenticated: boolean;
  settings: ReturnType<typeof useAppPreferences>;
  navigation: ReturnType<typeof useAppNavigation>;
  spaces: ReturnType<typeof useWorkspaces>;
  notifications: ReturnType<typeof useNotifications>;
  refreshVersion: number;
  refreshAccount: () => void;
  refreshAnalytics: () => void;
  today: string;
  selectWorkspace: (workspace: Workspace) => void;
  setError: (error: string) => void;
}

const seriesMessages = {
  pause: 'Series paused.',
  resume: 'Series resumed.',
  skip: 'Occurrence skipped.',
};

// Keep results and dialogs mounted across screens. Settings and analytics can both edit tasks.
export function useAppTasks({
  authenticated,
  settings,
  navigation,
  spaces,
  notifications,
  refreshVersion,
  refreshAccount,
  refreshAnalytics,
  today,
  selectWorkspace,
  setError,
}: Options) {
  const { view, chooseView, sort, chooseSort, preferences, preferencesLoading } = settings;
  const { path, accountPage, analyticsPage, taskPage } = navigation;
  const {
    workspaceId,
    workspace,
    workspaces,
    loading: workspacesLoading,
    error: workspaceError,
    updateWorkspaceCounts,
    adjustOpenCount,
  } = spaces;
  const { showNotice, clearNotice } = notifications;
  const [query, setQuery] = useState('');
  const [taskFilters, setTaskFilters] = useState<TaskFilters>({});
  const [editor, setEditor] = useState<{
    task: Task | null;
    closeResults?: () => void;
  } | null>(null);
  const [quickEdit, setQuickEdit] = useState<QuickEdit | null>(null);
  const [deleting, setDeleting] = useState<Task | null>(null);
  const status = view === 'all' ? 'open' : 'all';
  const {
    tasks,
    counts,
    hasCurrentCounts,
    loading: tasksLoading,
    loadFailed: tasksLoadFailed,
    page,
    pageCount,
    total,
    setPage,
    resetPage,
    clearResults,
    staleIds,
    refresh: refreshTasks,
  } = useTaskPage(
    authenticated && !!workspace && !workspacesLoading,
    {
      workspace_id: workspaceId,
      view,
      status,
      query,
      taskFilters,
      sort,
      today,
    },
    updateWorkspaceCounts,
    refreshVersion,
    accountPage ? 'account' : analyticsPage ? 'analytics' : 'tasks',
  );
  const taskSelection = JSON.stringify([workspaceId, view, query, taskFilters, sort, page, path]);
  const currentTaskSelection = useRef(taskSelection);
  currentTaskSelection.current = taskSelection;

  function resetTaskList() {
    clearResults();
    resetPage();
    setEditor(null);
    setQuickEdit(null);
    setDeleting(null);
  }

  function refreshTaskData(taskId?: string) {
    // In settings only the badges refresh. Invalidate any previously loaded task rows.
    if (accountPage) clearResults();
    refreshTasks(taskId);
    refreshAnalytics();
  }

  function clearTaskFilters() {
    setQuery('');
    setTaskFilters({});
  }

  function showNewTask() {
    resetPage();
    chooseView('all');
    clearTaskFilters();
  }

  const { pending, completing, toggle, duplicate, perform } = useTaskActions(
    (updated) => {
      if (updated.recurrence) refreshAccount();
      else adjustOpenCount(updated.workspace_id, updated.completed ? -1 : 1);
      refreshTaskData(updated.id);
    },
    (copy) => {
      adjustOpenCount(copy.workspace_id, 1);
      refreshTaskData();
      // A completed background action must preserve navigation made while it ran.
      if (currentTaskSelection.current === taskSelection) showNewTask();
    },
    setError,
    showNotice,
    preferences,
  );

  async function saveQuickEdit(task: Task, changes: TaskUpdate) {
    const undoId = crypto.randomUUID();
    await api.update(task, changes, undoId);
    refreshTaskData(task.id);
    const dateChanged = 'due_date' in changes || 'due_time' in changes;
    if ('priority' in changes) {
      showNotice('Priority updated.', undoId);
    } else if (dateChanged) {
      showNotice(changes.due_date === null ? 'Due date cleared.' : 'Due date updated.', undoId);
    } else {
      showNotice(changes.reminder == null ? 'Reminder cleared.' : 'Reminder updated.', undoId);
    }
  }

  const workspaceUnavailable = !!workspaceError && !workspace;
  const loading = !workspaceUnavailable && tasksLoading;
  const loadFailed = workspaceUnavailable || tasksLoadFailed;
  // Counts belong to the workspace and day, so they remain valid while another view loads.
  const viewCounts: Partial<TaskCounts> =
    loadFailed || !hasCurrentCounts ? { open: workspace?.open_count } : counts;

  function editFromResults(task: Task, closeResults: () => void) {
    setEditor({ task, closeResults });
  }

  async function updateSeries(
    task: Task,
    action: keyof typeof seriesMessages,
    date: string | null = null,
  ) {
    const undoId = crypto.randomUUID();
    if (action === 'pause') await api.pause(task, date, undoId);
    else await api[action](task, undoId);
    if (action === 'skip') refreshAccount();
    refreshTaskData(task.id);
    editor?.closeResults?.();
    showNotice(seriesMessages[action], undoId);
  }

  async function undoAction(undoId: string) {
    clearNotice();
    try {
      await api.undo(undoId);
      // Undo can change multiple rows, including a recurring task's successor.
      clearResults();
    } catch (err) {
      setError(actionError(err, "We couldn't undo this action."));
    }
    refreshAccount();
    refreshTaskData();
  }

  async function saveTask(task: Task | null, data: TaskDraft) {
    const moved = task?.workspace_id !== data.workspace_id;
    let undoId: string | undefined;
    if (task) {
      const changes = changedFields<TaskUpdate>(task, data);
      if (Object.keys(changes).some((key) => key !== 'scope')) undoId = crypto.randomUUID();
      await api.update(task, changes, undoId);
      if (moved && taskPage && !task.completed) adjustOpenCount(task.workspace_id, -1);
    } else {
      undoId = crypto.randomUUID();
      await api.create(data, undoId);
    }

    if (accountPage || (analyticsPage && moved)) {
      // Tags and analytics can open tasks outside the active workspace.
      refreshAccount();
    } else if (taskPage && data.workspace_id !== workspaceId) {
      const target = workspaces.find((item) => item.id === data.workspace_id);
      if (target) {
        selectWorkspace(target);
        if (task) chooseView(view);
      }
    }
    refreshTaskData(task?.id);
    if (!task) showNewTask();
    editor?.closeResults?.();
    showNotice(task ? 'Task updated.' : 'Task created.', undoId);
  }

  const pageProps: Omit<ComponentProps<typeof TaskPage>, 'firstName'> = {
    workspace,
    toolbar: {
      query,
      setQuery,
      taskFilters,
      setTaskFilters,
      sort,
      onSort: chooseSort,
      onCreate: () => setEditor({ task: null }),
      createDisabled: loading || loadFailed || preferencesLoading || !workspaceId,
      total,
    },
    tasks,
    counts,
    loading,
    loadFailed,
    onRetry: () => {
      if (workspaceUnavailable) refreshAccount();
      else refreshTasks();
    },
    view,
    preferences,
    today,
    pending: [...pending, ...staleIds],
    completing,
    page,
    pageCount,
    onPageChange: setPage,
    onToggle: toggle,
    onEdit: (task) => setEditor({ task }),
    onDuplicate: duplicate,
    quickEdit,
    onQuickEdit: setQuickEdit,
    onClearReminder: (task) =>
      perform(
        task,
        () => saveQuickEdit(task, { reminder: null }),
        "We couldn't clear this reminder.",
      ),
    onDelete: setDeleting,
  };
  const taskDialogs = (editor || quickEdit || deleting) && (
    <>
      {editor && (
        <TaskEditor
          task={editor.task}
          preferences={preferences}
          workspaces={workspaces}
          workspaceId={workspaceId}
          onClose={() => setEditor(null)}
          onPause={(task, date) => updateSeries(task, 'pause', date)}
          onResume={(task) => updateSeries(task, 'resume')}
          onSkip={(task) => updateSeries(task, 'skip')}
          onSave={(data) => saveTask(editor.task, data)}
        />
      )}
      {quickEdit && (
        <QuickTaskEditor
          {...quickEdit}
          preferences={preferences}
          today={today}
          onClose={() => setQuickEdit(null)}
          onSave={(changes) => saveQuickEdit(quickEdit.task, changes)}
        />
      )}
      {deleting && (
        <TaskDeleteDialog
          task={deleting}
          onClose={() => setDeleting(null)}
          onDelete={async () => {
            await api.remove(deleting);
            refreshTaskData(deleting.id);
            showNotice('Task deleted.');
          }}
        />
      )}
    </>
  );
  return {
    resetTaskList,
    refreshTaskData,
    clearTaskFilters,
    refreshTasks,
    editFromResults,
    undoAction,
    viewCounts,
    taskDialogs,
    pageProps,
    setTaskFilters,
  };
}

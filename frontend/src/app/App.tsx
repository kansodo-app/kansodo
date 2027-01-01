import ReminderLink from '../features/tasks/ReminderLink';
import { useReducer, useState } from 'react';
import AccountSettings from '../features/account/AccountSettings';
import Analytics from '../features/analytics/Analytics';
import { TagContext, useTagCatalog } from '../features/tags/Tags';
import TaskPage from '../features/tasks/TaskPage';
import WorkspaceDeleteDialog from '../features/workspaces/WorkspaceDeleteDialog';
import WorkspaceEditor from '../features/workspaces/WorkspaceEditor';
import { useWorkspaces } from '../features/workspaces/useWorkspaces';
import { api } from '../shared/api';
import { keycloak } from '../shared/auth';
import type { AccountProfile, Preferences, Workspace } from '../shared/contracts';
import { displayTimezone, todayInTimezone } from '../shared/dates';
import Banner from '../shared/ui/Banner';
import AppLayout from './AppLayout';
import AppToast from './AppToast';
import SignedOut from './SignedOut';
import { useAppNavigation } from './hooks/useAppNavigation';
import { useAppPreferences } from './hooks/useAppPreferences';
import { useAppRefresh } from './hooks/useAppRefresh';
import { useAppTasks } from './hooks/useAppTasks';
import { useAuthSession } from './hooks/useAuthSession';
import { useNotifications } from './hooks/useNotifications';
import { useTheme } from './hooks/useTheme';

export default function App() {
  const [workspaceEditor, setWorkspaceEditor] = useState<{ workspace?: Workspace } | null>(null);
  const [deletingWorkspace, setDeletingWorkspace] = useState<Workspace | null>(null);
  const workspaceStorageKey = `kansodo.workspace.${keycloak.tokenParsed?.sub || 'current'}`;
  const [error, setError] = useState('');
  const [signedOutConfirmation, setSignedOutConfirmation] = useState<{
    message: string;
    tone: 'success' | 'warning';
  }>();
  const [profile, setProfile] = useState<AccountProfile | null>(null);

  const notifications = useNotifications();
  const { notice, showNotice, clearNotice } = notifications;
  const { authenticated, handleSignOut, signOutFailed, dismissSignOutError } = useAuthSession(
    () => {
      resetTaskList();
      resetPath();
      setProfile(null);
      setWorkspaceEditor(null);
      setDeletingWorkspace(null);
    },
  );
  const { refreshVersion, refreshAccount, now } = useAppRefresh(authenticated, workspaceStorageKey);
  const settings = useAppPreferences(
    authenticated,
    refreshVersion,
    workspaceStorageKey,
    (message) => {
      clearNotice();
      setError(message);
    },
  );
  const {
    preferences,
    preferencesLoading,
    preferencesFailure,
    dismissPreferencesError,
    preferencesCurrent,
    preferencesSaved,
    replacePreferredWorkspace,
    view,
    chooseView,
    sidebar,
    setSidebarPreview,
  } = settings;
  const setThemePreview = useTheme(authenticated, preferencesLoading, preferences.theme);
  const navigation = useAppNavigation(authenticated, view);
  const {
    accountPage,
    analyticsPage,
    taskPage,
    main,
    leaveGuard,
    navigate,
    requestNavigation,
    resetPath,
  } = navigation;
  const spaces = useWorkspaces(
    authenticated,
    workspaceStorageKey,
    preferences.preferred_workspace_id,
    preferencesLoading,
    refreshVersion,
  );

  const {
    workspaces,
    applyWorkspaceChange,
    workspaceId,
    workspace,
    activate: activateWorkspace,
    loading: workspacesLoading,
    error: workspaceError,
  } = spaces;
  const [analyticsVersion, refreshAnalytics] = useReducer((version: number) => version + 1, 0);
  // Wait for this refresh's timezone before requesting a report, keeping any existing report visible.
  const reportRefresh = preferencesCurrent ? analyticsVersion : null;
  const today = todayInTimezone(preferences.timezone, now);

  const {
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
  } = useAppTasks({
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
  });
  const catalog = useTagCatalog(authenticated, accountPage, refreshVersion, setTaskFilters);
  const firstName =
    (profile ? profile.first_name : keycloak.tokenParsed?.given_name)?.trim() || 'there';
  const username = profile
    ? `${profile.first_name} ${profile.last_name}`.trim() || profile.email
    : keycloak.tokenParsed?.name?.trim() ||
      keycloak.tokenParsed?.email ||
      keycloak.tokenParsed?.preferred_username ||
      'Your account';

  function applyPreferences(data: Preferences) {
    preferencesSaved(data);
    // Saving unrelated settings must not reset an in-progress task search.
    if (
      data.default_view === preferences.default_view &&
      data.default_sort === preferences.default_sort &&
      data.preferred_workspace_id === preferences.preferred_workspace_id
    )
      return;
    chooseView(data.default_view);
    settings.chooseSort(data.default_sort);
    const selected = workspaces.find((item) => item.id === data.preferred_workspace_id);
    if (selected && selected.id !== workspaceId) {
      activateWorkspace(selected.id);
      resetTaskList();
    }
    clearTaskFilters();
  }

  function authAction(action: () => Promise<void>) {
    setError('');
    setSignedOutConfirmation(undefined);
    action().catch(() => setError("We couldn't connect to the sign-in service. Please try again."));
  }

  function changeView(value: Preferences['default_view']) {
    navigate('/');
    chooseView(value);
  }

  function selectWorkspace(selected: Workspace) {
    activateWorkspace(selected.id);
    if (selected.id === workspaceId && taskPage) return;
    resetTaskList();
    setError('');
    clearNotice();
    clearTaskFilters();
    refreshTasks();
    changeView(preferences.default_view);
  }

  function workspaceSaved(saved: Workspace) {
    if (workspaceEditor?.workspace) {
      applyWorkspaceChange((items) => items.map((item) => (item.id === saved.id ? saved : item)));
      showNotice('Workspace updated.');
    } else {
      applyWorkspaceChange((items) =>
        items.some((item) => item.id === saved.id) ? items : [...items, saved],
      );
      requestNavigation(() => selectWorkspace(saved));
      showNotice('Workspace created.');
    }
  }

  async function deleteWorkspace(source: Workspace, destinationId: string) {
    if (!workspaces.some((item) => item.id === destinationId)) {
      throw new Error('Choose a workspace for your tasks.');
    }
    await api.removeWorkspace(source.id, destinationId);
    applyWorkspaceChange((items) =>
      items
        .filter((item) => item.id !== source.id)
        .map((item) =>
          item.id === destinationId
            ? { ...item, open_count: item.open_count + source.open_count }
            : item,
        ),
    );

    replacePreferredWorkspace(source.id, destinationId);
    if (workspaceId === source.id) {
      activateWorkspace(destinationId);
      resetTaskList();
      clearTaskFilters();
      settings.resetView();
      setError('');
    }
    refreshTaskData();
    showNotice('Workspace deleted.');
  }

  if (!authenticated)
    return (
      <>
        {error && (
          <Banner className="welcome-banner" message={error} onDismiss={() => setError('')} />
        )}
        {signedOutConfirmation && (
          <Banner
            className="welcome-banner"
            tone={signedOutConfirmation.tone}
            message={signedOutConfirmation.message}
            onDismiss={() => setSignedOutConfirmation(undefined)}
          />
        )}
        <SignedOut onAction={authAction} />
      </>
    );

  // Defer email links while editing so a late response cannot retarget a draft.
  const canOpenReminder =
    taskPage &&
    workspace &&
    !preferencesLoading &&
    !taskDialogs &&
    !workspaceEditor &&
    !deletingWorkspace;
  const preferencesError =
    preferencesFailure && preferencesFailure !== 'refresh'
      ? "We couldn't load your preferences."
      : '';
  const preferencesBanner = preferencesFailure && preferencesFailure !== 'inline' && (
    <Banner
      tone="warning"
      message={
        preferencesFailure === 'refresh'
          ? "We couldn't refresh your preferences. Your previous settings are still in use."
          : preferencesError + " We're using the defaults for now."
      }
      onDismiss={dismissPreferencesError}
    />
  );

  return (
    <TagContext.Provider value={catalog}>
      <AppLayout
        main={main}
        profile={{
          name: username,
          email: profile?.email || keycloak.tokenParsed?.email || username,
          accountPage,
          onOpenAccount: () => navigate('/account'),
          onSignOut: () => requestNavigation(handleSignOut),
        }}
        sidebar={{
          preferences: sidebar,
          viewCounts,
          activeView: analyticsPage ? 'analytics' : taskPage ? view : undefined,
          onNavigate: (target) =>
            requestNavigation(() =>
              target === 'analytics' ? navigate('/analytics') : changeView(target),
            ),
          switcher: {
            workspaces,
            selected: workspace,
            loading: workspacesLoading || (preferencesLoading && !workspaceId),
            error: workspaceError,
            onSelect: (selected) => requestNavigation(() => selectWorkspace(selected)),
            onCreate: () => setWorkspaceEditor({}),
            onEdit: (workspace) => setWorkspaceEditor({ workspace }),
            onDelete: setDeletingWorkspace,
          },
        }}
        dialogs={
          <>
            {notice && <AppToast notice={notice} onUndo={undoAction} />}

            {canOpenReminder && (
              <ReminderLink
                preferences={preferences}
                onNotice={(message, undoId) => {
                  refreshAccount();
                  showNotice(message, undoId);
                }}
                onError={setError}
                onOpen={(task) => {
                  const destination = workspaces.find((item) => item.id === task.workspace_id);
                  if (!destination) {
                    setError('This workspace is no longer available.');
                    return;
                  }
                  selectWorkspace(destination);
                  editFromResults(task, () => {});
                }}
              />
            )}
            {taskDialogs}
            {workspaceEditor && (
              <WorkspaceEditor
                workspace={workspaceEditor.workspace}
                onClose={() => setWorkspaceEditor(null)}
                onSaved={workspaceSaved}
              />
            )}
            {deletingWorkspace && (
              <WorkspaceDeleteDialog
                workspace={deletingWorkspace}
                workspaces={workspaces}
                onClose={() => setDeletingWorkspace(null)}
                onDelete={(destinationId) => deleteWorkspace(deletingWorkspace, destinationId)}
              />
            )}
          </>
        }
      >
        {signOutFailed && (
          <Banner message="We couldn't sign you out." onDismiss={dismissSignOutError} />
        )}
        {error && <Banner message={error} onDismiss={() => setError('')} />}
        {!accountPage && preferencesBanner}
        {displayTimezone(preferences.timezone) !== preferences.timezone && (
          <Banner
            key={preferences.timezone}
            tone="warning"
            message="We couldn't use your saved timezone, so we're showing times in UTC. Choose another timezone in Preferences."
          />
        )}
        {analyticsPage ? (
          <Analytics
            workspaces={workspaces}
            preferences={preferences}
            today={today}
            refresh={reportRefresh}
            onEdit={editFromResults}
          />
        ) : accountPage ? (
          <AccountSettings
            leaveGuard={leaveGuard}
            onEditTask={editFromResults}
            preferences={preferences}
            preferencesLoading={preferencesLoading}
            preferencesError={preferencesError}
            preferencesBanner={preferencesBanner}
            workspaces={workspaces}
            onProfileSaved={setProfile}
            onNotice={showNotice}
            onSignedOutConfirmation={(message, tone = 'success') => {
              setError('');
              clearNotice();
              setSignedOutConfirmation({ message, tone });
            }}
            onSidebarPreview={setSidebarPreview}
            onThemePreview={setThemePreview}
            onPreferencesSaved={applyPreferences}
          />
        ) : (
          <TaskPage firstName={firstName} {...pageProps} />
        )}
      </AppLayout>
    </TagContext.Provider>
  );
}

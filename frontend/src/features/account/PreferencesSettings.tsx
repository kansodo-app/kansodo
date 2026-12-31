import { ReminderFields, sameReminder } from '../tasks/ReminderFields';
import FieldSelect from '../../shared/ui/FieldSelect';
import { sameSelection } from '../../shared/sameSelection';
import { SubmitButton, ValidatedForm } from '../../shared/ui/ValidatedForm';
import { useEffect, useLayoutEffect, useState } from 'react';
import UnsavedChanges, { type LeaveGuard } from './UnsavedChanges';
import type { Ref } from 'react';
import SidebarSettings from './SidebarSettings';
import { api } from '../../shared/api';
import { SelectOptions, WorkspaceOptions } from '../../shared/ui/fieldValidation';
import { defaultPreferences, priorityLabels, sortLabels } from '../../shared/contracts';
import { weekdayLabels } from '../../shared/dates';
import type { Preferences, SidebarPreferences, Workspace } from '../../shared/contracts';
import { DayChoices, OverdueSelect } from '../../shared/ui/RecurrenceControls';
import TimezoneSelect from './TimezoneSelect';
import type { ActionFeedback } from '../../shared/useActionFeedback';

const emailDetails = [
  ['email_workspace', 'Workspace'],
  ['email_priority', 'Priority'],
  ['email_tags', 'Tags'],
  ['email_description', 'Description'],
] as const;

type SelectPreference =
  | 'theme'
  | 'date_format'
  | 'week_starts_on'
  | 'time_format'
  | 'default_view'
  | 'default_sort'
  | 'default_priority'
  | 'list_density';

function preferenceChanged(key: keyof Preferences, draft: Preferences, baseline: Preferences) {
  if (key === 'default_all_day_reminder')
    return !sameReminder(draft.default_all_day_reminder, baseline.default_all_day_reminder);
  if (key === 'sidebar_order') {
    return baseline.sidebar_order.some((view, index) => view !== draft.sidebar_order[index]);
  }
  const before = baseline[key];
  const after = draft[key];
  return Array.isArray(before) && Array.isArray(after)
    ? !sameSelection<string | number>(before, after)
    : before !== after;
}

function differsFrom(preferences: Preferences, baseline: Preferences) {
  return (Object.keys(baseline) as (keyof Preferences)[]).some((key) =>
    preferenceChanged(key, preferences, baseline),
  );
}

function measurePreferenceFooter(footer: HTMLDivElement | null) {
  const form = footer?.closest('form');
  if (!footer || !form || typeof ResizeObserver === 'undefined') return;

  const measure = () => {
    const height = footer.offsetHeight;
    // Leave room for the active field and its label when the keyboard opens.
    const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
    const sticky = height < viewportHeight / 3;
    footer.style.position = sticky ? '' : 'static';
    form.style.setProperty('--preference-footer-height', `${sticky ? height : 0}px`);
  };
  const observer = new ResizeObserver(measure);
  observer.observe(footer);
  window.addEventListener('resize', measure);
  window.visualViewport?.addEventListener('resize', measure);
  measure();
  return () => {
    observer.disconnect();
    window.removeEventListener('resize', measure);
    window.visualViewport?.removeEventListener('resize', measure);
  };
}

export default function PreferencesSettings({
  reminders = false,
  guard,
  actions,
  onSidebarPreview,
  onThemePreview,
  onPreferencesSaved,
  savedPreferences,
  workspaces,
  loading,
  loadError,
}: {
  reminders?: boolean;
  guard: Ref<LeaveGuard>;
  actions: ActionFeedback;
  onSidebarPreview?: (preview: SidebarPreferences | undefined) => void;
  onThemePreview?: (theme: Preferences['theme'] | undefined) => void;
  onPreferencesSaved: (preferences: Preferences) => void;
  savedPreferences: Preferences;
  workspaces: Workspace[];
  loading: boolean;
  loadError: string;
}) {
  const [reminderRevision, setReminderRevision] = useState(0);
  const [edits, setEdits] = useState<Partial<Preferences>>({});
  const [beforeReset, setBeforeReset] = useState<Partial<Preferences> | null>(null);
  const preferences = { ...savedPreferences, ...edits };
  const { busy, perform } = actions;
  useLayoutEffect(() => {
    onThemePreview?.(edits.theme);
    return () => onThemePreview?.(undefined);
  }, [edits.theme, onThemePreview]);

  function editPreferences(changes: Partial<Preferences>) {
    setBeforeReset(null);
    setEdits((draft) => {
      const next = { ...draft, ...changes };
      const values = { ...savedPreferences, ...next };
      for (const key of Object.keys(changes) as (keyof Preferences)[]) {
        if (!preferenceChanged(key, values, savedPreferences)) delete next[key];
      }
      return next;
    });
  }

  function preferenceSelect<K extends SelectPreference>(
    key: K,
    label: string,
    options: Record<Preferences[K], string>,
  ) {
    return (
      <label>
        {label}
        <FieldSelect
          aria-label={label}
          value={preferences[key]}
          onChange={(event) => editPreferences({ [key]: event.target.value })}
        >
          <SelectOptions labels={options} />
        </FieldSelect>
      </label>
    );
  }

  useEffect(() => {
    if (
      workspaces.length &&
      edits.preferred_workspace_id &&
      !workspaces.some((workspace) => workspace.id === edits.preferred_workspace_id)
    ) {
      setEdits(({ preferred_workspace_id, ...remaining }) => remaining);
    }
  }, [workspaces, edits.preferred_workspace_id]);

  const changed = differsFrom(preferences, savedPreferences);
  // The separate Reminders tab owns these settings, including delivery consent.
  const resetValues: Partial<Preferences> = { ...defaultPreferences };
  delete resetValues.email_reminders;
  for (const [key] of emailDetails) delete resetValues[key];
  delete resetValues.default_timed_reminder;
  delete resetValues.default_all_day_reminder;

  function toggleDefaults() {
    actions.resetFeedback();
    setEdits(beforeReset ?? resetValues);
    setBeforeReset(beforeReset ? null : edits);
  }

  function discardChanges() {
    if (reminders) setReminderRevision((version) => version + 1);
    setBeforeReset(null);
    setEdits({});
  }

  function savePreferences(afterSave?: () => void) {
    void perform(
      async () => {
        const saved = await api.savePreferences(edits);
        discardChanges();
        onPreferencesSaved(saved);
        afterSave?.();
      },
      reminders ? 'Reminders saved.' : 'Preferences saved.',
      "We couldn't save your preferences.",
    );
  }

  return (
    <>
      {loading ? (
        <p className="account-description" role="status">
          Loading your preferences…
        </p>
      ) : loadError ? (
        <p className="account-description" role="alert">
          {loadError}
        </p>
      ) : (
        <ValidatedForm onSubmit={() => savePreferences()}>
          {reminders ? (
            <ReminderSettings
              key={reminderRevision}
              preferences={preferences}
              busy={busy}
              edit={editPreferences}
            />
          ) : (
            <>
              <p className="account-description">Customize your workspace and task preferences.</p>
              <fieldset className="preference-section" disabled={busy}>
                <legend>Display</legend>
                <div className="editor-fields preference-grid">
                  {preferenceSelect('theme', 'Appearance', {
                    light: 'Light',
                    dark: 'Dark',
                    system: 'System',
                  })}
                  {preferenceSelect('list_density', 'List density', {
                    comfortable: 'Comfortable',
                    compact: 'Compact',
                  })}
                  <VisibilitySelect
                    label="Description preview"
                    visible={preferences.show_description_preview}
                    onChange={(visible) => editPreferences({ show_description_preview: visible })}
                  />
                  <VisibilitySelect
                    label="Task tags"
                    visible={preferences.show_tags}
                    onChange={(visible) => editPreferences({ show_tags: visible })}
                  />
                </div>
              </fieldset>
              <fieldset className="preference-section" disabled={busy}>
                <legend>Date and time</legend>
                <div className="editor-fields preference-grid">
                  <TimezoneSelect
                    value={preferences.timezone}
                    onChange={(timezone) => editPreferences({ timezone })}
                  />
                  {preferenceSelect('week_starts_on', 'Week starts on', weekdayLabels)}
                  {preferenceSelect('date_format', 'Date format', {
                    'MMM D, YYYY': 'Jan 31, 2026',
                    'MM/DD/YYYY': '01/31/2026',
                    'DD/MM/YYYY': '31/01/2026',
                    'YYYY-MM-DD': '2026-01-31',
                  })}
                  {preferenceSelect('time_format', 'Time format', {
                    '24h': '24-hour',
                    '12h': '12-hour',
                  })}
                </div>
              </fieldset>
              <fieldset className="preference-section" disabled={busy}>
                <legend>Task defaults</legend>
                <div className="editor-fields preference-grid">
                  <label>
                    Preferred workspace
                    <FieldSelect
                      aria-label="Preferred workspace"
                      value={preferences.preferred_workspace_id || ''}
                      disabled={!workspaces.length}
                      onChange={(event) =>
                        editPreferences({ preferred_workspace_id: event.target.value || null })
                      }
                    >
                      <option value="">Last used workspace</option>
                      {preferences.preferred_workspace_id &&
                        !workspaces.some(
                          (workspace) => workspace.id === preferences.preferred_workspace_id,
                        ) && (
                          <option value={preferences.preferred_workspace_id} disabled>
                            Saved workspace unavailable
                          </option>
                        )}
                      <WorkspaceOptions workspaces={workspaces} />
                    </FieldSelect>
                  </label>
                  {preferenceSelect('default_view', 'Default task view', {
                    all: 'My tasks',
                    today: 'Today',
                    upcoming: 'Upcoming',
                    overdue: 'Overdue',
                    completed: 'Completed',
                  })}
                  {preferenceSelect('default_sort', 'Default sort order', sortLabels)}
                  {preferenceSelect('default_priority', 'Default priority', priorityLabels)}
                </div>
              </fieldset>
              <fieldset className="preference-section" disabled={busy}>
                <legend>Recurring tasks</legend>
                <div className="editor-fields">
                  <div>
                    <span className="working-days-label">Working days</span>
                    <DayChoices
                      label="Working days"
                      start={preferences.week_starts_on}
                      days={preferences.working_days}
                      required
                      onChange={(working_days) => editPreferences({ working_days })}
                    />
                    <small className="repeat-preview">
                      Changes apply only to new working-day schedules.
                    </small>
                  </div>
                  <OverdueSelect
                    label="Default overdue behavior"
                    value={preferences.default_overdue}
                    onChange={(default_overdue) => editPreferences({ default_overdue })}
                  />
                </div>
              </fieldset>
              <SidebarSettings
                preferences={preferences}
                busy={busy}
                editPreferences={editPreferences}
                onPreview={onSidebarPreview}
              />
            </>
          )}
          <div ref={measurePreferenceFooter} className="account-actions preference-actions">
            {changed && (
              <UnsavedChanges
                guard={guard}
                actions={actions}
                subject={reminders ? 'reminders' : 'preferences'}
                onSave={savePreferences}
                onDiscard={discardChanges}
              />
            )}
            {reminders ? (
              <button
                className="button secondary"
                type="button"
                disabled={busy}
                onClick={() => {
                  actions.resetFeedback();
                  discardChanges();
                }}
              >
                Cancel
              </button>
            ) : (
              <button
                type="button"
                className="button secondary"
                disabled={
                  busy ||
                  (!beforeReset && !differsFrom(preferences, { ...preferences, ...resetValues }))
                }
                onClick={toggleDefaults}
              >
                {beforeReset ? 'Undo reset' : 'Reset to defaults'}
              </button>
            )}
            <SubmitButton className="button primary" disabled={busy || !changed}>
              {busy ? 'Saving…' : reminders ? 'Save changes' : 'Save preferences'}
            </SubmitButton>
          </div>
        </ValidatedForm>
      )}
    </>
  );
}

function VisibilitySelect({
  label,
  visible,
  onChange,
}: {
  label: string;
  visible: boolean;
  onChange: (visible: boolean) => void;
}) {
  return (
    <label>
      {label}
      <FieldSelect
        value={visible ? 'show' : 'hide'}
        onChange={(e) => onChange(e.target.value === 'show')}
      >
        <option value="show">Show</option>
        <option value="hide">Hide</option>
      </FieldSelect>
    </label>
  );
}

function ReminderSettings({
  preferences,
  busy,
  edit,
}: {
  preferences: Preferences;
  busy: boolean;
  edit: (values: Partial<Preferences>) => void;
}) {
  return (
    <div className="reminder-settings">
      <fieldset className="preference-section" disabled={busy}>
        <legend>Email reminders</legend>
        <p>Disabling emails keeps your task reminders intact.</p>
        <div className="editor-fields">
          <FieldSelect
            aria-label="Email reminders"
            value={preferences.email_reminders ? 'enable' : 'disable'}
            onChange={(e) => edit({ email_reminders: e.target.value === 'enable' })}
          >
            <option value="enable">Enable</option>
            <option value="disable">Disable</option>
          </FieldSelect>
        </div>
      </fieldset>
      <fieldset className="preference-section" disabled={busy}>
        <legend>Defaults for new tasks</legend>
        <p>You can change the reminder on each task.</p>
        <div className="editor-fields preference-grid">
          <ReminderFields
            label="Tasks with a due time"
            format={preferences.time_format}
            timed
            value={preferences.default_timed_reminder}
            onChange={(v) => {
              if (typeof v === 'number' || v === null) edit({ default_timed_reminder: v });
            }}
          />
          <ReminderFields
            label="All-day tasks"
            format={preferences.time_format}
            timed={false}
            value={preferences.default_all_day_reminder}
            onChange={(v) => {
              if (typeof v !== 'number') edit({ default_all_day_reminder: v });
            }}
          />
        </div>
        <p>Reminders use your selected timezone under preferences.</p>
      </fieldset>
      <fieldset className="preference-section" disabled={busy}>
        <legend>Email privacy</legend>
        <p>
          Choose what to include in reminder emails. The task name and due date are always visible.
        </p>
        <div className="editor-fields preference-grid">
          {emailDetails.map(([key, label]) => (
            <VisibilitySelect
              key={key}
              label={label}
              visible={preferences[key]}
              onChange={(visible) => edit({ [key]: visible })}
            />
          ))}
        </div>
      </fieldset>
    </div>
  );
}

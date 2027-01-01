import { inputText } from '../../shared/text';
import { SubmitButton, ValidatedForm } from '../../shared/ui/ValidatedForm';
import { useState } from 'react';
import ColorPicker from '../../shared/ui/ColorPicker';
import { api, changedFields } from '../../shared/api';
import type { Workspace, WorkspaceColor, WorkspaceIconName } from '../../shared/contracts';
import Modal from '../../shared/ui/Modal';
import { ValidatedInput } from '../../shared/ui/fieldValidation';
import WorkspaceIcon, { workspaceIcons } from './WorkspaceIcon';
import { useModalAction } from '../../shared/useActionFeedback';

export default function WorkspaceEditor({
  workspace,
  onClose,
  onSaved,
}: {
  workspace?: Workspace;
  onClose: () => void;
  onSaved: (workspace: Workspace) => void;
}) {
  const [name, setName] = useState(workspace?.name || '');
  const [icon, setIcon] = useState<WorkspaceIconName>(workspace?.icon || 'folder');
  const [color, setColor] = useState<WorkspaceColor>(workspace?.color || 'sage');
  const { busy, modalProps, submitAction } = useModalAction(
    onClose,
    "We couldn't save your workspace.",
  );

  const input = { name: name.trim(), color, icon };
  const changes = workspace && changedFields(workspace, input);

  function submit() {
    return submitAction(async () => {
      const saved =
        workspace && changes
          ? await api.updateWorkspace(workspace.id, changes)
          : await api.createWorkspace(input);
      onSaved(saved);
    });
  }

  return (
    <Modal
      title={workspace ? 'Edit workspace' : 'Create workspace'}
      description={
        workspace?.is_primary
          ? "This is your primary workspace. You can rename it, but you can't delete it."
          : 'Tasks stay separate in each workspace.'
      }
      {...modalProps}
    >
      <ValidatedForm onSubmit={submit} className="modal-editor-form">
        <fieldset className="editor-fields" disabled={busy}>
          <ValidatedInput
            label="Name"
            missing="Enter a workspace name."
            pattern=".*\S.*"
            data-autofocus
            value={name}
            onChange={(event) => setName(inputText(event.target, 60))}
          />
          <fieldset className="workspace-icons">
            <legend>Choose an icon</legend>
            <div className="workspace-icon-choices">
              {Object.entries(workspaceIcons).map(([value, { label, Icon }]) => (
                <label
                  key={value}
                  className={`workspace-icon-choice workspace-${color}`}
                  title={label}
                >
                  <input
                    type="radio"
                    name="workspace-icon"
                    value={value}
                    checked={icon === value}
                    aria-label={label}
                    onChange={() => setIcon(value as WorkspaceIconName)}
                  />
                  <Icon size={21} strokeWidth={1.7} aria-hidden="true" />
                </label>
              ))}
            </div>
          </fieldset>
          <ColorPicker color={color} setColor={setColor} />
          <div className="workspace-preview">
            <WorkspaceIcon color={color} icon={icon} />
            <div>
              <strong>{name.trim() || 'Your workspace'}</strong>
              <p>
                {workspace
                  ? `${workspace.open_count} open ${workspace.open_count === 1 ? 'task' : 'tasks'}`
                  : 'No tasks yet'}
              </p>
            </div>
          </div>
        </fieldset>
        <div className="modal-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <SubmitButton
            className="button primary"
            disabled={busy || (changes && !Object.keys(changes).length)}
          >
            {busy
              ? workspace
                ? 'Saving…'
                : 'Creating…'
              : workspace
                ? 'Save changes'
                : 'Create workspace'}
          </SubmitButton>
        </div>
      </ValidatedForm>
    </Modal>
  );
}

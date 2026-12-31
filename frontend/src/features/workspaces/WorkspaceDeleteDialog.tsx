import { SubmitButton, ValidatedForm } from '../../shared/ui/ValidatedForm';
import { useState } from 'react';
import type { Workspace } from '../../shared/contracts';
import Modal from '../../shared/ui/Modal';
import { WorkspaceSelect } from '../../shared/ui/fieldValidation';
import { useModalAction } from '../../shared/useActionFeedback';

export default function WorkspaceDeleteDialog({
  workspace,
  workspaces,
  onClose,
  onDelete,
}: {
  workspace: Workspace;
  workspaces: Workspace[];
  onClose: () => void;
  onDelete: (destinationId: string) => Promise<void>;
}) {
  const destinations = workspaces.filter((item) => item.id !== workspace.id);
  const [destinationId, setDestinationId] = useState(
    (destinations.find((item) => item.is_default) || destinations[0])?.id || '',
  );
  const { busy, modalProps, submitAction } = useModalAction(
    onClose,
    "We couldn't delete your workspace.",
  );

  function submit() {
    return submitAction(() => onDelete(destinationId));
  }

  return (
    <Modal
      title="Delete workspace?"
      description={
        <>
          Workspace <strong>{workspace.name}</strong> will be permanently deleted. All its tasks,
          including completed tasks, will move to the workspace you choose below
        </>
      }
      {...modalProps}
    >
      <ValidatedForm onSubmit={submit} className="modal-editor-form">
        <fieldset className="editor-fields" disabled={busy}>
          <WorkspaceSelect
            label="Move tasks to"
            missing="Choose a workspace to move your tasks to."
            workspaces={destinations}
            value={destinationId}
            onChange={setDestinationId}
          />
        </fieldset>
        <div className="modal-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
            Keep workspace
          </button>
          <SubmitButton className="button danger" disabled={busy || !destinationId}>
            {busy ? 'Deleting…' : 'Delete workspace'}
          </SubmitButton>
        </div>
      </ValidatedForm>
    </Modal>
  );
}

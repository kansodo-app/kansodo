import type { Task } from '../../shared/contracts';
import Modal from '../../shared/ui/Modal';
import { useModalAction } from '../../shared/useActionFeedback';

export default function TaskDeleteDialog({
  task,
  onClose,
  onDelete,
}: {
  task: Task;
  onClose: () => void;
  onDelete: () => Promise<void>;
}) {
  const { busy, modalProps, submitAction } = useModalAction(
    onClose,
    "We couldn't delete your task.",
  );
  const series = task.recurrence && !task.completed;
  return (
    <Modal
      title={series ? 'Delete this series?' : 'Delete this task?'}
      description={
        <>
          Task <strong>{task.title}</strong> will be permanently deleted.
          {series &&
            ' No future occurrences will be created. Completed tasks will stay in your history.'}
        </>
      }
      {...modalProps}
    >
      <div className="modal-actions">
        <button className="button secondary" disabled={busy} onClick={onClose}>
          Keep task
        </button>
        <button
          className="button danger"
          disabled={busy}
          onClick={() => void submitAction(onDelete)}
        >
          {busy ? 'Deleting…' : series ? 'Delete series' : 'Delete task'}
        </button>
      </div>
    </Modal>
  );
}

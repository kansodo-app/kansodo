import { CircleCheck } from 'lucide-react';

export default function AppToast({
  notice,
  onUndo,
}: {
  notice: { message: string; undoId?: string };
  onUndo: (id: string) => void;
}) {
  const { message, undoId } = notice;
  return (
    <div className="toast" role="status">
      <CircleCheck size={17} aria-hidden="true" />
      <span>{message}</span>
      {undoId && (
        <button type="button" onClick={() => onUndo(undoId)}>
          Undo
        </button>
      )}
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Pencil, Plus, Trash2 } from 'lucide-react';
import type { Workspace } from '../../shared/contracts';
import WorkspaceIcon from './WorkspaceIcon';

export default function WorkspaceSwitcher({
  workspaces,
  selected,
  loading,
  error,
  onSelect,
  onOpen,
  onCreate,
  onEdit,
  onDelete,
}: {
  workspaces: Workspace[];
  selected?: Workspace;
  loading: boolean;
  error: string;
  onOpen: () => void;
  onSelect: (workspace: Workspace) => void;
  onCreate: () => void;
  onEdit: (workspace: Workspace) => void;
  onDelete: (workspace: Workspace) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  function closeAndFocusTrigger() {
    setOpen(false);
    trigger.current?.focus();
  }

  useEffect(() => {
    if (!open) return;
    function close(event: PointerEvent) {
      if (event.target instanceof Node && !ref.current?.contains(event.target)) setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeAndFocusTrigger();
      }
    }
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  return (
    <div
      className="workspace-switcher"
      ref={ref}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <span className="workspace-label">
        Workspace
      </span>
      <button
        className="workspace-trigger"
        ref={trigger}
        type="button"
        aria-label={selected ? `Switch workspace, current: ${selected.name}` : 'Switch workspace'}
        aria-expanded={open}
        aria-controls={open ? 'workspace-choices' : undefined}
        disabled={loading || (!!error && !selected)}
        onClick={() => {
          if (!open) onOpen();
          setOpen(!open);
        }}
      >
        {selected && <WorkspaceIcon color={selected.color} icon={selected.icon} />}
        <span>{loading ? 'Loading workspaces…' : selected?.name || 'Workspaces unavailable'}</span>
        <ChevronDown size={16} />
      </button>
      {open && (
        <div className="workspace-dropdown" id="workspace-choices">
          <p className="workspace-dropdown-heading">Your workspaces</p>
          <div className="workspace-options" role="group" aria-label="Your workspaces">
            {workspaces.map((workspace) => (
              <button
                type="button"
                key={workspace.id}
                className={`workspace-option${workspace.id === selected?.id ? ' selected' : ''}`}
                aria-pressed={workspace.id === selected?.id}
                onClick={() => {
                  onSelect(workspace);
                  closeAndFocusTrigger();
                }}
              >
                <WorkspaceIcon color={workspace.color} icon={workspace.icon} />
                <span className="workspace-name">{workspace.name}</span>
                <span
                  className="badge workspace-count"
                  aria-label={`${workspace.active_count} active ${workspace.active_count === 1 ? 'task' : 'tasks'}`}
                >
                  {workspace.active_count}
                </span>
              </button>
            ))}
          </div>
          {selected && (
            <div className="workspace-management">
              <button
                type="button"
                className="workspace-menu-action"
                onClick={() => {
                  closeAndFocusTrigger();
                  onEdit(selected);
                }}
              >
                <Pencil size={17} />
                Edit workspace
              </button>
              {!selected.is_default && (
                <button
                  type="button"
                  className="workspace-menu-action workspace-delete-action"
                  onClick={() => {
                    closeAndFocusTrigger();
                    onDelete(selected);
                  }}
                >
                  <Trash2 size={17} />
                  Delete workspace
                </button>
              )}
            </div>
          )}
          <button
            className="workspace-create-action"
            type="button"
            onClick={() => {
              closeAndFocusTrigger();
              onCreate();
            }}
          >
            <Plus size={18} />
            Create workspace
          </button>
        </div>
      )}
    </div>
  );
}

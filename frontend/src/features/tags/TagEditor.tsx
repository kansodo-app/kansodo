import { SubmitButton, ValidatedForm } from '../../shared/ui/ValidatedForm';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import type { Tag, WorkspaceColor } from '../../shared/contracts';
import Modal from '../../shared/ui/Modal';
import ColorPicker from '../../shared/ui/ColorPicker';
import { ValidatedInput } from '../../shared/ui/fieldValidation';
import { api } from '../../shared/api';
import { useModalAction } from '../../shared/useActionFeedback';
import { TagBadge, tagNameLimit, useTags } from './Tags';

export default function TagEditor({
  tag,
  initialName = '',
  onClose,
  onSave,
}: {
  tag?: Tag;
  initialName?: string;
  onClose: () => void;
  onSave: (item: Tag) => void;
}) {
  const { saved } = useTags();
  const [color, setColor] = useState<WorkspaceColor>(tag?.color ?? 'sage');
  const [name, setName] = useState(tag?.name ?? initialName.slice(0, tagNameLimit));
  const { busy, modalProps, submitAction } = useModalAction(onClose, "We couldn't save this tag.");
  const unchanged = tag && name.trim() === tag.name && color === tag.color;
  return createPortal(
    <Modal title={tag ? 'Edit tag' : 'New tag'} {...modalProps}>
      <ValidatedForm
        className="modal-editor-form tag-editor"
        onSubmit={(e) => {
          e.stopPropagation();
          void submitAction(async () => {
            const data = { name: name.trim(), color };
            const result = tag ? await api.updateTag(tag.id, data) : await api.createTag(data);
            saved(result);
            onSave(result);
          });
        }}
      >
        <fieldset className="editor-fields" disabled={busy}>
          <div className="tag-name">
            <span aria-hidden="true">
              {name.length} / {tagNameLimit}
            </span>
            <ValidatedInput
              label="Tag name"
              data-autofocus={tag ? undefined : true}
              pattern=".*\S.*"
              missing="Enter a tag name."
              maxLength={tagNameLimit}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <ColorPicker color={color} setColor={setColor} />
          <div>
            <span className="field-label">Preview</span>
            <div className="workspace-preview">
              <TagBadge tag={{ name: name.trim() || 'Tag name', color }} />
            </div>
          </div>
        </fieldset>
        <div className="modal-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <SubmitButton className="button primary" disabled={busy || unchanged}>
            {busy ? 'Saving…' : tag ? 'Save changes' : 'Create tag'}
          </SubmitButton>
        </div>
      </ValidatedForm>
    </Modal>,
    document.body,
  );
}

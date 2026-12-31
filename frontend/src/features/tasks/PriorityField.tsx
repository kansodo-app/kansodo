import { priorityLabels, type Priority } from '../../shared/contracts';
import FieldSelect from '../../shared/ui/FieldSelect';
import { SelectOptions } from '../../shared/ui/fieldValidation';

export default function PriorityField({
  value,
  onChange,
}: {
  value: Priority;
  onChange: (value: Priority) => void;
}) {
  return (
    <label>
      Priority
      <FieldSelect
        aria-label="Priority"
        value={value}
        onChange={(event) => onChange(event.target.value as Priority)}
      >
        <SelectOptions labels={priorityLabels} />
      </FieldSelect>
    </label>
  );
}

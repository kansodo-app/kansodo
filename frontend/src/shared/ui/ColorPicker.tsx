import { Check } from 'lucide-react';
import { workspaceColors, type WorkspaceColor } from '../contracts';
export default function ColorPicker({
  color,
  setColor,
}: {
  color: WorkspaceColor;
  setColor: (value: WorkspaceColor) => void;
}) {
  return (
    <fieldset className="workspace-colors">
      <legend>Choose a color</legend>
      {workspaceColors.map((option) => (
        <label key={option} className={`workspace-swatch workspace-${option}`}>
          <input
            type="radio"
            name="workspace-color"
            value={option}
            checked={color === option}
            aria-label={option[0].toUpperCase() + option.slice(1)}
            onChange={() => setColor(option)}
          />
          {color === option && <Check size={20} aria-hidden="true" />}
        </label>
      ))}
    </fieldset>
  );
}

import {
  BookOpen,
  BriefcaseBusiness,
  Camera,
  Code,
  Coffee,
  Dumbbell,
  Folder,
  Heart,
  House,
  Leaf,
  Lightbulb,
  Music,
  Palette,
  Plane,
  ShoppingCart,
  Target,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { WorkspaceColor, WorkspaceIconName } from '../../shared/contracts';

export const workspaceIcons: Record<WorkspaceIconName, { label: string; Icon: LucideIcon }> = {
  folder: { label: 'Folder', Icon: Folder },
  briefcase: { label: 'Briefcase', Icon: BriefcaseBusiness },
  home: { label: 'Home', Icon: House },
  book: { label: 'Book', Icon: BookOpen },
  code: { label: 'Code', Icon: Code },
  heart: { label: 'Heart', Icon: Heart },
  fitness: { label: 'Fitness', Icon: Dumbbell },
  travel: { label: 'Travel', Icon: Plane },
  goals: { label: 'Goals', Icon: Target },
  ideas: { label: 'Ideas', Icon: Lightbulb },
  music: { label: 'Music', Icon: Music },
  camera: { label: 'Camera', Icon: Camera },
  coffee: { label: 'Coffee', Icon: Coffee },
  nature: { label: 'Nature', Icon: Leaf },
  shopping: { label: 'Shopping', Icon: ShoppingCart },
  art: { label: 'Art', Icon: Palette },
};

export default function WorkspaceIcon({
  color,
  icon,
}: {
  color: WorkspaceColor;
  icon: WorkspaceIconName;
}) {
  const Icon = workspaceIcons[icon]?.Icon ?? Folder;
  return (
    <span
      className={`workspace-icon workspace-${color}`}
      data-workspace-icon={icon}
      aria-hidden="true"
    >
      <Icon size={19} strokeWidth={1.7} />
    </span>
  );
}

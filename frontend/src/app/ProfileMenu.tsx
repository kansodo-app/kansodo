import { ChevronDown, LogOut, Settings2 } from 'lucide-react';
import { useDropdown } from '../shared/useDropdown';

export default function ProfileMenu({
  name,
  email,
  accountPage,
  onOpenAccount,
  onSignOut,
}: {
  name: string;
  email: string;
  accountPage: boolean;
  onOpenAccount: () => void;
  onSignOut: () => void;
}) {
  const menu = useDropdown();
  const initials = name
    .split(/\s+/)
    .map((part) => part[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

  return (
    <details className="profile-menu" {...menu.props}>
      <summary aria-label={name ? `Your account, ${name}` : 'Your account'}>
        <span className="avatar" aria-hidden="true" data-initials={initials} />
        <span className="profile-name">{name}</span>
        <ChevronDown size={14} />
      </summary>
      <div className="profile-dropdown">
        <span className="account-email">{email}</span>
        <a
          href="/account"
          aria-current={accountPage ? 'page' : undefined}
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            menu.close();
            onOpenAccount();
          }}
        >
          <Settings2 size={16} />
          Manage account
        </a>
        <button
          onClick={() => {
            menu.close();
            onSignOut();
          }}
        >
          <LogOut size={16} />
          Sign out
        </button>
      </div>
    </details>
  );
}

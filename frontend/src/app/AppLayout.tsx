import { useState } from 'react';
import type { ComponentProps, ReactNode, Ref } from 'react';
import AppSidebar from './AppSidebar';
import Brand from './Brand';
import ProfileMenu from './ProfileMenu';

interface Props {
  main: Ref<HTMLElement>;
  profile: ComponentProps<typeof ProfileMenu>;
  sidebar: Omit<ComponentProps<typeof AppSidebar>, 'collapsed' | 'setCollapsed'>;
  children: ReactNode;
  dialogs: ReactNode;
}

export default function AppLayout({ main, profile, sidebar, children, dialogs }: Props) {
  const [collapsed, setCollapsed] = useState(false);
  return (
    <div className={collapsed ? 'app-shell collapsed' : 'app-shell'}>
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      <header className="topbar">
        <Brand />
        <ProfileMenu {...profile} />
      </header>
      <AppSidebar {...sidebar} collapsed={collapsed} setCollapsed={setCollapsed} />
      <div className="main-shell">
        <main ref={main} className="main-content" id="main-content" tabIndex={-1}>
          {children}
        </main>
      </div>
      {dialogs}
    </div>
  );
}

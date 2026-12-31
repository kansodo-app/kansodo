import { useEffect, useEffectEvent, useState } from 'react';
import { keycloak, signOut } from '../../shared/auth';

export function useAuthSession(onLogout: () => void) {
  const [authenticated, setAuthenticated] = useState(!!keycloak.authenticated);
  const [signOutFailed, setSignOutFailed] = useState(false);
  const resetSession = useEffectEvent(onLogout);
  useEffect(() => {
    keycloak.onAuthLogout = () => {
      setAuthenticated(false);
      resetSession();
    };
    return () => {
      keycloak.onAuthLogout = undefined;
    };
  }, []);

  function handleSignOut() {
    setSignOutFailed(false);
    signOut().catch(() => setSignOutFailed(true));
  }

  return {
    authenticated,
    handleSignOut,
    signOutFailed,
    dismissSignOutError: () => setSignOutFailed(false),
  };
}

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { request, resetCsrf } from '../api/client';
const Auth = createContext(null);
const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('secret-santa-auth') : null;
export function AuthProvider({ children }) {
  const [state, setState] = useState({ status: 'initializing', user: null, error: '' });
  const generation = useRef(0);
  const sync = useCallback(async () => {
    const id = ++generation.current;
    try {
      const account = await request('/api/auth/me');
      if (id === generation.current) setState({ status: account.user ? 'authenticated' : 'visitor', user: account.user, error: '' });
    } catch (error) {
      if (id === generation.current) setState(previous => ({ ...previous, status: previous.user ? 'authenticated' : 'failure', error: error.message }));
    }
  }, []);
  useEffect(() => {
    sync();
    const invalid = () => { ++generation.current; resetCsrf(); setState({ status: 'visitor', user: null, error: 'Your session ended. Please log in again.' }); };
    const changed = () => { ++generation.current; resetCsrf(); setState({ status: 'initializing', user: null, error: '' }); sync(); };
    const visible = () => { if (document.visibilityState === 'visible') sync(); };
    window.addEventListener('session-invalid', invalid);
    window.addEventListener('focus', sync);
    document.addEventListener('visibilitychange', visible);
    channel?.addEventListener('message', changed);
    return () => { ++generation.current; window.removeEventListener('session-invalid', invalid); window.removeEventListener('focus', sync); document.removeEventListener('visibilitychange', visible); channel?.removeEventListener('message', changed); };
  }, [sync]);
  const authenticate = async (mode, fields) => {
    ++generation.current;
    const account = await request(`/api/auth/${mode}`, { method: 'POST', data: fields });
    ++generation.current; resetCsrf();
    setState({ status: 'authenticated', user: account.user, error: '' });
    channel?.postMessage('changed');
  };
  const logout = async () => {
    await request('/api/auth/logout', { method: 'POST' });
    ++generation.current; resetCsrf();
    setState({ status: 'visitor', user: null, error: '' });
    channel?.postMessage('changed');
  };
  return <Auth.Provider value={{ ...state, authenticate, logout, retry: sync }}>{children}</Auth.Provider>;
}
export const useAuth = () => useContext(Auth);

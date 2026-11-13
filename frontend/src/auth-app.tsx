import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { AuthResponse } from './auth-client';
import { refreshSession } from './auth-client';
import SuperAdminApp from './super-admin-app';
import TenantApp from './tenant-app';

type Mode = 'login' | 'register' | 'invite';

async function submitAuth(path: string, payload: Record<string, string | undefined>): Promise<AuthResponse> {
  const response = await fetch(`/api/v1/auth/${path}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { message?: string | string[] } | null;
    const message = Array.isArray(body?.message) ? body.message.join(', ') : body?.message;
    throw new Error(message || `Authentication failed (${response.status})`);
  }
  return response.json() as Promise<AuthResponse>;
}

export default function AuthApp() {
  const [session, setSession] = useState<AuthResponse | null>(null);
  const invitationToken = new URLSearchParams(window.location.hash.slice(1)).get('invite');
  const [mode, setMode] = useState<Mode>(invitationToken ? 'invite' : 'login');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (invitationToken) {
      fetch('/api/v1/auth/logout', { method: 'POST', credentials: 'include' }).finally(() => setLoading(false));
      return;
    }
    refreshSession().then((current) => {
      setSession(current);
      setLoading(false);
    });
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError('');
    const form = new FormData(event.currentTarget);
    const email = String(form.get('email') ?? '');
    const password = String(form.get('password') ?? '');
    const tenantSlug = String(form.get('tenantSlug') ?? '').trim() || undefined;
    try {
      const payload = mode === 'invite'
        ? { invitationToken: invitationToken ?? undefined, name: String(form.get('name') ?? ''), password }
        : mode === 'login'
        ? { email, password, tenantSlug }
        : {
            email,
            password,
            name: String(form.get('name') ?? ''),
            tenantName: String(form.get('tenantName') ?? ''),
            tenantSlug,
          };
      const endpoint = mode === 'invite' ? 'accept-invitation' : mode;
      setSession(await submitAuth(endpoint, payload));
      if (mode === 'invite') window.history.replaceState({}, '', window.location.pathname);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not authenticate');
    } finally {
      setSubmitting(false);
    }
  }

  async function logout() {
    await fetch('/api/v1/auth/logout', { method: 'POST', credentials: 'include' }).catch(() => undefined);
    setSession(null);
    setMode(invitationToken ? 'invite' : 'login');
  }

  if (loading) {
    return <div className="auth-loading"><div className="brand-mark">K</div><span className="loader" />Loading your workspace…</div>;
  }

  if (session) {
    const appProps = {
      session,
      onAccessToken: (accessToken: string) => setSession((current) => current ? { ...current, accessToken } : current),
      onLogout: () => void logout(),
    };
    return session.user.platformRole === 'SUPER_ADMIN'
      ? <SuperAdminApp {...appProps} />
      : <TenantApp {...appProps} />;
  }

  return <div className="auth-layout">
    <aside className="auth-aside">
      <div className="auth-brand"><span className="brand-mark">K</span><span>Knowledge<span className="brand-light">Hub</span></span></div>
      <div className="auth-pitch"><p className="eyebrow">YOUR KNOWLEDGE, CONNECTED</p><h1>Make your organization’s knowledge work for everyone.</h1><p>Bring internal documents together and help your team find trusted answers, faster.</p><div className="pitch-art"><div className="orbit orbit-one" /><div className="orbit orbit-two" /><div className="orbit orbit-three" /><div className="orbit-center">✳</div><span className="orbit-node node-one">▤</span><span className="orbit-node node-two">⌕</span><span className="orbit-node node-three">✧</span></div></div>
      <div className="auth-aside-footer">Private knowledge. Clear answers.</div>
    </aside>
    <main className="auth-main">
      <div className="auth-card-wrap">
        <div className="auth-mobile-brand"><span className="brand-mark">K</span><span>KnowledgeHub</span></div>
        <div className="auth-card">
          <div className="auth-card-heading"><p className="eyebrow">{mode === 'login' ? 'WELCOME BACK' : mode === 'invite' ? 'JOIN YOUR TEAM' : 'GET STARTED'}</p><h2>{mode === 'login' ? 'Sign in to your workspace' : mode === 'invite' ? 'Accept your invitation' : 'Create your workspace'}</h2><p>{mode === 'login' ? 'Enter your account details to continue.' : mode === 'invite' ? 'Set your name and password to join your organization.' : 'Your organization and admin account will be created together.'}</p></div>
          {error && <div className="alert error" role="alert"><span>!</span>{error}</div>}
          <form className="auth-form" onSubmit={(event) => void submit(event)}>
            {(mode === 'register' || mode === 'invite') && <label>Your name<input name="name" autoComplete="name" required minLength={2} maxLength={120} placeholder="Jordan Doe" /></label>}
            {mode === 'register' && <label>Organization name<input name="tenantName" autoComplete="organization" required minLength={2} maxLength={120} placeholder="Acme Corporation" /></label>}
            {mode !== 'invite' && <label>Email address<input name="email" type="email" autoComplete="email" required maxLength={254} placeholder="you@company.com" /></label>}
            <label>Password<input name="password" type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required minLength={mode === 'login' ? 1 : 12} maxLength={128} placeholder={mode === 'login' ? 'Your password' : 'At least 12 characters'} /></label>
            {mode !== 'invite' && <label>Organization slug <span className="optional">{mode === 'login' ? 'Optional unless you belong to multiple organizations' : 'Optional'}</span><input name="tenantSlug" maxLength={80} pattern="[a-z0-9]+(-[a-z0-9]+)*" placeholder="acme-corporation" /></label>}
            <button className="button primary auth-submit" disabled={submitting || (mode === 'invite' && !invitationToken)}>{submitting ? 'Please wait…' : mode === 'login' ? 'Sign in' : mode === 'invite' ? 'Join organization' : 'Create organization'}</button>
          </form>
          {mode !== 'invite' && <div className="auth-switch">{mode === 'login' ? 'New to KnowledgeHub?' : 'Already have an account?'} <button onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError(''); }}>{mode === 'login' ? 'Create an account' : 'Sign in'}</button></div>}
          {mode === 'register' && <p className="auth-footnote">By creating an account, you’ll become the first administrator of this organization.</p>}
        </div>
        <p className="auth-legal">Secure access to your organization’s private knowledge.</p>
      </div>
    </main>
  </div>;
}

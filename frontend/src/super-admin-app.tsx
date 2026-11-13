import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { AuthResponse } from './auth-client';
import { authenticatedFetch } from './auth-client';

type Tenant = { id: string; name: string; slug: string; status: 'ACTIVE' | 'DISABLED'; createdAt: string };
type Props = { session: AuthResponse; onAccessToken: (token: string) => void; onLogout: () => void };

export default function SuperAdminApp({ session, onAccessToken, onLogout }: Props) {
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [creating, setCreating] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [inviteTenant, setInviteTenant] = useState<Tenant | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteUrl, setInviteUrl] = useState('');
  const [inviting, setInviting] = useState(false);

  async function api<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await authenticatedFetch(`/api/v1/tenants${path}`, session.accessToken, onAccessToken, init);
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { message?: string | string[] } | null;
      const message = Array.isArray(body?.message) ? body.message.join(', ') : body?.message;
      throw new Error(message || `Request failed (${response.status})`);
    }
    return response.json() as Promise<T>;
  }

  async function load() {
    setLoading(true);
    try {
      setTenants(await api<Tenant[]>(''));
      setError('');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load tenants');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, [session.user.id]);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCreating(true);
    setError('');
    setNotice('');
    try {
      await api<Tenant>('', { method: 'POST', body: JSON.stringify({ name: name.trim(), slug: slug.trim() || undefined }) });
      setName('');
      setSlug('');
      setNotice('Organization created. Its administrator can register an account using its organization name.');
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not create organization');
    } finally {
      setCreating(false);
    }
  }

  async function createAdminInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!inviteTenant) return;
    setInviting(true);
    setError('');
    setNotice('');
    try {
      const invitation = await api<{ token: string }>(`/${inviteTenant.id}/invitations`, {
        method: 'POST',
        body: JSON.stringify({ email: inviteEmail.trim(), role: 'TENANT_ADMIN' }),
      });
      const link = new URL(window.location.origin);
      link.hash = new URLSearchParams({ invite: invitation.token }).toString();
      setInviteUrl(link.toString());
      setNotice(`Administrator invitation created for ${inviteEmail}.`);
      setInviteEmail('');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not create invitation');
    } finally {
      setInviting(false);
    }
  }

  return <div className="shell">
    <aside className="rail"><div className="brand-mark">K</div><div className="rail-line" /><span className="rail-icon active">▦</span><span className="rail-icon muted">⌘</span><div className="rail-bottom">AK</div></aside>
    <main className="workspace">
      <header className="topbar"><div className="crumb"><span>Platform</span><b>/</b><strong>Organizations</strong></div><div className="profile"><span className="status-dot" />{session.user.name}<span className="avatar">{session.user.name.slice(0, 1).toUpperCase()}</span><button className="text-button" onClick={onLogout}>Sign out</button></div></header>
      <div className="page-content">
        <div className="heading-row"><div><p className="eyebrow">PLATFORM ADMINISTRATION</p><h1>Organizations</h1><p className="subtitle">Create and inspect tenant workspaces.</p></div></div>
        {error && <div className="alert error" role="alert"><span>!</span>{error}</div>}
        {notice && <div className="alert success" role="status"><span>✓</span>{notice}</div>}
        <section className="content-grid platform-grid">
          <article className="panel list-panel"><div className="panel-heading"><div><h2>All organizations</h2><p>Most recently created, up to 100</p></div><button className="icon-button" onClick={() => void load()} aria-label="Refresh organizations">↻</button></div>
            {loading ? <div className="empty-state"><span className="loader" />Loading organizations…</div> : tenants.length === 0 ? <div className="empty-state"><strong>No organizations yet</strong><span>Create one to get started.</span></div> : <div className="tenant-list">{tenants.map((tenant) => <div className="tenant-row read-only-row" key={tenant.id}><span className="tenant-avatar">{tenant.name.slice(0, 1).toUpperCase()}</span><span className="tenant-summary"><strong>{tenant.name}</strong><small>{tenant.slug}</small></span><span className={`badge ${tenant.status.toLowerCase()}`}>{tenant.status === 'ACTIVE' ? 'Active' : 'Disabled'}</span><button className="button secondary small" onClick={() => { setInviteTenant(tenant); setInviteUrl(''); setInviteEmail(''); }}>Invite admin</button></div>)}</div>}
          </article>
          <article className="panel detail-panel"><div className="panel-heading"><div><h2>Create organization</h2><p>Provision an isolated tenant workspace.</p></div></div><form className="tenant-form" onSubmit={(event) => void create(event)}>
            <label>Organization name<input required minLength={2} maxLength={120} value={name} onChange={(event) => setName(event.target.value)} placeholder="Acme Corporation" /></label>
            <label>Organization slug <span className="optional">Optional</span><input maxLength={80} pattern="[a-z0-9]+(-[a-z0-9]+)*" value={slug} onChange={(event) => setSlug(event.target.value)} placeholder="generated-from-name" /><small>Lowercase letters, numbers, and hyphens.</small></label>
            <button className="button primary" disabled={creating}>{creating ? 'Creating…' : 'Create organization'}</button>
          </form></article>
          {inviteTenant && <article className="panel detail-panel"><div className="panel-heading"><div><h2>Invite tenant administrator</h2><p>{inviteTenant.name}</p></div><button className="icon-button" onClick={() => setInviteTenant(null)} aria-label="Close invitation form">×</button></div><form className="tenant-form" onSubmit={(event) => void createAdminInvite(event)}><label>Email address<input type="email" required maxLength={254} value={inviteEmail} onChange={(event) => setInviteEmail(event.target.value)} placeholder="admin@company.com" /></label><button className="button primary" disabled={inviting}>{inviting ? 'Creating invitation…' : 'Create invitation link'}</button>{inviteUrl && <label>Share this one-time invitation link<input readOnly value={inviteUrl} onFocus={(event) => event.currentTarget.select()} /></label>}</form></article>}
        </section>
        <footer className="page-footer"><span>AI Knowledge Hub</span><span>Platform super administrator</span></footer>
      </div>
    </main>
  </div>;
}

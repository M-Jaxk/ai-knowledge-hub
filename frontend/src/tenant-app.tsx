import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { AuthResponse } from './auth-client';
import { authenticatedFetch } from './auth-client';
import ChatApp from './chat-app';
import DocumentsApp from './documents-app';
import ProductImportsApp from './product-imports-app';
import ProductVisualSearch from './product-visual-search';

type Tenant = {
  id: string;
  name: string;
  slug: string;
  status: 'ACTIVE' | 'DISABLED';
  settings: {
    limits: { maxUsers: number; maxDocuments: number; maxStorageMb: number };
    timezone?: string;
    allowDocumentSharing?: boolean;
  };
  createdAt: string;
};
type Usage = {
  usage: {
    users: number;
    documents: number;
    images: number;
    storageBytes: number;
  };
  limits: Tenant['settings']['limits'];
  usageTracking: string;
};
type Props = {
  session: AuthResponse;
  onAccessToken: (token: string) => void;
  onLogout: () => void;
};

async function api<T>(
  path: string,
  session: AuthResponse,
  onAccessToken: Props['onAccessToken'],
  init?: RequestInit,
): Promise<T> {
  const response = await authenticatedFetch(
    `/api/v1/tenants${path}`,
    session.accessToken,
    onAccessToken,
    init,
  );
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      message?: string | string[];
    } | null;
    const message = Array.isArray(body?.message)
      ? body.message.join(', ')
      : body?.message;
    throw new Error(message || `Request failed (${response.status})`);
  }
  return response.json() as Promise<T>;
}

export default function TenantApp({ session, onAccessToken, onLogout }: Props) {
  const [section, setSection] = useState<
    'organization' | 'documents' | 'images' | 'imports' | 'chat'
  >('chat');
  const [tenant, setTenant] = useState<Tenant | null>(null);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [editing, setEditing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<
    'MANAGER' | 'EMPLOYEE' | 'VIEWER'
  >('EMPLOYEE');
  const [inviteUrl, setInviteUrl] = useState('');
  const [inviting, setInviting] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const current = await api<Tenant>('/current', session, onAccessToken);
      const currentUsage = await api<Usage>(
        '/current/usage',
        session,
        onAccessToken,
      );
      setTenant(current);
      setUsage(currentUsage);
      setName(current.name);
      setSlug(current.slug);
      setError('');
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Could not load organization',
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, [session.user.id]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const updated = await api<Tenant>('/current', session, onAccessToken, {
        method: 'PATCH',
        body: JSON.stringify({ name: name.trim(), slug: slug.trim() }),
      });
      setTenant(updated);
      setName(updated.name);
      setSlug(updated.slug);
      setEditing(false);
      setNotice('Organization settings saved.');
      const nextUsage = await api<Usage>(
        '/current/usage',
        session,
        onAccessToken,
      );
      setUsage(nextUsage);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Could not update organization',
      );
    } finally {
      setSaving(false);
    }
  }

  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setInviting(true);
    setError('');
    setNotice('');
    try {
      const created = await api<{ token: string; expiresAt: string }>(
        '/current/invitations',
        session,
        onAccessToken,
        {
          method: 'POST',
          body: JSON.stringify({ email: inviteEmail.trim(), role: inviteRole }),
        },
      );
      const link = new URL(window.location.origin);
      link.hash = new URLSearchParams({ invite: created.token }).toString();
      setInviteUrl(link.toString());
      setInviteEmail('');
      setNotice(
        `Invitation created. It expires ${new Date(created.expiresAt).toLocaleString()}.`,
      );
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Could not create invitation',
      );
    } finally {
      setInviting(false);
    }
  }

  const isAdmin =
    session.tenant?.role === 'TENANT_ADMIN' ||
    session.user.platformRole === 'SUPER_ADMIN';

  return (
    <div
      className={`shell navigation-shell ${section === 'chat' ? 'chat-shell' : ''}`}
    >
      <aside className="rail">
        <div className="rail-brand">
          <div className="brand-mark">K</div>
          <strong>
            Knowledge<span>Hub</span>
          </strong>
        </div>
        <nav className="rail-navigation" aria-label="Main navigation">
          <button
            type="button"
            className={`rail-link ${section === 'chat' ? 'active' : ''}`}
            title="Ask a Question"
            aria-current={section === 'chat' ? 'page' : undefined}
            onClick={() => setSection('chat')}
          >
            <span aria-hidden="true">⌕</span>
            Ask a Question
          </button>
          <button
            type="button"
            className={`rail-link ${section === 'documents' ? 'active' : ''}`}
            title="Knowledge Sources"
            aria-current={section === 'documents' ? 'page' : undefined}
            onClick={() => setSection('documents')}
          >
            <span aria-hidden="true">▤</span>
            Knowledge Sources
          </button>
          <button
            type="button"
            className={`rail-link ${section === 'images' ? 'active' : ''}`}
            title="Product Search"
            aria-current={section === 'images' ? 'page' : undefined}
            onClick={() => setSection('images')}
          >
            <span aria-hidden="true">▧</span>
            Product Search
          </button>
          {isAdmin && session.tenant && (
            <button
              type="button"
              className={`rail-link ${section === 'imports' ? 'active' : ''}`}
              title="Product Imports"
              aria-current={section === 'imports' ? 'page' : undefined}
              onClick={() => setSection('imports')}
            >
              <span aria-hidden="true">▦</span>
              Product Imports
            </button>
          )}
          <button
            type="button"
            className={`rail-link ${section === 'organization' ? 'active' : ''}`}
            title="Organization"
            aria-current={section === 'organization' ? 'page' : undefined}
            onClick={() => setSection('organization')}
          >
            <span aria-hidden="true">⚙</span>
            Organization
          </button>
        </nav>
        <div className="rail-profile">
          <span className="rail-avatar">
            {session.user.name.slice(0, 1).toUpperCase()}
          </span>
          <span className="rail-profile-details">
            <strong>{session.user.name}</strong>
            <small>{session.tenant?.role ?? 'Platform administrator'}</small>
          </span>
          <button type="button" className="rail-signout" onClick={onLogout}>
            Sign out
          </button>
        </div>
      </aside>
      <main className="workspace">
        {section !== 'chat' && (
          <header className="topbar">
            <h1 className="topbar-title">
              {section === 'documents'
                ? 'Knowledge Sources'
                : section === 'images'
                  ? 'Product Search'
                  : section === 'imports'
                    ? 'Product Imports'
                    : 'Organization'}
            </h1>
            <div className="topbar-account">
              {session.tenant?.name && <span>{session.tenant.name}</span>}
              <span className="avatar">
                {session.user.name.slice(0, 1).toUpperCase()}
              </span>
            </div>
          </header>
        )}
        <div className="page-content">
          {section === 'chat' ? (
            <ChatApp session={session} onAccessToken={onAccessToken} />
          ) : section === 'documents' ? (
            <DocumentsApp session={session} onAccessToken={onAccessToken} />
          ) : section === 'images' ? (
            <ProductVisualSearch
              session={session}
              onAccessToken={onAccessToken}
            />
          ) : section === 'imports' && isAdmin && session.tenant ? (
            <ProductImportsApp
              session={session}
              onAccessToken={onAccessToken}
            />
          ) : (
            <>
              <div className="heading-row">
                <div>
                  <p className="eyebrow">WORKSPACE SETTINGS</p>
                  <h1>Organization</h1>
                  <p className="subtitle">
                    Manage your organization profile and view resource usage.
                  </p>
                </div>
                {isAdmin && tenant && !editing && (
                  <button
                    className="button primary"
                    onClick={() => setEditing(true)}
                  >
                    Edit settings
                  </button>
                )}
              </div>
              {error && (
                <div className="alert error" role="alert">
                  <span>!</span>
                  {error}
                </div>
              )}
              {notice && (
                <div className="alert success" role="status">
                  <span>✓</span>
                  {notice}
                </div>
              )}
              {loading ? (
                <div className="panel empty-detail">
                  <span className="loader" /> Loading your organization…
                </div>
              ) : !session.tenant ? (
                <div className="panel empty-detail">
                  Platform administrator account · use the platform API for
                  tenant administration.
                </div>
              ) : tenant ? (
                <div className="content-grid current-tenant-grid">
                  <section className="panel detail-panel">
                    <div className="panel-heading">
                      <div>
                        <h2>Organization profile</h2>
                        <p>Tenant settings and membership</p>
                      </div>
                      <span className={`badge ${tenant.status.toLowerCase()}`}>
                        {tenant.status === 'ACTIVE' ? 'Active' : 'Disabled'}
                      </span>
                    </div>
                    {editing ? (
                      <form
                        className="tenant-form"
                        onSubmit={(event) => void save(event)}
                      >
                        <label>
                          Organization name
                          <input
                            required
                            minLength={2}
                            maxLength={120}
                            value={name}
                            onChange={(event) => setName(event.target.value)}
                          />
                        </label>
                        <label>
                          Organization slug
                          <input
                            required
                            minLength={2}
                            maxLength={80}
                            pattern="[a-z0-9]+(-[a-z0-9]+)*"
                            value={slug}
                            onChange={(event) => setSlug(event.target.value)}
                          />
                          <small>
                            Lowercase letters, numbers, and hyphens. Slugs must
                            be unique.
                          </small>
                        </label>
                        <div className="form-actions">
                          <button
                            type="button"
                            className="button secondary"
                            onClick={() => {
                              setEditing(false);
                              setName(tenant.name);
                              setSlug(tenant.slug);
                            }}
                          >
                            Cancel
                          </button>
                          <button className="button primary" disabled={saving}>
                            {saving ? 'Saving…' : 'Save changes'}
                          </button>
                        </div>
                      </form>
                    ) : (
                      <div className="detail-body">
                        <div className="identity-card">
                          <span className="identity-avatar">
                            {tenant.name.slice(0, 1).toUpperCase()}
                          </span>
                          <div>
                            <h3>{tenant.name}</h3>
                            <span className="slug">{tenant.slug}</span>
                          </div>
                        </div>
                        <dl className="meta-list">
                          <div>
                            <dt>Organization ID</dt>
                            <dd className="mono">{tenant.id}</dd>
                          </div>
                          <div>
                            <dt>Your role</dt>
                            <dd>
                              {session.tenant?.role ?? 'Platform administrator'}
                            </dd>
                          </div>
                          <div>
                            <dt>Created</dt>
                            <dd>
                              {new Date(tenant.createdAt).toLocaleDateString(
                                undefined,
                                { dateStyle: 'medium' },
                              )}
                            </dd>
                          </div>
                          <div>
                            <dt>Timezone</dt>
                            <dd>{tenant.settings.timezone ?? 'UTC'}</dd>
                          </div>
                          <div>
                            <dt>Document sharing</dt>
                            <dd>
                              {tenant.settings.allowDocumentSharing
                                ? 'Allowed'
                                : 'Disabled'}
                            </dd>
                          </div>
                        </dl>
                      </div>
                    )}
                  </section>
                  <section className="panel usage-panel">
                    <div className="panel-heading">
                      <div>
                        <h2>Usage &amp; limits</h2>
                        <p>Current resource consumption</p>
                      </div>
                      <span className="usage-symbol">⌁</span>
                    </div>
                    {usage ? (
                      <>
                        <div className="usage-metrics">
                          <div>
                            <span>Members</span>
                            <strong>
                              {usage.usage.users}
                              <small> / {usage.limits.maxUsers}</small>
                            </strong>
                          </div>
                          <div>
                            <span>Documents</span>
                            <strong>
                              {usage.usage.documents}
                              <small> / {usage.limits.maxDocuments}</small>
                            </strong>
                          </div>
                          <div>
                            <span>Images</span>
                            <strong>{usage.usage.images}</strong>
                            <small>caption indexed</small>
                          </div>
                          <div>
                            <span>Storage</span>
                            <strong>
                              {(
                                usage.usage.storageBytes /
                                (1024 * 1024)
                              ).toFixed(0)}
                              <small> / {usage.limits.maxStorageMb} MB</small>
                            </strong>
                          </div>
                        </div>
                        <div className="usage-note">
                          <span>i</span>
                          {usage.usageTracking}
                        </div>
                      </>
                    ) : (
                      <div className="usage-loading">
                        No usage data available.
                      </div>
                    )}
                  </section>
                  {session.tenant?.role === 'TENANT_ADMIN' && (
                    <section className="panel detail-panel invite-panel">
                      <div className="panel-heading">
                        <div>
                          <h2>Invite a teammate</h2>
                          <p>
                            Invitations are single-use and expire after 7 days.
                          </p>
                        </div>
                      </div>
                      <form
                        className="tenant-form"
                        onSubmit={(event) => void invite(event)}
                      >
                        <label>
                          Email address
                          <input
                            type="email"
                            required
                            maxLength={254}
                            value={inviteEmail}
                            onChange={(event) =>
                              setInviteEmail(event.target.value)
                            }
                            placeholder="teammate@company.com"
                          />
                        </label>
                        <label>
                          Organization role
                          <select
                            value={inviteRole}
                            onChange={(event) =>
                              setInviteRole(
                                event.target.value as typeof inviteRole,
                              )
                            }
                          >
                            <option value="MANAGER">Manager</option>
                            <option value="EMPLOYEE">Employee</option>
                            <option value="VIEWER">Viewer</option>
                          </select>
                        </label>
                        <button className="button primary" disabled={inviting}>
                          {inviting
                            ? 'Creating invitation…'
                            : 'Create invitation link'}
                        </button>
                        {inviteUrl && (
                          <label>
                            Share this one-time invitation link
                            <input
                              readOnly
                              value={inviteUrl}
                              onFocus={(event) => event.currentTarget.select()}
                            />
                            <small>
                              Anyone with this link can create one account for
                              the invited email.
                            </small>
                          </label>
                        )}
                      </form>
                    </section>
                  )}
                </div>
              ) : null}
            </>
          )}
          <footer className="page-footer">
            <span>AI Knowledge Hub</span>
            <span>
              {session.tenant?.name ?? 'Platform administration'} ·{' '}
              {session.tenant?.role ?? session.user.platformRole}
            </span>
          </footer>
        </div>
      </main>
    </div>
  );
}

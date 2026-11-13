export type AuthResponse = {
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  user: { id: string; email: string; name: string; platformRole: 'USER' | 'SUPER_ADMIN' };
  tenant: { id: string; name: string; slug: string; role: string } | null;
};

let refreshInFlight: Promise<AuthResponse | null> | null = null;

export async function refreshSession(): Promise<AuthResponse | null> {
  if (!refreshInFlight) {
    refreshInFlight = fetch('/api/v1/auth/refresh', {
      method: 'POST',
      credentials: 'include',
    })
      .then(async (response) => response.ok ? response.json() as Promise<AuthResponse> : null)
      .catch(() => null)
      .finally(() => { refreshInFlight = null; });
  }
  return refreshInFlight;
}

export async function authenticatedFetch(
  path: string,
  accessToken: string,
  onRefresh: (token: string) => void,
  init?: RequestInit,
): Promise<Response> {
  const isFormData = typeof FormData !== 'undefined' && init?.body instanceof FormData;
  const send = (token: string) => {
    const headers = new Headers(init?.headers);
    if (init?.body && !isFormData && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    headers.set('Authorization', `Bearer ${token}`);
    return fetch(path, { ...init, credentials: 'include', headers });
  };

  const response = await send(accessToken);
  if (response.status !== 401) return response;

  const renewed = await refreshSession();
  if (!renewed) return response;
  onRefresh(renewed.accessToken);
  return send(renewed.accessToken);
}

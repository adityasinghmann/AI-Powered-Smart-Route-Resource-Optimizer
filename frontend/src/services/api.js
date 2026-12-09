export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000').replace(/\/$/, '');

export class ApiError extends Error {
  constructor(message, status, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const optimizeRoute = (payload, signal) => request('/optimize-route', { method: 'POST', body: JSON.stringify(payload), signal });
export const simulateTraffic = (payload, signal) => request('/simulate-traffic', { method: 'POST', body: JSON.stringify(payload), signal });

async function request(path, { headers, ...options } = {}) {
  let response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...options,
      headers: { 'Content-Type': 'application/json', ...headers }
    });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new ApiError(`Cannot reach the API at ${API_BASE_URL}. Is the backend running?`, 0);
  }
  // Proxies and crashed servers can return HTML; never assume JSON.
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON body */
  }
  if (!response.ok) {
    throw new ApiError(data?.message || `Request failed with HTTP ${response.status}`, response.status, data?.details);
  }
  return data;
}

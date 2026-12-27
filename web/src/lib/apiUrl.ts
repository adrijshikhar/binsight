export function apiUrl(path: string): string {
  return `${(import.meta.env.VITE_API_BASE || '').replace(/\/+$/, '')}${path}`
}

/**
 * Custom illustrated SVG map markers inspired by minimal location-app cartography.
 * Anchored precisely at their geographic coordinate centers.
 */

export function createRestaurantMarkerHtml(label?: string, highlighted = false): string {
  const ring = highlighted ? '#E53935' : '#171717';
  const safeLabel = label
    ? `<div style="margin-top:3px;padding:2px 6px;border-radius:6px;background:rgba(255,255,255,0.95);color:#171717;font-size:11px;font-weight:600;white-space:nowrap;box-shadow:0 1px 4px rgba(0,0,0,0.12);border:1px solid rgba(0,0,0,0.08);">${escapeHtml(label)}</div>`
    : '';
  return `
    <div style="display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-50%);cursor:pointer;">
      <div style="width:36px;height:36px;border-radius:11px;background:#FFFFFF;border:2px solid ${ring};box-shadow:0 4px 12px rgba(0,0,0,0.14);display:flex;align-items:center;justify-content:center;">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M4 10.5L5.5 5H18.5L20 10.5" fill="#E53935"/>
          <path d="M4 10.5H20C20 12 18.8 13 17.4 13C16 13 15 12 15 10.5C15 12 13.7 13 12 13C10.3 13 9 12 9 10.5C9 12 8 13 6.6 13C5.2 13 4 12 4 10.5Z" fill="#B71C1C"/>
          <rect x="6" y="13" width="12" height="7" rx="1" fill="#F5F2EB" stroke="#3F3F46" stroke-width="1.2"/>
          <rect x="10" y="15.5" width="4" height="4.5" rx="0.5" fill="#3F3F46"/>
        </svg>
      </div>
      ${safeLabel}
    </div>
  `;
}

export function createCustomerMarkerHtml(label?: string): string {
  const safeLabel = label
    ? `<div style="margin-top:3px;padding:2px 6px;border-radius:6px;background:rgba(255,255,255,0.95);color:#171717;font-size:11px;font-weight:600;white-space:nowrap;box-shadow:0 1px 4px rgba(0,0,0,0.12);border:1px solid rgba(0,0,0,0.08);">${escapeHtml(label)}</div>`
    : '';
  return `
    <div style="display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-50%);cursor:pointer;">
      <div style="width:32px;height:32px;border-radius:9999px;background:#171717;border:2.5px solid #FFFFFF;box-shadow:0 4px 12px rgba(0,0,0,0.2);display:flex;align-items:center;justify-content:center;">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M4 11L12 4L20 11V19C20 19.6 19.6 20 19 20H14.5V14.5H9.5V20H5C4.4 20 4 19.6 4 19V11Z" fill="#FFFFFF"/>
        </svg>
      </div>
      ${safeLabel}
    </div>
  `;
}

export function createRiderMarkerHtml(options: {
  headingDeg?: number;
  selected?: boolean;
  status?: 'AVAILABLE' | 'ASSIGNED' | 'BUSY' | 'OFFLINE';
  compact?: boolean;
}): string {
  const { headingDeg = 0, selected = false, status = 'BUSY', compact = false } = options;
  const size = compact ? 30 : selected ? 42 : 38;
  const bodyColor =
    status === 'OFFLINE'
      ? '#9CA3AF'
      : status === 'AVAILABLE'
        ? '#16834B'
        : '#E53935';
  const ringColor = selected ? '#E53935' : '#FFFFFF';

  // Top-down scooter SVG oriented North (0 deg) so CSS rotate(headingDeg) aligns with travel direction.
  return `
    <div style="width:${size}px;height:${size}px;transform:translate(-50%,-50%);display:flex;align-items:center;justify-content:center;cursor:pointer;">
      <div style="width:${size}px;height:${size}px;border-radius:9999px;background:#FFFFFF;border:2.5px solid ${ringColor};box-shadow:0 4px 14px rgba(0,0,0,0.22);display:flex;align-items:center;justify-content:center;transform:rotate(${Math.round(headingDeg)}deg);transition:transform 450ms ease-out;">
        <svg width="${Math.round(size * 0.66)}" height="${Math.round(size * 0.66)}" viewBox="0 0 28 28" fill="none" xmlns="http://www.w3.org/2000/svg">
          <!-- Front wheel -->
          <rect x="12.2" y="2.2" width="3.6" height="5.5" rx="1.8" fill="#1F2937"/>
          <!-- Handlebar -->
          <rect x="7" y="7.5" width="14" height="2.2" rx="1.1" fill="#374151"/>
          <!-- Scooter body -->
          <path d="M10.5 8.5C10.5 6.8 12.1 5.6 14 5.6C15.9 5.6 17.5 6.8 17.5 8.5L18.2 19C18.2 21.1 16.4 22.8 14 22.8C11.6 22.8 9.8 21.1 9.8 19L10.5 8.5Z" fill="#F3F4F6" stroke="#374151" stroke-width="1.2"/>
          <!-- Rider helmet -->
          <circle cx="14" cy="12" r="3.4" fill="#171717"/>
          <path d="M11.6 10.6C12.3 9.7 13.1 9.4 14 9.4C14.9 9.4 15.7 9.7 16.4 10.6" stroke="#E5E7EB" stroke-width="1.2" stroke-linecap="round"/>
          <!-- Insulated delivery box -->
          <rect x="9.6" y="16" width="8.8" height="8" rx="1.8" fill="${bodyColor}" stroke="#FFFFFF" stroke-width="1.1"/>
        </svg>
      </div>
    </div>
  `;
}

export function createNumberedStopHtml(num: number, type: 'PICKUP' | 'DELIVER'): string {
  const bg = type === 'PICKUP' ? '#E53935' : '#171717';
  return `
    <div style="width:28px;height:28px;transform:translate(-50%,-50%);border-radius:9999px;background:${bg};color:#FFFFFF;border:2px solid #FFFFFF;box-shadow:0 3px 10px rgba(0,0,0,0.22);display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:700;font-family:'Plus Jakarta Sans',sans-serif;">
      ${num}
    </div>
  `;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

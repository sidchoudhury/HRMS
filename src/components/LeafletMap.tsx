import { useEffect, useRef } from 'react';
import L from 'leaflet';

export interface MapMarker { lat: number; lng: number; label: string; color?: string; text?: string; popup?: string; onClick?: () => void }
export interface MapCircle { lat: number; lng: number; radius: number; color?: string; label?: string }
export interface MapLine { points: [number, number][]; color?: string; dashed?: boolean }
interface Props { markers?: MapMarker[]; circles?: MapCircle[]; lines?: MapLine[]; height?: number | string; center?: [number, number]; zoom?: number; onPick?: (lat: number, lng: number) => void; fitKey?: unknown }

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const pin = (color: string, text: string) => L.divIcon({ className: '', iconSize: [28, 28], iconAnchor: [14, 14], html: `<div class="map-pin" style="width:28px;height:28px;background:${color}">${esc(text)}</div>` });

/** Thin imperative Leaflet wrapper (OpenStreetMap tiles) */
export function LeafletMap({ markers = [], circles = [], lines = [], height = 380, center = [20.2761, 85.8312], zoom = 13, onPick, fitKey }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const pick = useRef(onPick);
  pick.current = onPick;

  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current, { center, zoom, scrollWheelZoom: true });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }).addTo(m);
    layer.current = L.layerGroup().addTo(m);
    m.on('click', (e) => pick.current?.(e.latlng.lat, e.latlng.lng));
    map.current = m;
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(el.current);
    return () => { ro.disconnect(); m.remove(); map.current = null; };
  }, []); // eslint-disable-line

  const sig = JSON.stringify([markers, circles, lines]);
  useEffect(() => {
    const g = layer.current;
    if (!g || !map.current) return;
    g.clearLayers();
    const pts: [number, number][] = [];
    for (const c of circles) { const ci = L.circle([c.lat, c.lng], { radius: c.radius, color: c.color ?? '#059669', weight: 1.5, fillOpacity: 0.08 }).addTo(g); if (c.label) ci.bindTooltip(c.label); pts.push([c.lat, c.lng]); }
    for (const l of lines) { if (l.points.length > 1) L.polyline(l.points, { color: l.color ?? '#2563eb', weight: 4, opacity: 0.85, dashArray: l.dashed ? '8 10' : undefined }).addTo(g); pts.push(...l.points); }
    for (const mk of markers) {
      const m = L.marker([mk.lat, mk.lng], { icon: pin(mk.color ?? '#059669', mk.text ?? '•'), title: mk.label }).addTo(g);
      m.bindPopup(`<b>${esc(mk.label)}</b>${mk.popup ? '<br/>' + esc(mk.popup) : ''}`);
      if (mk.onClick) m.on('click', mk.onClick);
      pts.push([mk.lat, mk.lng]);
    }
    if (pts.length === 1) map.current.setView(pts[0], 15);
    else if (pts.length > 1) map.current.fitBounds(L.latLngBounds(pts).pad(0.25), { maxZoom: 16 });
  }, [sig, fitKey]); // eslint-disable-line

  return <div ref={el} style={{ height }} className={`w-full overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 ${onPick ? 'cursor-crosshair' : ''}`} />;
}

export const haversineKm = (a: [number, number], b: [number, number]): number => {
  const R = 6371, r = (d: number) => (d * Math.PI) / 180;
  const x = Math.sin(r(b[0] - a[0]) / 2) ** 2 + Math.cos(r(a[0])) * Math.cos(r(b[0])) * Math.sin(r(b[1] - a[1]) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
};

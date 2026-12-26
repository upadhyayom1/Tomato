import { measureRoad } from '../../utils/road';
import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { LocateFixed, Maximize2, Minimize2, Minus, Plus } from 'lucide-react';
import type { LatLng, Rider, RouteStop, SurgeZone } from '../../types/domain';
import { useAppStore } from '../../store/useAppStore';
import {
  createCustomerMarkerHtml,
  createNumberedStopHtml,
  createRestaurantMarkerHtml,
  createRiderMarkerHtml,
} from './mapMarkers';

export interface MapRestaurantPin {
  id: string;
  name: string;
  location: LatLng;
  highlighted?: boolean;
}

export interface MapRouteLine {
  id: string;
  points: LatLng[];
  completedIndex?: number;
  isRoadGeometry?: boolean;
  dimmed?: boolean;
  highlighted?: boolean;
}

interface DeliveryMapProps {
  center?: LatLng;
  zoom?: number;
  restaurants?: MapRestaurantPin[];
  customerPin?: { location: LatLng; label?: string } | null;
  riders?: Rider[];
  selectedRiderId?: string | null;
  routes?: MapRouteLine[];
  stops?: RouteStop[];
  surgeZones?: SurgeZone[];
  onSelectRider?: (riderId: string) => void;
  onSelectRestaurant?: (restaurantId: string) => void;
  onPickLocation?: (location: LatLng) => void;
  className?: string;
  fitKey?: string;
  bottomPaddingPx?: number;
  showApproximateNote?: boolean;
  showRestaurantLabels?: boolean;
}

const DEFAULT_CENTER: LatLng = { lat: 12.9716, lng: 77.619 };

export function DeliveryMap({
  center = DEFAULT_CENTER,
  zoom = 14,
  restaurants = [],
  customerPin = null,
  riders = [],
  selectedRiderId = null,
  routes = [],
  stops = [],
  surgeZones = [],
  onSelectRider,
  onSelectRestaurant,
  onPickLocation,
  className = 'w-full h-full min-h-[340px]',
  fitKey,
  bottomPaddingPx = 40,
  showApproximateNote = false,
  showRestaurantLabels = true,
}: DeliveryMapProps) {
  const theme = useAppStore((s) => s.theme);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const staticLayerRef = useRef<L.LayerGroup | null>(null);
  const riderMarkersRef = useRef<Map<string, L.Marker>>(new Map());
  const hasFittedRef = useRef<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const onSelectRiderRef = useRef(onSelectRider);
  const onSelectRestaurantRef = useRef(onSelectRestaurant);
  const onPickLocationRef = useRef(onPickLocation);
  onSelectRiderRef.current = onSelectRider;
  onSelectRestaurantRef.current = onSelectRestaurant;
  onPickLocationRef.current = onPickLocation;

  // Initialize Leaflet map once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: [center.lat, center.lng],
      zoom,
      zoomControl: false,
      attributionControl: true,
    });

    tileLayerRef.current = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap</a> · OSRM · <a href="https://www.openstreetmap.org/fixthemap">Fix the map</a>',
      maxZoom: 19,
    }).addTo(map);

    staticLayerRef.current = L.layerGroup().addTo(map);

    map.on('click', (e: L.LeafletMouseEvent) => {
      if (onPickLocationRef.current) {
        onPickLocationRef.current({ lat: e.latlng.lat, lng: e.latlng.lng });
      }
    });

    mapRef.current = map;

    const ro = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
    });
    ro.observe(containerRef.current);

    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      staticLayerRef.current = null;
      riderMarkersRef.current.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Theme changes are styled instantaneously via CSS filters on .leaflet-tile-pane in index.css.

  // Draw static layers: surge zones, routes, restaurants, customer, numbered stops
  useEffect(() => {
    const layer = staticLayerRef.current;
    const map = mapRef.current;
    if (!layer || !map) return;
    layer.clearLayers();

    const accent = theme === 'dark' ? '#FF6259' : '#E53935';
    const mutedLine = theme === 'dark' ? '#52525B' : '#A1A1AA';

    // Surge zones
    for (const zone of surgeZones) {
      L.circle([zone.center.lat, zone.center.lng], {
        radius: zone.radiusMeters,
        color: accent,
        weight: 1,
        opacity: zone.demandLevel === 'high' ? 0.55 : 0.35,
        fillColor: accent,
        fillOpacity: zone.demandLevel === 'high' ? 0.12 : 0.06,
        dashArray: '4 4',
      })
        .bindTooltip(`${zone.name} · ${zone.multiplier.toFixed(1)}x`, { direction: 'top' })
        .addTo(layer);
    }

    // Delivery routes
    for (const route of routes) {
      if (route.points.length < 2) continue;
      const latlngs: L.LatLngExpression[] = route.points.map((p) => [p.lat, p.lng]);
      const baseOpacity = route.dimmed ? 0.22 : route.highlighted ? 0.95 : 0.78;
      const weight = route.highlighted ? 4.5 : 3.5;

      if (route.completedIndex && route.completedIndex > 0 && route.completedIndex < latlngs.length) {
        L.polyline(latlngs.slice(0, route.completedIndex + 1), {
          color: mutedLine,
          weight: 3,
          opacity: route.dimmed ? 0.2 : 0.65,
        }).addTo(layer);
        L.polyline(latlngs.slice(route.completedIndex), {
          color: accent,
          weight,
          opacity: baseOpacity,
          dashArray: route.isRoadGeometry ? undefined : '7 7',
        }).addTo(layer);
      } else {
        L.polyline(latlngs, {
          color: accent,
          weight,
          opacity: baseOpacity,
          dashArray: route.isRoadGeometry ? undefined : '7 7',
        }).addTo(layer);
      }
    }

    // Restaurant markers
    for (const r of restaurants) {
      const displayLabel = showRestaurantLabels || r.highlighted ? r.name : undefined;
      const icon = L.divIcon({
        html: createRestaurantMarkerHtml(displayLabel, r.highlighted),
        className: '',
        iconSize: [0, 0],
      });
      const marker = L.marker([r.location.lat, r.location.lng], {
        icon,
        zIndexOffset: r.highlighted ? 300 : 100,
      }).addTo(layer);
      if (!displayLabel) {
        marker.bindTooltip(r.name, { direction: 'top', offset: [0, -18] });
      }
      marker.on('click', (ev) => {
        L.DomEvent.stopPropagation(ev);
        onSelectRestaurantRef.current?.(r.id);
      });
    }

    // Customer destination pin
    if (customerPin) {
      const icon = L.divIcon({
        html: createCustomerMarkerHtml(customerPin.label),
        className: '',
        iconSize: [0, 0],
      });
      L.marker([customerPin.location.lat, customerPin.location.lng], { icon }).addTo(layer);
    }

    // Numbered batched route stops
    for (const stop of stops) {
      const icon = L.divIcon({
        html: createNumberedStopHtml(stop.sequence, stop.type),
        className: '',
        iconSize: [0, 0],
      });
      L.marker([stop.location.lat, stop.location.lng], { icon })
        .bindTooltip(`${stop.sequence}. ${stop.type === 'PICKUP' ? 'Pickup' : 'Deliver'} — ${stop.label}`)
        .addTo(layer);
    }
  }, [restaurants, customerPin, routes, stops, surgeZones, theme, showRestaurantLabels]);

  // Smoothly update rider markers without recreating or resetting zoom
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const frames = new Map<string, number>();
    const street = routes.find(route => route.isRoadGeometry && route.points.length > 1);
    const currentIds = new Set(riders.map((r) => r.id));
    for (const [id, marker] of riderMarkersRef.current.entries()) {
      if (!currentIds.has(id)) {
        map.removeLayer(marker);
        riderMarkersRef.current.delete(id);
      }
    }

    for (const rider of riders) {
      const isSelected = rider.id === selectedRiderId;
      const icon = L.divIcon({
        html: createRiderMarkerHtml({
          headingDeg: rider.headingDeg,
          selected: isSelected,
          status: rider.status,
          compact: riders.length > 3 && !isSelected,
        }),
        className: '',
        iconSize: [0, 0],
      });

      const existing = riderMarkersRef.current.get(rider.id);
      if (existing) {
        existing.setIcon(icon);
        const road = street && isSelected ? measureRoad(street.points) : null;
        const from = road?.project(existing.getLatLng());
        const to = road?.project(rider.location);
        if (road && from != null && to != null && to > from && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
          const started = performance.now();
          const move = (now: number) => {
            const t = Math.min(1, (now - started) / 950);
            existing.setLatLng(t === 1 ? rider.location : road.at(from + (to - from) * t));
            if (t < 1) frames.set(rider.id, requestAnimationFrame(move));
          };
          frames.set(rider.id, requestAnimationFrame(move));
        } else {
          existing.setLatLng(rider.location);
        }
      } else {
        const marker = L.marker([rider.location.lat, rider.location.lng], {
          icon,
          zIndexOffset: isSelected ? 400 : 200,
        }).addTo(map);
        marker.on('click', (ev) => {
          L.DomEvent.stopPropagation(ev);
          onSelectRiderRef.current?.(rider.id);
        });
        riderMarkersRef.current.set(rider.id, marker);
      }
    }
    return () => frames.forEach(frame => cancelAnimationFrame(frame));
  }, [riders, selectedRiderId, routes]);

  const fitToContent = () => {
    const map = mapRef.current;
    if (!map) return;
    const coords: L.LatLngExpression[] = [];
    for (const r of restaurants) coords.push([r.location.lat, r.location.lng]);
    if (customerPin) coords.push([customerPin.location.lat, customerPin.location.lng]);
    for (const rd of riders) coords.push([rd.location.lat, rd.location.lng]);
    for (const st of stops) coords.push([st.location.lat, st.location.lng]);

    for (const route of routes) {
      for (const point of route.points) coords.push([point.lat, point.lng]);
    }
    if (coords.length === 1) {
      map.setView(coords[0], 15, { animate: true });
    } else if (coords.length > 1) {
      const bounds = L.latLngBounds(coords);
      map.fitBounds(bounds, {
        paddingTopLeft: [48, 48],
        paddingBottomRight: [48, bottomPaddingPx],
        maxZoom: 15,
        animate: true,
      });
    } else {
      map.setView([center.lat, center.lng], zoom, { animate: true });
    }
  };

  // Fit bounds only on initial mount or explicit fitKey change (never per GPS update!)
  useEffect(() => {
    const key = (fitKey ?? 'initial') + ':' + routes.some(route => route.isRoadGeometry);
    if (hasFittedRef.current === key) return;
    const hasPoints =
      restaurants.length > 0 || Boolean(customerPin) || riders.length > 0 || stops.length > 0;
    if (!hasPoints) return;
    hasFittedRef.current = key;
    const t = window.setTimeout(fitToContent, 60);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey, routes.some(route => route.isRoadGeometry), restaurants.length, riders.length, stops.length, Boolean(customerPin)]);

  const toggleFullscreen = async () => {
    const el = wrapperRef.current;
    if (!el) return;
    try {
      if (!document.fullscreenElement) {
        await el.requestFullscreen();
        setIsFullscreen(true);
      } else {
        await document.exitFullscreen();
        setIsFullscreen(false);
      }
    } catch {
      // Ignore fullscreen denial in restricted iframe contexts
    }
  };

  return (
    <div
      ref={wrapperRef}
      data-testid="delivery-map-container"
      className={`relative isolate overflow-hidden bg-[#EFECE6] dark:bg-[#1C1C1E] ${className}`}
    >
      <div ref={containerRef} className="w-full h-full" />

      {/* Minimal floating map controls strictly inside the map boundary */}
      <div className="absolute right-3 top-3 z-[800] flex flex-col gap-1.5">
        <button
          type="button"
          onClick={() => mapRef.current?.zoomIn()}
          aria-label="Zoom in"
          className="w-9 h-9 rounded-[10px] bg-white/95 dark:bg-[#212121]/95 border border-[#EAEAEA] dark:border-[#353535] text-[#171717] dark:text-[#F5F5F5] flex items-center justify-center shadow-sm hover:bg-[#F4F4F5] dark:hover:bg-[#2A2A2A] cursor-pointer"
        >
          <Plus className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => mapRef.current?.zoomOut()}
          aria-label="Zoom out"
          className="w-9 h-9 rounded-[10px] bg-white/95 dark:bg-[#212121]/95 border border-[#EAEAEA] dark:border-[#353535] text-[#171717] dark:text-[#F5F5F5] flex items-center justify-center shadow-sm hover:bg-[#F4F4F5] dark:hover:bg-[#2A2A2A] cursor-pointer"
        >
          <Minus className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={fitToContent}
          aria-label="Recenter map"
          title="Recenter"
          className="w-9 h-9 rounded-[10px] bg-white/95 dark:bg-[#212121]/95 border border-[#EAEAEA] dark:border-[#353535] text-[#171717] dark:text-[#F5F5F5] flex items-center justify-center shadow-sm hover:bg-[#F4F4F5] dark:hover:bg-[#2A2A2A] cursor-pointer"
        >
          <LocateFixed className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => void toggleFullscreen()}
          aria-label={isFullscreen ? 'Exit fullscreen map' : 'Fullscreen map'}
          title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
          className="w-9 h-9 rounded-[10px] bg-white/95 dark:bg-[#212121]/95 border border-[#EAEAEA] dark:border-[#353535] text-[#171717] dark:text-[#F5F5F5] flex items-center justify-center shadow-sm hover:bg-[#F4F4F5] dark:hover:bg-[#2A2A2A] cursor-pointer"
        >
          {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
        </button>
      </div>

      {showApproximateNote && (
        <div className="absolute left-3 bottom-7 z-[800] px-2.5 py-1 rounded-md bg-white/90 dark:bg-[#212121]/90 border border-[#EAEAEA] dark:border-[#353535] text-[11px] text-[#525252] dark:text-[#A3A3A3]">
          Approximate line · Street route pending
        </div>
      )}
    </div>
  );
}

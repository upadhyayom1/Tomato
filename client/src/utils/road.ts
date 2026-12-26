import type { LatLng } from '../types/domain';
import { haversineMeters, interpolateLatLng } from './orderRules';

// Progress is proportional to distance, independent of how many vertices
// the routing engine returns for a particular road.
export function measureRoad(points: LatLng[]) {
  const distances = [0];
  for (let i = 1; i < points.length; i++) {
    distances.push(distances[i - 1] + haversineMeters(points[i - 1], points[i]));
  }
  const length = distances[distances.length - 1];

  function at(meters: number) {
    const i = distances.findIndex((distance, index) => index > 0 && distance >= meters);
    if (i < 0) return points[points.length - 1];
    const segment = distances[i] - distances[i - 1];
    return interpolateLatLng(points[i - 1], points[i], segment ? (meters - distances[i - 1]) / segment : 0);
  }

  function project(position: LatLng) {
    let error = 30;
    let offset: number | null = null;
    const scale = Math.cos(position.lat * Math.PI / 180);
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      const x = (b.lng - a.lng) * scale, y = b.lat - a.lat;
      const dot = (position.lng - a.lng) * scale * x + (position.lat - a.lat) * y;
      const t = Math.max(0, Math.min(1, dot / (x*x + y*y || 1)));
      const distance = haversineMeters(position, interpolateLatLng(a, b, t));
      if (distance < error) {
        offset = distances[i - 1] + t * (distances[i] - distances[i - 1]);
        error = distance;
      }
    }
    return offset;
  }
  return { length, at, project };
}

// A stable neighbourhood-scale grid avoids revealing new samples of a saved point.
export function approximateCoordinate(value: number): number {
  return Math.round(value * 100) / 100;
}

export const ACTIVE_SPOT_CHECK_IN_MS = 60 * 60 * 1000;

export function normalizeTravelMode(value: unknown) {
  if (!value || typeof value !== "object") return undefined;
  const { enabled, lat, lng } = value as Record<string, unknown>;
  if (enabled !== true) return { enabled: false };
  return {
    enabled: true,
    lat: typeof lat === "number" && Math.abs(lat) <= 90 ? approximateCoordinate(lat) : undefined,
    lng: typeof lng === "number" && Math.abs(lng) <= 180 ? approximateCoordinate(lng) : undefined
  };
}

export function parseLocationMessage(text: string) {
  const fields = text.split("|");
  if (fields.length !== 3 || fields[0] !== "LOCATION" || !fields[1].trim() || !fields[2].trim()) return null;
  const lat = Number(fields[1]);
  const lng = Number(fields[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat: approximateCoordinate(lat), lng: approximateCoordinate(lng) };
}

export function approximateLocationMessage(text: string): string | null {
  if (!text.startsWith("LOCATION|")) return text;
  const point = parseLocationMessage(text);
  return point ? `LOCATION|${point.lat}|${point.lng}` : null;
}

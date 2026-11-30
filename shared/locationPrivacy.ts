// A stable neighbourhood-scale grid avoids revealing new samples of a saved point.
export function approximateCoordinate(value: number): number {
  return Math.round(value * 100) / 100;
}

export const ACTIVE_SPOT_CHECK_IN_MS = 60 * 60 * 1000;

export function approximateLocationMessage(text: string): string {
  const fields = text.split("|");
  if (fields.length !== 3 || fields[0] !== "LOCATION" || !fields[1].trim() || !fields[2].trim()) return text;
  const lat = Number(fields[1]);
  const lng = Number(fields[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return text;
  return `LOCATION|${approximateCoordinate(lat)}|${approximateCoordinate(lng)}`;
}

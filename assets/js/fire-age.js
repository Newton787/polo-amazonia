export const FIRE_AGE_BANDS = [
  { key: "6h", maxHours: 6, label: "Menos de 6h" },
  { key: "12h", maxHours: 12, label: "6h a menos de 12h" },
  { key: "24h", maxHours: 24, label: "12h a menos de 24h" },
  { key: "3d", maxHours: 72, label: "1d a menos de 3d" },
  { key: "7d", maxHours: 168, label: "3d a menos de 7d" },
  { key: "15d", maxHours: 360, label: "7d a menos de 15d" },
  { key: "30d", maxHours: 720, label: "15d a menos de 30d" },
  { key: "90d", maxHours: 2160, label: "30d a menos de 90d" },
];

export const FIRE_DISPLAY_AGE_BANDS = [
  { maxHours: 6, label: "Menos de 6h", legend: "- 6 horas", symbol: "6h", color: "#8900f5" },
  { maxHours: 12, label: "6h a menos de 12h", legend: "12 horas", symbol: "12h", color: "#f500d1" },
  { maxHours: 24, label: "12h a menos de 24h", legend: "24 horas", symbol: "1d", color: "#d01d1f" },
  { maxHours: 48, label: "1d a menos de 2d", legend: "2 dias", symbol: "2d", color: "#e87c49" },
  { maxHours: 72, label: "2d a menos de 3d", legend: "3 dias", symbol: "3d", color: "#f6c37c" },
  { maxHours: 96, label: "3d a menos de 4d", legend: "4 dias", symbol: "4d", color: "#f7f7b8" },
  { maxHours: 120, label: "4d a menos de 5d", legend: "5 dias", symbol: "5d", color: "#c1e0a7" },
  { maxHours: 144, label: "5d a menos de 6d", legend: "6 dias", symbol: "6d", color: "#7cbba7" },
  { maxHours: 168, label: "6d a menos de 7d", legend: "7 dias", symbol: "7d", color: "#2b83b9" },
  { maxHours: 2160, label: "7d a menos de 90d", legend: "+ 7 dias", symbol: "+7d", color: "#b8b8b8" },
];

function ageHours(timestamp, endTimestamp) {
  const age = endTimestamp - timestamp;
  if (!Number.isFinite(age) || age < 0 || age >= 2160 * 60 * 60 * 1000) {
    throw new RangeError("Horário de foco fora da janela de 90 dias.");
  }
  return age / (60 * 60 * 1000);
}

export function fireAgeBand(timestamp, endTimestamp) {
  const age = ageHours(timestamp, endTimestamp);
  return FIRE_AGE_BANDS.find((band) => age < band.maxHours).key;
}

export function fireDisplayAgeBand(timestamp, endTimestamp) {
  const age = ageHours(timestamp, endTimestamp);
  return FIRE_DISPLAY_AGE_BANDS.find((band) => age < band.maxHours);
}

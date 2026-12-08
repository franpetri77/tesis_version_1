// =============================================
// DIRECCIONES DE ENVÍO
// Mismo criterio que el frontend (frontend/src/lib/address.ts): la ciudad
// lleva letras y el código postal es argentino, de 4 dígitos (5000) o CPA
// (X5000ABC). "CABA" se acepta por las direcciones cargadas antes.
// =============================================

export const PROVINCES = [
  "Buenos Aires", "Ciudad Autónoma de Buenos Aires", "CABA", "Catamarca", "Chaco",
  "Chubut", "Córdoba", "Corrientes", "Entre Ríos", "Formosa", "Jujuy", "La Pampa",
  "La Rioja", "Mendoza", "Misiones", "Neuquén", "Río Negro", "Salta", "San Juan",
  "San Luis", "Santa Cruz", "Santa Fe", "Santiago del Estero", "Tierra del Fuego", "Tucumán",
];

const CITY = /^\p{L}[\p{L} .'-]{1,59}$/u;
const POSTAL_CODE = /^(\d{4}|[A-Z]\d{4}[A-Z]{3})$/;

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** Código postal sin espacios y en mayúsculas (x5000abc → X5000ABC). */
export function normalizePostalCode(value: unknown): string {
  return text(value).replace(/\s+/g, "").toUpperCase();
}

/** Primer problema de la dirección, o null si se puede guardar. */
export function addressError(a: {
  street?: unknown; number?: unknown; city?: unknown; province?: unknown; postal_code?: unknown;
}): string | null {
  if (!text(a.street) || !text(a.number) || !text(a.city) || !text(a.province) || !text(a.postal_code)) {
    return "Calle, número, ciudad, provincia y código postal son requeridos";
  }
  if (!CITY.test(text(a.city))) {
    return "La ciudad sólo puede tener letras, espacios, puntos, guiones o apóstrofos";
  }
  if (!PROVINCES.includes(text(a.province))) {
    return "La provincia no es válida";
  }
  if (!POSTAL_CODE.test(normalizePostalCode(a.postal_code))) {
    return "El código postal tiene que tener 4 números (5000) o el formato CPA (X5000ABC)";
  }
  return null;
}

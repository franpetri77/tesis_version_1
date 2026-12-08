// =============================================
// DIRECCIONES DE ENVÍO
// Mismo criterio que el backend (backend/src/services/address.ts): la
// ciudad lleva letras y el código postal es argentino, de 4 dígitos
// (5000) o CPA (X5000ABC).
// =============================================

export const PROVINCES = [
  "Buenos Aires",
  "Ciudad Autónoma de Buenos Aires",
  "Catamarca",
  "Chaco",
  "Chubut",
  "Córdoba",
  "Corrientes",
  "Entre Ríos",
  "Formosa",
  "Jujuy",
  "La Pampa",
  "La Rioja",
  "Mendoza",
  "Misiones",
  "Neuquén",
  "Río Negro",
  "Salta",
  "San Juan",
  "San Luis",
  "Santa Cruz",
  "Santa Fe",
  "Santiago del Estero",
  "Tierra del Fuego",
  "Tucumán",
];

const CITY = /^\p{L}[\p{L} .'-]{1,59}$/u;
const POSTAL_CODE = /^(\d{4}|[A-Z]\d{4}[A-Z]{3})$/;

export interface AddressFields {
  street: string;
  number: string;
  city: string;
  province: string;
  postal_code: string;
}

/** Código postal sin espacios y en mayúsculas (x5000abc → X5000ABC). */
export function normalizePostalCode(value: string): string {
  return value.replace(/\s+/g, "").toUpperCase();
}

/** Primer problema de la dirección, o null si se puede guardar. */
export function addressError(a: AddressFields): string | null {
  if (!a.street.trim() || !a.number.trim() || !a.city.trim() || !a.province.trim() || !a.postal_code.trim()) {
    return "Completá calle, número, ciudad, provincia y código postal.";
  }
  if (!CITY.test(a.city.trim())) {
    return "La ciudad sólo puede tener letras, espacios, puntos, guiones o apóstrofos.";
  }
  if (a.province !== "CABA" && !PROVINCES.includes(a.province)) {
    return "Elegí una provincia de la lista.";
  }
  if (!POSTAL_CODE.test(normalizePostalCode(a.postal_code))) {
    return "El código postal tiene que tener 4 números (5000) o el formato CPA (X5000ABC).";
  }
  return null;
}

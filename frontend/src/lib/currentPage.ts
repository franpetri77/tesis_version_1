// Compara un enlace con la página abierta: misma ruta y mismos parámetros,
// sin importar el orden. Lo usa el banner del catálogo.
/** ¿El enlace lleva a la misma página y filtros que ya están abiertos? */
export function isCurrentPage(href: string, pathname: string, search: string): boolean {
  const target = new URL(href, "http://tienda");
  const current = new URLSearchParams(search);
  const sorted = (p: URLSearchParams) => Array.from(p.entries()).sort().join("&");
  return target.pathname === pathname && sorted(target.searchParams) === sorted(current);
}

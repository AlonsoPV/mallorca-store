/** Sitewide SEO defaults for Pastelería Mallorca México (es-MX). */

export const SITE_NAME = "Pastelería Mallorca México";
export const SITE_NAME_SHORT = "Pastelería Mallorca";
export const DEFAULT_DESCRIPTION =
  "Pastelería artesanal en Lomas y Reforma. Encarga pasteles, bollería y panettone online con retiro en sucursal o entrega en CDMX.";
export const DEFAULT_OG_IMAGE_PATH = "/images/pasteleria-mallorca-3.webp";
export const DEFAULT_SITE_ORIGIN = "https://pasteleria-mallorca.mx";
/** Cache-bust query for favicon / manifest assets after brand icon updates. */
export const BRAND_ASSET_VERSION = "20260308";

export function siteOrigin(): string {
  const fromEnv = String(import.meta.env.VITE_PUBLIC_SITE_URL || "").trim().replace(/\/$/, "");
  if (fromEnv && /^https?:\/\//i.test(fromEnv)) return fromEnv;
  if (typeof window !== "undefined" && window.location?.origin) {
    const host = window.location.hostname.toLowerCase();
    if (host !== "localhost" && host !== "127.0.0.1") {
      return window.location.origin.replace(/\/$/, "");
    }
  }
  return DEFAULT_SITE_ORIGIN;
}

export function absoluteUrl(pathOrUrl: string | null | undefined): string {
  const raw = String(pathOrUrl || "").trim();
  if (!raw) return `${siteOrigin()}${DEFAULT_OG_IMAGE_PATH}`;
  if (/^https?:\/\//i.test(raw)) return raw;
  const path = raw.startsWith("/") ? raw : `/${raw}`;
  return `${siteOrigin()}${path}`;
}

export function canonicalPath(path: string): string {
  const clean = path.split("?")[0]?.split("#")[0] || "/";
  if (clean.length > 1 && clean.endsWith("/")) return clean.slice(0, -1);
  return clean || "/";
}

export function pageTitle(title: string, { brand = true }: { brand?: boolean } = {}): string {
  const trimmed = title.trim();
  if (!brand) return trimmed;
  if (trimmed.toLowerCase().includes("mallorca")) return trimmed;
  return `${trimmed} | ${SITE_NAME_SHORT}`;
}

/** Browser-tab title for admin routes (no internal UUIDs). */
export function adminPageTitle(pathname: string): string {
  const path = canonicalPath(pathname);

  if (path === "/admin") return pageTitle("Administración");
  if (path === "/admin/pedidos") return pageTitle("Pedidos");
  if (path === "/admin/pedidos/nuevo") return pageTitle("Nuevo pedido");
  if (/^\/admin\/pedidos\/[^/]+$/.test(path)) return pageTitle("Detalle del pedido");
  if (path === "/admin/agenda") return pageTitle("Agenda");
  if (path === "/admin/productos") return pageTitle("Productos e inventario");
  if (path === "/admin/productos/nuevo") return pageTitle("Nuevo producto");
  if (/^\/admin\/productos\/[^/]+$/.test(path)) return pageTitle("Editar producto");
  if (path === "/admin/sucursales") return pageTitle("Sucursales");
  if (path === "/admin/sucursales/nueva") return pageTitle("Nueva sucursal");
  if (/^\/admin\/sucursales\/[^/]+\/editar$/.test(path)) return pageTitle("Editar sucursal");
  if (/^\/admin\/sucursales\/[^/]+$/.test(path)) return pageTitle("Sucursal");
  if (path === "/admin/alertas") return pageTitle("Alertas");
  if (path === "/admin/reportes") return pageTitle("Reportes");
  if (path === "/admin/usuarios") return pageTitle("Usuarios");
  if (path === "/admin/roles") return pageTitle("Roles y accesos");
  if (path === "/admin/formas-de-pago") return pageTitle("Formas de pago");
  if (path === "/admin/correos") return pageTitle("Correos");
  if (path === "/admin/menus") return pageTitle("Menús");
  if (path === "/admin/carrusel") return pageTitle("Carrusel");
  if (path === "/admin/importar") return pageTitle("Importar");
  if (path === "/admin/responsables") return pageTitle("Responsables");
  return pageTitle("Administración");
}

export const SEO_PAGES = {
  home: {
    title: "Pastelería Mallorca | Pasteles y especialidades",
    description: DEFAULT_DESCRIPTION,
    path: "/",
  },
  store: {
    title: "Catálogo | Pastelería Mallorca",
    description:
      "Compra pasteles y bollería Mallorca. Filtra por categoría, agenda tu retiro o entrega y paga en línea.",
    path: "/tienda",
  },
  branches: {
    title: "Sucursales | Pastelería Mallorca",
    description:
      "Visita Pastelería Mallorca en Lomas de Chapultepec y Reforma. Horarios, mapa y pedidos online.",
    path: "/sucursales",
  },
  panettone: {
    title: "Panettone Ton Cortés | Pastelería Mallorca",
    description:
      "Panettone de colaboración con Ton Cortés. Descubre la temporada y pide online en Pastelería Mallorca México.",
    path: "/panettone",
    image: "/images/panettone/ton-cortes-01.webp",
  },
  cart: {
    title: "Mi carrito",
    path: "/carrito",
  },
  checkout: {
    title: "Finalizar compra",
    path: "/checkout",
  },
  account: {
    title: "Mis pedidos",
    path: "/cuenta",
  },
  signIn: {
    title: "Iniciar sesión",
    path: "/sign-in",
  },
} as const;

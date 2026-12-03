import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useParams, useSearch } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import {
  useCreateAdminBranch,
  useGetAdminBranch,
  useUpdateAdminBranch,
  useListAdminUsers,
  useCreateBranchAssignment,
  useUpdateBranchAssignment,
  getListAdminBranchesQueryKey,
  getGetAdminBranchQueryKey,
  getListBranchAssignmentsQueryKey,
  type BranchHour,
  type BranchCreate,
  type BranchUpdate,
} from "@workspace/api-client-react";
import { AdminLayout } from "@/components/layout/admin-layout";
import { BranchWorkspaceNav } from "@/components/admin/branch-workspace-nav";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { sanitizeErrorCopy } from "@/lib/cart-recovery";
import { cn } from "@/lib/utils";
import { getImageUrl } from "@/lib/image-url";
import {
  assetsFromPaths,
  nextImageId,
  uploadImageFile,
  validateImageFiles,
  type ImageAsset,
} from "@/lib/image-upload";
import { Loader2, Trash2, Upload, ExternalLink, Eye, ChevronDown, Copy, ArrowLeft, ArrowRight, Star } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

/** Normaliza WhatsApp MX a +52XXXXXXXXXX (alineado con el API). */
function normalizeWhatsappInput(value?: string | null): string | null {
  if (value == null) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  let digits = trimmed.replace(/\D/g, "");
  if (!digits) return null;
  if (digits.startsWith("521") && digits.length === 13) digits = `52${digits.slice(3)}`;
  if (digits.length === 10) digits = `52${digits}`;
  if (digits.startsWith("52") && digits.length === 12) return `+${digits}`;
  return null;
}

function whatsappPreviewHref(value?: string | null): string | null {
  const normalized = normalizeWhatsappInput(value);
  if (!normalized) return null;
  return `https://api.whatsapp.com/send?phone=${normalized.replace(/\D/g, "")}`;
}

const SECTIONS = [
  {
    id: "identidad",
    label: "Identidad",
    description: "Nombre, código interno, visibilidad en tienda y metadatos SEO.",
  },
  {
    id: "ubicacion",
    label: "Ubicación y contacto",
    description: "Dirección física, teléfonos, correos y ubicación en mapas.",
  },
  {
    id: "horarios",
    label: "Horarios y canales",
    description: "Horario semanal, días especiales, reservaciones y redes sociales.",
  },
  {
    id: "operacion",
    label: "Operación",
    description: "Métodos de entrega, tiempos, tarifas, responsable, fotos y alertas.",
  },
] as const;

const DAYS: Array<{ day: string; label: string }> = [
  { day: "monday", label: "Lunes" },
  { day: "tuesday", label: "Martes" },
  { day: "wednesday", label: "Miércoles" },
  { day: "thursday", label: "Jueves" },
  { day: "friday", label: "Viernes" },
  { day: "saturday", label: "Sábado" },
  { day: "sunday", label: "Domingo" },
];

function defaultHours(): BranchHour[] {
  return DAYS.map((d) => ({
    day: d.day,
    label: d.label,
    open: "09:00",
    close: "22:00",
    closed: false,
  }));
}

type FormState = BranchUpdate & {
  primaryUserId?: string;
};

function emptyForm(): FormState {
  return {
    name: "",
    shortName: "",
    branchCode: "",
    slug: "",
    shortDescription: "",
    description: "",
    status: "inactive",
    featured: false,
    street: "",
    externalNumber: "",
    internalNumber: "",
    neighborhood: "",
    borough: "",
    city: "Ciudad de México",
    state: "CDMX",
    postalCode: "",
    country: "México",
    latitude: null,
    longitude: null,
    placeId: "",
    mapsUrl: "https://maps.google.com",
    phone: "",
    secondaryPhone: "",
    whatsapp: "",
    whatsappDefaultMessage: "",
    email: "",
    ordersEmail: "",
    reservationsEmail: "",
    adminEmail: "",
    reservationProvider: "none",
    reservationUrl: "",
    reservationCta: "Reservar mesa",
    openTableUrl: "",
    instagramUrl: "",
    hours: defaultHours(),
    imageUrl: "",
    gallery: [],
    links: [],
    images: [],
    pickupAvailable: true,
    deliveryAvailable: true,
    preparationTimeMinutes: 30,
    deliveryTimeMinutes: 60,
    pickupSlotIntervalMinutes: 30,
    pickupSlotCapacity: 10,
    deliveryRadiusKm: 5,
    minimumOrder: 0,
    freeDeliveryFrom: null,
    deliveryFee: 90,
    notificationPreferences: {
      email: true,
      inApp: true,
      whatsapp: false,
      lowStock: true,
      criticalStock: true,
      outOfStock: true,
      newOrder: true,
      cancelledOrder: true,
      incident: true,
    },
    seoTitle: "",
    metaDescription: "",
    ogImageUrl: "",
    primaryUserId: "",
  };
}

function hydrateFormFromBranch(b: Record<string, any>, primaryUserId = ""): FormState {
  const street =
    b.street ||
    // Legacy rows sometimes only have a flat `address` — seed the street input so
    // the user sees and can edit what the list currently shows.
    (!b.externalNumber && !b.neighborhood ? b.address : "") ||
    "";
  return {
    ...emptyForm(),
    ...b,
    street,
    externalNumber: b.externalNumber ?? "",
    internalNumber: b.internalNumber ?? "",
    neighborhood: b.neighborhood ?? "",
    borough: b.borough ?? "",
    city: b.city ?? emptyForm().city,
    state: b.state ?? emptyForm().state,
    postalCode: b.postalCode ?? "",
    country: b.country ?? emptyForm().country,
    // Do not keep a stale derived address in form state; rebuild on persist.
    address: "",
    // Empty hours array = all closed (don't re-open with defaultHours).
    // Missing hours = new/legacy branch → open defaults.
    hours: (Array.isArray(b.hours)
      ? b.hours.length
        ? b.hours
        : defaultHours().map((h) => ({ ...h, closed: true }))
      : defaultHours()) as BranchHour[],
    gallery: b.gallery ?? [],
    links: b.links ?? [],
    images: b.images ?? [],
    whatsapp: normalizeWhatsappInput(b.whatsapp) || b.whatsapp || "",
    notificationPreferences: {
      email: true,
      inApp: true,
      whatsapp: false,
      lowStock: true,
      criticalStock: true,
      outOfStock: true,
      newOrder: true,
      cancelledOrder: true,
      incident: true,
      ...(b.notificationPreferences || {}),
    },
    primaryUserId,
    whatsappDefaultMessage:
      b.whatsappDefaultMessage || (b.name ? `Hola, quiero información de ${b.name}.` : ""),
  };
}

function buildAddressFromForm(form: {
  street?: string | null;
  externalNumber?: string | null;
  internalNumber?: string | null;
  neighborhood?: string | null;
  borough?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
  country?: string | null;
}): string {
  const line1 = [form.street, form.externalNumber, form.internalNumber ? `Int. ${form.internalNumber}` : null]
    .filter(Boolean)
    .join(" ");
  const rest = [
    form.neighborhood,
    form.borough,
    form.city,
    form.state,
    form.postalCode,
    form.country,
  ]
    .filter(Boolean)
    .join(", ");
  return [line1, rest].filter(Boolean).join(", ");
}

function fieldMismatches(
  sent: Record<string, unknown>,
  saved: Record<string, unknown>,
): string[] {
  const norm = (value: unknown) => {
    if (value === undefined || value === "") return null;
    return value;
  };
  const keys: Array<{ key: string; label: string }> = [
    { key: "name", label: "nombre" },
    { key: "branchCode", label: "código" },
    { key: "phone", label: "teléfono" },
    { key: "email", label: "correo" },
    { key: "slug", label: "slug" },
    { key: "status", label: "estado" },
    { key: "imageUrl", label: "imagen principal" },
    { key: "street", label: "calle" },
    { key: "externalNumber", label: "número exterior" },
    { key: "neighborhood", label: "colonia" },
    { key: "borough", label: "alcaldía" },
    { key: "city", label: "ciudad" },
    { key: "state", label: "estado" },
    { key: "postalCode", label: "código postal" },
    { key: "country", label: "país" },
    { key: "whatsapp", label: "whatsapp" },
    { key: "mapsUrl", label: "maps" },
    { key: "openTableUrl", label: "OpenTable" },
    { key: "instagramUrl", label: "Instagram" },
    { key: "preparationTimeMinutes", label: "tiempo preparación" },
    { key: "deliveryFee", label: "costo entrega" },
    { key: "pickupSlotCapacity", label: "capacidad slots" },
  ];
  const mismatches: string[] = [];
  for (const { key, label } of keys) {
    if (String(norm(sent[key])) !== String(norm(saved[key]))) mismatches.push(label);
  }
  const sentGallery = Array.isArray(sent.gallery) ? sent.gallery : [];
  const savedGallery = Array.isArray(saved.gallery) ? saved.gallery : [];
  if (JSON.stringify(sentGallery) !== JSON.stringify(savedGallery)) mismatches.push("galería");
  return mismatches;
}

export default function AdminBranchForm() {
  const params = useParams<{ id?: string }>();
  const isNew = !params.id || params.id === "nueva";
  const branchId = isNew ? null : Number(params.id);
  const [, setLocation] = useLocation();
  const search = useSearch();
  const { toast } = useToast();
  const qc = useQueryClient();
  const existing = useGetAdminBranch(branchId ?? 0, {
    query: {
      enabled: !!branchId && Number.isFinite(branchId),
      queryKey: getGetAdminBranchQueryKey(branchId ?? 0),
    },
  });
  const users = useListAdminUsers();
  const create = useCreateAdminBranch();
  const update = useUpdateAdminBranch();
  const assign = useCreateBranchAssignment();
  const updateAssign = useUpdateBranchAssignment();

  const [section, setSection] = useState(() => {
    const seccion = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search).get("seccion");
    const idx = SECTIONS.findIndex((item) => item.id === seccion);
    return idx >= 0 ? idx : 0;
  });
  const [form, setForm] = useState<FormState>(emptyForm);
  const [codeWarning, setCodeWarning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [imageAssets, setImageAssets] = useState<ImageAsset[]>([]);
  const [uploading, setUploading] = useState(false);
  const [showAdvancedIdentity, setShowAdvancedIdentity] = useState(false);
  const [showAdvancedLocation, setShowAdvancedLocation] = useState(false);
  const [showAdvancedOps, setShowAdvancedOps] = useState(false);
  const [channelEnabled, setChannelEnabled] = useState({
    openTable: false,
    external: false,
    instagram: false,
  });
  const skipImageSync = useRef(false);
  const shortNameTouched = useRef(false);
  const slugTouched = useRef(false);
  const summary = (existing.data as { summary?: { ordersToday?: number; alertsOpen?: number } } | undefined)?.summary;

  function goSection(index: number) {
    setSection(index);
    if (!branchId) return;
    setLocation(`/admin/sucursales/${branchId}/editar?seccion=${SECTIONS[index].id}`);
  }

  useEffect(() => {
    const seccion = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search).get("seccion");
    const idx = SECTIONS.findIndex((item) => item.id === seccion);
    if (idx >= 0) setSection(idx);
  }, [search]);

  useEffect(() => {
    if (!existing.data?.branch) return;
    const b = existing.data.branch as Record<string, any>;
    const team = (existing.data as { team?: Array<{ isPrimary?: boolean; userId?: string; user?: { id?: string } }> }).team;
    const primaryFromTeam =
      team?.find((t) => t.isPrimary)?.user?.id ||
      team?.find((t) => t.isPrimary)?.userId ||
      "";
    skipImageSync.current = true;
    shortNameTouched.current = true;
    slugTouched.current = true;
    setForm(
      hydrateFormFromBranch(
        b,
        primaryFromTeam || (b as { primaryResponsible?: { userId?: string } }).primaryResponsible?.userId || "",
      ),
    );
    setImageAssets(assetsFromPaths(b.imageUrl, b.gallery ?? []));
    setChannelEnabled({
      openTable: Boolean(b.openTableUrl) || b.reservationProvider === "opentable",
      external: Boolean(b.reservationUrl) || b.reservationProvider === "external",
      instagram: Boolean(b.instagramUrl),
    });
  }, [existing.data]);

  useEffect(() => {
    if (skipImageSync.current) {
      skipImageSync.current = false;
      return;
    }
    const uploaded = imageAssets.filter((asset) => asset.status === "uploaded" && asset.path);
    setForm((prev) => ({
      ...prev,
      imageUrl: uploaded[0]?.path || "",
      gallery: uploaded.slice(1).map((asset) => asset.path!),
    }));
  }, [imageAssets]);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  function slugifyLocal(input: string) {
    return input
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 64);
  }

  function onNameChange(value: string) {
    setForm((prev) => {
      const next = { ...prev, name: value };
      if (!shortNameTouched.current) {
        next.shortName = value.split(" ").filter(Boolean).slice(-1)[0] || value;
      }
      if (!slugTouched.current) {
        next.slug = slugifyLocal(value);
      }
      return next;
    });
  }

  function updateHour(idx: number, patch: Partial<BranchHour>) {
    const hours = [...(form.hours || defaultHours())];
    hours[idx] = { ...hours[idx], ...patch };
    set("hours", hours);
  }

  function applyHoursToWeekdays() {
    const hours = [...(form.hours || defaultHours())];
    const monday = hours.find((h) => h.day === "monday") || hours[0];
    const weekdays = new Set(["monday", "tuesday", "wednesday", "thursday", "friday"]);
    set(
      "hours",
      hours.map((h) =>
        weekdays.has(h.day)
          ? { ...h, open: monday.open, close: monday.close, closed: monday.closed }
          : h,
      ),
    );
  }

  function applyHoursToAll() {
    const hours = [...(form.hours || defaultHours())];
    const monday = hours.find((h) => h.day === "monday") || hours[0];
    set(
      "hours",
      hours.map((h) => ({
        ...h,
        open: monday.open,
        close: monday.close,
        closed: monday.closed,
      })),
    );
  }

  const canActivate = useMemo(() => {
    return !!(
      form.name &&
      form.branchCode &&
      form.street &&
      form.phone &&
      form.email &&
      (form.hours?.some((h) => !h.closed) ?? false)
    );
  }, [form]);

  async function persist(activate: boolean) {
    if (!form.name || !form.branchCode || !form.phone || !form.email) {
      toast({ title: "Completa nombre, código, teléfono y correo", variant: "destructive" });
      return;
    }
    if (!form.street) {
      toast({ title: "Completa la calle de la dirección", variant: "destructive" });
      return;
    }
    const normalizedWhatsapp = normalizeWhatsappInput(form.whatsapp);
    if (form.whatsapp?.trim() && !normalizedWhatsapp) {
      toast({
        title: "WhatsApp inválido",
        description: "Usa 10 dígitos o +52 seguido de 10 dígitos. Ej. +525512345678",
        variant: "destructive",
      });
      return;
    }
    const uploaded = imageAssets.filter((asset) => asset.status === "uploaded" && asset.path);
    if (imageAssets.some((asset) => asset.status === "uploading")) {
      toast({
        title: "Espera a que terminen de subir las imágenes",
        variant: "destructive",
      });
      return;
    }
    if (imageAssets.some((asset) => asset.status === "error")) {
      toast({
        title: "Hay imágenes con error",
        description: "Elimínalas o vuelve a subirlas antes de guardar.",
        variant: "destructive",
      });
      return;
    }
    // Primera = principal; el resto = galería. Si no hay fotos, se limpian ambas.
    const imageUrl = uploaded[0]?.path ?? null;
    const gallery = uploaded.slice(1).map((asset) => asset.path!);
    setSaving(true);

    const {
      primaryUserId,
      address: _staleAddress,
      links: _omitLinks,
      images: _omitImages,
      specialHours: _omitSpecialHours,
      ...branchFields
    } = form as FormState & { specialHours?: unknown };
    const derivedAddress = buildAddressFromForm(form);
    const payload: BranchCreate | BranchUpdate = {
      ...branchFields,
      imageUrl,
      gallery,
      status: activate ? "active" : form.status || "inactive",
      shortName: form.shortName || form.name.split(" ").slice(-1)[0],
      slug: form.slug || undefined,
      branchCode: form.branchCode?.toUpperCase(),
      whatsapp: normalizedWhatsapp,
      whatsappDefaultMessage:
        form.whatsappDefaultMessage ||
        (form.name ? `Hola, quiero información de ${form.name}.` : undefined),
      // Structured address is source of truth; `address` is always derived.
      street: form.street || null,
      externalNumber: form.externalNumber || null,
      internalNumber: form.internalNumber || null,
      neighborhood: form.neighborhood || "",
      borough: form.borough || null,
      city: form.city || "Ciudad de México",
      state: form.state || "CDMX",
      postalCode: form.postalCode || "",
      country: form.country || "México",
      address: derivedAddress,
      mapsUrl: form.mapsUrl || "https://maps.google.com",
      // Channels are independent — multiple can be set at once.
      openTableUrl: channelEnabled.openTable ? form.openTableUrl || null : null,
      reservationUrl: channelEnabled.external ? form.reservationUrl || null : null,
      reservationCta: channelEnabled.external
        ? form.reservationCta || "Reservar mesa"
        : form.reservationCta || null,
      instagramUrl: channelEnabled.instagram ? form.instagramUrl || null : null,
      reservationProvider: channelEnabled.openTable && form.openTableUrl
        ? "opentable"
        : channelEnabled.external && form.reservationUrl
          ? "external"
          : "none",
    };

    async function ensurePrimaryAssignment(targetId: number, userId: string) {
      try {
        await assign.mutateAsync({
          id: targetId,
          data: { userId, role: "branch_manager", isPrimary: true },
        });
      } catch (err: unknown) {
        const httpStatus = (err as { status?: number })?.status;
        if (httpStatus === 409) {
          await updateAssign.mutateAsync({
            id: targetId,
            data: { userId, role: "branch_manager", isPrimary: true },
          });
          return;
        }
        throw err;
      }
    }

    try {
      let id = branchId;
      let savedBranch: Record<string, unknown> | null = null;

      if (isNew) {
        const created = await create.mutateAsync({ data: payload as BranchCreate });
        id = created.id;
        savedBranch = created as unknown as Record<string, unknown>;
        if (primaryUserId && id) {
          await ensurePrimaryAssignment(id, primaryUserId);
        }
      } else if (id) {
        const updated = await update.mutateAsync({ id, data: payload });
        savedBranch = updated as unknown as Record<string, unknown>;
        if (primaryUserId) {
          try {
            await ensurePrimaryAssignment(id, primaryUserId);
          } catch (err: unknown) {
            toast({
              title: sanitizeErrorCopy(err, "No se pudo asignar el responsable"),
              variant: "notice",
            });
          }
        }
      }

      await qc.invalidateQueries({ queryKey: getListAdminBranchesQueryKey() });
      if (id) {
        await qc.invalidateQueries({ queryKey: getGetAdminBranchQueryKey(id) });
        await qc.invalidateQueries({ queryKey: getListBranchAssignmentsQueryKey(id) });
      }

      const mismatches = savedBranch
        ? fieldMismatches(payload as Record<string, unknown>, savedBranch)
        : [];

      if (mismatches.length) {
        toast({
          title: "Guardado con discrepancias",
          description: `Revisa: ${mismatches.join(", ")}`,
          variant: "destructive",
        });
      } else {
        toast({
          title: activate
            ? "Sucursal activada"
            : isNew
              ? "Borrador guardado"
              : "Cambios guardados",
          description: "Los campos se actualizaron correctamente.",
        });
      }

      if (isNew && id) {
        setLocation(activate ? `/admin/sucursales/${id}` : `/admin/sucursales/${id}/editar`);
      } else if (savedBranch) {
        skipImageSync.current = true;
        setForm(hydrateFormFromBranch(savedBranch, primaryUserId || ""));
        setImageAssets(
          assetsFromPaths(
            (savedBranch.imageUrl as string) || null,
            (savedBranch.gallery as string[]) || [],
          ),
        );
      }
    } catch (err: any) {
      toast({ title: sanitizeErrorCopy(err, "No se pudo guardar"), variant: "notice" });
    } finally {
      setSaving(false);
    }
  }

  function field(label: string, children: ReactNode, hint?: string) {
    return (
      <label className="block space-y-2 text-sm">
        <span className="block text-xs font-medium text-foreground/85">{label}</span>
        {children}
        {hint && <span className="block text-xs leading-relaxed text-muted-foreground">{hint}</span>}
      </label>
    );
  }

  function advancedBlock(
    open: boolean,
    onOpenChange: (v: boolean) => void,
    title: string,
    children: ReactNode,
  ) {
    return (
      <Collapsible open={open} onOpenChange={onOpenChange} className="rounded-lg border border-border/80 bg-muted/20">
        <CollapsibleTrigger asChild>
          <button
            type="button"
            className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm font-medium text-foreground transition-colors hover:bg-muted/40"
          >
            <span>{title}</span>
            <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200", open && "rotate-180")} />
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent className="border-t border-border/60 px-4 py-4 space-y-5">
          {children}
        </CollapsibleContent>
      </Collapsible>
    );
  }

  async function handleImageFiles(files: FileList | File[]) {
    const { accepted, rejected } = validateImageFiles([...files]);
    if (rejected.length) {
      toast({
        title: "Algunas imágenes no se aceptaron",
        description: rejected.join(" · "),
        variant: "destructive",
      });
    }
    if (!accepted.length) return;

    const pending: ImageAsset[] = accepted.map((file) => ({
      id: nextImageId(),
      file,
      previewUrl: URL.createObjectURL(file),
      fileName: file.name,
      status: "uploading",
      progress: 0,
    }));
    setImageAssets((current) => [...current, ...pending]);
    setUploading(true);
    try {
      for (const asset of pending) {
        try {
          const path = await uploadImageFile(asset.file!);
          setImageAssets((current) =>
            current.map((item) =>
              item.id === asset.id
                ? {
                    ...item,
                    path,
                    previewUrl: getImageUrl(path) || asset.previewUrl,
                    status: "uploaded",
                    progress: 100,
                  }
                : item,
            ),
          );
        } catch (error) {
          setImageAssets((current) =>
            current.map((item) =>
              item.id === asset.id
                ? {
                    ...item,
                    status: "error",
                    error: sanitizeErrorCopy(error, "No se pudo subir"),
                  }
                : item,
            ),
          );
          toast({
            title: `No se pudo subir ${asset.fileName}`,
            variant: "notice",
          });
        }
      }
    } finally {
      setUploading(false);
    }
  }

  function removeImage(id: string) {
    setImageAssets((current) => {
      const target = current.find((item) => item.id === id);
      if (target?.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(target.previewUrl);
      return current.filter((item) => item.id !== id);
    });
  }

  function moveImage(id: string, direction: -1 | 1) {
    setImageAssets((current) => {
      const index = current.findIndex((item) => item.id === id);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= current.length) return current;
      const next = [...current];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    });
  }

  function setImageAsPrincipal(id: string) {
    setImageAssets((current) => {
      const index = current.findIndex((item) => item.id === id);
      if (index <= 0) return current;
      const next = [...current];
      const [item] = next.splice(index, 1);
      next.unshift(item);
      return next;
    });
  }

  return (
    <AdminLayout>
      <div className="@container space-y-6 overflow-auto p-4 sm:p-6 md:p-10">
        <div className="flex items-center justify-between gap-4">
          <div>
            <Link href="/admin/sucursales" className="text-sm text-muted-foreground hover:text-foreground">
              ← Sucursales
            </Link>
            <h1 className="mt-1 font-serif text-3xl font-bold">
              {isNew ? "Nueva sucursal" : form.name || "Sucursal"}
            </h1>
            {!isNew ? (
              <p className="mt-1 text-sm text-muted-foreground">Ficha: identidad, horarios y canales.</p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!isNew && form.slug ? (
              <Button type="button" variant="outline" asChild>
                <a href={`/sucursales/${form.slug}`} target="_blank" rel="noreferrer">
                  <Eye className="mr-2 h-4 w-4" />
                  Previsualizar
                  <ExternalLink className="ml-1.5 h-3.5 w-3.5 opacity-60" />
                </a>
              </Button>
            ) : null}
          </div>
        </div>

        {branchId ? (
          <BranchWorkspaceNav
            branchId={branchId}
            active="ficha"
            ordersToday={summary?.ordersToday ?? 0}
            alertsOpen={summary?.alertsOpen ?? 0}
          />
        ) : null}

        <div className="max-w-5xl space-y-6">
          <nav
            aria-label="Secciones de la ficha"
            className="grid grid-cols-2 gap-2 sm:grid-cols-4"
          >
            {SECTIONS.map((item, i) => {
              const active = section === i;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => goSection(i)}
                  aria-current={active ? "step" : undefined}
                  className={cn(
                    "group flex items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-left transition-all",
                    active
                      ? "border-foreground bg-foreground text-background shadow-sm"
                      : "border-border bg-card text-muted-foreground hover:border-foreground/30 hover:text-foreground",
                  )}
                >
                  <span
                    className={cn(
                      "flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[11px] font-semibold tabular-nums",
                      active
                        ? "bg-background/15 text-background"
                        : "bg-muted text-muted-foreground group-hover:text-foreground",
                    )}
                  >
                    0{i + 1}
                  </span>
                  <span className="truncate text-xs font-medium sm:text-sm">{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="overflow-hidden rounded-xl border border-border bg-card shadow-sm">
            <div className="border-b border-border/80 bg-muted/20 px-5 py-4 sm:px-7 sm:py-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="font-serif text-xl font-semibold tracking-tight text-foreground">
                  {SECTIONS[section].label}
                </h2>
                <span className="text-xs font-medium text-muted-foreground tabular-nums">
                  Paso {section + 1} de {SECTIONS.length}
                </span>
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                {SECTIONS[section].description}
              </p>
            </div>

            <div className="p-5 sm:p-7 space-y-8">
              {section === 0 && (
                <>
                  <section className="space-y-4">
                    <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                      Datos básicos
                    </h3>
                    <div className="space-y-4">
                      {field(
                        "Nombre *",
                        <Input
                          value={form.name || ""}
                          onChange={(e) => onNameChange(e.target.value)}
                          placeholder="Mallorca Polanco"
                        />,
                      )}
                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        {field(
                          "Nombre corto",
                          <Input
                            value={form.shortName || ""}
                            onChange={(e) => {
                              shortNameTouched.current = true;
                              set("shortName", e.target.value);
                            }}
                            placeholder="Polanco"
                          />,
                        )}
                        {field(
                          "Código *",
                          <Input
                            value={form.branchCode || ""}
                            onChange={(e) => {
                              if (!isNew && form.branchCode) setCodeWarning(true);
                              set("branchCode", e.target.value.toUpperCase());
                            }}
                            placeholder="POL"
                            className="font-mono uppercase"
                          />,
                          codeWarning
                            ? "Cambiar el código afecta imports y reportes."
                            : "Único en imports y reportes.",
                        )}
                      </div>
                    </div>
                  </section>

                  <section className="space-y-4 border-t border-border/70 pt-6">
                    <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                      Estado y visibilidad
                    </h3>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:items-start">
                      {field(
                        "Estado",
                        <select
                          className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          value={form.status || "inactive"}
                          onChange={(e) => set("status", e.target.value as FormState["status"])}
                        >
                          <option value="active">Activa</option>
                          <option value="inactive">Inactiva</option>
                          <option value="archived">Archivada</option>
                        </select>,
                      )}
                      <div className="sm:pt-6">
                        <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-border bg-muted/15 px-3.5 py-2.5 text-sm transition-colors hover:bg-muted/30">
                          <span className="min-w-0">
                            <span className="block font-medium text-foreground">Destacada en storefront</span>
                            <span className="block text-xs text-muted-foreground">Prioriza esta sucursal en inicio</span>
                          </span>
                          <Switch
                            checked={!!form.featured}
                            onCheckedChange={(v) => set("featured", !!v)}
                          />
                        </label>
                      </div>
                    </div>
                  </section>

                  <section className="border-t border-border/70 pt-6">
                    {advancedBlock(showAdvancedIdentity, setShowAdvancedIdentity, "Slug, descripción y SEO", (
                      <>
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                          {field(
                            "Slug",
                            <Input
                              value={form.slug || ""}
                              onChange={(e) => {
                                slugTouched.current = true;
                                set("slug", e.target.value);
                              }}
                              placeholder="polanco"
                              className="font-mono"
                            />,
                            "Identificador en la URL pública (/sucursales/slug).",
                          )}
                          {field(
                            "SEO title",
                            <Input
                              value={form.seoTitle || ""}
                              onChange={(e) => set("seoTitle", e.target.value)}
                              placeholder="Pastelería Mallorca Polanco"
                            />,
                          )}
                        </div>
                        {field(
                          "Descripción corta",
                          <Input
                            value={form.shortDescription || ""}
                            onChange={(e) => set("shortDescription", e.target.value)}
                          />,
                        )}
                        {field(
                          "Descripción completa",
                          <Textarea
                            value={form.description || ""}
                            onChange={(e) => set("description", e.target.value)}
                            rows={3}
                          />,
                        )}
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                          {field(
                            "Meta description",
                            <Textarea
                              value={form.metaDescription || ""}
                              onChange={(e) => set("metaDescription", e.target.value)}
                              rows={2}
                            />,
                          )}
                          {field(
                            "OG image URL",
                            <Input
                              value={form.ogImageUrl || ""}
                              onChange={(e) => set("ogImageUrl", e.target.value)}
                              placeholder="https://…"
                            />,
                          )}
                        </div>
                      </>
                    ))}
                  </section>
                </>
              )}

              {section === 1 && (
                <>
                  <section className="space-y-4">
                    <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                      Dirección principal
                    </h3>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                      <div className="sm:col-span-2">
                        {field(
                          "Calle *",
                          <Input
                            value={form.street || ""}
                            onChange={(e) => set("street", e.target.value)}
                          />,
                        )}
                      </div>
                      {field(
                        "Núm. exterior",
                        <Input
                          value={form.externalNumber || ""}
                          onChange={(e) => set("externalNumber", e.target.value)}
                        />,
                      )}
                    </div>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                      {field(
                        "Colonia",
                        <Input
                          value={form.neighborhood || ""}
                          onChange={(e) => set("neighborhood", e.target.value)}
                        />,
                      )}
                      {field(
                        "C.P.",
                        <Input
                          value={form.postalCode || ""}
                          onChange={(e) => set("postalCode", e.target.value)}
                        />,
                      )}
                      {field(
                        "Alcaldía",
                        <Input
                          value={form.borough || ""}
                          onChange={(e) => set("borough", e.target.value)}
                        />,
                      )}
                    </div>
                  </section>

                  <section className="space-y-4 border-t border-border/70 pt-6">
                    <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                      Contacto
                    </h3>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                      {field(
                        "Teléfono *",
                        <Input
                          value={form.phone || ""}
                          onChange={(e) => set("phone", e.target.value)}
                        />,
                      )}
                      <div className="space-y-1.5">
                        {field(
                          "WhatsApp",
                          <Input
                            value={form.whatsapp || ""}
                            onChange={(e) => set("whatsapp", e.target.value)}
                            onBlur={() => {
                              const normalized = normalizeWhatsappInput(form.whatsapp);
                              if (normalized) set("whatsapp", normalized);
                            }}
                            inputMode="tel"
                            autoComplete="tel"
                            placeholder="+525512345678"
                            aria-invalid={Boolean(form.whatsapp?.trim() && !normalizeWhatsappInput(form.whatsapp))}
                            className={cn(
                              form.whatsapp?.trim() && !normalizeWhatsappInput(form.whatsapp)
                                ? "border-destructive focus-visible:ring-destructive"
                                : undefined,
                            )}
                          />,
                        )}
                        <p className="text-[11px] leading-snug text-muted-foreground">
                          Formato MX: 10 dígitos o +52 + 10 dígitos. Se guarda como +52XXXXXXXXXX.
                        </p>
                        {form.whatsapp?.trim() && !normalizeWhatsappInput(form.whatsapp) ? (
                          <p className="text-[11px] font-medium text-destructive">
                            Número inválido. Ej. 5512345678 o +525512345678
                          </p>
                        ) : null}
                        {whatsappPreviewHref(form.whatsapp) ? (
                          <a
                            href={whatsappPreviewHref(form.whatsapp)!}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
                          >
                            Probar enlace de WhatsApp
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : null}
                      </div>
                      <div className="sm:col-span-2 lg:col-span-1">
                        {field(
                          "Correo *",
                          <Input
                            type="email"
                            value={form.email || ""}
                            onChange={(e) => set("email", e.target.value)}
                          />,
                        )}
                      </div>
                    </div>
                  </section>

                  <section className="border-t border-border/70 pt-6">
                    {advancedBlock(showAdvancedLocation, setShowAdvancedLocation, "Más dirección, correos y mapas", (
                      <>
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                          {field(
                            "Núm. interior",
                            <Input
                              value={form.internalNumber || ""}
                              onChange={(e) => set("internalNumber", e.target.value)}
                            />,
                          )}
                          {field(
                            "Ciudad",
                            <Input
                              value={form.city || ""}
                              onChange={(e) => set("city", e.target.value)}
                            />,
                          )}
                          {field(
                            "Estado",
                            <Input
                              value={form.state || ""}
                              onChange={(e) => set("state", e.target.value)}
                            />,
                          )}
                          {field(
                            "País",
                            <Input
                              value={form.country || ""}
                              onChange={(e) => set("country", e.target.value)}
                            />,
                          )}
                        </div>
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                          {field(
                            "Tel. secundario",
                            <Input
                              value={form.secondaryPhone || ""}
                              onChange={(e) => set("secondaryPhone", e.target.value)}
                            />,
                          )}
                          {field(
                            "Mensaje WhatsApp",
                            <Input
                              value={form.whatsappDefaultMessage || ""}
                              onChange={(e) => set("whatsappDefaultMessage", e.target.value)}
                            />,
                          )}
                        </div>
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                          {field(
                            "Correo pedidos",
                            <Input
                              type="email"
                              value={form.ordersEmail || ""}
                              onChange={(e) => set("ordersEmail", e.target.value)}
                            />,
                          )}
                          {field(
                            "Correo reservaciones",
                            <Input
                              type="email"
                              value={form.reservationsEmail || ""}
                              onChange={(e) => set("reservationsEmail", e.target.value)}
                            />,
                          )}
                          {field(
                            "Correo admin",
                            <Input
                              type="email"
                              value={form.adminEmail || ""}
                              onChange={(e) => set("adminEmail", e.target.value)}
                            />,
                          )}
                        </div>
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                          {field(
                            "Latitud",
                            <Input
                              type="number"
                              value={form.latitude ?? ""}
                              onChange={(e) => set("latitude", e.target.value === "" ? null : Number(e.target.value))}
                            />,
                          )}
                          {field(
                            "Longitud",
                            <Input
                              type="number"
                              value={form.longitude ?? ""}
                              onChange={(e) => set("longitude", e.target.value === "" ? null : Number(e.target.value))}
                            />,
                          )}
                          {field(
                            "Place ID",
                            <Input
                              value={form.placeId || ""}
                              onChange={(e) => set("placeId", e.target.value)}
                            />,
                          )}
                        </div>
                        {field(
                          "Google Maps URL",
                          <div className="flex flex-col gap-2 sm:flex-row">
                            <Input
                              value={form.mapsUrl || ""}
                              onChange={(e) => set("mapsUrl", e.target.value)}
                              className="flex-1"
                            />
                            {form.mapsUrl ? (
                              <Button type="button" variant="outline" asChild className="shrink-0">
                                <a href={form.mapsUrl} target="_blank" rel="noreferrer">
                                  Abrir mapa
                                  <ExternalLink className="ml-1.5 h-3.5 w-3.5 opacity-60" />
                                </a>
                              </Button>
                            ) : null}
                          </div>,
                        )}
                      </>
                    ))}
                  </section>
                </>
              )}

              {section === 2 && (
                <>
                  <section className="space-y-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                          Horario semanal
                        </h3>
                        <p className="mt-1 text-xs text-muted-foreground">
                          Ajusta el lunes y replica con un clic al resto de los días.
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Button type="button" size="sm" variant="outline" onClick={applyHoursToWeekdays}>
                          <Copy className="mr-1.5 h-3.5 w-3.5" />
                          Lun → vie
                        </Button>
                        <Button type="button" size="sm" variant="outline" onClick={applyHoursToAll}>
                          Toda la semana
                        </Button>
                      </div>
                    </div>

                    <div className="divide-y divide-border/70 rounded-lg border border-border/80 bg-background">
                      {(form.hours || defaultHours()).map((h, idx) => (
                        <div
                          key={h.day}
                          className={cn(
                            "grid grid-cols-1 gap-3 px-3.5 py-3 sm:grid-cols-[7.5rem_6.5rem_1fr_1fr] sm:items-center",
                            h.closed && "bg-muted/25",
                          )}
                        >
                          <div className="flex items-center justify-between sm:contents">
                            <span className="text-sm font-medium text-foreground">{h.label}</span>
                            <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground whitespace-nowrap">
                              <Checkbox
                                checked={h.closed}
                                onCheckedChange={(v) => updateHour(idx, { closed: !!v })}
                              />
                              Cerrado
                            </label>
                          </div>
                          <div className="grid grid-cols-2 gap-2.5 sm:contents">
                            <div className="space-y-1 sm:space-y-0">
                              <span className="block text-[11px] text-muted-foreground sm:hidden">Abre</span>
                              <Input
                                type="time"
                                disabled={h.closed}
                                value={h.open}
                                onChange={(e) => updateHour(idx, { open: e.target.value })}
                              />
                            </div>
                            <div className="space-y-1 sm:space-y-0">
                              <span className="block text-[11px] text-muted-foreground sm:hidden">Cierra</span>
                              <Input
                                type="time"
                                disabled={h.closed}
                                value={h.close}
                                onChange={(e) => updateHour(idx, { close: e.target.value })}
                              />
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>

                  <section className="space-y-4 border-t border-border/70 pt-6">
                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                        Reservaciones y redes
                      </h3>
                      <p className="mt-1 text-xs text-muted-foreground">
                        Activa los canales que quieras mostrar en la ficha pública de la sucursal.
                      </p>
                    </div>

                    <div className="space-y-3">
                      <div className="rounded-lg border border-border/80 bg-muted/10 p-4 space-y-3">
                        <label className="flex cursor-pointer items-center justify-between gap-3 text-sm font-medium">
                          <span>OpenTable</span>
                          <Switch
                            checked={channelEnabled.openTable}
                            onCheckedChange={(v) => {
                              const on = !!v;
                              setChannelEnabled((prev) => ({ ...prev, openTable: on }));
                              if (!on) set("openTableUrl", "");
                            }}
                          />
                        </label>
                        {channelEnabled.openTable &&
                          field(
                            "URL OpenTable",
                            <Input
                              value={form.openTableUrl || ""}
                              onChange={(e) => set("openTableUrl", e.target.value)}
                              placeholder="https://www.opentable.com/r/…"
                            />,
                          )}
                      </div>

                      <div className="rounded-lg border border-border/80 bg-muted/10 p-4 space-y-3">
                        <label className="flex cursor-pointer items-center justify-between gap-3 text-sm font-medium">
                          <span>URL externa de reservación</span>
                          <Switch
                            checked={channelEnabled.external}
                            onCheckedChange={(v) => {
                              const on = !!v;
                              setChannelEnabled((prev) => ({ ...prev, external: on }));
                              if (!on) {
                                set("reservationUrl", "");
                              } else if (!form.reservationCta) {
                                set("reservationCta", "Reservar mesa");
                              }
                            }}
                          />
                        </label>
                        {channelEnabled.external && (
                          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                            {field(
                              "URL de reservación",
                              <Input
                                value={form.reservationUrl || ""}
                                onChange={(e) => set("reservationUrl", e.target.value)}
                                placeholder="https://…"
                              />,
                            )}
                            {field(
                              "Texto del botón (CTA)",
                              <Input
                                value={form.reservationCta || ""}
                                onChange={(e) => set("reservationCta", e.target.value)}
                                placeholder="Reservar mesa"
                              />,
                            )}
                          </div>
                        )}
                      </div>

                      <div className="rounded-lg border border-border/80 bg-muted/10 p-4 space-y-3">
                        <label className="flex cursor-pointer items-center justify-between gap-3 text-sm font-medium">
                          <span>Instagram</span>
                          <Switch
                            checked={channelEnabled.instagram}
                            onCheckedChange={(v) => {
                              const on = !!v;
                              setChannelEnabled((prev) => ({ ...prev, instagram: on }));
                              if (!on) set("instagramUrl", "");
                              else if (!form.instagramUrl) set("instagramUrl", "https://instagram.com/");
                            }}
                          />
                        </label>
                        {channelEnabled.instagram &&
                          field(
                            "URL Instagram",
                            <Input
                              value={form.instagramUrl || ""}
                              onChange={(e) => set("instagramUrl", e.target.value)}
                              placeholder="https://instagram.com/…"
                            />,
                          )}
                      </div>
                    </div>
                  </section>

                  <section className="space-y-3 border-t border-border/70 pt-6">
                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                        Días especiales
                      </h3>
                      <p className="mt-1 text-xs text-muted-foreground">
                        Solo lectura. Horarios especiales registrados para esta sucursal.
                      </p>
                    </div>
                    {((existing.data as any)?.specialHours ?? []).length === 0 ? (
                      <div className="rounded-lg border border-dashed border-border px-4 py-5 text-center text-sm text-muted-foreground">
                        No hay días especiales configurados.
                      </div>
                    ) : (
                      <ul className="divide-y divide-border/70 rounded-lg border border-border/80 bg-background text-sm">
                        {((existing.data as any).specialHours as any[]).map((h, idx) => (
                          <li key={`${h.date}-${idx}`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                            <span className="font-medium">
                              {h.date}
                              {h.label ? <span className="font-normal text-muted-foreground"> · {h.label}</span> : ""}
                            </span>
                            <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
                              {h.closed ? "Cerrado" : `${h.openTime || ""} — ${h.closeTime || ""}`}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                </>
              )}

              {section === 3 && (
                <>
                  <section className="space-y-4">
                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                        Métodos de entrega
                      </h3>
                      <p className="mt-1 text-xs text-muted-foreground">
                        Enciende o apaga las opciones que esta sucursal ofrece al cliente.
                      </p>
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <label className="flex cursor-pointer items-center justify-between gap-4 rounded-lg border border-border/80 bg-muted/10 p-4 text-sm transition-colors hover:bg-muted/25">
                        <span>
                          <span className="block font-medium text-foreground">Recolección (pickup)</span>
                          <span className="mt-0.5 block text-xs text-muted-foreground">
                            Cliente puede recoger en sucursal
                          </span>
                        </span>
                        <Switch
                          checked={!!form.pickupAvailable}
                          onCheckedChange={(v) => set("pickupAvailable", v)}
                        />
                      </label>
                      <label className="flex cursor-pointer items-center justify-between gap-4 rounded-lg border border-border/80 bg-muted/10 p-4 text-sm transition-colors hover:bg-muted/25">
                        <span>
                          <span className="block font-medium text-foreground">Entrega a domicilio</span>
                          <span className="mt-0.5 block text-xs text-muted-foreground">
                            Cliente puede pedir envío
                          </span>
                        </span>
                        <Switch
                          checked={!!form.deliveryAvailable}
                          onCheckedChange={(v) => set("deliveryAvailable", v)}
                        />
                      </label>
                    </div>
                  </section>

                  <section className="space-y-4 border-t border-border/70 pt-6">
                    <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                      Tiempos, capacidad y tarifas
                    </h3>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                      {field(
                        "Prep. (min)",
                        <Input
                          type="number"
                          value={form.preparationTimeMinutes ?? 30}
                          onChange={(e) => set("preparationTimeMinutes", Number(e.target.value))}
                        />,
                      )}
                      {field(
                        "Intervalo slots (min)",
                        <Input
                          type="number"
                          value={form.pickupSlotIntervalMinutes ?? 30}
                          onChange={(e) => set("pickupSlotIntervalMinutes", Number(e.target.value))}
                        />,
                      )}
                      {field(
                        "Capacidad / slot",
                        <Input
                          type="number"
                          value={form.pickupSlotCapacity ?? 10}
                          onChange={(e) => set("pickupSlotCapacity", Number(e.target.value))}
                        />,
                      )}
                      {field(
                        "Delivery (min)",
                        <Input
                          type="number"
                          value={form.deliveryTimeMinutes ?? 60}
                          onChange={(e) => set("deliveryTimeMinutes", Number(e.target.value))}
                        />,
                      )}
                      {field(
                        "Radio (km)",
                        <Input
                          type="number"
                          value={form.deliveryRadiusKm ?? ""}
                          onChange={(e) => set("deliveryRadiusKm", e.target.value === "" ? null : Number(e.target.value))}
                        />,
                      )}
                      {field(
                        "Costo delivery",
                        <Input
                          type="number"
                          value={form.deliveryFee ?? 90}
                          onChange={(e) => set("deliveryFee", Number(e.target.value))}
                        />,
                      )}
                      {field(
                        "Pedido mínimo",
                        <Input
                          type="number"
                          value={form.minimumOrder ?? ""}
                          onChange={(e) => set("minimumOrder", e.target.value === "" ? null : Number(e.target.value))}
                        />,
                      )}
                      {field(
                        "Envío gratis desde",
                        <Input
                          type="number"
                          value={form.freeDeliveryFrom ?? ""}
                          onChange={(e) => set("freeDeliveryFrom", e.target.value === "" ? null : Number(e.target.value))}
                        />,
                      )}
                    </div>
                  </section>

                  <section className="space-y-4 border-t border-border/70 pt-6">
                    <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                      Responsable de sucursal
                    </h3>
                    <div className="max-w-md">
                      {field(
                        "Usuario responsable",
                        <select
                          className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          value={form.primaryUserId || ""}
                          onChange={(e) => set("primaryUserId", e.target.value)}
                        >
                          <option value="">Sin asignar…</option>
                          {(users.data || []).map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.name} · {u.email}
                            </option>
                          ))}
                        </select>,
                      )}
                    </div>
                  </section>

                  <section className="space-y-4 border-t border-border/70 pt-6">
                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                        Imágenes
                      </h3>
                      <p className="mt-1 text-xs text-muted-foreground">
                        La primera imagen es la foto principal; las demás aparecen en la galería. Usa las flechas o “Principal” para reordenar antes de guardar.
                      </p>
                    </div>
                    <label
                      className={cn(
                        "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-muted-foreground/35 bg-muted/15 px-4 py-8 text-sm text-muted-foreground transition-colors hover:border-foreground/40 hover:bg-muted/35",
                        uploading && "pointer-events-none opacity-60",
                      )}
                    >
                      {uploading ? <Loader2 className="h-6 w-6 animate-spin" /> : <Upload className="h-6 w-6" />}
                      <span className="font-medium text-foreground/80">
                        {uploading ? "Subiendo imágenes…" : "Cargar imágenes"}
                      </span>
                      <span className="text-xs text-muted-foreground">JPG, PNG, WEBP o AVIF</span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp,image/gif,image/avif"
                        multiple
                        className="hidden"
                        disabled={uploading}
                        onChange={(e) => {
                          if (e.target.files?.length) void handleImageFiles(e.target.files);
                          e.target.value = "";
                        }}
                      />
                    </label>
                    {imageAssets.length > 0 && (
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                        {imageAssets.map((asset, index) => (
                          <div
                            key={asset.id}
                            className={cn(
                              "group relative overflow-hidden rounded-lg border bg-background",
                              index === 0 ? "border-primary/50 ring-1 ring-primary/20" : "border-border",
                            )}
                          >
                            <img src={asset.previewUrl} alt={asset.fileName} className="aspect-[4/3] w-full object-cover" />
                            <div className="space-y-1.5 px-2.5 py-2">
                              <div className="flex items-center justify-between gap-2 text-xs">
                                <span className="truncate font-medium">
                                  {index === 0 ? "Principal" : `Galería ${index}`}
                                </span>
                                <button
                                  type="button"
                                  aria-label="Eliminar imagen"
                                  className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-destructive"
                                  onClick={() => removeImage(asset.id)}
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  aria-label="Mover a la izquierda"
                                  disabled={index === 0 || asset.status !== "uploaded"}
                                  onClick={() => moveImage(asset.id, -1)}
                                  className="inline-flex h-7 w-7 items-center justify-center rounded border border-border text-muted-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
                                >
                                  <ArrowLeft className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  aria-label="Mover a la derecha"
                                  disabled={index === imageAssets.length - 1 || asset.status !== "uploaded"}
                                  onClick={() => moveImage(asset.id, 1)}
                                  className="inline-flex h-7 w-7 items-center justify-center rounded border border-border text-muted-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
                                >
                                  <ArrowRight className="h-3.5 w-3.5" />
                                </button>
                                {index > 0 ? (
                                  <button
                                    type="button"
                                    aria-label="Marcar como principal"
                                    disabled={asset.status !== "uploaded"}
                                    onClick={() => setImageAsPrincipal(asset.id)}
                                    className="ml-auto inline-flex h-7 items-center gap-1 rounded border border-border px-2 text-[10px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
                                  >
                                    <Star className="h-3 w-3" />
                                    Principal
                                  </button>
                                ) : (
                                  <span className="ml-auto inline-flex h-7 items-center gap-1 rounded bg-primary/10 px-2 text-[10px] font-medium text-primary">
                                    <Star className="h-3 w-3 fill-current" />
                                    Activa
                                  </span>
                                )}
                              </div>
                            </div>
                            {asset.status === "uploading" && (
                              <div className="absolute inset-0 flex items-center justify-center bg-black/45 text-xs font-medium text-white">
                                Subiendo…
                              </div>
                            )}
                            {asset.status === "error" && (
                              <div className="absolute inset-x-0 bottom-0 bg-destructive/90 px-2 py-1 text-[10px] text-white">
                                {asset.error || "Error"}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  <section className="border-t border-border/70 pt-6">
                    {advancedBlock(showAdvancedOps, setShowAdvancedOps, "Notificaciones", (
                      <>
                        <div className="space-y-2.5">
                          <p className="text-xs font-semibold uppercase tracking-[0.1em] text-muted-foreground">
                            Canales
                          </p>
                          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                            <label className="flex cursor-pointer items-center gap-2.5 rounded-md border border-border/80 bg-background px-3 py-2.5 text-sm">
                              <Checkbox
                                checked={!!form.notificationPreferences?.inApp}
                                onCheckedChange={(v) =>
                                  set("notificationPreferences", { ...form.notificationPreferences, inApp: !!v })
                                }
                              />
                              En el sistema
                            </label>
                            <label className="flex cursor-pointer items-center gap-2.5 rounded-md border border-border/80 bg-background px-3 py-2.5 text-sm">
                              <Checkbox
                                checked={!!form.notificationPreferences?.email}
                                onCheckedChange={(v) =>
                                  set("notificationPreferences", { ...form.notificationPreferences, email: !!v })
                                }
                              />
                              Email
                            </label>
                            <label className="flex cursor-pointer items-center gap-2.5 rounded-md border border-border/80 bg-background px-3 py-2.5 text-sm">
                              <Checkbox
                                checked={!!form.notificationPreferences?.whatsapp}
                                onCheckedChange={(v) =>
                                  set("notificationPreferences", { ...form.notificationPreferences, whatsapp: !!v })
                                }
                              />
                              WhatsApp
                            </label>
                          </div>
                        </div>

                        <div className="space-y-2.5">
                          <p className="text-xs font-semibold uppercase tracking-[0.1em] text-muted-foreground">
                            Alertas de inventario
                          </p>
                          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                            <label className="flex cursor-pointer items-center gap-2.5 rounded-md border border-border/80 bg-background px-3 py-2.5 text-sm">
                              <Checkbox
                                checked={form.notificationPreferences?.lowStock !== false}
                                onCheckedChange={(v) =>
                                  set("notificationPreferences", { ...form.notificationPreferences, lowStock: !!v })
                                }
                              />
                              Stock bajo
                            </label>
                            <label className="flex cursor-pointer items-center gap-2.5 rounded-md border border-border/80 bg-background px-3 py-2.5 text-sm">
                              <Checkbox
                                checked={form.notificationPreferences?.criticalStock !== false}
                                onCheckedChange={(v) =>
                                  set("notificationPreferences", {
                                    ...form.notificationPreferences,
                                    criticalStock: !!v,
                                  })
                                }
                              />
                              Crítico
                            </label>
                            <label className="flex cursor-pointer items-center gap-2.5 rounded-md border border-border/80 bg-background px-3 py-2.5 text-sm">
                              <Checkbox
                                checked={form.notificationPreferences?.outOfStock !== false}
                                onCheckedChange={(v) =>
                                  set("notificationPreferences", { ...form.notificationPreferences, outOfStock: !!v })
                                }
                              />
                              Agotado
                            </label>
                          </div>
                        </div>
                      </>
                    ))}
                  </section>
                </>
              )}
            </div>
          </div>

          <div className="sticky bottom-3 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-background/95 px-4 py-3 shadow-sm backdrop-blur sm:px-6">
            <Button type="button" variant="outline" disabled={section === 0} onClick={() => goSection(section - 1)}>
              Anterior
            </Button>
            <div className="flex flex-wrap items-center gap-2">
              {section < SECTIONS.length - 1 && (
                <Button type="button" variant="secondary" onClick={() => goSection(section + 1)}>
                  Siguiente
                </Button>
              )}
              {isNew ? (
                <>
                  <Button type="button" variant="outline" disabled={saving} onClick={() => void persist(false)}>
                    Guardar borrador
                  </Button>
                  <Button type="button" disabled={saving || !canActivate} onClick={() => void persist(true)}>
                    Activar sucursal
                  </Button>
                </>
              ) : (
                <>
                  <Button type="button" disabled={saving || uploading} onClick={() => void persist(false)}>
                    Guardar cambios
                  </Button>
                  {form.status !== "active" && (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={saving || !canActivate || uploading}
                      onClick={() => void persist(true)}
                    >
                      Activar
                    </Button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </AdminLayout>
  );
}

import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BriefcaseBusiness, Pencil, Plus } from "lucide-react";
import { customFetch } from "@workspace/api-client-react";
import {
  AdminError,
  AdminLoading,
  AdminPageHeader,
  AdminPageShell,
} from "@/components/admin";
import { AdminLayout } from "@/components/layout/admin-layout";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { sanitizeErrorCopy } from "@/lib/cart-recovery";

const MAILBOXES_KEY = ["admin", "mailboxes"] as const;

type MailboxRole = "system" | "customer" | "branch" | "stock" | "contact" | "careers";

type PublicMailbox = {
  role: MailboxRole;
  address: string;
  displayName: string;
  smtpUser: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  passwordConfigured: boolean;
  configured: boolean;
  recipientMode?: "customer_order" | "branch_notice" | "stock_alert" | "manual" | "reply_to" | "sender_only";
  recipientAddress?: string;
  includeBranchResponsible?: boolean;
  notifyGeneralEmail?: boolean;
};

type MailboxCatalog = {
  ready: boolean;
  customerReady?: boolean;
  branchReady?: boolean;
  stockReady?: boolean;
  source: "app" | "env" | "partial" | "none";
  mailboxes: PublicMailbox[];
};

function isRoutingMailbox(role: MailboxRole) {
  return role === "branch" || role === "stock";
}

const FLOW_CARDS: {
  role: MailboxRole;
  title: string;
  senderHint: string;
  recipientHint: string;
  example: string;
  needsPassword: boolean;
}[] = [
  {
    role: "system",
    title: "Sistema / desarrollo",
    senderHint: "Remitente SMTP para recuperación de contraseña y avisos internos.",
    recipientHint: "No tiene destinatario fijo: el correo llega al usuario que solicita el reset.",
    example: "mallorcasistema@emotionsites.com",
    needsPassword: true,
  },
  {
    role: "customer",
    title: "Pedidos al cliente",
    senderHint: "Remitente del comprobante de compra.",
    recipientHint: "Destinatario automático: el correo del cliente en el pedido.",
    example: "pedidos@tu-dominio",
    needsPassword: true,
  },
  {
    role: "branch",
    title: "Avisos a sucursal",
    senderHint: "Remitente del aviso interno de pedido nuevo.",
    recipientHint: "Puedes combinar el responsable de sucursal (definido en Sucursales) y un correo general.",
    example: "sucursal@tu-dominio",
    needsPassword: true,
  },
  {
    role: "stock",
    title: "Alertas de stock",
    senderHint:
      "Remitente de avisos de stock bajo, crítico o agotado. Puede reutilizar el SMTP de sucursal.",
    recipientHint:
      "Igual que avisos a sucursal: responsable de la sucursal y/o un correo general de inventario.",
    example: "inventario@tu-dominio",
    needsPassword: true,
  },
  {
    role: "contact",
    title: "Respuestas del cliente",
    senderHint: "No envía; se usa como Reply-To para que el cliente pueda responder.",
    recipientHint: "Dirección visible para respuestas del cliente.",
    example: "contacto@tu-dominio",
    needsPassword: false,
  },
];

type FormState = {
  role: MailboxRole;
  address: string;
  displayName: string;
  password: string;
  smtpHost: string;
  smtpPort: string;
  recipientAddress: string;
  includeBranchResponsible: boolean;
  notifyGeneralEmail: boolean;
};

const emptyForm = (role: MailboxRole = "system"): FormState => ({
  role,
  address: role === "system" ? "mallorcasistema@emotionsites.com" : "",
  displayName: role === "system" ? "Mallorca Sistema" : "",
  password: "",
  smtpHost: "smtp.hostinger.com",
  smtpPort: "465",
  recipientAddress: "",
  includeBranchResponsible: true,
  notifyGeneralEmail: true,
});

function errorMessage(error: unknown) {
  return sanitizeErrorCopy(error, "No se pudo guardar el correo.");
}

function recipientSummary(row: PublicMailbox | undefined, role: MailboxRole) {
  if (role === "customer") return "Cliente del pedido (automático)";
  if (role === "contact") return row?.address || "Sin configurar";
  if (role === "careers") return row?.recipientAddress || row?.address || "Por defecto / contacto";
  if (isRoutingMailbox(role)) {
    const parts: string[] = [];
    if (row?.includeBranchResponsible !== false) parts.push("Responsable de sucursal");
    if (row?.notifyGeneralEmail !== false && row?.recipientAddress) {
      parts.push(row.recipientAddress);
    } else if (row?.notifyGeneralEmail !== false) {
      parts.push("Correo general (sin definir)");
    }
    return parts.length ? parts.join(" · ") : "Ningún destinatario activo";
  }
  return "Según el caso";
}

export default function AdminMailboxes() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const catalog = useQuery({
    queryKey: MAILBOXES_KEY,
    queryFn: () => customFetch<MailboxCatalog>("/api/admin/mailboxes"),
    retry: 1,
  });
  const byRole = Object.fromEntries((catalog.data?.mailboxes ?? []).map((row) => [row.role, row])) as Partial<
    Record<MailboxRole, PublicMailbox>
  >;
  const [open, setOpen] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [form, setForm] = useState<FormState>(emptyForm());
  const purpose = FLOW_CARDS.find((item) => item.role === form.role) ?? FLOW_CARDS[0];
  const current = byRole[form.role];

  const save = useMutation({
    mutationFn: () => {
      const address =
        form.address.trim() ||
        (form.role === "stock" ? byRole.branch?.address?.trim() || "" : "");
      return customFetch<MailboxCatalog>(`/api/admin/mailboxes/${form.role}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          address,
          displayName: form.displayName.trim() || (form.role === "stock" ? "Alertas de stock" : ""),
          smtpUser: address,
          password: form.password.trim() || null,
          smtpHost: form.smtpHost.trim() || "smtp.hostinger.com",
          smtpPort: Number(form.smtpPort) || 465,
          // Solo en avisos a sucursal / alertas de stock: no mandar campos vacíos al
          // guardar otro flujo o un SMTP, porque eso borraba el correo general.
          ...(isRoutingMailbox(form.role)
            ? {
                ...(form.recipientAddress.trim()
                  ? { recipientAddress: form.recipientAddress.trim() }
                  : {}),
                includeBranchResponsible: form.includeBranchResponsible,
                notifyGeneralEmail: form.notifyGeneralEmail,
              }
            : {}),
        }),
      });
    },
    onSuccess: (result) => {
      queryClient.setQueryData(MAILBOXES_KEY, result);
      setOpen(false);
      toast({ title: "Configuración de correo guardada" });
    },
    onError: (error) => {
      toast({ title: errorMessage(error), variant: "notice" });
    },
  });

  function openEdit(role?: MailboxRole) {
    const selected = role ?? FLOW_CARDS.find((item) => !byRole[item.role]?.configured)?.role ?? "system";
    const row = byRole[selected];
    const defaults = emptyForm(selected);
    const branchFallback = selected === "stock" ? byRole.branch : undefined;
    setForm({
      role: selected,
      address: row?.address || branchFallback?.address || defaults.address,
      displayName:
        row?.displayName ||
        (selected === "stock" ? "Alertas de stock" : "") ||
        branchFallback?.displayName ||
        defaults.displayName,
      password: "",
      smtpHost: row?.smtpHost ?? defaults.smtpHost,
      smtpPort: String(row?.smtpPort ?? defaults.smtpPort),
      recipientAddress: row?.recipientAddress || "",
      includeBranchResponsible: row?.includeBranchResponsible !== false,
      notifyGeneralEmail: row?.notifyGeneralEmail !== false,
    });
    setAdvanced(false);
    setOpen(true);
  }

  const [careersEmail, setCareersEmail] = useState("");
  const careersMailbox = byRole.careers;

  useEffect(() => {
    if (careersMailbox?.recipientAddress || careersMailbox?.address) {
      setCareersEmail(careersMailbox.recipientAddress || careersMailbox.address);
    }
  }, [careersMailbox?.address, careersMailbox?.recipientAddress]);

  const saveCareers = useMutation({
    mutationFn: async () => {
      const address = careersEmail.trim();
      return customFetch<MailboxCatalog>("/api/admin/mailboxes/careers", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          address,
          displayName: "Bolsa de Trabajo",
          recipientAddress: address,
        }),
      });
    },
    onSuccess: (next) => {
      queryClient.setQueryData(MAILBOXES_KEY, next);
      toast({ title: "Destinatario de Bolsa de trabajo guardado" });
    },
    onError: (err) => {
      toast({
        title: "No se pudo guardar",
        description: sanitizeErrorCopy(err, "Revisa el correo e inténtalo de nuevo."),
        variant: "destructive",
      });
    },
  });

  function submitCareers(event: FormEvent) {
    event.preventDefault();
    if (!careersEmail.trim().includes("@")) {
      toast({ title: "Escribe un correo válido", variant: "destructive" });
      return;
    }
    saveCareers.mutate();
  }

  function submit() {
    const stockCanReuseSmtp =
      form.role === "stock" &&
      Boolean(byRole.branch?.configured || byRole.system?.configured || current?.passwordConfigured);
    if (!form.address.includes("@") && !stockCanReuseSmtp) {
      toast({ title: "Escribe el correo completo del remitente", variant: "destructive" });
      return;
    }
    if (
      purpose.needsPassword &&
      !form.password.trim() &&
      !current?.passwordConfigured &&
      !stockCanReuseSmtp
    ) {
      toast({ title: "Pega la contraseña del buzón en Hostinger", variant: "destructive" });
      return;
    }
    if (
      isRoutingMailbox(form.role) &&
      form.notifyGeneralEmail &&
      form.recipientAddress.trim() &&
      !form.recipientAddress.includes("@")
    ) {
      toast({ title: "El correo general no es válido", variant: "destructive" });
      return;
    }
    if (isRoutingMailbox(form.role) && !form.includeBranchResponsible && !form.notifyGeneralEmail) {
      toast({
        title: "Activa al menos un destinatario",
        description: "Responsable de sucursal y/o correo general.",
        variant: "destructive",
      });
      return;
    }
    if (
      isRoutingMailbox(form.role) &&
      form.notifyGeneralEmail &&
      !form.recipientAddress.trim() &&
      !form.includeBranchResponsible
    ) {
      toast({ title: "Indica el correo general o activa el responsable", variant: "destructive" });
      return;
    }
    save.mutate();
  }

  return (
    <AdminLayout>
      <AdminPageShell>
        <AdminPageHeader
          title="Correos"
          description="Configura remitentes (desde dónde sale el correo) y destinatarios (a quién llega) por cada flujo."
          actions={
            <Button className="rounded-none" onClick={() => openEdit()}>
              <Plus className="mr-2 h-4 w-4" />
              Configurar remitente
            </Button>
          }
        />

        {catalog.isLoading ? <AdminLoading label="Cargando correos…" /> : null}
        {catalog.isError ? (
          <AdminError title="No se pudieron cargar los correos" onRetry={() => catalog.refetch()} />
        ) : null}

        {!catalog.isLoading && !catalog.isError ? (
          <div className="space-y-4">
            {FLOW_CARDS.map((item) => {
              const row = byRole[item.role];
              return (
                <section
                  key={item.role}
                  className="overflow-hidden rounded-xl border border-border bg-card"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/70 px-5 py-4">
                    <div>
                      <h2 className="text-base font-semibold tracking-tight">{item.title}</h2>
                      <p className="mt-0.5 text-xs text-muted-foreground">{item.senderHint}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs uppercase tracking-wide text-muted-foreground">
                        {item.role === "stock"
                          ? catalog.data?.stockReady
                            ? "Alertas listas"
                            : row?.configured
                              ? "Remitente listo"
                              : "Falta configurar"
                          : row?.configured
                            ? "Remitente listo"
                            : "Falta remitente"}
                      </span>
                      <Button
                        variant="outline"
                        className="rounded-none"
                        size="sm"
                        onClick={() => openEdit(item.role)}
                      >
                        {row?.address ? (
                          <>
                            <Pencil className="mr-1.5 h-3.5 w-3.5" />
                            Editar
                          </>
                        ) : (
                          <>
                            <Plus className="mr-1.5 h-3.5 w-3.5" />
                            Configurar
                          </>
                        )}
                      </Button>
                    </div>
                  </div>

                  <div className="grid gap-4 px-5 py-4 md:grid-cols-2">
                    <div className="space-y-1.5">
                      <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                        Remitente
                      </p>
                      {row?.address ? (
                        <div>
                          <p className="text-sm font-medium">{row.address}</p>
                          {row.displayName ? (
                            <p className="text-xs text-muted-foreground">{row.displayName}</p>
                          ) : null}
                        </div>
                      ) : (
                        <p className="text-sm text-muted-foreground">Sin registrar</p>
                      )}
                    </div>
                    <div className="space-y-1.5">
                      <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                        Destinatarios
                      </p>
                      <p className="text-sm text-foreground/90">{recipientSummary(row, item.role)}</p>
                      <p className="text-xs text-muted-foreground">{item.recipientHint}</p>
                    </div>
                  </div>
                </section>
              );
            })}
          </div>
        ) : null}

        {!catalog.isLoading && !catalog.isError ? (
          <section className="mt-2 rounded-xl border border-border bg-card p-5 sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <BriefcaseBusiness className="h-4 w-4 text-primary" />
                  <h2 className="text-base font-semibold tracking-tight">Bolsa de trabajo</h2>
                </div>
                <p className="text-sm text-muted-foreground">
                  Destinatario manual de las solicitudes y CVs. El envío usa el remitente de Sistema.
                </p>
              </div>
              <span className="text-xs uppercase tracking-wide text-muted-foreground">
                {careersMailbox?.configured || careersMailbox?.recipientAddress ? "Configurado" : "Por defecto"}
              </span>
            </div>

            <form onSubmit={submitCareers} className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
              <div className="flex-1 space-y-1.5">
                <Label htmlFor="careers-recipient-email">Correo destino de solicitudes</Label>
                <Input
                  id="careers-recipient-email"
                  type="email"
                  value={careersEmail}
                  onChange={(e) => setCareersEmail(e.target.value)}
                  placeholder="rh@pasteleria-mallorca.mx"
                />
              </div>
              <Button type="submit" className="rounded-none sm:shrink-0" disabled={saveCareers.isPending}>
                {saveCareers.isPending ? "Guardando…" : "Guardar destinatario"}
              </Button>
            </form>
            <p className="mt-2 text-xs text-muted-foreground">
              Si lo dejas vacío, las solicitudes se enviarán al correo de contacto o a atencionaclientes@pasteleria-mallorca.mx.
            </p>
          </section>
        ) : null}

        {!catalog.isLoading && !catalog.isError && (catalog.data?.ready || catalog.data?.stockReady) ? (
          <p className="mt-4 text-sm text-muted-foreground">
            {catalog.data.stockReady && !catalog.data.ready
              ? "Alertas de stock listas para enviar (reutilizan SMTP de sucursal o sistema si aplica)."
              : catalog.data.source === "app"
                ? "Remitentes de pedidos, sucursal y contacto listos."
                : "El envío usa las variables del servidor. Puedes sustituirlas configurando los remitentes aquí."}
            {catalog.data.ready && catalog.data.stockReady
              ? " Las alertas de stock también están listas."
              : null}
          </p>
        ) : null}

        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent className="rounded-none sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>Configurar correo</DialogTitle>
              <DialogDescription>
                Remitente = desde dónde sale. Destinatario = a quién llega.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <div>
                <Label>Flujo</Label>
                <Select
                  value={form.role}
                  onValueChange={(value) => {
                    const role = value as MailboxRole;
                    const row = byRole[role];
                    const defaults = emptyForm(role);
                    setForm({
                      role,
                      address: row?.address || defaults.address,
                      displayName: row?.displayName || defaults.displayName,
                      password: "",
                      smtpHost: row?.smtpHost || defaults.smtpHost,
                      smtpPort: String(row?.smtpPort || defaults.smtpPort),
                      recipientAddress: row?.recipientAddress || "",
                      includeBranchResponsible: row?.includeBranchResponsible !== false,
                      notifyGeneralEmail: row?.notifyGeneralEmail !== false,
                    });
                  }}
                >
                  <SelectTrigger className="mt-1 rounded-none">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {FLOW_CARDS.map((item) => (
                      <SelectItem key={item.role} value={item.role}>
                        {item.title}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="rounded-lg border border-border/70 bg-muted/20 p-3 space-y-3">
                <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                  Remitente (SMTP)
                </p>
                <div>
                  <Label>Nombre para mostrar</Label>
                  <Input
                    className="mt-1 rounded-none"
                    value={form.displayName}
                    onChange={(event) =>
                      setForm((currentForm) => ({ ...currentForm, displayName: event.target.value }))
                    }
                    placeholder="Mallorca"
                  />
                </div>
                <div>
                  <Label>Correo remitente</Label>
                  <Input
                    className="mt-1 rounded-none"
                    type="email"
                    value={form.address}
                    onChange={(event) =>
                      setForm((currentForm) => ({ ...currentForm, address: event.target.value }))
                    }
                    placeholder={purpose.example}
                  />
                </div>
                {purpose.needsPassword ? (
                  <div>
                    <Label>Contraseña del buzón</Label>
                    <Input
                      className="mt-1 rounded-none"
                      type="password"
                      value={form.password}
                      onChange={(event) =>
                        setForm((currentForm) => ({ ...currentForm, password: event.target.value }))
                      }
                      placeholder={
                        current?.passwordConfigured
                          ? "Dejar vacío para conservar la guardada"
                          : "La de Hostinger, no la de hPanel"
                      }
                      autoComplete="new-password"
                    />
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">Este flujo no necesita contraseña SMTP.</p>
                )}
                <button
                  type="button"
                  className="text-xs text-muted-foreground underline"
                  onClick={() => setAdvanced((value) => !value)}
                >
                  {advanced ? "Ocultar SMTP" : "Ajustes SMTP de Hostinger"}
                </button>
                {advanced ? (
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <Label>Servidor</Label>
                      <Input
                        className="mt-1 rounded-none"
                        value={form.smtpHost}
                        onChange={(event) =>
                          setForm((currentForm) => ({ ...currentForm, smtpHost: event.target.value }))
                        }
                      />
                    </div>
                    <div>
                      <Label>Puerto</Label>
                      <Input
                        className="mt-1 rounded-none"
                        inputMode="numeric"
                        value={form.smtpPort}
                        onChange={(event) =>
                          setForm((currentForm) => ({ ...currentForm, smtpPort: event.target.value }))
                        }
                      />
                    </div>
                  </div>
                ) : null}
              </div>

              <div className="rounded-lg border border-border/70 bg-muted/20 p-3 space-y-3">
                <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                  Destinatarios
                </p>
                {form.role === "customer" ? (
                  <p className="text-sm text-muted-foreground">
                    Automático: se envía al correo del cliente capturado en el pedido.
                  </p>
                ) : null}
                {form.role === "system" ? (
                  <p className="text-sm text-muted-foreground">
                    Automático según el caso (p. ej. el usuario que pide recuperar contraseña).
                  </p>
                ) : null}
                {form.role === "contact" ? (
                  <p className="text-sm text-muted-foreground">
                    Este correo es Reply-To: el cliente responde aquí. No es un destinatario de envío de pedidos.
                  </p>
                ) : null}
                {isRoutingMailbox(form.role) ? (
                  <>
                    <label className="flex cursor-pointer items-start gap-2.5 text-sm">
                      <Checkbox
                        checked={form.includeBranchResponsible}
                        onCheckedChange={(value) =>
                          setForm((currentForm) => ({
                            ...currentForm,
                            includeBranchResponsible: Boolean(value),
                          }))
                        }
                        className="mt-0.5"
                      />
                      <span>
                        <span className="font-medium">Responsable de sucursal</span>
                        <span className="mt-0.5 block text-xs text-muted-foreground">
                          Ya definido en Sucursales → responsable primario.
                        </span>
                      </span>
                    </label>
                    <label className="flex cursor-pointer items-start gap-2.5 text-sm">
                      <Checkbox
                        checked={form.notifyGeneralEmail}
                        onCheckedChange={(value) =>
                          setForm((currentForm) => ({
                            ...currentForm,
                            notifyGeneralEmail: Boolean(value),
                          }))
                        }
                        className="mt-0.5"
                      />
                      <span>
                        <span className="font-medium">Correo general</span>
                        <span className="mt-0.5 block text-xs text-muted-foreground">
                          {form.role === "stock"
                            ? "Destinatario manual adicional para alertas de inventario."
                            : "Destinatario manual adicional para avisos de pedidos."}
                        </span>
                      </span>
                    </label>
                    {form.notifyGeneralEmail ? (
                      <div>
                        <Label>Correo general</Label>
                        <Input
                          className="mt-1 rounded-none"
                          type="email"
                          value={form.recipientAddress}
                          onChange={(event) =>
                            setForm((currentForm) => ({
                              ...currentForm,
                              recipientAddress: event.target.value,
                            }))
                          }
                          placeholder={
                            form.role === "stock"
                              ? "inventario@pasteleria-mallorca.mx"
                              : "operaciones@pasteleria-mallorca.mx"
                          }
                        />
                      </div>
                    ) : null}
                    {form.role === "stock" ? (
                      <p className="text-xs text-muted-foreground">
                        Si no configuras contraseña SMTP aquí, se reutiliza el remitente de avisos a
                        sucursal o sistema.
                      </p>
                    ) : null}
                  </>
                ) : null}
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" className="rounded-none" onClick={() => setOpen(false)}>
                Cancelar
              </Button>
              <Button className="rounded-none" disabled={save.isPending} onClick={submit}>
                Guardar
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </AdminPageShell>
    </AdminLayout>
  );
}

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BriefcaseBusiness, Pencil, Plus } from "lucide-react";
import { customFetch } from "@workspace/api-client-react";
import {
  AdminError,
  AdminLoading,
  AdminPageHeader,
  AdminPageShell,
  AdminTable,
  AdminTableBody,
  AdminTableCell,
  AdminTableHead,
  AdminTableHeader,
  AdminTableRow,
} from "@/components/admin";
import { AdminLayout } from "@/components/layout/admin-layout";
import { Button } from "@/components/ui/button";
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

type MailboxRole = "system" | "customer" | "branch" | "contact" | "careers";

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
};

type MailboxCatalog = {
  ready: boolean;
  customerReady?: boolean;
  branchReady?: boolean;
  source: "app" | "env" | "partial" | "none";
  mailboxes: PublicMailbox[];
};

const PURPOSES: {
  role: MailboxRole;
  title: string;
  hint: string;
  example: string;
  needsPassword: boolean;
}[] = [
  {
    role: "system",
    title: "Sistema / desarrollo",
    hint: "Correo de la tienda para recuperación de contraseña y avisos internos.",
    example: "mallorcasistema@emotionsites.com",
    needsPassword: true,
  },
  {
    role: "customer",
    title: "Pedidos al cliente",
    hint: "Envía el comprobante después de comprar.",
    example: "pedidos@tu-dominio",
    needsPassword: true,
  },
  {
    role: "branch",
    title: "Avisos a sucursal",
    hint: "Avisa al responsable. Debe ser distinto al de pedidos.",
    example: "sucursal@tu-dominio",
    needsPassword: true,
  },
  {
    role: "contact",
    title: "Respuestas del cliente",
    hint: "El cliente escribe a esta dirección. Sin contraseña SMTP.",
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
};

const emptyForm = (role: MailboxRole = "system"): FormState => ({
  role,
  address: role === "system" ? "mallorcasistema@emotionsites.com" : "",
  displayName: role === "system" ? "Mallorca Sistema" : "",
  password: "",
  smtpHost: "smtp.hostinger.com",
  smtpPort: "465",
});

function errorMessage(error: unknown) {
  return sanitizeErrorCopy(error, "No se pudo guardar el correo.");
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
  const purpose = PURPOSES.find((item) => item.role === form.role)!;
  const current = byRole[form.role];

  const save = useMutation({
    mutationFn: () =>
      customFetch<MailboxCatalog>(`/api/admin/mailboxes/${form.role}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          address: form.address.trim(),
          displayName: form.displayName.trim(),
          smtpUser: form.address.trim(),
          password: form.password.trim() || null,
          smtpHost: form.smtpHost.trim() || "smtp.hostinger.com",
          smtpPort: Number(form.smtpPort) || 465,
        }),
      }),
    onSuccess: (result) => {
      queryClient.setQueryData(MAILBOXES_KEY, result);
      setOpen(false);
      toast({ title: "Correo de Hostinger guardado" });
    },
    onError: (error) => {
      toast({ title: errorMessage(error), variant: "notice" });
    },
  });

  function openAdd(role?: MailboxRole) {
    const selected = role ?? PURPOSES.find((item) => !byRole[item.role]?.configured)?.role ?? "system";
    const row = byRole[selected];
    const defaults = emptyForm(selected);
    setForm({
      role: selected,
      address: row?.address || defaults.address,
      displayName: row?.displayName || defaults.displayName,
      password: "",
      smtpHost: row?.smtpHost ?? defaults.smtpHost,
      smtpPort: String(row?.smtpPort ?? defaults.smtpPort),
    });
    setAdvanced(false);
    setOpen(true);
  }

  const [careersEmail, setCareersEmail] = useState("");
  const careersMailbox = byRole.careers;

  useEffect(() => {
    if (careersMailbox?.address) {
      setCareersEmail(careersMailbox.address);
    }
  }, [careersMailbox?.address]);

  const saveCareers = useMutation({
    mutationFn: async () => {
      const address = careersEmail.trim();
      return customFetch<MailboxCatalog>("/api/admin/mailboxes/careers", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          address,
          displayName: "Bolsa de Trabajo",
        }),
      });
    },
    onSuccess: (next) => {
      queryClient.setQueryData(MAILBOXES_KEY, next);
      toast({ title: "Correo de Bolsa de trabajo guardado" });
    },
    onError: (err) => {
      toast({
        title: "No se pudo guardar",
        description: sanitizeErrorCopy(err, "Revisa el correo e inténtalo de nuevo."),
        variant: "destructive",
      });
    },
  });

  function submitCareers(event: React.FormEvent) {
    event.preventDefault();
    if (!careersEmail.trim().includes("@")) {
      toast({ title: "Escribe un correo válido", variant: "destructive" });
      return;
    }
    saveCareers.mutate();
  }

  function submit() {
    if (!form.address.includes("@")) {
      toast({ title: "Escribe el correo completo de Hostinger", variant: "destructive" });
      return;
    }
    if (purpose.needsPassword && !form.password.trim() && !current?.passwordConfigured) {
      toast({ title: "Pega la contraseña del buzón en Hostinger", variant: "destructive" });
      return;
    }
    save.mutate();
  }

  return (
    <AdminLayout>
      <AdminPageShell>
        <AdminPageHeader
          title="Correos"
          description="Registra los buzones de Hostinger. Con sistema (mallorcasistema@emotionsites.com) ya salen comprobantes y recuperación de contraseña. Pedidos, sucursal y contacto completan el flujo de compra."
          actions={
            <Button className="rounded-none" onClick={() => openAdd()}>
              <Plus className="mr-2 h-4 w-4" />
              Añadir correo de Hostinger
            </Button>
          }
        />

        {catalog.isLoading ? <AdminLoading label="Cargando correos…" /> : null}
        {catalog.isError ? (
          <AdminError title="No se pudieron cargar los correos" onRetry={() => catalog.refetch()} />
        ) : null}

        {!catalog.isLoading && !catalog.isError ? (
          <AdminTable>
            <AdminTableHeader>
              <AdminTableRow>
                <AdminTableHead>Uso</AdminTableHead>
                <AdminTableHead>Correo de Hostinger</AdminTableHead>
                <AdminTableHead>Estado</AdminTableHead>
                <AdminTableHead className="text-right"> </AdminTableHead>
              </AdminTableRow>
            </AdminTableHeader>
            <AdminTableBody>
              {PURPOSES.map((item) => {
                const row = byRole[item.role];
                return (
                  <AdminTableRow key={item.role}>
                    <AdminTableCell>
                      <div className="font-medium">{item.title}</div>
                      <p className="text-xs text-muted-foreground">{item.hint}</p>
                    </AdminTableCell>
                    <AdminTableCell>
                      {row?.address ? (
                        <div>
                          <div>{row.address}</div>
                          {row.displayName ? (
                            <p className="text-xs text-muted-foreground">{row.displayName}</p>
                          ) : null}
                        </div>
                      ) : (
                        <span className="text-muted-foreground">Sin registrar</span>
                      )}
                    </AdminTableCell>
                    <AdminTableCell>
                      <span className="text-xs uppercase tracking-wide text-muted-foreground">
                        {row?.configured ? "Listo" : "Falta"}
                      </span>
                    </AdminTableCell>
                    <AdminTableCell className="text-right">
                      <Button variant="outline" className="rounded-none" size="sm" onClick={() => openAdd(item.role)}>
                        {row?.address ? (
                          <>
                            <Pencil className="mr-1.5 h-3.5 w-3.5" />
                            Cambiar
                          </>
                        ) : (
                          <>
                            <Plus className="mr-1.5 h-3.5 w-3.5" />
                            Añadir
                          </>
                        )}
                      </Button>
                    </AdminTableCell>
                  </AdminTableRow>
                );
              })}
            </AdminTableBody>
          </AdminTable>
        ) : null}

        {!catalog.isLoading && !catalog.isError ? (
          <section className="mt-8 rounded-xl border border-border bg-card p-5 sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <BriefcaseBusiness className="h-4 w-4 text-primary" />
                  <h2 className="text-base font-semibold tracking-tight">Bolsa de trabajo</h2>
                </div>
                <p className="text-sm text-muted-foreground">
                  Indica el correo al que llegarán las solicitudes y CVs enviados desde el pop-up de Bolsa de Trabajo.
                </p>
              </div>
              <span className="text-xs uppercase tracking-wide text-muted-foreground">
                {careersMailbox?.configured ? "Configurado" : "Por defecto"}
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
                {saveCareers.isPending ? "Guardando…" : "Guardar correo"}
              </Button>
            </form>
            <p className="mt-2 text-xs text-muted-foreground">
              Si lo dejas vacío, las solicitudes se enviarán al correo de contacto configurado o a atencionacliente@pasteleria-mallorca.mx.
            </p>
          </section>
        ) : null}

        {!catalog.isLoading && !catalog.isError && catalog.data?.ready ? (
          <p className="mt-4 text-sm text-muted-foreground">
            {catalog.data.source === "app"
              ? "Los tres correos de Hostinger ya están registrados en la administración."
              : "El envío usa las variables del servidor. Puedes sustituirlas añadiendo los buzones aquí."}
          </p>
        ) : null}

        {!catalog.isLoading &&
        !catalog.isError &&
        !catalog.data?.ready &&
        catalog.data?.customerReady ? (
          <p className="mt-4 text-sm text-muted-foreground">
            Los comprobantes al cliente ya pueden salir con el buzón de sistema (o pedidos).
            Añade sucursal y contacto cuando quieras completar avisos internos.
          </p>
        ) : null}

        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent className="rounded-none sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Añadir correo de Hostinger</DialogTitle>
              <DialogDescription>
                Pega el buzón que ya existe en hPanel. El usuario SMTP es el mismo correo.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <div>
                <Label>Este correo es para</Label>
                <Select
                  value={form.role}
                  onValueChange={(value) => {
                    const role = value as MailboxRole;
                    const row = byRole[role];
                    setForm((currentForm) => ({
                      ...currentForm,
                      role,
                      address: row?.address || currentForm.address,
                      displayName: row?.displayName || currentForm.displayName,
                      smtpHost: row?.smtpHost || currentForm.smtpHost,
                      smtpPort: String(row?.smtpPort || currentForm.smtpPort),
                    }));
                  }}
                >
                  <SelectTrigger className="mt-1 rounded-none">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PURPOSES.map((item) => (
                      <SelectItem key={item.role} value={item.role}>
                        {item.title}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Nombre para mostrar</Label>
                <Input
                  className="mt-1 rounded-none"
                  value={form.displayName}
                  onChange={(event) => setForm((currentForm) => ({ ...currentForm, displayName: event.target.value }))}
                  placeholder="Mallorca"
                />
              </div>
              <div>
                <Label>Correo</Label>
                <Input
                  className="mt-1 rounded-none"
                  type="email"
                  value={form.address}
                  onChange={(event) => setForm((currentForm) => ({ ...currentForm, address: event.target.value }))}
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
                    onChange={(event) => setForm((currentForm) => ({ ...currentForm, password: event.target.value }))}
                    placeholder={
                      current?.passwordConfigured
                        ? "Dejar vacío para conservar la guardada"
                        : "La de Hostinger, no la de hPanel"
                    }
                    autoComplete="new-password"
                  />
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">Este buzón no necesita contraseña SMTP.</p>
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
                      onChange={(event) => setForm((currentForm) => ({ ...currentForm, smtpHost: event.target.value }))}
                    />
                  </div>
                  <div>
                    <Label>Puerto</Label>
                    <Input
                      className="mt-1 rounded-none"
                      inputMode="numeric"
                      value={form.smtpPort}
                      onChange={(event) => setForm((currentForm) => ({ ...currentForm, smtpPort: event.target.value }))}
                    />
                  </div>
                </div>
              ) : null}
            </div>
            <DialogFooter>
              <Button variant="outline" className="rounded-none" onClick={() => setOpen(false)}>
                Cancelar
              </Button>
              <Button className="rounded-none" disabled={save.isPending} onClick={submit}>
                Guardar correo
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </AdminPageShell>
    </AdminLayout>
  );
}

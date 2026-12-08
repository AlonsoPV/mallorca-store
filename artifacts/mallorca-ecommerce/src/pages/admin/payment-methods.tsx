import { useState } from "react";
import {
  AlertTriangle,
  Banknote,
  CheckCircle2,
  CreditCard,
  KeyRound,
  ShieldCheck,
  Store,
  Trash2,
  Truck,
  type LucideIcon,
} from "lucide-react";
import {
  customFetch,
  useClearAdminPaymentProvider,
  useGetAdminPaymentProvider,
  useListAdminPaymentMethods,
  useUpdateAdminPaymentMethod,
  useUpdateAdminPaymentProvider,
  useVerifyAdminPaymentProvider,
  type PaymentMethodConfig,
  type PaymentProviderSettings,
  type PaymentProviderVerification,
} from "@workspace/api-client-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AdminEmptyState,
  AdminError,
  AdminLoading,
  AdminPageHeader,
  AdminPageShell,
} from "@/components/admin";
import { AdminLayout } from "@/components/layout/admin-layout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

type PaymentNotificationSettings = {
  autoInviteEnabled: boolean;
  autoInviteDelaySeconds: number;
  updatedAt: string | null;
};

const PROVIDERS = [
  {
    code: "MERCADO_PAGO",
    title: "Mercado Pago",
    blurb: "Cobro con tarjeta y métodos locales en checkout.",
    publicKeyLabel: "Public key",
    secretLabel: "Access token",
    webhookLabel: "Webhook secret",
    secretNames: ["MERCADOPAGO_PUBLIC_KEY", "MERCADOPAGO_ACCESS_TOKEN", "MERCADOPAGO_WEBHOOK_SECRET"],
  },
  {
    code: "PAYPAL",
    title: "PayPal",
    blurb: "Pago en línea con cuenta PayPal o tarjeta.",
    publicKeyLabel: "Client ID",
    secretLabel: "Secret",
    webhookLabel: "Webhook ID",
    secretNames: ["PAYPAL_CLIENT_ID", "PAYPAL_CLIENT_SECRET", "PAYPAL_WEBHOOK_ID"],
  },
] as const;

function apiErrorMessage(error: unknown, fallback: string): string {
  const e = error as { data?: { error?: string }; error?: string; message?: string } | null;
  return e?.data?.error || e?.error || e?.message || fallback;
}

function credentialStatusCopy(
  settings: PaymentProviderSettings | undefined,
  secretNames: readonly string[],
) {
  const effectiveSource = settings?.effectiveSource;
  if (effectiveSource === "replit_secrets") {
    return settings?.configured
      ? "Credenciales activas desde Replit Secrets (prioridad atómica sobre base de datos)."
      : `Replit Secrets está activo para este proveedor, pero faltan requisitos para operar en Live (${secretNames.join(", ")}).`;
  }
  if (effectiveSource === "admin") {
    return "Respaldo guardado en base de datos (solo activo cuando Replit Secrets no define llaves para este proveedor).";
  }
  return `El servidor toma las llaves de Replit → Secrets (${secretNames.join(", ")}) cuando existen.`;
}

function methodIcon(code: string): LucideIcon {
  if (code === "CASH_ON_PICKUP") return Banknote;
  return CreditCard;
}

function StatusBadge({ configured }: { configured: boolean }) {
  return (
    <Badge
      variant="outline"
      className={cn(
        "rounded-none border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em]",
        configured
          ? "border-emerald-200 bg-emerald-50 text-emerald-800"
          : "border-border bg-muted/60 text-muted-foreground",
      )}
    >
      {configured ? "Configurado" : "Sin configurar"}
    </Badge>
  );
}

function EnvironmentBadge({
  environment,
}: {
  environment: "sandbox" | "live" | "conflict" | undefined;
}) {
  if (environment === "conflict") {
    return (
      <Badge
        variant="outline"
        className="rounded-none border border-destructive/40 bg-destructive/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-destructive"
      >
        Conflicto
      </Badge>
    );
  }
  if (environment === "live") {
    return (
      <Badge
        variant="outline"
        className="rounded-none border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-emerald-900"
      >
        Live
      </Badge>
    );
  }
  return (
    <Badge
      variant="outline"
      className="rounded-none border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-amber-900"
    >
      Sandbox
    </Badge>
  );
}

function EnabledBadge({ enabled }: { enabled: boolean }) {
  return (
    <Badge
      variant="outline"
      className={cn(
        "rounded-none border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em]",
        enabled
          ? "border-[var(--mallorca-red)]/25 bg-[var(--mallorca-red)]/8 text-[var(--mallorca-red)]"
          : "border-border bg-background text-muted-foreground",
      )}
    >
      {enabled ? "Activo en tienda" : "Inactivo"}
    </Badge>
  );
}

function ToggleRow({
  id,
  label,
  hint,
  checked,
  disabled,
  onCheckedChange,
}: {
  id: string;
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onCheckedChange?: (value: boolean) => void;
}) {
  return (
    <div
      className={cn(
        "flex items-center justify-between gap-4 border-b border-border/70 py-3 last:border-b-0 last:pb-0 first:pt-0",
        disabled && "opacity-55",
      )}
    >
      <div className="min-w-0">
        <Label htmlFor={id} className="cursor-pointer text-sm font-medium text-foreground">
          {label}
        </Label>
        {hint ? <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{hint}</p> : null}
      </div>
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onCheckedChange} />
    </div>
  );
}

function MethodCard({
  method,
  busy,
  onToggle,
}: {
  method: PaymentMethodConfig;
  busy: boolean;
  onToggle: (patch: { enabled?: boolean; allowPickup?: boolean; allowDelivery?: boolean }) => Promise<void>;
}) {
  const Icon = methodIcon(method.code);
  const isCash = method.code === "CASH_ON_PICKUP";
  const configured = method.configurationStatus === "configured";

  return (
    <article className="flex h-full flex-col border border-border bg-card">
      <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4 sm:px-6">
        <div className="flex min-w-0 items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center bg-[var(--mallorca-sand)] text-[var(--mallorca-cacao)]">
            <Icon className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <h3 className="font-serif text-xl leading-tight tracking-tight text-foreground">{method.name}</h3>
            {method.customerDescription ? (
              <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{method.customerDescription}</p>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1.5">
          <EnabledBadge enabled={method.enabled} />
          <StatusBadge configured={configured} />
        </div>
      </div>

      <div className="flex flex-1 flex-col px-5 py-2 sm:px-6">
        <ToggleRow
          id={`${method.code}-enabled`}
          label="Visible en checkout"
          hint={
            configured
              ? "Si está activo, el cliente puede elegirlo."
              : "Requiere configuración válida del ambiente y credenciales antes de activarse."
          }
          checked={method.enabled}
          disabled={busy || (!configured && !isCash)}
          onCheckedChange={(enabled) => onToggle({ enabled })}
        />
        <ToggleRow
          id={`${method.code}-pickup`}
          label="Recolección"
          hint={isCash ? "Siempre disponible para efectivo al recoger." : "Disponible en pedidos de pickup."}
          checked={method.allowPickup}
          disabled={busy || isCash}
          onCheckedChange={(allowPickup) => onToggle({ allowPickup })}
        />
        <ToggleRow
          id={`${method.code}-delivery`}
          label="Entrega"
          hint={isCash ? "El efectivo solo aplica en sucursal." : "Disponible en pedidos a domicilio."}
          checked={method.allowDelivery}
          disabled={busy || isCash}
          onCheckedChange={(allowDelivery) => onToggle({ allowDelivery })}
        />
      </div>

      <div className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border bg-muted/25 px-5 py-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground sm:px-6">
        <span className="inline-flex items-center gap-1.5">
          <Store className="h-3.5 w-3.5" />
          {method.allowPickup ? "Recolección" : "Sin recolección"}
        </span>
        <span className="text-border" aria-hidden>
          ·
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Truck className="h-3.5 w-3.5" />
          {method.allowDelivery ? "Entrega" : "Sin entrega"}
        </span>
      </div>
    </article>
  );
}

function ProviderCredentialsCard({
  code,
  title,
  blurb,
  publicKeyLabel,
  secretLabel,
  webhookLabel,
  secretNames,
  onMutated,
}: (typeof PROVIDERS)[number] & { onMutated: () => void }) {
  const { toast } = useToast();
  const provider = useGetAdminPaymentProvider(code);
  const updateProvider = useUpdateAdminPaymentProvider();
  const clearProvider = useClearAdminPaymentProvider();
  const verifyProvider = useVerifyAdminPaymentProvider();
  const [publicKey, setPublicKey] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [sandbox, setSandbox] = useState<boolean | null>(null);
  const [verification, setVerification] = useState<PaymentProviderVerification | null>(null);
  const settings = provider.data;
  const sandboxValue = sandbox ?? settings?.sandbox ?? true;
  const sandboxLocked = settings?.sandboxLocked ?? true;
  const configured = Boolean(settings?.configured);
  const effectiveSource = settings?.effectiveSource;
  const managedBySecrets = code === "PAYPAL" && effectiveSource === "replit_secrets";
  const hasLegacyDb = Boolean(
    settings?.legacyDbSettingsIgnored ||
      settings?.credentialSource === "admin" ||
      settings?.credentialSource === "mixed",
  );

  return (
    <article className="border border-border bg-card">
      <div className="flex flex-col gap-3 border-b border-border px-5 py-4 sm:flex-row sm:items-start sm:justify-between sm:px-6">
        <div className="flex min-w-0 items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center bg-[var(--mallorca-sand)] text-[var(--mallorca-cacao)]">
            <KeyRound className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <h3 className="font-serif text-xl leading-tight tracking-tight">{title}</h3>
            <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{blurb}</p>
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1.5">
          <div className="flex flex-wrap justify-end gap-1.5">
            <EnvironmentBadge environment={settings?.environment} />
            <StatusBadge configured={configured} />
          </div>
          {effectiveSource === "replit_secrets" ? (
            <Badge
              variant="outline"
              className="rounded-none border border-border bg-muted/60 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground"
            >
              Replit Secrets
            </Badge>
          ) : null}
        </div>
      </div>

      <div className="space-y-4 px-5 py-5 sm:px-6">
        <p className="text-sm text-muted-foreground">{credentialStatusCopy(settings, secretNames)}</p>

        {settings?.conflict ? (
          <div className="border border-destructive/40 bg-destructive/10 px-3 py-2.5 text-xs text-destructive">
            <p className="font-semibold">Conflicto de configuración detectado (fail-closed)</p>
            <p className="mt-1">{settings.conflict}</p>
          </div>
        ) : settings?.productionBlockReason ? (
          <div className="border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs text-amber-950">
            <p className="font-semibold">Bloqueo de seguridad para producción</p>
            <p className="mt-1">{settings.productionBlockReason}</p>
          </div>
        ) : null}

        {settings?.legacyDbSettingsIgnored ? (
          <div className="border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs text-amber-950">
            <p className="font-semibold">Credenciales legacy en BD ignoradas</p>
            <p className="mt-1 leading-relaxed text-amber-900/90">
              Existe un registro antiguo en base de datos ({settings.legacyDbSandbox ? "Sandbox" : "Live"}), pero está
              descartado porque Replit Secrets tiene prioridad atómica. Puedes limpiar ese residuo.
            </p>
          </div>
        ) : null}

        <div className="space-y-1.5">
          {settings?.publicKeyMasked ? (
            <p className="border border-border bg-muted/30 px-3 py-2 font-mono text-xs text-muted-foreground">
              {publicKeyLabel}: {settings.publicKeyMasked}
            </p>
          ) : null}
          {settings?.accessTokenConfigured ? (
            <p className="border border-border bg-muted/30 px-3 py-2 font-mono text-xs text-muted-foreground">
              {secretLabel}: configurado
            </p>
          ) : null}
          {settings?.webhookSecretConfigured ? (
            <p className="border border-border bg-muted/30 px-3 py-2 font-mono text-xs text-muted-foreground">
              {webhookLabel}: configurado
            </p>
          ) : null}
        </div>

        <div className="flex items-center justify-between gap-4 border border-border bg-muted/20 px-3 py-3">
          <div>
            <Label htmlFor={`${code}-sandbox`} className="text-sm font-medium">
              Modo Sandbox
            </Label>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {code === "PAYPAL"
                ? sandboxLocked
                  ? "El servidor mantiene Sandbox hasta que PAYMENT_ENVIRONMENT sea live."
                  : sandboxValue
                    ? "Al apagarlo se intentará cobrar con las credenciales guardadas de PayPal Live."
                    : "Live está activo; los pagos pueden generar cargos reales."
                : "El modo de Mercado Pago se mantiene sin cambios en esta acción."}
            </p>
          </div>
          <Switch
            id={`${code}-sandbox`}
            checked={sandboxValue}
            disabled={code !== "PAYPAL" || sandboxLocked || !configured || updateProvider.isPending}
            onCheckedChange={setSandbox}
          />
        </div>

        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            className="rounded-none"
            disabled={verifyProvider.isPending}
            onClick={async () => {
              try {
                const res = await verifyProvider.mutateAsync({ provider: code });
                setVerification(res);
                await provider.refetch();
                onMutated();
                toast({
                  title: res.ok ? `${title}: verificación exitosa` : `${title}: verificación fallida`,
                  description: res.message,
                  variant: res.ok ? "default" : "destructive",
                });
              } catch (error) {
                toast({
                  title: `No se pudo verificar ${title}`,
                  description: apiErrorMessage(error, "Error al consultar estado."),
                  variant: "destructive",
                });
              }
            }}
          >
            <ShieldCheck className="mr-1.5 h-4 w-4" />
            {verifyProvider.isPending ? "Verificando…" : "Verificar OAuth (sin cobro)"}
          </Button>

          {hasLegacyDb ? (
            <Button
              variant="outline"
              className="rounded-none"
              disabled={clearProvider.isPending}
              onClick={async () => {
                try {
                  await clearProvider.mutateAsync({ provider: code });
                  await provider.refetch();
                  onMutated();
                  toast({ title: `Respaldo legacy en BD eliminado (${title})` });
                } catch (error) {
                  toast({
                    title: "No se pudo limpiar respaldo en BD",
                    description: apiErrorMessage(error, "Inténtalo de nuevo."),
                    variant: "destructive",
                  });
                }
              }}
            >
              <Trash2 className="mr-1.5 h-4 w-4" />
              {clearProvider.isPending ? "Limpiando…" : "Limpiar respaldo en BD"}
            </Button>
          ) : null}
        </div>

        {verification ? (
          <div
            className={cn(
              "border px-3 py-2.5 text-xs",
              verification.ok
                ? "border-emerald-200 bg-emerald-50 text-emerald-950"
                : "border-destructive/40 bg-destructive/10 text-destructive",
            )}
          >
            <p className="flex items-center gap-1.5 font-semibold">
              {verification.ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
              {verification.message}
            </p>
            <p className="mt-1 font-mono text-[11px] opacity-85">
              host={verification.host} · oauth={verification.oauthStatus} · webhook=
              {verification.webhookIdConfigured ? "ok" : "faltante"}
            </p>
          </div>
        ) : null}

        <div className="grid gap-4 border-t border-border pt-4 sm:grid-cols-1">
          <div>
            <Label htmlFor={`${code}-public`}>{publicKeyLabel}</Label>
            <Input
              id={`${code}-public`}
              className="mt-1.5 rounded-none"
              value={publicKey}
              onChange={(e) => setPublicKey(e.target.value)}
              disabled={managedBySecrets}
              autoComplete="off"
              placeholder={
                managedBySecrets ? "Administrado por Replit Secrets" : "Opcional si no está en Replit Secrets"
              }
            />
          </div>
          <div>
            <Label htmlFor={`${code}-secret`}>{secretLabel}</Label>
            <Input
              id={`${code}-secret`}
              className="mt-1.5 rounded-none"
              type="password"
              value={accessToken}
              onChange={(e) => setAccessToken(e.target.value)}
              disabled={managedBySecrets}
              autoComplete="new-password"
              placeholder={
                managedBySecrets ? "Administrado por Replit Secrets" : "Opcional si no está en Replit Secrets"
              }
            />
          </div>
          <div>
            <Label htmlFor={`${code}-webhook`}>{webhookLabel}</Label>
            <Input
              id={`${code}-webhook`}
              className="mt-1.5 rounded-none"
              type="password"
              value={webhookSecret}
              onChange={(e) => setWebhookSecret(e.target.value)}
              disabled={managedBySecrets}
              autoComplete="new-password"
              placeholder={
                managedBySecrets ? "Administrado por Replit Secrets" : "Opcional si no está en Replit Secrets"
              }
            />
          </div>
        </div>

        <Button
          className="w-full rounded-none sm:w-auto"
          disabled={managedBySecrets || updateProvider.isPending}
          onClick={async () => {
            try {
              if (
                code === "PAYPAL" &&
                settings?.sandbox !== false &&
                !sandboxValue &&
                !window.confirm("PayPal Live puede procesar cobros reales. ¿Confirmas que las credenciales y el webhook son Live?")
              ) {
                return;
              }
              const updated = await updateProvider.mutateAsync({
                provider: code,
                data: {
                  sandbox: sandboxValue,
                  ...(publicKey.trim() ? { publicKey: publicKey.trim() } : {}),
                  ...(accessToken.trim() ? { accessToken: accessToken.trim() } : {}),
                  ...(webhookSecret.trim() ? { webhookSecret: webhookSecret.trim() } : {}),
                },
              });
              setAccessToken("");
              setWebhookSecret("");
              await provider.refetch();
              setSandbox(null);
              onMutated();
              toast({
                title: updated.sandbox ? "Configuración guardada" : "PayPal Live activado",
                description: updated.sandbox
                  ? undefined
                  : "Verifica el webhook Live y haz una prueba controlada.",
              });
            } catch (error) {
              toast({
                title: `No se pudo guardar ${title}`,
                description: apiErrorMessage(error, "Verifica las políticas de ambiente."),
                variant: "destructive",
              });
            }
          }}
        >
          {updateProvider.isPending ? "Guardando…" : "Guardar credenciales"}
        </Button>
      </div>
    </article>
  );
}

export default function AdminPaymentMethods() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const methods = useListAdminPaymentMethods();
  const paypal = useGetAdminPaymentProvider("PAYPAL");
  const updateMethod = useUpdateAdminPaymentMethod();
  const notificationSettings = useQuery({
    queryKey: ["admin-payment-notification-settings"],
    queryFn: () => customFetch<PaymentNotificationSettings>("/api/admin/payment-notification-settings"),
  });
  const updateNotificationSettings = useMutation({
    mutationFn: (data: Partial<PaymentNotificationSettings>) =>
      customFetch<PaymentNotificationSettings>("/api/admin/payment-notification-settings", {
        method: "PATCH",
        body: JSON.stringify(data),
      }),
    onSuccess: (data) => {
      queryClient.setQueryData(["admin-payment-notification-settings"], data);
    },
  });

  const patchMethod = async (
    code: string,
    data: { enabled?: boolean; allowPickup?: boolean; allowDelivery?: boolean },
  ) => {
    try {
      await updateMethod.mutateAsync({ code, data });
      await methods.refetch();
    } catch (error) {
      toast({
        title:
          code === "CASH_ON_PICKUP"
            ? "Delivery no permitido para efectivo al recoger"
            : "No se pudo actualizar",
        description: apiErrorMessage(error, "Revisa la configuración del proveedor."),
        variant: "destructive",
      });
    }
  };

  const paypalSettings = paypal.data;

  return (
    <AdminLayout>
      <AdminPageShell>
        <AdminPageHeader
          title="Formas de pago"
          description="Decide qué métodos ve el cliente en checkout. Replit Secrets tiene prioridad atómica sobre cualquier credencial guardada en base de datos."
        />

        {paypalSettings?.conflict ? (
          <div className="border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive sm:px-5">
            <p className="font-medium">Conflicto de ambiente en PayPal</p>
            <p className="mt-1 leading-relaxed">{paypalSettings.conflict}</p>
          </div>
        ) : paypalSettings?.environment === "live" && paypalSettings?.configured ? (
          <div className="border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-950 sm:px-5">
            <p className="font-medium">PayPal configurado en ambiente Live</p>
            <p className="mt-1 leading-relaxed text-emerald-900/80">
              Las credenciales provienen de <span className="font-mono text-xs">{paypalSettings.effectiveSource}</span>{" "}
              y el webhook está configurado.
            </p>
          </div>
        ) : (
          <div className="border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950 sm:px-5">
            <p className="font-medium">
              {paypalSettings?.environment === "live"
                ? "PayPal Live pendiente de completar requisitos"
                : "Ambiente Sandbox / pruebas"}
            </p>
            <p className="mt-1 leading-relaxed text-amber-950/80">
              {paypalSettings?.productionBlockReason ??
                "En producción PayPal permanece bloqueado hasta configurar PAYPAL_ENVIRONMENT=live, credenciales Live y PAYPAL_WEBHOOK_ID."}
            </p>
          </div>
        )}

        {methods.isLoading ? <AdminLoading label="Cargando formas de pago…" /> : null}
        {methods.isError ? (
          <AdminError title="No se pudieron cargar las formas de pago" onRetry={() => methods.refetch()} />
        ) : null}
        {!methods.isLoading && !methods.isError && (!methods.data || methods.data.length === 0) ? (
          <AdminEmptyState
            icon={CreditCard}
            title="Sin formas de pago"
            description="Aún no hay métodos configurados."
          />
        ) : null}

        {!methods.isLoading && !methods.isError && methods.data && methods.data.length > 0 ? (
          <section className="space-y-4">
            <div>
              <h2 className="font-serif text-lg tracking-tight text-foreground sm:text-xl">Métodos en checkout</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Activa cada método y elige si aplica a recolección, entrega o ambas.
              </p>
            </div>
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 xl:grid-cols-3">
              {methods.data.map((method) => (
                <MethodCard
                  key={method.code}
                  method={method}
                  busy={updateMethod.isPending}
                  onToggle={(patch) => patchMethod(method.code, patch)}
                />
              ))}
            </div>
          </section>
        ) : null}

        <section className="space-y-4">
          <div>
            <h2 className="font-serif text-lg tracking-tight text-foreground sm:text-xl">Credenciales de proveedores</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Replit Secrets manda siempre que exista. Si hay residuos antiguos de Sandbox en base de datos, límpialos desde aquí.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            {PROVIDERS.map((provider) => (
              <ProviderCredentialsCard
                key={provider.code}
                {...provider}
                onMutated={() => {
                  methods.refetch();
                }}
              />
            ))}
          </div>
        </section>

        <section className="space-y-4 border border-border bg-background px-4 py-5 sm:px-5">
          <div>
            <h2 className="font-serif text-lg tracking-tight text-foreground sm:text-xl">
              Invitación automática de pago
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Envía el correo de recuperación PayPal Live solo a pedidos nuevos elegibles. Off por defecto;
              no barre historial.
            </p>
          </div>
          {notificationSettings.isLoading ? (
            <p className="text-sm text-muted-foreground">Cargando configuración…</p>
          ) : notificationSettings.isError ? (
            <p className="text-sm text-destructive">No se pudo cargar la configuración de auto-envío.</p>
          ) : (
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-1">
                <Label htmlFor="auto-invite-enabled">Auto-enviar enlace al crear pedido PayPal</Label>
                <p className="text-xs text-muted-foreground">
                  Retraso {notificationSettings.data?.autoInviteDelaySeconds ?? 120}s · solo Live listo
                </p>
              </div>
              <Switch
                id="auto-invite-enabled"
                checked={Boolean(notificationSettings.data?.autoInviteEnabled)}
                disabled={updateNotificationSettings.isPending || !paypalSettings?.productionLiveReady}
                onCheckedChange={async (checked) => {
                  try {
                    await updateNotificationSettings.mutateAsync({ autoInviteEnabled: checked });
                    toast({
                      title: checked
                        ? "Auto-envío de enlace activado"
                        : "Auto-envío de enlace desactivado",
                    });
                  } catch (error) {
                    toast({
                      title: "No se pudo actualizar el auto-envío",
                      description: apiErrorMessage(error, "Inténtalo de nuevo."),
                      variant: "destructive",
                    });
                  }
                }}
              />
            </div>
          )}
          {!paypalSettings?.productionLiveReady ? (
            <p className="text-xs text-amber-900">
              El auto-envío permanece bloqueado hasta que PayPal Live esté listo.
            </p>
          ) : null}
        </section>
      </AdminPageShell>
    </AdminLayout>
  );
}

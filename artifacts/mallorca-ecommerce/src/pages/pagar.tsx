import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { Link, useParams, useSearch } from "wouter";
import { CheckCircle, CircleAlert, Clock, CreditCard, Loader2 } from "lucide-react";
import { StoreLayout } from "@/components/layout/store-layout";
import { Button } from "@/components/ui/button";
import { PageSeo } from "@/components/seo/page-seo";
import { money } from "../../../../lib/purchase-result.mjs";

type PayView = {
  status: "ready" | "paid" | "expired" | "used" | "revoked" | "blocked";
  code: string;
  message: string;
  orderNumber: string;
  total: number;
  currency: "MXN";
  branchName: string | null;
  paymentStatus: string;
};

const RETURN_COPY: Record<string, string> = {
  ok: "Estamos confirmando el cobro con PayPal. No cierres esta ventana.",
  pendiente: "Tu pago quedó pendiente en PayPal. Te avisaremos cuando se confirme.",
  cancelado: "No se completó el pago. Puedes intentar de nuevo con un enlace nuevo.",
};

export default function PagarPage() {
  const { token } = useParams<{ token: string }>();
  const search = useSearch();
  const pago = new URLSearchParams(search).get("pago") ?? "";
  const returning = pago === "ok" || pago === "pendiente";
  const started = useRef(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ["pay-link", token],
    queryFn: () => customFetch<PayView>(`/api/pay/${encodeURIComponent(token ?? "")}`),
    enabled: Boolean(token),
    refetchInterval: (current) => {
      const status = current.state.data?.paymentStatus;
      if (returning && status !== "paid" && status !== "failed") return 2500;
      return false;
    },
  });

  useEffect(() => {
    if (!returning || !token) return;
    void customFetch(`/api/pay/${encodeURIComponent(token)}/sync`, { method: "POST", body: "{}" })
      .then(() => query.refetch())
      .catch(() => undefined);
  }, [returning, token, query.refetch]);

  useEffect(() => {
    const data = query.data;
    if (!data || returning || started.current || data.status !== "ready") return;
    started.current = true;
    setStarting(true);
    void customFetch<{ redirectUrl: string }>(`/api/pay/${encodeURIComponent(token ?? "")}/checkout`, {
      method: "POST",
      body: "{}",
    })
      .then((session) => {
        window.location.assign(session.redirectUrl);
      })
      .catch((error) => {
        started.current = false;
        setStarting(false);
        const message =
          (error as { data?: { error?: string } })?.data?.error ||
          "No pudimos abrir PayPal. Inténtalo de nuevo.";
        setStartError(message);
      });
  }, [query.data, returning, token]);

  const data = query.data;
  const paid = data?.paymentStatus === "paid" || data?.status === "paid";
  const Icon = paid ? CheckCircle : data?.status === "ready" || starting ? Clock : CircleAlert;

  return (
    <StoreLayout>
      <PageSeo title="Completar pago" path="/pagar" noindex brand />
      <div className="mx-auto max-w-xl px-4 py-16 text-center">
        {query.isLoading ? (
          <div role="status" className="flex min-h-[40vh] items-center justify-center gap-3">
            <Loader2 className="h-6 w-6 animate-spin" />
            Cargando tu enlace de pago…
          </div>
        ) : query.isError || !data ? (
          <>
            <CircleAlert className="mx-auto mb-5 h-12 w-12 text-muted-foreground" />
            <h1 className="font-serif text-3xl">Este enlace no es válido</h1>
            <p className="my-5 text-muted-foreground">
              Pide uno nuevo a la sucursal. Si ya pagaste, no hace falta volver a intentarlo.
            </p>
            <Button asChild>
              <Link href="/tienda">Volver a la tienda</Link>
            </Button>
          </>
        ) : (
          <>
            <Icon className="mx-auto mb-4 h-12 w-12 text-primary" />
            <span className="mallorca-kicker text-primary">Pago seguro Mallorca</span>
            <h1 className="mt-3 font-serif text-3xl md:text-4xl">
              {paid ? "Tu pago ya está confirmado" : data.message}
            </h1>
            <p className="mt-5 text-lg">
              Pedido <strong>#{data.orderNumber}</strong>
            </p>
            <p className="mt-2 text-muted-foreground">
              {money(data.total)}
              {data.branchName ? ` · ${data.branchName}` : ""}
            </p>
            {RETURN_COPY[pago] && !paid ? (
              <p className="mt-4 text-sm text-muted-foreground">{RETURN_COPY[pago]}</p>
            ) : null}
            {starting && !paid ? (
              <p className="mt-6 flex items-center justify-center gap-2 text-sm">
                <Loader2 className="h-4 w-4 animate-spin" />
                Te estamos llevando a PayPal…
              </p>
            ) : null}
            {startError ? <p className="mt-4 text-sm text-destructive">{startError}</p> : null}
            {data.status === "ready" && !starting && !paid ? (
              <Button
                className="mt-6"
                onClick={() => {
                  started.current = false;
                  setStartError(null);
                  query.refetch();
                }}
              >
                <CreditCard className="mr-2 h-4 w-4" />
                Completar mi pago
              </Button>
            ) : null}
            <div className="mt-8">
              <Button asChild variant="outline">
                <Link href="/tienda">Volver a la tienda</Link>
              </Button>
            </div>
          </>
        )}
      </div>
    </StoreLayout>
  );
}

import { useRef, useState } from "react";
import { BriefcaseBusiness, CheckCircle2, FileText, Loader2, Upload, X } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const MAX_PDF_BYTES = 5 * 1024 * 1024;

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("No se pudo leer el archivo."));
    reader.readAsDataURL(file);
  });
}

export function CareersModal({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [cvFile, setCvFile] = useState<File | null>(null);
  const [acceptedPrivacy, setAcceptedPrivacy] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const resetForm = () => {
    setFullName("");
    setEmail("");
    setPhone("");
    setCvFile(null);
    setAcceptedPrivacy(false);
    setError(null);
    setSubmitted(false);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleOpenChange = (next: boolean) => {
    if (!next && !submitting) {
      resetForm();
    }
    onOpenChange(next);
  };

  const handleSelectFile = (file: File | undefined | null) => {
    if (!file) return;
    const isPdf =
      file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
    if (!isPdf) {
      setError("Por favor adjunta tu CV en formato PDF.");
      return;
    }
    if (file.size > MAX_PDF_BYTES) {
      setError("El archivo PDF debe pesar máximo 5 MB.");
      return;
    }
    setError(null);
    setCvFile(file);
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);

    if (!fullName.trim() || !email.trim() || !phone.trim()) {
      setError("Completa todos los campos requeridos.");
      return;
    }
    if (!cvFile) {
      setError("Adjunta tu CV en formato PDF para enviar tu solicitud.");
      return;
    }
    if (!acceptedPrivacy) {
      setError("Debes aceptar el Aviso de Privacidad para continuar.");
      return;
    }

    setSubmitting(true);
    try {
      const cvBase64 = await fileToBase64(cvFile);
      const res = await fetch("/api/careers/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: fullName.trim(),
          email: email.trim(),
          phone: phone.trim(),
          cvFileName: cvFile.name,
          cvBase64,
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof payload?.error === "string"
            ? payload.error
            : "No se pudo enviar tu solicitud. Intenta de nuevo.",
        );
      }
      setSubmitted(true);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "No se pudo enviar tu solicitud. Intenta de nuevo.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="fixed left-1/2 top-1/2 flex max-h-[92dvh] w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col gap-0 overflow-hidden rounded-2xl border-0 bg-[var(--mallorca-cream)] p-0 shadow-2xl data-[state=closed]:slide-out-to-left-0 data-[state=closed]:slide-out-to-top-0 data-[state=open]:slide-in-from-left-0 data-[state=open]:slide-in-from-top-0 sm:max-w-[440px] [&>button:last-child]:hidden">
        <div className="flex shrink-0 items-center justify-between gap-3 bg-[var(--mallorca-red)] px-5 py-3 text-white">
          <div className="flex items-center gap-2.5">
            <BriefcaseBusiness className="h-5 w-5 shrink-0 text-white/90" />
            <DialogTitle className="font-serif text-lg font-bold tracking-tight text-white">
              Bolsa de Trabajo
            </DialogTitle>
          </div>
          <button
            type="button"
            onClick={() => handleOpenChange(false)}
            aria-label="Cerrar Bolsa de Trabajo"
            className="flex h-7 w-7 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/15 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="overflow-y-auto px-5 py-4">
          {submitted ? (
            <div className="space-y-4 py-4 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[var(--mallorca-red)]/10 text-[var(--mallorca-red)]">
                <CheckCircle2 className="h-6 w-6" />
              </div>
              <div className="space-y-1.5">
                <h3 className="font-serif text-xl font-semibold text-[var(--mallorca-cacao)]">
                  ¡Solicitud enviada!
                </h3>
                <p className="text-sm leading-relaxed text-[var(--mallorca-cacao)]/75">
                  Gracias por tu interés en formar parte de Pastelería Mallorca. Nuestro equipo revisará tu CV y se pondrá en contacto contigo.
                </p>
              </div>
              <Button
                type="button"
                onClick={() => handleOpenChange(false)}
                className="mt-2 h-10 w-full rounded-full bg-[var(--mallorca-red)] text-sm font-semibold text-white hover:bg-[var(--mallorca-red-dark)]"
              >
                Cerrar
              </Button>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-3">
              <DialogDescription className="text-xs leading-relaxed text-[var(--mallorca-cacao)]/75">
                Únete a nuestro equipo. Completa el formulario y adjunta tu CV.
              </DialogDescription>

              <div className="space-y-1">
                <label
                  htmlFor="careers-full-name"
                  className="block text-xs font-semibold text-[var(--mallorca-cacao)]"
                >
                  Nombre completo
                </label>
                <Input
                  id="careers-full-name"
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Ej. María García López"
                  className="h-9 rounded-lg border-[var(--mallorca-cacao)]/20 bg-white text-sm text-[var(--mallorca-cacao)] placeholder:text-[var(--mallorca-cacao)]/45 focus-visible:ring-[var(--mallorca-red)]"
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="careers-email"
                  className="block text-xs font-semibold text-[var(--mallorca-cacao)]"
                >
                  Correo electrónico
                </label>
                <Input
                  id="careers-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="tucorreo@ejemplo.com"
                  className="h-9 rounded-lg border-[var(--mallorca-cacao)]/20 bg-white text-sm text-[var(--mallorca-cacao)] placeholder:text-[var(--mallorca-cacao)]/45 focus-visible:ring-[var(--mallorca-red)]"
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="careers-phone"
                  className="block text-xs font-semibold text-[var(--mallorca-cacao)]"
                >
                  Teléfono
                </label>
                <Input
                  id="careers-phone"
                  type="tel"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="55 1234 5678"
                  className="h-9 rounded-lg border-[var(--mallorca-cacao)]/20 bg-white text-sm text-[var(--mallorca-cacao)] placeholder:text-[var(--mallorca-cacao)]/45 focus-visible:ring-[var(--mallorca-red)]"
                />
              </div>

              <div className="space-y-1">
                <span className="block text-xs font-semibold text-[var(--mallorca-cacao)]">
                  CV (PDF)
                </span>
                <label
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    handleSelectFile(e.dataTransfer.files?.[0]);
                  }}
                  className={cn(
                    "flex cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed border-[var(--mallorca-cacao)]/25 bg-white px-4 py-3.5 text-center transition-colors hover:border-[var(--mallorca-red)]/60 hover:bg-white/90",
                    cvFile && "border-[var(--mallorca-red)]/50 bg-white",
                  )}
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="application/pdf,.pdf"
                    className="hidden"
                    onChange={(e) => handleSelectFile(e.target.files?.[0])}
                  />
                  {cvFile ? (
                    <div className="flex w-full items-center justify-between gap-3 px-1 text-left">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <FileText className="h-4 w-4 shrink-0 text-[var(--mallorca-red)]" />
                        <div className="min-w-0">
                          <p className="truncate text-xs font-medium text-[var(--mallorca-cacao)]">
                            {cvFile.name}
                          </p>
                          <p className="text-[11px] text-[var(--mallorca-cacao)]/55">
                            {(cvFile.size / (1024 * 1024)).toFixed(2)} MB · PDF
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.preventDefault();
                          setCvFile(null);
                          if (fileInputRef.current) fileInputRef.current.value = "";
                        }}
                        aria-label="Quitar archivo"
                        className="rounded-full p-1 text-[var(--mallorca-cacao)]/55 hover:bg-black/5 hover:text-[var(--mallorca-red)]"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : (
                    <>
                      <Upload className="h-4 w-4 text-[var(--mallorca-cacao)]/45" />
                      <span className="text-xs text-[var(--mallorca-cacao)]/60">
                        Haz clic para subir tu CV en PDF (máx. 5 MB)
                      </span>
                    </>
                  )}
                </label>
              </div>

              <label className="flex cursor-pointer items-start gap-2.5 pt-0.5 text-xs leading-snug text-[var(--mallorca-cacao)]/80">
                <input
                  type="checkbox"
                  checked={acceptedPrivacy}
                  onChange={(e) => setAcceptedPrivacy(e.target.checked)}
                  required
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-[var(--mallorca-cacao)]/30 accent-[var(--mallorca-red)]"
                />
                <span>
                  He leído y acepto el{" "}
                  <a
                    href="/aviso-de-privacidad"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-semibold text-[var(--mallorca-red)] underline underline-offset-2 hover:text-[var(--mallorca-red-dark)]"
                  >
                    Aviso de Privacidad
                  </a>
                  .
                </span>
              </label>

              {error ? (
                <p className="rounded-lg bg-[var(--mallorca-red)]/10 px-3 py-2 text-xs font-medium text-[var(--mallorca-red)]">
                  {error}
                </p>
              ) : null}

              <Button
                type="submit"
                disabled={submitting || !acceptedPrivacy}
                className="h-10 w-full rounded-full bg-[var(--mallorca-red)] text-sm font-semibold tracking-wide text-white shadow-sm transition-colors hover:bg-[var(--mallorca-red-dark)] disabled:opacity-50"
              >
                {submitting ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Enviando solicitud…
                  </>
                ) : (
                  "Enviar solicitud"
                )}
              </Button>
            </form>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

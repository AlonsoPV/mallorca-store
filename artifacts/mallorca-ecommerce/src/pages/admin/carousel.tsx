import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AdminLayout } from "@/components/layout/admin-layout";
import { AdminPageHeader, AdminPageShell } from "@/components/admin";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { customFetch } from "@workspace/api-client-react";
import { cn } from "@/lib/utils";
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Images,
  Loader2,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";

interface CarouselSlide {
  id: number;
  alt: string;
  fileName: string;
  contentType: string;
  sortOrder: number;
  createdAt: string;
  src: string;
}

const ALLOWED_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
]);
const MAX_BYTES = 6 * 1024 * 1024;

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("No se pudo leer la imagen."));
    reader.readAsDataURL(file);
  });
}

export default function AdminCarousel() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploadProgress, setUploadProgress] = useState<{ current: number; total: number } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draftAlts, setDraftAlts] = useState<Record<number, string>>({});

  const { data, isLoading } = useQuery<{ slides: CarouselSlide[] }>({
    queryKey: ["admin-carousel"],
    queryFn: () => customFetch<{ slides: CarouselSlide[] }>("/api/admin/carousel"),
  });

  const slides = data?.slides ?? [];
  const uploading = uploadProgress !== null;

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["admin-carousel"] });
    queryClient.invalidateQueries({ queryKey: ["home-carousel"] });
  };

  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList || !fileList.length) return;
    setError(null);
    const files = Array.from(fileList);

    for (const file of files) {
      if (!ALLOWED_TYPES.has(file.type)) {
        setError(`"${file.name}" no es un formato válido. Usa JPG, PNG, WebP o AVIF.`);
        return;
      }
      if (file.size > MAX_BYTES) {
        setError(`"${file.name}" supera el límite de 6 MB.`);
        return;
      }
    }

    setUploadProgress({ current: 0, total: files.length });
    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        setUploadProgress({ current: i + 1, total: files.length });
        const dataBase64 = await readFileAsDataUrl(file);
        const defaultAlt =
          file.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").trim() ||
          "Pastelería Mallorca";
        await customFetch("/api/admin/carousel", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            alt: defaultAlt,
            fileName: file.name,
            contentType: file.type,
            dataBase64,
          }),
        });
      }
      refresh();
      toast({
        title: files.length === 1 ? "Foto subida" : `${files.length} fotos subidas`,
        description: "El carrusel de inicio ya se actualizó.",
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudieron subir las fotos.");
    } finally {
      setUploadProgress(null);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  const handleDelete = async (id: number) => {
    setBusyId(id);
    setError(null);
    try {
      await customFetch(`/api/admin/carousel/${id}`, { method: "DELETE" });
      refresh();
      toast({ title: "Foto eliminada del carrusel" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo eliminar la foto.");
    } finally {
      setBusyId(null);
    }
  };

  const handleMove = async (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= slides.length) return;
    const next = [...slides];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    setBusyId(moved.id);
    setError(null);
    try {
      await customFetch("/api/admin/carousel/reorder", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: next.map((s) => s.id) }),
      });
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo cambiar el orden.");
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveAlt = async (slide: CarouselSlide) => {
    const nextAlt = (draftAlts[slide.id] ?? slide.alt).trim();
    if (nextAlt === slide.alt) return;
    setBusyId(slide.id);
    setError(null);
    try {
      await customFetch(`/api/admin/carousel/${slide.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ alt: nextAlt }),
      });
      refresh();
      toast({ title: "Descripción guardada" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo guardar la descripción.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <AdminLayout>
      <AdminPageShell>
        <AdminPageHeader
          title="Carrusel Home"
          description="Administra las fotos de la galería principal (“Sabores Mallorca”) que aparece en la página de inicio."
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" asChild className="gap-1.5">
                <a href="/" target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="h-3.5 w-3.5" />
                  Ver inicio
                </a>
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={uploading}
                onClick={() => inputRef.current?.click()}
                className="gap-2"
              >
                {uploading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Upload className="h-4 w-4" />
                )}
                {uploadProgress
                  ? `Subiendo ${uploadProgress.current}/${uploadProgress.total}…`
                  : "Subir fotos"}
              </Button>
            </div>
          }
        />

        {/* Status strip */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
          <div className="flex items-center gap-2.5 text-sm">
            <Sparkles className="h-4 w-4 text-primary" />
            <span className="font-medium text-foreground">
              {slides.length > 0
                ? `${slides.length} ${slides.length === 1 ? "foto personalizada" : "fotos personalizadas"}`
                : "Galería predeterminada activa"}
            </span>
          </div>
          <Badge variant={slides.length > 0 ? "default" : "secondary"}>
            {slides.length > 0 ? "Personalizado" : "Predeterminado"}
          </Badge>
        </div>

        {/* Upload dropzone */}
        <label
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            handleFiles(e.dataTransfer.files);
          }}
          className={cn(
            "flex cursor-pointer flex-col items-center justify-center gap-2.5 rounded-2xl border-2 border-dashed bg-card px-6 py-9 text-center transition-all",
            isDragging
              ? "border-primary bg-primary/5 scale-[1.005]"
              : "border-border hover:border-primary/50 hover:bg-muted/30",
          )}
        >
          <input
            ref={inputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/avif"
            multiple
            className="hidden"
            onChange={(e) => handleFiles(e.target.files)}
          />
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
            {uploading ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : (
              <Images className="h-5 w-5" />
            )}
          </div>
          <div className="space-y-1">
            <p className="text-sm font-semibold text-foreground">
              {uploading && uploadProgress
                ? `Subiendo foto ${uploadProgress.current} de ${uploadProgress.total}…`
                : "Arrastra tus fotos aquí o haz clic para seleccionar"}
            </p>
            <p className="text-xs text-muted-foreground">
              JPG, PNG, WebP o AVIF · Máximo 6 MB por imagen · Proporción recomendada 4:5 (vertical)
            </p>
          </div>
        </label>

        {error ? (
          <div className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            {error}
          </div>
        ) : null}

        {/* Slides grid */}
        {isLoading ? (
          <div className="flex items-center justify-center rounded-2xl border border-border bg-card py-16 text-sm text-muted-foreground">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            Cargando fotos del carrusel…
          </div>
        ) : slides.length === 0 ? (
          <div className="rounded-2xl border border-border bg-card px-6 py-12 text-center">
            <p className="font-serif text-lg font-medium text-foreground">
              Aún no hay fotos personalizadas cargadas
            </p>
            <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-muted-foreground">
              Mientras esta lista esté vacía, la página de inicio muestra la galería predeterminada de Mallorca. En cuanto subas una o más fotos aquí, aparecerán automáticamente en el carrusel del inicio.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {slides.map((slide, index) => {
              const isBusy = busyId === slide.id;
              return (
                <div
                  key={slide.id}
                  className="group flex flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-xs transition-shadow hover:shadow-md"
                >
                  <div className="relative aspect-[4/5] w-full overflow-hidden bg-muted">
                    <img
                      src={slide.src}
                      alt={slide.alt}
                      className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
                    />
                    <span className="absolute left-3 top-3 rounded-full bg-black/70 px-2.5 py-0.5 text-[11px] font-semibold text-white backdrop-blur-xs">
                      #{index + 1}
                    </span>
                  </div>

                  <div className="flex flex-1 flex-col gap-3 p-3.5">
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-muted-foreground">
                        Texto alternativo (alt)
                      </label>
                      <Input
                        value={draftAlts[slide.id] ?? slide.alt}
                        onChange={(e) =>
                          setDraftAlts((prev) => ({ ...prev, [slide.id]: e.target.value }))
                        }
                        onBlur={() => handleSaveAlt(slide)}
                        placeholder="Descripción de la foto"
                        className="h-8 text-xs"
                      />
                    </div>

                    <div className="mt-auto flex items-center justify-between gap-2 border-t border-border pt-2.5">
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          variant="outline"
                          size="icon"
                          className="h-7 w-7"
                          disabled={index === 0 || isBusy}
                          onClick={() => handleMove(index, -1)}
                          title="Mover a la izquierda"
                        >
                          <ArrowLeft className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="icon"
                          className="h-7 w-7"
                          disabled={index === slides.length - 1 || isBusy}
                          onClick={() => handleMove(index, 1)}
                          title="Mover a la derecha"
                        >
                          <ArrowRight className="h-3.5 w-3.5" />
                        </Button>
                      </div>

                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => handleDelete(slide.id)}
                        className="h-7 gap-1 px-2 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                      >
                        {isBusy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                        Eliminar
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </AdminPageShell>
    </AdminLayout>
  );
}

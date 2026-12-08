import { useEffect, useState } from "react";
import { SignIn } from "@clerk/react";
import { useSignIn } from "@clerk/react/legacy";
import { Link, useLocation } from "wouter";
import { PasswordSignInForm } from "@/components/password-sign-in-form";
import { useAppAuth, useAppClerkListener, useAppSignInLocalDev } from "@/lib/app-auth";
import {
  clerkSignInErrorMessage,
  credentialsMatch,
  isValidEmailIdentifier,
  submitClerkPassword,
} from "@/lib/sign-in-security";
import { LOCAL_DEV_USER } from "@/lib/local-dev-user";
import { storeLogo } from "@/lib/store-media";
import { PageSeo } from "@/components/seo/page-seo";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");
const clerkConfigured = Boolean(import.meta.env.VITE_CLERK_PUBLISHABLE_KEY);

function getHomePath() {
  return basePath ? `${basePath}/` : "/";
}

function getRedirectPath() {
  const requestedPath = new URLSearchParams(window.location.search).get("redirect_url");
  const homePath = getHomePath();

  if (!requestedPath?.startsWith("/") || requestedPath.startsWith("//")) {
    return homePath;
  }

  const pathOnly = requestedPath.split("?")[0]?.split("#")[0] || "/";
  if (pathOnly === "/cuenta" || pathOnly === `${basePath}/cuenta`) {
    return homePath;
  }

  return requestedPath;
}

function toAppPath(path: string) {
  return path.startsWith(basePath) ? path.slice(basePath.length) || "/" : path;
}

function localDevCredentials() {
  const username = (import.meta.env.VITE_LOCAL_DEV_USERNAME as string | undefined)?.trim() || "admin";
  const password =
    (import.meta.env.VITE_LOCAL_DEV_PASSWORD as string | undefined)?.trim() || "mallorca-local";
  return {
    identifiers: [username, LOCAL_DEV_USER.primaryEmailAddress.emailAddress],
    password,
  };
}

function ClerkPasswordGate({
  onSuccess,
  redirectPath,
}: {
  onSuccess: () => void;
  redirectPath: string;
}) {
  const { isLoaded, signIn, setActive } = useSignIn();
  const [requiresVerification, setRequiresVerification] = useState(false);

  if (!isLoaded || !signIn || !setActive) {
    return (
      <div className="h-80 w-full max-w-[440px] animate-pulse border border-border bg-muted/40" />
    );
  }

  const clerkSignIn = signIn;

  if (requiresVerification) {
    return (
      <div className="w-full max-w-[440px] space-y-3">
        <p className="text-sm text-muted-foreground">Completa la verificación adicional para entrar.</p>
        <SignIn routing="hash" fallbackRedirectUrl={redirectPath} />
      </div>
    );
  }

  return (
    <PasswordSignInForm
      subtitle="Usuario o correo y contraseña."
      onAuthenticate={async (identifier, password) => {
        try {
          let email = identifier;
          if (!identifier.includes("@")) {
            const response = await fetch("/api/auth/resolve-username", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ username: identifier, password }),
            });
            if (response.status === 429) return "Demasiados intentos. Intenta de nuevo más tarde.";
            if (response.status === 503) return "No se pudo verificar el usuario. Intenta de nuevo más tarde.";
            if (!response.ok) return "Usuario o contraseña incorrectos.";
            const resolved = (await response.json()) as { email?: string };
            if (!resolved.email || !isValidEmailIdentifier(resolved.email)) {
              return "No se pudo verificar el usuario. Intenta de nuevo más tarde.";
            }
            email = resolved.email;
          } else if (!isValidEmailIdentifier(identifier)) {
            return "Escribe un correo electrónico válido.";
          }
          const result = await submitClerkPassword(clerkSignIn, email, password, setActive);
          if (result.kind === "complete") {
            onSuccess();
            return null;
          }
          if (result.kind === "verification") {
            setRequiresVerification(true);
            return { kind: "verification" };
          }
          return result.message;
        } catch (error) {
          return clerkSignInErrorMessage(error);
        }
      }}
    />
  );
}

function LocalPasswordGate({
  onSuccess,
}: {
  onSuccess: (token?: string) => void;
}) {
  const allowed = localDevCredentials();
  return (
    <PasswordSignInForm
      subtitle="En local usa usuario y contraseña."
      onAuthenticate={async (identifier, password) => {
        try {
          const response = await fetch("/api/auth/local-login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ identifier, password }),
          });
          if (response.ok) {
            const data = (await response.json()) as { token?: string };
            onSuccess(data.token);
            return null;
          }
        } catch {
          // Fall through to env credentials when the mock API is down.
        }
        if (!credentialsMatch(identifier, password, allowed)) {
          return "Usuario o contraseña incorrectos.";
        }
        onSuccess();
        return null;
      }}
    />
  );
}

export default function SignInPage() {
  const redirectPath = getRedirectPath();
  const { isSignedIn } = useAppAuth();
  const clerkListener = useAppClerkListener();
  const signInLocalDev = useAppSignInLocalDev();
  const [, setLocation] = useLocation();

  useEffect(() => {
    if (isSignedIn) {
      setLocation(toAppPath(redirectPath));
    }
  }, [isSignedIn, redirectPath, setLocation]);

  function goToRedirect() {
    setLocation(toAppPath(redirectPath));
  }

  // GuestAuthProvider / LocalAuth leave addListener null; ClerkAuthBridge sets it.
  // Avoid mounting useSignIn() before <ClerkProvider /> is ready (lazy shell race).
  const clerkProviderReady = Boolean(clerkListener);

  return (
    <div className="flex min-h-[100dvh] flex-col items-center justify-center gap-6 bg-background px-4 py-10">
      <PageSeo title="Iniciar sesión" path="/sign-in" noindex />
      <div className="w-full max-w-[440px] text-center">
        <Link href="/" className="inline-flex justify-center" aria-label="Pastelería Mallorca">
          <img
            src={storeLogo}
            alt="Mallorca"
            className="mx-auto h-14 w-auto object-contain brightness-0 sm:h-16"
          />
        </Link>
      </div>
      {clerkConfigured ? (
        clerkProviderReady ? (
          <ClerkPasswordGate onSuccess={goToRedirect} redirectPath={redirectPath} />
        ) : (
          <div className="h-80 w-full max-w-[440px] animate-pulse border border-border bg-muted/40" />
        )
      ) : (
        <LocalPasswordGate
          onSuccess={(token) => {
            signInLocalDev(token);
            goToRedirect();
          }}
        />
      )}
    </div>
  );
}

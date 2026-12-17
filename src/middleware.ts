import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

import { opcionesCookieSesion } from "@/lib/supabase/cookie-options";

export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request });

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    return response;
  }

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value);
        }
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, opcionesCookieSesion(options));
        }
      },
    },
  });

  await supabase.auth.getUser();

  // Rutas críticas (APIs, perfiles, panel médico, fichas QR, auth): directiva
  // explícita anti-caché para que atrás/bfcache/cambio de usuario no sirva
  // pantallas precargadas del usuario anterior.
  const ruta = request.nextUrl.pathname;
  const esCritica =
    ruta.startsWith("/api/") ||
    ruta.startsWith("/mi-perfil") ||
    ruta.startsWith("/crear-perfil") ||
    ruta.startsWith("/medico/") ||
    ruta.startsWith("/institucional/") ||
    ruta.startsWith("/auth/") ||
    ruta.startsWith("/e/");
  if (esCritica) {
    response.headers.set(
      "Cache-Control",
      "no-store, no-cache, must-revalidate, private",
    );
    response.headers.set("Pragma", "no-cache");
    response.headers.set("Expires", "0");
  }

  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
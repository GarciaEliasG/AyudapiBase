import type { SupabaseClient } from "@supabase/supabase-js";

import {
  createBrowserClient as createSsrBrowserClient,
  type CookieOptions,
} from "@supabase/ssr";
import { parse } from "cookie";

import { opcionesCookieSesion } from "@/lib/supabase/cookie-options";

let browserClient: SupabaseClient | null = null;

function eliminarCookie(nombre: string, options: CookieOptions): void {
  document.cookie = `${nombre}=; Max-Age=0; Path=${options.path ?? "/"}`;
}

export function createBrowserClient(): SupabaseClient {
  if (browserClient) {
    return browserClient;
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    throw new Error("Faltan NEXT_PUBLIC_SUPABASE_URL o NEXT_PUBLIC_SUPABASE_ANON_KEY en el entorno.");
  }
  browserClient = createSsrBrowserClient(url, anonKey, {
    cookies: {
      getAll() {
        return Object.entries(parse(document.cookie)).map(([name, value]) => ({
          name,
          value: value ?? "",
        }));
      },
      setAll(cookiesToSet) {
        for (const { name, value, options } of cookiesToSet) {
          if (!value) {
            eliminarCookie(name, options);
            continue;
          }
          const { sameSite, path, domain, secure } = opcionesCookieSesion(options);
          const partes = [`${name}=${value}`, `Path=${path ?? "/"}`];
          if (sameSite) {
            partes.push(`SameSite=${sameSite === "lax" ? "Lax" : sameSite === "strict" ? "Strict" : "None"}`);
          }
          if (domain) {
            partes.push(`Domain=${domain}`);
          }
          if (secure) {
            partes.push("Secure");
          }
          document.cookie = partes.join("; ");
        }
      },
    },
  });
  return browserClient;
}

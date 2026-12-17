import type { CookieOptions } from "@supabase/ssr";

export function opcionesCookieSesion(options: CookieOptions): CookieOptions {
  const sinCaducidad: CookieOptions = { ...options };
  delete sinCaducidad.expires;
  delete sinCaducidad.maxAge;
  return {
    ...sinCaducidad,
    path: "/",
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
  };
}

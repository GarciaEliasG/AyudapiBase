import type {
  Medicamento,
  PerfilMedicoRow,
  PerfilPacienteRow,
  RolUsuario,
} from "@/lib/supabase/database";

import { parseJsonBody } from "@/lib/api/http";
import { confirmarYProvisionar, prioridadPrincipal } from "@/lib/auth/registro";
import {
  getBearerToken,
  getRolesForUser,
  getSessionUser,
  jsonError,
  jsonOk,
} from "@/lib/auth/session";
import { exigirDniVinculado } from "@/lib/auth/sisa-vinculo";
import { verificarDniGlobal } from "@/lib/auth/verificacion-medico";
import { decryptSensitiveValue, encryptSensitiveValue } from "@/lib/security/cipher";
import { createAdminServerClient } from "@/lib/supabase/server";
import {
  esTelefonoValido,
  normalizarFecha,
  validarMedidasCorporales,
  validarPerfilObligatorios,
} from "@/lib/validation/profile";
import { detalle400DesdeZod, dniSchema, MENSAJE_DNI_DUPLICADO } from "@/lib/validation/schemas";

export const runtime = "nodejs";

type PerfilPacienteConSensibles = PerfilPacienteRow & {
  medicacion: Medicamento[] | null;
  notas_medicas: string | null;
};

interface ProfileGetResponse {
  perfil: PerfilPacienteConSensibles | null;
  perfil_institucion: unknown | null;
  perfil_medico: PerfilMedicoRow | null;
  rol: RolUsuario;
}

function descifrarLista<T>(valor: string | null): T[] | null {
  if (!valor || valor.length === 0) {
    return null;
  }
  try {
    return decryptSensitiveValue<T[]>(valor);
  } catch {
    try {
      return JSON.parse(valor) as T[];
    } catch {
      return null;
    }
  }
}

function descifrarTexto(valor: string | null): string | null {
  if (!valor || valor.length === 0) {
    return null;
  }
  try {
    return decryptSensitiveValue<string>(valor);
  } catch {
    try {
      const parsed = JSON.parse(valor) as unknown;
      return typeof parsed === "string" ? parsed : JSON.stringify(parsed);
    } catch {
      return null;
    }
  }
}

export async function GET(req: Request) {
  const token = getBearerToken(req.headers.get("authorization"));
  if (!token) {
    return jsonError("Autenticación requerida.", 401);
  }
  const user = await getSessionUser(token);
  if (!user) {
    return jsonError("Sesión inválida o expirada.", 401);
  }

  const admin = createAdminServerClient();

  let roles = await getRolesForUser(user.id);
  let rol = prioridadPrincipal(roles);

  // Auto-provisión del perfil cuando todavía no existe (cuentas de Google,
  // registros por email con alta diferida, etc.). La cuenta se confirma en el
  // proceso, de modo que ningún usuario real queda inhabilitado por depender de
  // un email de confirmación que no llega.
  if (!rol) {
    try {
      const resultado = await confirmarYProvisionar(admin, user);
      rol = resultado.rol;
      roles = await getRolesForUser(user.id);
    } catch (provError) {
      const e = provError as { code?: string; message?: string; };
      return jsonError(e.message ?? "No se pudo completar el alta del perfil.", 500, e.code);
    }
  }

  const respuesta: ProfileGetResponse = {
    perfil: null,
    perfil_institucion: null,
    perfil_medico: null,
    rol,
  };

  // Rol dual (médico-paciente): el médico también tiene su propio perfil de
  // paciente para generar y administrar su QR de emergencia. Se consulta
  // siempre; si no existe, `perfil` queda en null.
  const { data: perfilPaciente, error: perfilPacienteError } = await admin
    .from("perfiles_paciente")
    .select("*")
    .eq("usuario_id", user.id)
    .maybeSingle();
  if (perfilPacienteError) {
    return jsonError(perfilPacienteError.message, 500, perfilPacienteError.code);
  }
  if (perfilPaciente) {
    respuesta.perfil = {
      ...perfilPaciente,
      medicacion: descifrarLista<Medicamento>(perfilPaciente.medicacion),
      notas_medicas: descifrarTexto(perfilPaciente.notas_medicas),
    } as PerfilPacienteConSensibles;
  }

  // Los perfiles extendidos se resuelven por pertenencia al rol (no por el rol
  // principal), para que un médico con rol dual siempre vea su tarjeta
  // profesional sin importar el orden de las filas en `roles_usuario`.
  if (roles.includes("medico")) {
    const { data, error } = await admin
      .from("perfiles_medico")
      .select("*")
      .eq("usuario_id", user.id)
      .maybeSingle();
    if (error) {
      return jsonError(error.message, 500, error.code);
    }
    if (data) {
      const medico = data as PerfilMedicoRow;
      const dniPaciente = respuesta.perfil?.dni?.trim() ?? null;
      if (!medico.dni && dniPaciente) {
        const { error: syncError } = await admin
          .from("perfiles_medico")
          .update({
            dni: dniPaciente,
            estado_verificacion: "verificado",
            invite_modo: null,
          })
          .eq("usuario_id", user.id)
          .is("dni", null);
        if (!syncError) {
          medico.dni = dniPaciente;
          medico.estado_verificacion = "verificado";
          medico.invite_modo = null;
        }
      }
      respuesta.perfil_medico = medico;
    }
  }
  if (roles.includes("institucion")) {
    const { data, error } = await admin
      .from("perfiles_institucion")
      .select("*")
      .eq("usuario_id", user.id)
      .maybeSingle();
    if (error) {
      return jsonError(error.message, 500, error.code);
    }
    respuesta.perfil_institucion = data;
  }

  return jsonOk(respuesta);
}

export async function PUT(req: Request) {
  const token = getBearerToken(req.headers.get("authorization"));
  if (!token) {
    return jsonError("Autenticación requerida.", 401);
  }
  const user = await getSessionUser(token);
  if (!user) {
    return jsonError("Sesión inválida o expirada.", 401);
  }

  const parsed = await parseJsonBody<Record<string, unknown>>(req);
  if (!parsed.ok) {
    return parsed.response;
  }
  const input = parsed.data;

  const alias = typeof input.alias === "string" ? input.alias.trim() : "";
  const fechaNacimiento = normalizarFecha(input.fecha_nacimiento);
  const genero = typeof input.genero === "string" ? input.genero.trim() : "";
  const grupoSanguineo =
    typeof input.grupo_sanguineo === "string" ? input.grupo_sanguineo.trim() : "";

  const errores = validarPerfilObligatorios({
    alias,
    fecha_nacimiento: fechaNacimiento,
    genero,
    grupo_sanguineo: grupoSanguineo,
  });

  // DNI obligatorio y estricto (SISA): 7-8 dígitos, sin puntos ni letras.
  const dniParse = dniSchema.safeParse(input.dni);
  if (!dniParse.success) {
    const { detalles, mensaje } = detalle400DesdeZod(dniParse.error);
    return jsonError(mensaje, 400, detalles);
  }
  const dni = dniParse.data.trim();

  if (
    input.telefono_contacto !== undefined &&
    input.telefono_contacto !== null &&
    String(input.telefono_contacto).trim().length > 0 &&
    !esTelefonoValido(input.telefono_contacto)
  ) {
    return jsonError(
      "Datos inválidos. telefono_contacto: El teléfono debe contener entre 8 y 15 dígitos.",
      400,
      [{ campo: "telefono_contacto", mensaje: "El teléfono debe contener entre 8 y 15 dígitos." }],
    );
  }

  if (errores.length > 0) {
    return jsonError(`Completá los campos obligatorios: ${errores.join(" ")}`, 400);
  }

  // Rangos de la ERS v4 (Tabla 13.2-A): altura 30–250 cm, peso 1–500 kg.
  const erroresMedidas = validarMedidasCorporales(input);
  if (erroresMedidas.length > 0) {
    return jsonError(`Datos inválidos. ${erroresMedidas.join(" ")}`, 400);
  }

  const admin = createAdminServerClient();

  // Unicidad global del DNI (una sola cuenta por DNI): 409 si otra cuenta lo usa.
  const dniRes = await verificarDniGlobal(admin, { dni, usuarioId: user.id });
  if (dniRes.error) {
    return jsonError("No se pudo verificar el DNI. Reintentá.", 500, dniRes.error.code);
  }
  if (dniRes.conflicto) {
    return jsonError(dniRes.conflicto ?? MENSAJE_DNI_DUPLICADO, 409);
  }
  // Blindaje anti-alteración: si la cuenta tiene DNI validado por SISA
  // (rol médico con campo bloqueado en el asistente), el DNI enviado debe
  // coincidir exactamente; otro valor responde 403. Sin vínculo (paciente
  // común o invitación) no restringe.
  const vinculo = await exigirDniVinculado(admin, user.id, dni);
  if (!vinculo.ok) {
    return jsonError(vinculo.mensaje, 403);
  }
  const { data: fila, error: filaError } = await admin
    .from("perfiles_paciente")
    .select("id")
    .eq("usuario_id", user.id)
    .maybeSingle();
  if (filaError) {
    return jsonError(filaError.message, 500, filaError.code);
  }

  const payload: Record<string, unknown> = {
    alias,
    dni,
    fecha_nacimiento: fechaNacimiento,
    genero: genero || null,
    grupo_sanguineo: grupoSanguineo || null,
  };

  if (input.telefono_contacto !== undefined) {
    const tel = String(input.telefono_contacto ?? "").trim();
    payload.telefono_contacto = tel.length > 0 ? tel : null;
  }

  if (input.nombre_completo !== undefined) {
    payload.nombre_completo = input.nombre_completo;
  }
  if (input.altura_cm !== undefined) {
    payload.altura_cm = input.altura_cm;
  }
  if (input.peso_kg !== undefined) {
    payload.peso_kg = input.peso_kg;
  }
  if (input.alergias !== undefined) {
    payload.alergias = input.alergias;
  }
  if (input.patologias !== undefined) {
    payload.patologias = input.patologias;
  }
  if (input.contactos_emergencia !== undefined) {
    payload.contactos_emergencia = input.contactos_emergencia;
  }
  if (input.share_location !== undefined) {
    payload.share_location = input.share_location;
  }
  if (input.public_profile !== undefined) {
    payload.public_profile = input.public_profile;
  }
  if (input.med_access !== undefined) {
    payload.med_access = input.med_access;
  }
  if (input.obra_reports !== undefined) {
    payload.obra_reports = input.obra_reports;
  }

  if (Array.isArray(input.medicacion)) {
    payload.medicacion = encryptSensitiveValue(input.medicacion);
  }
  if (typeof input.notas_medicas === "string") {
    payload.notas_medicas =
      input.notas_medicas.trim().length > 0
        ? encryptSensitiveValue(input.notas_medicas.trim())
        : null;
  }

  if (fila) {
    const { error } = await admin
      .from("perfiles_paciente")
      .update(payload)
      .eq("id", fila.id);
    if (error) {
      if (error.code === "23505") {
        return jsonError(MENSAJE_DNI_DUPLICADO, 409);
      }
      return jsonError(error.message, 500, error.code);
    }
  } else {
    const { error } = await admin.from("perfiles_paciente").insert({
      ...payload,
      usuario_id: user.id,
    });
    if (error) {
      if (error.code === "23505") {
        return jsonError(MENSAJE_DNI_DUPLICADO, 409);
      }
      return jsonError(error.message, 500, error.code);
    }
  }

  // Rol dual (médico-paciente): se asegura que el usuario tenga el rol
  // "paciente" para poder generar y administrar su QR de emergencia.
  const { error: rolError } = await admin
    .from("roles_usuario")
    .upsert({ usuario_id: user.id, rol: "paciente" }, { onConflict: "usuario_id, rol" });
  if (rolError) {
    return jsonError(rolError.message, 500, rolError.code);
  }

  return jsonOk({ message: "Perfil actualizado correctamente." });
}
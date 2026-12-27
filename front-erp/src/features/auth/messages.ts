import { type ProblemDetails } from '@/lib/api/problem';

/** Mensajes propios para los códigos del `iam` del ERP; los demás usan el `detail` del backend. */
const MESSAGES: Record<string, string> = {
  'iam.invalid_credentials': 'Correo o contraseña incorrectos.',
  'iam.totp_required': 'Ingresa el código de 6 dígitos de tu app de autenticación.',
  'iam.invalid_totp': 'El código no es válido o ya venció. Prueba con el siguiente.',
  'iam.account_locked': 'La cuenta está bloqueada por varios intentos fallidos. Espera 15 minutos.',
  'iam.account_disabled': 'La cuenta está desactivada. Pide ayuda a un administrador.',
  'iam.wrong_current_password': 'La contraseña actual no es correcta.',
  'iam.password_too_short': 'La nueva contraseña es muy corta.',
  'iam.password_too_long': 'La nueva contraseña es muy larga.',
  'iam.password_too_common': 'Esa contraseña es muy común. Elige otra.',
  'iam.password_contains_personal_data': 'La contraseña no puede contener tu nombre ni tu correo.',
  'iam.password_reused': 'Ya usaste esa contraseña. Elige otra.',
  'iam.totp_already_enabled': 'El 2FA ya está activo en tu cuenta.',
  'iam.totp_enrollment_not_started': 'Vuelve a generar el código QR e inténtalo de nuevo.',
  'rate_limit.exceeded': 'Demasiados intentos desde tu conexión. Espera unos minutos.',
  'bff.upstream_unavailable': 'El ERP no respondió. Intenta de nuevo en unos segundos.',
};

export function authErrorMessage(problem: ProblemDetails): string {
  const known = problem.code === undefined ? undefined : MESSAGES[problem.code];
  return known ?? problem.detail ?? problem.title ?? 'No se pudo completar la operación.';
}

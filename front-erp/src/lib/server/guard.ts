import { notFound } from 'next/navigation';
import { hasPermission } from '../permissions';
import { type CurrentUser, currentUser } from './backend';

/** Página que exige un permiso (basta con uno): sin él, 404 como si no existiera. */
export async function requirePermission(required: string | readonly string[]): Promise<CurrentUser> {
  const user = await currentUser();
  if (!hasPermission(user.permissions, required)) notFound();
  return user;
}

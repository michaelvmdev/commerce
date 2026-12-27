'use client';

import { KeyRound, LogOut, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { Avatar, AvatarFallback } from '@commerce/ui/components/avatar';
import { Button } from '@commerce/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@commerce/ui/components/dropdown-menu';
import { logoutAction } from '@/features/auth/actions';

export interface UserMenuProps {
  readonly fullName: string;
  readonly email: string;
  readonly roles: readonly string[];
  readonly totpEnabled: boolean;
}

export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? [parts[0], parts[parts.length - 1]] : parts.slice(0, 1);
  return letters.map((part) => part?.[0]?.toUpperCase() ?? '').join('') || '?';
}

export function UserMenu({ fullName, email, roles, totpEnabled }: UserMenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className="gap-2 px-2" aria-label="Mi cuenta">
          <Avatar className="size-7">
            <AvatarFallback className="text-xs">{initialsOf(fullName)}</AvatarFallback>
          </Avatar>
          <span className="hidden text-sm sm:inline">{fullName}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="grid gap-0.5">
          <span>{fullName}</span>
          <span className="text-xs font-normal text-muted-foreground">{email}</span>
          {roles.length > 0 && (
            <span className="text-xs font-normal text-muted-foreground">{roles.join(', ')}</span>
          )}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href="/cuenta/contrasena">
            <KeyRound /> Cambiar contraseña
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/cuenta/2fa">
            <ShieldCheck /> {totpEnabled ? '2FA activo' : 'Activar 2FA'}
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <form action={logoutAction}>
          <DropdownMenuItem asChild>
            <button type="submit" className="w-full">
              <LogOut /> Cerrar sesión
            </button>
          </DropdownMenuItem>
        </form>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

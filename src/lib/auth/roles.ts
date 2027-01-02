import type { AccountRole, AccountType } from '@prisma/client';

/** What an account is attached to. `coachProfiles` must hold active ones only. */
export interface RoleFacts {
  role: AccountRole;
  clubsOwned: unknown[];
  coachProfiles: unknown[];
  venuesOwned: unknown[];
}

/**
 * Every role an account holds. Worked out from what it owns and where it
 * coaches, so a parent who starts coaching gains the role, and one who stops
 * loses nothing else. `Account.role` is only the main one, and covers an owner
 * who has not created their club yet.
 */
export function rolesOf(account: RoleFacts): AccountRole[] {
  const roles = new Set<AccountRole>([account.role]);
  // Anyone may enrol themselves or a child.
  if (account.role !== 'PLATFORM_ADMIN') roles.add('MEMBER');
  if (account.coachProfiles.length > 0) roles.add('COACH');
  if (account.clubsOwned.length > 0) roles.add('CLUB_OWNER');
  if (account.venuesOwned.length > 0) roles.add('VENUE_OWNER');
  return [...roles];
}

/** The account as the app receives it on signing in. */
export function signedInAccount(
  account: RoleFacts & { id: string; name: string; phone: string; type: AccountType },
) {
  const roles = rolesOf(account);
  return {
    id: account.id,
    name: account.name,
    phone: account.phone,
    role: account.role,
    roles,
    type: account.type,
    // Only people who are nothing but members are asked whether they are a
    // parent or an adult player.
    needsAccountType: roles.every((role) => role === 'MEMBER') && account.type === 'UNSET',
  };
}

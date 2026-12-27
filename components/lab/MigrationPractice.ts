import React from 'react';
import { useAuthenticated, useMedusaSdk } from '@/contexts/auth';
import { useAddToDraftOrder } from '@/api/hooks/draft-orders';
import { draftOrderStorage } from '@/utils/storage';
import type { VariantMatch } from '@/utils/catalog/variant-lookup';
import { migrationPracticeEnabled } from '@/utils/catalog/migration-practice';

type Selection = Readonly<{ handle: string; channel: string; location: string }>;
type Practice = { prepare: (selection: unknown, amount: number, current: Selection) => Promise<string> };
type Register = {
  Controls: React.ComponentType;
  ProductsGrid: React.ComponentType<{ current: Selection }>;
  useMigration(): Selection;
  usePracticeAdd(): Practice;
  scan(current: Selection, term: string): Promise<VariantMatch[]>;
  prepareScanned(practice: Practice, current: Selection, match: VariantMatch): Promise<string>;
};

const register: Register = require('./migration-register').createMigrationRegister(React, {
  useAuthenticated,
  useMedusaSdk,
  useAddToDraftOrder,
  draftOrderStorage,
});

export const { Controls, ProductsGrid, scan, prepareScanned, usePracticeAdd } = register;
export function usePracticeCatalog() {
  const { medusaUrl } = useAuthenticated();
  const current = register.useMigration();
  return migrationPracticeEnabled() && window.location.origin === medusaUrl ? current : null;
}
